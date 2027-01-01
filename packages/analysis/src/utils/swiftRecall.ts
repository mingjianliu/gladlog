import {
  type AtomicArenaCombat,
  CombatUnitReaction,
  CombatUnitType,
  getUnitReaction,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import type { IEventTrigger } from "../data/talentScriptedCooldowns";

export const recallDebuffs = ["360806", "8122"];

// 12.1.7.71319 Swift Recall 445027 is scripted (dummy aura 4, effect
// 1141752: -5000 ms, PvP x1). Its text names the totems, not a class
// mask. The lockout 457676 and its siblings use duration 18 (20 s).
// Only the two control branches here. Neither a pulse nor a disappearing
// debuff proves Tremor or Poison Cleansing removed a harmful effect.
export const controls = new Map([
  ["192058", { aura: "118905", lifetime: 3000 }],
  ["51485", { aura: "64695", lifetime: 20000 }],
]);

/** First witnessed control per summon and victim. Even a restatement of
 * that GUID's aura proves a landing by then; never backdate the credit.
 * Require the SUMMON row itself: roster ownerId can be filled later. */
export function swiftRecallTriggers(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  id: string,
  holds: (talent: string) => boolean,
  end: number,
  slackMs: number,
): IEventTrigger[] {
  const rule = controls.get(id);
  if (!rule || !holds("445027")) return [];
  const team = unit.reaction;
  if (
    team !== CombatUnitReaction.Friendly &&
    team !== CombatUnitReaction.Hostile
  )
    return [];
  const presses = unit.spellCastEvents
    .filter(
      (e) =>
        e.spellId === id &&
        e.srcUnitId === unit.id &&
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        e.logLine.timestamp >= combat.startTime &&
        e.logLine.timestamp <= end,
    )
    .map((e) => e.logLine.timestamp)
    .sort((a, b) => a - b);
  if (!presses.length) return [];
  const opposite =
    team === CombatUnitReaction.Friendly
      ? CombatUnitReaction.Hostile
      : CombatUnitReaction.Friendly;
  const targets = Object.values(combat.units ?? {}).filter((u) =>
    u.type === CombatUnitType.Player
      ? u.reaction === opposite
      : u.type === CombatUnitType.Pet ||
        u.type === CombatUnitType.Guardian ||
        u.type === CombatUnitType.NPC,
  );
  // Earthgrab pulses. The first target may be rooted during the prior
  // cast's lockout, a second target after it expires. A restatement on
  // the first target cannot earn another chance.
  const first = new Map<string, { pressAtMs: number; atMs: number }>();
  for (const s of unit.actionOut ?? []) {
    if (
      s.spellId !== id ||
      s.srcUnitId !== unit.id ||
      s.logLine.event !== LogEvent.SPELL_SUMMON ||
      !s.destUnitId
    )
      continue;
    const pet = combat.units?.[s.destUnitId];
    if (!pet || pet.type === CombatUnitType.Player || pet.ownerId !== unit.id)
      continue;
    const born = s.logLine.timestamp;
    let index = presses.length - 1;
    while (index >= 0 && presses[index]! > born) index--;
    if (index < 0) continue;
    const press = presses[index]!;
    if (born - press > slackMs) continue;
    for (const target of targets)
      for (const a of target.auraEvents ?? []) {
        if (
          a.srcUnitId !== s.destUnitId ||
          a.destUnitId !== target.id ||
          a.spellId !== rule.aura ||
          a.auraType !== "DEBUFF" ||
          a.logLine.event !== LogEvent.SPELL_AURA_APPLIED
        )
          continue;
        // The talent says enemy, including companions. Check both sides
        // on the actual row; an owner inferred later is not team evidence.
        if (
          target.type !== CombatUnitType.Player &&
          (getUnitReaction(a.srcUnitFlags) !== team ||
            getUnitReaction(a.destUnitFlags) !== opposite)
        )
          continue;
        const ms = a.logLine.timestamp;
        if (
          ms >= born &&
          ms <= Math.min(end, born + rule.lifetime) &&
          ms < (presses[index + 1] ?? Infinity)
        ) {
          const key = s.destUnitId + "/" + target.id;
          if (ms < (first.get(key)?.atMs ?? Infinity))
            first.set(key, { pressAtMs: press, atMs: ms });
        }
      }
  }
  const rows: IEventTrigger[] = [];
  let next = -Infinity;
  const used = new Set<number>();
  for (const { pressAtMs, atMs } of [...first.values()].sort(
    (a, b) => a.atMs - b.atMs,
  )) {
    if (atMs < next || used.has(pressAtMs)) continue;
    used.add(pressAtMs);
    rows.push({ atMs, seconds: 5, pressAtMs });
    next = atMs + 20000;
  }
  return rows;
}

// Tremor has no attributable dispel in the witnessed rounds. An adjacent
// removal can also be natural expiration. Keep this out of the credit
// ledger. Report the candidate separately, never infer readiness.
export function tremorWindows(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  talented: boolean,
  end: number,
) {
  const windows = new Map<number, { at: number; lines: number[] }>();
  const team = unit.reaction;
  if (!talented || !combat.units || (team !== CombatUnitReaction.Friendly && team !== CombatUnitReaction.Hostile))
    return windows;
  const opposite = team === CombatUnitReaction.Friendly
    ? CombatUnitReaction.Hostile : CombatUnitReaction.Friendly;
  for (const s of unit.actionOut ?? []) {
    const { timestamp: born, lineIndex: line, event } = s.logLine;
    if (s.spellId !== "8143" || event !== LogEvent.SPELL_SUMMON ||
        s.srcUnitId !== unit.id || line == null || born < combat.startTime || born > end) continue;
    const pet = combat.units[s.destUnitId];
    if (!pet || pet.type === CombatUnitType.Player || pet.ownerId !== unit.id) continue;
    const press = unit.spellCastEvents.find((e) => e.spellId === "8143" &&
      e.srcUnitId === unit.id && e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      e.logLine.timestamp === born && e.logLine.lineIndex === line - 1);
    if (!press) continue;
    for (const ally of Object.values(combat.units)) {
      if (ally.type !== CombatUnitType.Player || ally.reaction !== team) continue;
      const removal = ally.auraEvents?.find((a) => a.logLine.lineIndex === line + 1 &&
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED && a.destUnitId === ally.id &&
        a.auraType === "DEBUFF" && recallDebuffs.includes(a.spellId));
      if (!removal || combat.units[removal.srcUnitId]?.reaction !== opposite) continue;
      const at = removal.logLine.timestamp;
      if (at < born || at > Math.min(end, born + 2)) continue;
      const prior = ally.auraEvents.filter((a) => a.spellId === removal.spellId &&
        a.srcUnitId === removal.srcUnitId && a.destUnitId === ally.id && a.auraType === "DEBUFF" &&
        a.logLine.lineIndex != null && a.logLine.lineIndex < line - 1)
        .sort((a,b) => b.logLine.lineIndex! - a.logLine.lineIndex!)[0]?.logLine;
      if (prior && prior.timestamp >= combat.startTime && prior.timestamp <= born &&
          (prior.event === LogEvent.SPELL_AURA_APPLIED || prior.event === LogEvent.SPELL_AURA_REFRESH))
        windows.set(born, { at, lines: [prior.lineIndex!, line - 1, line, line + 1] });
    }
  }
  return windows;
}
