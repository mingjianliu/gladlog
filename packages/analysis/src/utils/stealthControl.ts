/**
 * Controls that only come from stealth (user ruling 2026-10-26, fact5 retest
 * r2 94e93f63 1:06: a Feral's Rake was listed as a Full-DR stun "IN LoS"
 * while no Prowl, Shadowmeld or Incarnation was up or in hand).
 *
 * Evidence, three legs:
 *  - the tooltip (DB2 Spell 1822 Description, build 12.1.5.70391): "While
 *    stealthed, Rake will also stun the target for $163505d";
 *  - DB2: the stun is no effect of Rake's own (1822 carries a dummy effect,
 *    163505 is applied by script — the condition lives in the tooltip);
 *  - corpus (605 manifest, probes/rakeStealth.py): 441 of 460 Rake stuns
 *    landed with Prowl, Shadowmeld, Incarnation or Sudden Ambush up or removed
 *    by the press itself (≤ 300 ms before); the other 19 open a log
 *    mid-stealth (the round's first rows).
 *
 * A stealth-only control is usable at an instant when a stealth aura of the
 * unit is up then, or a means to stealth in combat is in hand: Incarnation:
 * Avatar of Ashamane (taken, by COMBATANT_INFO or a press this round) or
 * Shadowmeld (a press this round — a race is only ever established by what
 * it does) off its official cooldown.
 */
import type { ICombatUnit } from "@gladlog/parser-compat";
import { LogEvent } from "@gladlog/parser-compat";

import { effectiveCooldownSeconds } from "../data/spellEffectData";
import { playerTalentIdSets } from "./cooldowns";
import {
  holderFirstOwnActionAfterMs,
  stealthImmunityHitMs,
} from "./enemyDefensives";
import { pressReadiness, type Say, STANDING } from "./stackReadiness";

/** Rake's press and its stun aura. Registered in curatedIdRegistry. */
export const STEALTH_ONLY_CONTROL_IDS: ReadonlySet<string> = new Set([
  "1822", // Rake
  "163505", // Rake (stun)
]);

/** Auras under which a stealth-only control comes out: Prowl (both ids),
 * Shadowmeld, Incarnation: Avatar of Ashamane (both), Sudden Ambush's buff.
 * Registered in curatedIdRegistry. */
export const STEALTH_STATE_AURA_IDS: ReadonlySet<string> = new Set([
  "5215",
  "102547",
  "58984",
  "102543",
  "252071",
  "1244483",
]);

/** Controls that land only on a target out of combat: DB2 SpellMisc
 * Attributes_1 bit 0x100 (only peaceful targets; build 12.1.5.70783) — of
 * every control with a control aura (`spellMechanicsGenerated` ctrlAura)
 * only Sap carries it. Pipeline T305, user ruling 2026-11-27 (option 1,
 * 「首次交手起就算」): a unit is in combat from its first direct hostile
 * interaction with the other team (`firstHostileInteractionMs`) to the end
 * of the round. Registered in curatedIdRegistry. */
export const OUT_OF_COMBAT_ONLY_CONTROL_IDS: ReadonlySet<string> = new Set([
  "6770", // Sap
]);

/** When `unit` first hit, or was hit by, a unit of `otherSide` (a player or
 * its summon: damage rows, misses included — an absorbed or dodged hit is
 * still a blow). Its own casts and heals are not an interaction (user ruling
 * 2026-11-27, T305: "首次交手起就算"). Infinity when it never did. */
export function firstHostileInteractionMs(
  unit: ICombatUnit,
  otherSide: ReadonlySet<string>,
): number {
  let first = Infinity;
  const rows: ReadonlyArray<
    | ReadonlyArray<{
        timestamp: number;
        srcUnitId?: string;
        destUnitId?: string;
      }>
    | undefined
  > = [unit.damageOut, unit.damageIn, unit.missesOut, unit.missesIn];
  for (const list of rows)
    for (const r of list ?? []) {
      if (r.timestamp >= first) continue;
      const other = r.srcUnitId === unit.id ? r.destUnitId : r.srcUnitId;
      if (other && other !== unit.id && otherSide.has(other))
        first = r.timestamp;
    }
  return first;
}

