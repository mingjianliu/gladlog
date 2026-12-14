import {
  parseResRow,
  splitResList,
} from "@gladlog/analysis/src/context/resRow";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  type CooldownPressEvidence,
  cooldownReturnWitness,
  type CooldownTimingGap,
  observedCooldownReturnText,
  successfulCooldownPressRows,
} from "@gladlog/analysis/src/utils/cooldownLifecycle";
import {
  cdIsProcOnly,
  type IMajorCooldownInfo,
  kitSpellNameOf,
  unitCooldownEntry,
  unitCooldownLedger,
} from "@gladlog/analysis/src/utils/cooldowns";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import type {
  AtomicArenaCombat,
  ICombatUnit,
  ISpellEvent,
} from "@gladlog/parser-compat";

type ReviewInput = {
  combat: AtomicArenaCombat;
  friends: ICombatUnit[];
  enemies: ICombatUnit[];
  owner: ICombatUnit;
  text: string;
};

type CooldownEvidence = {
  surface: "press" | "res";
  action: "rewritten" | "uncertain";
  reason: "witnessed-early-recast" | "log-gap-followed-by-batch";
  unitId: string;
  spellName: string;
  rowSecond: number;
  printedEarliestSecond: number;
  press?: CooldownPressEvidence;
  nextPress: CooldownPressEvidence;
  timingGap?: CooldownTimingGap;
  before: string;
  after?: string;
};

const TIMED = /^\s*(\d+):(\d\d)\s+/;
const PRESS =
  /^\s*\d+:\d\d\s+(\[YOU\] )?\[PRESS\]\s+(?:(\d+)\([^)]*\) \([^)]*\): )?(.+?) \(/;
const BACK = /\bback (\d+):(\d\d)(?=[,)])/;
const REMAINING = /^(?:(\d+):)?(.+?)\((\d+)(?:–\d+)?s\)(?:\[[\d–-]+\/\d+\])?$/;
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
  const states = new Map<string, IMajorCooldownInfo | null>();
  function lifecycle(unit: ICombatUnit, name: string) {
    const key = `${unit.id}|${name}`;
    const memo = states.get(key);
    if (memo !== undefined) return memo;
    let rows = raw.get(unit.id);
    if (!rows) {
      rows = successfulCooldownPressRows(unit, combat.startTime, endMs);
      raw.set(unit.id, rows);
    }
    const named = rows.filter(
      (r) => getEnglishSpellName(r.spellId, r.spellName) === name,
    );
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
    const state = entry ?? null;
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
    const entry = lifecycle(unit, spellName);
    const witnessed = cooldownReturnWitness(
      combat,
      unit,
      entry ?? undefined,
      rowSecond,
      printedEarliestSecond,
      surface === "press",
    );
    if (!witnessed) return;
    const { press, nextPress, timingGap: gap } = witnessed;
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
