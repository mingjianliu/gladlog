import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { parseResRow, splitResList } from "../context/resRow";
import { getEnglishSpellName } from "../data/spellEffectData";
import { isAutoEffectRow, isFormReshiftCast, isNoPressRow } from "./castPress";
import {
  cdChargesAvailableAt,
  cdIsProcOnly,
  cooldownViewBefore,
  type IMajorCooldownInfo,
  isPassiveProcCast,
  kitSpellNameOf,
  lockCastsOf,
  unitCooldownEntry,
  unitCooldownLedger,
} from "./cooldowns";
import { parseRawTimestamp } from "./rawStreams";
import { fmtTime } from "./renderGrid";
import { roundEndMs } from "./roundEnd";

type ReviewInput = {
  combat: AtomicArenaCombat;
  friends: ICombatUnit[];
  enemies: ICombatUnit[];
  owner: ICombatUnit;
  text: string;
};

function spellEvent(row: ISpellEvent) {
  return {
    spellId: row.spellId,
    timestampMs: row.logLine.timestamp,
    lineIndex: row.logLine.lineIndex,
  };
}

type SpellEvent = ReturnType<typeof spellEvent>;

function lastBefore(
  presses: readonly SpellEvent[],
  atMs: number,
): SpellEvent | undefined {
  const firstAtOrAfter = presses.findIndex((p) => p.timestampMs >= atMs);
  return firstAtOrAfter === -1 ? presses.at(-1) : presses[firstAtOrAfter - 1];
}
type TimingGap = { beforeMs: number; resumedMs: number; rowsIn100Ms: number };
type ReadinessEvidence =
  | { state: "unknown"; reason: "no-verified-history" }
  | { state: "observed-press"; event: SpellEvent }
  | {
      state: "modeled";
      chargesInHand: number;
      lastPress: SpellEvent;
      replayedAdjustments: Array<{
        atSeconds: number;
        kind: "reset" | "charge-giveback" | "reduction";
        seconds?: number;
      }>;
    };

type CooldownEvidence = {
  surface: "press" | "res";
  action: "rewritten" | "uncertain";
  reason: "witnessed-early-recast" | "log-gap-followed-by-batch";
  unitId: string;
  spellName: string;
  rowSecond: number;
  printedEarliestSecond: number;
  press?: SpellEvent;
  nextPress: SpellEvent;
  timingGap?: TimingGap;
  before: string;
  after?: string;
};

const TIMED = /^\s*(\d+):(\d\d)\s+/;
const PRESS =
  /^\s*\d+:\d\d\s+(\[YOU\] )?\[PRESS\]\s+(?:(\d+)\([^)]*\) \([^)]*\): )?(.+?) \(/;
const BACK = /\bback (\d+):(\d\d)(?=[,)])/;
const REMAINING = /^(?:(\d+):)?(.+?)\((\d+)(?:–\d+)?s\)(?:\[[\d–-]+\/\d+\])?$/;
const BACK_SLACK_MS = 2_000;
const DISTINCT_PRESS_MS = 100;
const timingsByCombat = new WeakMap<AtomicArenaCombat, TimingGap | null>();

function timingGap(combat: AtomicArenaCombat): TimingGap | null {
  const memo = timingsByCombat.get(combat);
  if (memo !== undefined) return memo;
  // A silent log followed by a dense upload can preserve row order but lose
  // reliable times. Only inspect the timing stream on a candidate conflict.
  let previousMs: number | undefined;
  let beforeMs: number | undefined;
  let resumedMs = 0;
  let batchStartMs = 0;
  let rowsIn100Ms = 0;
  const push = (atMs: number): TimingGap | undefined => {
    if (atMs < combat.startTime || atMs > combat.endTime) return undefined;
    if (previousMs !== undefined && atMs - previousMs >= 10_000) {
      beforeMs = previousMs;
      resumedMs = atMs;
      batchStartMs = atMs;
      rowsIn100Ms = 0;
    }
    previousMs = atMs;
    if (beforeMs === undefined || atMs - resumedMs > 3_000) return undefined;
    if (atMs - batchStartMs >= 100) {
      batchStartMs = atMs;
      rowsIn100Ms = 0;
    }
    rowsIn100Ms += 1;
    return rowsIn100Ms >= 100
      ? { beforeMs, resumedMs, rowsIn100Ms }
      : undefined;
  };
  let result: TimingGap | undefined;
  if (combat.rawLines?.length) {
    for (const line of combat.rawLines) {
      const separator = line.indexOf("  ");
      if (separator < 0) continue;
      const atMs = parseRawTimestamp(line.slice(0, separator));
      if (atMs !== null && (result = push(atMs))) break;
    }
  } else {
    // Stored replay documents may lack raw.txt. The parser retains the
    // original line index across views of an event. Count each line once.
    const byIndex = new Map<number, number>();
    for (const unit of Object.values(combat.units)) {
      for (const events of [
        unit.auraEvents,
        unit.spellCastEvents,
        unit.petSpellCastEvents,
        unit.actionIn,
        unit.actionOut,
        unit.advancedActions,
        unit.damageIn,
        unit.damageOut,
        unit.healIn,
        unit.healOut,
        unit.missesIn,
        unit.missesOut,
        unit.absorbsIn,
        unit.absorbsOut,
      ])
        for (const { logLine } of events ?? []) {
          if (logLine.lineIndex !== undefined)
            byIndex.set(logLine.lineIndex, logLine.timestamp);
        }
    }
    for (const [, atMs] of [...byIndex].sort(([a], [b]) => a - b))
      if ((result = push(atMs))) break;
  }
  timingsByCombat.set(combat, result ?? null);
  return result ?? null;
}