const INCARNATION_ASHAMANE = "102543";
const SHADOWMELD = "58984";

/** Prowl and Shadowmeld break on the holder's first action — and the log
 * can lose their REMOVED (94e93f63: a 102547 Prowl applied at 13.6 s and
 * never removed): they hold until the holder's first own press or direct
 * hit after them (`holderFirstOwnActionAfterMs`, the unseen-save reading —
 * which lets a press Prowl allows pass, `STEALTH_KEPT_BY_ALLOWED_PRESS_IDS`).
 * A run the log never ends is also over at the first hit that makes a
 * stealthed unit a target again (`unseenEndBrokenByHit`; codex
 * 85-tk-F-T77-1 #2: with Tiger's Fury no longer an end, a Prowl with a lost
 * REMOVED, swung at two seconds later, read as up for the rest of the
 * round). A run whose REMOVED is logged keeps the log's end. */
export const BROKEN_BY_ACTION_IDS: ReadonlySet<string> = new Set([
  "5215",
  "102547",
  "58984",
]);

/** A row that ends a stealth run: its REMOVED, or either BROKEN form
 * (batch review 85-WSL-B293-2 #2: a Prowl BROKEN at 12 s with no later row
 * opened a second run from 12 s to the round's end; 1215 d550dd92 r1, a
 * Shadowmeld REMOVED then BROKEN_SPELL in one ms, opened a 131 ms one). */
function endsStealthRun(event: string): boolean {
  return (
    event === LogEvent.SPELL_AURA_REMOVED ||
    event === LogEvent.SPELL_AURA_BROKEN ||
    event === LogEvent.SPELL_AURA_BROKEN_SPELL
  );
}

function stealthAuraUpAt(
  unit: ICombatUnit,
  ms: number,
  units: readonly ICombatUnit[],
  ids: ReadonlySet<string> = STEALTH_STATE_AURA_IDS,
  minAgeMs = 0,
): string | undefined {
  return stealthRunUpAt(unit, ms, units, ids, minAgeMs)?.spellId;
}

function stealthRunUpAt(
  unit: ICombatUnit,
  ms: number,
  units: readonly ICombatUnit[],
  ids: ReadonlySet<string>,
  minAgeMs: number,
): { spellId: string; fromMs: number } | undefined {
  const open = new Map<string, number>();
  for (const a of unit.auraEvents ?? []) {
    if (a.logLine.timestamp > ms) break;
    if (!a.spellId || !ids.has(a.spellId)) continue;
    if (a.destUnitId !== unit.id) continue;
    if (endsStealthRun(a.logLine.event)) open.delete(a.spellId);
    else open.set(a.spellId, a.logLine.timestamp);
  }
  for (const [id, from] of open)
    if (ms - from < minAgeMs) continue;
    else if (
      !BROKEN_BY_ACTION_IDS.has(id) ||
      (holderFirstOwnActionAfterMs(unit, from, id, units) > ms &&
        !unseenEndBrokenByHit(unit, id, from, ms, units))
    )
      return { spellId: id, fromMs: from };
  return undefined;
}

/** A stealth run of `id` from `from` that the log never ends, with a hit on
 * the holder before `ms` that makes a stealthed unit a target again
 * (`stealthImmunityHitMs`, the user's 2026-11-07 ruling: a swing, or a spell
 * aimed at it, past the first second): broken by that hit. */
function unseenEndBrokenByHit(
  unit: ICombatUnit,
  id: string,
  from: number,
  ms: number,
  units: readonly ICombatUnit[],
): boolean {
  // this application's own end: the aura's next row after it, in log order,
  // is a REMOVED. A later run's is not it, even one applied and removed in
  // one millisecond (codex 85-tk-F-T77-1b #4, 1c #2).
  const next = (unit.auraEvents ?? []).find(
    (a) =>
      a.spellId === id &&
      a.destUnitId === unit.id &&
      a.logLine.timestamp > from &&
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        endsStealthRun(a.logLine.event)),
  );
  const ended = !!next && endsStealthRun(next.logLine.event);
  if (ended) return false;
  return stealthImmunityHitMs(unit, from, ms, units) !== undefined;
}

