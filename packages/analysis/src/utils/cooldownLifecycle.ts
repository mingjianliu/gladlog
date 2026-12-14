import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { isAutoEffectRow, isFormReshiftCast, isNoPressRow } from "./castPress";
import {
  cdChargesAvailableAt,
  cdIsProcOnly,
  cooldownViewBefore,
  type IMajorCooldownInfo,
  isPassiveProcCast,
  lockCastsOf,
  unitCooldownEntry,
} from "./cooldowns";
import { parseRawTimestamp } from "./rawStreams";
import { fmtTime } from "./renderGrid";
import { roundEndMs } from "./roundEnd";

function spellEvent(row: ISpellEvent) {
  return {
    spellId: row.spellId,
    timestampMs: row.logLine.timestamp,
    lineIndex: row.logLine.lineIndex,
  };
}

export type CooldownPressEvidence = ReturnType<typeof spellEvent>;

function lastBefore(
  presses: readonly CooldownPressEvidence[],
  atMs: number,
): CooldownPressEvidence | undefined {
  const firstAtOrAfter = presses.findIndex((p) => p.timestampMs >= atMs);
  return firstAtOrAfter === -1 ? presses.at(-1) : presses[firstAtOrAfter - 1];
}
export type CooldownTimingGap = {
  beforeMs: number;
  resumedMs: number;
  rowsIn100Ms: number;
};
type ReadinessEvidence =
  | { state: "unknown"; reason: "no-verified-history" }
  | { state: "observed-press"; event: CooldownPressEvidence }
  | {
      state: "modeled";
      chargesInHand: number;
      lastPress: CooldownPressEvidence;
      replayedAdjustments: Array<{
        atSeconds: number;
        kind: "reset" | "charge-giveback" | "reduction";
        seconds?: number;
      }>;
    };

const BACK_SLACK_MS = 2_000;
const DISTINCT_PRESS_MS = 100;
const timingsByCombat = new WeakMap<
  AtomicArenaCombat,
  CooldownTimingGap | null
>();

function timingGap(combat: AtomicArenaCombat): CooldownTimingGap | null {
  const memo = timingsByCombat.get(combat);
  if (memo !== undefined) return memo;
  // A silent log followed by a dense upload can preserve row order but lose
  // reliable times. Only inspect the timing stream on a candidate conflict.
  let previousMs: number | undefined;
  let beforeMs: number | undefined;
  let resumedMs = 0;
  const recent: number[] = [];
  const push = (atMs: number): CooldownTimingGap | undefined => {
    if (atMs < combat.startTime || atMs > combat.endTime) return undefined;
    if (previousMs !== undefined && atMs - previousMs >= 10_000) {
      beforeMs = previousMs;
      resumedMs = atMs;
      recent.length = 0;
    }
    previousMs = atMs;
    if (beforeMs === undefined || atMs - resumedMs > 3_000) return undefined;
    // Roll the 100 ms window through the burst. Fixed buckets can split a
    // single upload at an arbitrary boundary and miss both halves.
    while (recent.length && atMs - recent[0] >= 100) recent.shift();
    recent.push(atMs);
    return recent.length >= 100
      ? { beforeMs, resumedMs, rowsIn100Ms: recent.length }
      : undefined;
  };
  let result: CooldownTimingGap | undefined;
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
  readonly presses: CooldownPressEvidence[];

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
  const rows = successfulCooldownPressRows(
    unit,
    combat.startTime,
    roundEndMs(combat),
  );
  return new CooldownLifecycle(entry, rows, combat.startTime).at(atMs);
}

export function successfulCooldownPressRows(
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
export function cooldownReturnWitness(
  combat: AtomicArenaCombat | undefined,
  unit: ICombatUnit | undefined,
  entry: IMajorCooldownInfo | undefined,
  rowSecond: number,
  printedEarliestSecond: number,
  fromPress = false,
):
  | {
      press: CooldownPressEvidence;
      nextPress: CooldownPressEvidence;
      timingGap: CooldownTimingGap | null;
    }
  | undefined {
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
      raw = successfulCooldownPressRows(
        unit,
        combat.startTime,
        roundEndMs(combat),
      );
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
  if (!next || next.timestampMs >= upperMs) return undefined;
  return { press: past.at(-1)!, nextPress: next, timingGap: timingGap(combat) };
}

export function earlierObservedCooldownPress(
  combat: AtomicArenaCombat | undefined,
  unit: ICombatUnit | undefined,
  entry: IMajorCooldownInfo | undefined,
  rowSecond: number,
  printedEarliestSecond: number,
  fromPress = false,
): number | undefined {
  if (!combat) return undefined;
  const evidence = cooldownReturnWitness(
    combat,
    unit,
    entry,
    rowSecond,
    printedEarliestSecond,
    fromPress,
  );
  if (
    !evidence ||
    evidence.timingGap ||
    (!combat.rawLines?.length &&
      (evidence.nextPress.lineIndex === undefined ||
        evidence.press.lineIndex === undefined))
  )
    return undefined;
  return (evidence.nextPress.timestampMs - combat.startTime) / 1000;
}

export function observedCooldownReturnText(atSeconds: number): string {
  return `return time unverified — next observed press ${fmtTime(atSeconds)}`;
}