function nameOf(row: ISpellEvent): string {
  return getEnglishSpellName(row.spellId, row.spellName);
}

/** Observe one cooldown pool. The production ledger resolves aliases, free
 * presses, charges and resets; the raw success supplies a witnessed instant. */
class CooldownLifecycle {
  readonly presses: SpellEvent[];

  constructor(
    private readonly entry: IMajorCooldownInfo,
    rows: readonly ISpellEvent[],
    private readonly startMs: number,
  ) {
    const pricedCasts = lockCastsOf(entry).filter(
      (cast) => !cast.freeRecast && !cast.unreleased && !cast.timedAtLatest,
    );
    this.presses = rows
      .filter((row) =>
        pricedCasts.some(
          (cast) =>
            Math.abs(
              cast.timeSeconds * 1000 + startMs - row.logLine.timestamp,
            ) < 1 &&
            (row.spellId === (cast.pressedId ?? entry.spellId) ||
              nameOf(row) === (cast.pressedName ?? entry.spellName)),
        ),
      )
      .map(spellEvent)
      .sort((a, b) => a.timestampMs - b.timestampMs)
      .filter(
        (press, index, presses) =>
          index === 0 ||
          press.timestampMs - presses[index - 1].timestampMs >
            DISTINCT_PRESS_MS,
      );
  }

  /** Witnessed availability is local to a press. Between presses expose the
   * prefix model and its adjustments, since new evidence can contradict it. */
  at(atMs: number): ReadinessEvidence {
    const exact = this.presses.find((press) => press.timestampMs === atMs);
    if (exact) return { state: "observed-press", event: exact };
    const prior = lastBefore(this.presses, atMs);
    if (!prior) return { state: "unknown", reason: "no-verified-history" };
    const atSeconds = (atMs - this.startMs) / 1000;
    const prefix = cooldownViewBefore(this.entry, atSeconds);
    const spent = lockCastsOf(prefix).filter((cast) => !cast.freeRecast);
    const adjustments = new Map<
      string,
      {
        atSeconds: number;
        kind: "reset" | "charge-giveback" | "reduction";
        seconds?: number;
      }
    >();
    for (const effect of [
      ...spent.flatMap((cast) => cast.reductions ?? []),
      ...(prefix.chargeEffects?.reductions ?? []),
    ]) {
      if (effect.atSeconds >= atSeconds) continue;
      const kind: "reset" | "charge-giveback" | "reduction" = Number.isFinite(
        effect.seconds,
      )
        ? "reduction"
        : effect.oneCharge
          ? "charge-giveback"
          : "reset";
      const event =
        kind === "reduction"
          ? { atSeconds: effect.atSeconds, kind, seconds: effect.seconds }
          : { atSeconds: effect.atSeconds, kind };
      adjustments.set(`${event.atSeconds}|${kind}|${effect.seconds}`, event);
    }
    return {
      state: "modeled",
      chargesInHand: cdChargesAvailableAt(
        prefix,
        spent.map((cast) => cast.timeSeconds),
        atSeconds,
      ),
      lastPress: prior,
      replayedAdjustments: [...adjustments.values()].sort(
        (a, b) => a.atSeconds - b.atSeconds,
      ),
    };
  }
}