/** The spans `stealthedAt` reads `unit` stealthed in, half-open
 * `[fromMs, toMs)` in log ms — the same runs: each APPLIED / REFRESH / dose
 * row of a Prowl or Shadowmeld starts one (a later row of it restarts the
 * run, as the point reading keeps the latest), and it ends at its REMOVED,
 * the holder's first own action after its start
 * (`holderFirstOwnActionAfterMs`) or — the log never ending it — the first
 * hit that makes it a target again (`stealthImmunityHitMs`), whichever is
 * first; `Infinity` when nothing ends it. Pipeline T559 (GH #268 J1,
 * 30570a19 r3 1:02–1:04: Intimidation counted usable on a rogue in
 * Shadowmeld): the blockers a unit-targeted control's free seconds are read
 * against (`ccTargetBlockerIntervals`). A unit test holds it to
 * `stealthedAt` point by point. */
export function stealthRunIntervals(
  unit: ICombatUnit,
  units: Iterable<ICombatUnit> = [],
): Array<{ spellId: string; fromMs: number; toMs: number }> {
  const all = [...units];
  const rows = (unit.auraEvents ?? []).filter(
    (a) =>
      !!a.spellId &&
      BROKEN_BY_ACTION_IDS.has(a.spellId) &&
      a.destUnitId === unit.id,
  );
  const out: Array<{ spellId: string; fromMs: number; toMs: number }> = [];
  const close = (id: string, from: number, to: number) => {
    let end = Math.min(to, holderFirstOwnActionAfterMs(unit, from, id, all));
    // …and a run the log never ends, at the hit that finds it
    // (`unseenEndBrokenByHit`: this application's own next row)
    const next = rows.find(
      (a) =>
        a.spellId === id &&
        a.logLine.timestamp > from &&
        (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          endsStealthRun(a.logLine.event)),
    );
    if (!next || !endsStealthRun(next.logLine.event)) {
      // `stealthedAt` still reads the hit's own ms stealthed (codex
      // 85-tk-L11-T559-1 #5): the run ends just past it
      const hit = stealthImmunityHitMs(unit, from, end, all);
      if (hit !== undefined) end = Math.min(end, hit + 1);
    }
    if (end > from) out.push({ spellId: id, fromMs: from, toMs: end });
  };
  const open = new Map<string, number>();
  for (const a of rows) {
    const id = a.spellId!;
    const t = a.logLine.timestamp;
    const from = open.get(id);
    if (endsStealthRun(a.logLine.event)) {
      if (from !== undefined) close(id, from, t);
      open.delete(id);
      continue;
    }
    if (from !== undefined) close(id, from, t);
    open.set(id, t);
  }
  for (const [id, from] of open) close(id, from, Infinity);
  return out;
}

/** Is `unit` itself stealthed at `ms` — Prowl (both ids) or Shadowmeld up,
 * over by the holder's first own action (`BROKEN_BY_ACTION_IDS`, the reading
 * above). The buffs a stealth-only control also comes out under
 * (Incarnation, Sudden Ambush) hide nobody. Pipeline T305: a stealthed
 * healer is no target for the controls `[HEALER EXPOSURE]` lists. Returns
 * the stealth aura's id, undefined when not stealthed. */
export function stealthedAt(
  unit: ICombatUnit,
  ms: number,
  units: Iterable<ICombatUnit> = [],
  /** up at least this long by `ms` (a fresh hide is no shield yet) */
  minAgeMs = 0,
): string | undefined {
  return stealthedSinceAt(unit, ms, units, minAgeMs)?.spellId;
}

/** `stealthedAt` with the run's start. */
export function stealthedSinceAt(
  unit: ICombatUnit,
  ms: number,
  units: Iterable<ICombatUnit> = [],
  minAgeMs = 0,
): { spellId: string; fromMs: number } | undefined {
  return stealthRunUpAt(unit, ms, [...units], BROKEN_BY_ACTION_IDS, minAgeMs);
}