export function cooldownEvidenceAt(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  spellId: string,
  atMs: number,
): ReadinessEvidence {
  const entry = unitCooldownEntry(unit, combat, spellId);
  if (!entry || cdIsProcOnly(entry) || entry.cooldownSeconds <= 0)
    return { state: "unknown", reason: "no-verified-history" };
  const rows = successfulPresses(unit, combat.startTime, roundEndMs(combat));
  return new CooldownLifecycle(entry, rows, combat.startTime).at(atMs);
}

function successfulPresses(
  unit: ICombatUnit,
  start: number,
  end: number,
): ISpellEvent[] {
  const rows = unit.spellCastEvents ?? [];
  return rows.filter(
    (row) =>
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      row.srcUnitId === unit.id &&
      row.logLine.timestamp >= start &&
      row.logLine.timestamp <= end &&
      !isNoPressRow(row, rows) &&
      !isAutoEffectRow(row, rows) &&
      !isPassiveProcCast(row) &&
      !isFormReshiftCast(unit, row),
  );
}

type RoundPresses = {
  byUnit: Map<string, ISpellEvent[]>;
  byEntry: WeakMap<IMajorCooldownInfo, CooldownLifecycle>;
};

const pressesByRound = new WeakMap<AtomicArenaCombat, RoundPresses>();

/** The rendered prediction contradicted by a later, witnessed paid press.
 * The witnessed press sets an upper bound, without dating the return. */
export function earlierObservedCooldownPress(
  combat: AtomicArenaCombat | undefined,
  unit: ICombatUnit | undefined,
  entry: IMajorCooldownInfo | undefined,
  rowSecond: number,
  printedEarliestSecond: number,
  fromPress = false,
): number | undefined {
  if (
    !combat ||
    !unit ||
    !entry ||
    cdIsProcOnly(entry) ||
    printedEarliestSecond - rowSecond <= BACK_SLACK_MS / 1000 ||
    !entry.casts.some(
      (c) =>
        c.timeSeconds >= rowSecond + 1 &&
        c.timeSeconds < printedEarliestSecond - BACK_SLACK_MS / 1000 &&
        !c.freeRecast &&
        !c.unreleased &&
        !c.timedAtLatest,
    )
  )
    return undefined;
  let memo = pressesByRound.get(combat);
  if (!memo) {
    memo = { byUnit: new Map(), byEntry: new WeakMap() };
    pressesByRound.set(combat, memo);
  }
  let state = memo.byEntry.get(entry);
  if (!state) {
    let raw = memo.byUnit.get(unit.id);
    if (!raw) {
      raw = successfulPresses(unit, combat.startTime, roundEndMs(combat));
      memo.byUnit.set(unit.id, raw);
    }
    state = new CooldownLifecycle(
      entry,
      raw.filter(
        (row) =>
          row.spellId === entry.spellId ||
          nameOf(row) === entry.spellName ||
          entry.casts.some((c) => c.pressedId === row.spellId),
      ),
      combat.startTime,
    );
    memo.byEntry.set(entry, state);
  }
  const rowMs = combat.startTime + rowSecond * 1000;
  const endOfSecond = rowMs + 1000;
  const past = state.presses.filter((press) => press.timestampMs < endOfSecond);
  if (
    !past.length ||
    (fromPress &&
      past.filter((press) => press.timestampMs >= rowMs).length !== 1)
  )
    return undefined;
  const next = state.presses.find((press) => press.timestampMs >= endOfSecond);
  const upperMs =
    combat.startTime + printedEarliestSecond * 1000 - BACK_SLACK_MS;
  if (
    !next ||
    next.timestampMs >= upperMs ||
    (!combat.rawLines?.length &&
      (next.lineIndex === undefined || past.at(-1)?.lineIndex === undefined)) ||
    timingGap(combat)
  )
    return undefined;
  return (next.timestampMs - combat.startTime) / 1000;
}

export function observedCooldownReturnText(atSeconds: number): string {
  return `return time unverified — next observed press ${fmtTime(atSeconds)}`;
}

/** Offline experiment on complete rendered facts. A witnessed later press
 * can disprove a printed lower bound without dating the recovery itself. */
export function reviewCooldown({
  combat,
  friends,
  enemies,
  owner,
  text,
}: ReviewInput): {
  text: string;
  evidence: CooldownEvidence[];
} {
  const endMs = roundEndMs(combat);
  const byName = new Map([...friends, ...enemies].map((u) => [u.name, u]));
  const bySlot = new Map<string, ICombatUnit>();
  for (const m of text.matchAll(/<unit id="(\d+)" name="([^"]+)"/g)) {
    const unit = byName.get(m[2]);
    if (unit) bySlot.set(m[1], unit);
  }
  const raw = new Map<string, ISpellEvent[]>();
  const states = new Map<string, CooldownLifecycle | null>();
  function lifecycle(unit: ICombatUnit, name: string) {
    const key = `${unit.id}|${name}`;
    const memo = states.get(key);
    if (memo !== undefined) return memo;
    let rows = raw.get(unit.id);
    if (!rows) {
      rows = successfulPresses(unit, combat.startTime, endMs);
      raw.set(unit.id, rows);
    }
    const named = rows.filter((r) => nameOf(r) === name);
    if (named.length === 0) {
      states.set(key, null);
      return null;
    }
    const entries = new Set(
      named
        .map((r) => unitCooldownEntry(unit, combat, r.spellId))
        .filter(
          (entry): entry is IMajorCooldownInfo =>
            !!entry && !cdIsProcOnly(entry),
        ),
    );
    const kit = unitCooldownLedger(unit, combat).find(
      (cd) => kitSpellNameOf(cd, unit) === name,
    );
    if (kit && !cdIsProcOnly(kit)) entries.add(kit);
    const entry = entries.size === 1 ? [...entries][0] : undefined;
    const state = entry
      ? new CooldownLifecycle(entry, named, combat.startTime)
      : null;
    states.set(key, state);
    return state;
  }

  const evidence: CooldownEvidence[] = [];
  function check(
    surface: CooldownEvidence["surface"],
    unit: ICombatUnit,
    spellName: string,
    rowSecond: number,
    printedEarliestSecond: number,
    before: string,
  ) {
    const state = lifecycle(unit, spellName);
    if (!state) return;
    const rowMs = combat.startTime + rowSecond * 1000;
    const inSecond = state.presses.filter(
      (press) => press.timestampMs >= rowMs && press.timestampMs < rowMs + 1000,
    );
    if (surface === "press" && inSecond.length !== 1) return;
    const press = inSecond[0] ?? lastBefore(state.presses, rowMs);
    if (!press) return;
    const nextPress = state.presses.find((p) => p.timestampMs >= rowMs + 1000);
    const earliestMs = combat.startTime + printedEarliestSecond * 1000;
    if (!nextPress || nextPress.timestampMs >= earliestMs - BACK_SLACK_MS)
      return;
    const gap = timingGap(combat);
    const record: CooldownEvidence = {
      surface,
      unitId: unit.id,
      spellName,
      rowSecond,
      printedEarliestSecond,
      press,
      nextPress,
      before,
      action: gap ? "uncertain" : "rewritten",
      reason: gap ? "log-gap-followed-by-batch" : "witnessed-early-recast",
      ...(gap ? { timingGap: gap } : {}),
    };
    evidence.push(record);
    if (gap) return;
    return {
      record,
      wording: observedCooldownReturnText(
        (nextPress.timestampMs - combat.startTime) / 1000,
      ),
    };
  }

  let second: number | undefined;
  const lines = text.split("\n").map((line) => {
    const timed = TIMED.exec(line);
    if (timed) second = Number(timed[1]) * 60 + Number(timed[2]);
    if (second === undefined) return line;
    const p = PRESS.exec(line);
    const back = p && BACK.exec(line);
    if (
      p &&
      back &&
      !line.includes("pressed while unseen") &&
      !line.includes("free press")
    ) {
      const unit = p[1] ? owner : bySlot.get(p[2]);
      const result =
        unit &&
        check(
          "press",
          unit,
          p[3],
          second,
          Number(back[1]) * 60 + Number(back[2]),
          line,
        );
      if (result) {
        const after = line.replace(BACK, result.wording);
        result.record.after = after;
        return after;
      }
    }

    const res = parseResRow(line);
    if (!res?.cd || res.cd === "—") return line;
    const at = second;
    const replacements: CooldownEvidence[] = [];
    const cd = splitResList(res.cd)
      .map((part) => {
        const m = REMAINING.exec(part);
        if (!m) return part;
        const unit = m[1] ? bySlot.get(m[1]) : owner;
        if (
          !unit ||
          (unit.id !== owner.id && !friends.some((f) => f.id === unit.id))
        )
          return part;
        const result = check("res", unit, m[2], at, at + Number(m[3]), line);
        if (!result) return part;
        replacements.push(result.record);
        return part.replace(/\(\d+(?:–\d+)?s\)/, `(${result.wording})`);
      })
      .join(",");
    const after = line.replace(`  cd:${res.cd}`, `  cd:${cd}`);
    for (const record of replacements) record.after = after;
    return after;
  });
  return { text: lines.join("\n"), evidence };
}