/** Auras that let their holder see stealthed and invisible units: Spectral
 * Sight (codex 85-tk-L3-T305-1g #1, 7710b7e8 r5: up 0:03.381, Imprison
 * landed on a Prowling druid 0:06.360). Registered in curatedIdRegistry. */
export const SEES_HIDDEN_AURA_IDS: ReadonlySet<string> = new Set([
  "188501", // Spectral Sight
]);

/** The spans `seesHiddenAt` reads true, half-open `[fromMs, toMs)` in log
 * ms (`Infinity` when never removed). */
export function seesHiddenIntervals(
  unit: ICombatUnit,
): Array<{ fromMs: number; toMs: number }> {
  const out: Array<{ fromMs: number; toMs: number }> = [];
  const open = new Map<string, number>();
  for (const a of unit.auraEvents ?? []) {
    if (!a.spellId || !SEES_HIDDEN_AURA_IDS.has(a.spellId)) continue;
    if (a.destUnitId !== unit.id) continue;
    const t = a.logLine.timestamp;
    if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      const from = open.get(a.spellId);
      if (from !== undefined && t > from) out.push({ fromMs: from, toMs: t });
      open.delete(a.spellId);
    } else if (
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      !open.has(a.spellId)
    )
      open.set(a.spellId, t);
  }
  for (const from of open.values()) out.push({ fromMs: from, toMs: Infinity });
  return out;
}

/** Is a `SEES_HIDDEN_AURA_IDS` aura of `unit`'s own up on it at `ms`? */
export function seesHiddenAt(unit: ICombatUnit, ms: number): boolean {
  const open = new Set<string>();
  for (const a of unit.auraEvents ?? []) {
    if (a.logLine.timestamp > ms) break;
    if (!a.spellId || !SEES_HIDDEN_AURA_IDS.has(a.spellId)) continue;
    if (a.destUnitId !== unit.id) continue;
    if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) open.delete(a.spellId);
    else if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED)
      open.add(a.spellId);
  }
  return open.size > 0;
}

function meansInHandAt(
  unit: ICombatUnit,
  spellId: string,
  ms: number,
  say: Say,
): boolean {
  // its presses: the cast rows, and its own aura going up — the log can lose
  // the cast row (codex 20-F18-09 #1, 94e93f63 r4: an Incarnation up 9.7–
  // 34.4 s with no cast, its next row at 114 s, read "in hand" at 49.7 s)
  const pressMs = [
    ...(unit.spellCastEvents ?? [])
      .filter(
        (c) =>
          c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          c.spellId === spellId,
      )
      .map((c) => c.logLine.timestamp),
    ...(unit.auraEvents ?? [])
      .filter(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          a.spellId === spellId &&
          a.srcUnitId === unit.id &&
          a.destUnitId === unit.id,
      )
      .map((a) => a.logLine.timestamp),
  ];
  const owned =
    pressMs.length > 0 ||
    (spellId === INCARNATION_ASHAMANE &&
      !!playerTalentIdSets(unit).talentedSpellIds?.has(spellId));
  if (!owned) return false;
  const last = pressMs.filter((t) => t <= ms).sort((a, b) => b - a)[0];
  const cd = effectiveCooldownSeconds(spellId) ?? 0;
  return say.ready(
    pressReadiness(
      last === undefined || last + cd * 1000 <= ms,
      unit,
      spellId,
      ms,
    ),
  );
}

/** Can `unit` put out `spellId` at `ms`, as far as stealth goes? Always true
 * for a control that does not need it. */
export function stealthControlUsableAt(
  unit: ICombatUnit,
  spellId: string,
  ms: number,
  /** the round's units: who aimed a spell at a stealthed unit whose REMOVED
   * the log lost (`unseenEndBrokenByHit`); without them only swings count */
  units: Iterable<ICombatUnit> = [],
  say: Say = STANDING,
): boolean {
  if (!STEALTH_ONLY_CONTROL_IDS.has(spellId)) return true;
  return (
    !!stealthAuraUpAt(unit, ms, [...units]) ||
    meansInHandAt(unit, INCARNATION_ASHAMANE, ms, say) ||
    meansInHandAt(unit, SHADOWMELD, ms, say)
  );
}
