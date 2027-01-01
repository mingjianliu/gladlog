import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { ABILITY_EFFECTS_GENERATED } from "../data/abilityEffectsGenerated";
import { MANA_COST_SOURCES } from "../data/manaCostSources";
import { manaCostRowFor } from "../data/spellManaCost";
import generated from "../data/spellManaCostGenerated.json";
import { spellSchoolMask } from "../data/spellSchools";
import { buildAuraIntervals } from "./auraIntervals";
import { buffFullDurationForCaster } from "./buffDuration";
import { dispelTypesRemovedBy } from "./dispelAnalysis";
import { isResyncBatchAt } from "./resyncBatch";
import { recordedPassiveRank, talentOwnershipFromTables } from "./talentOwnership";

type Round = { startTime: number; endTime: number };
type Discount = { from: number; to: number; pct: number };
const { modifiers } = generated;
const consumes = new Map<string, Set<string>>();
for (const m of modifiers) {
  const ids = consumes.get(m.source) ?? new Set<string>();
  for (const id of m.targets) ids.add(id);
  consumes.set(m.source, ids);
}

// School-based form pricing is independent of permission to cast. A hostile
// button is not a healing option just because it belongs to the Holy school.
function matchesSchool(id: string, mask: number, spec: ICombatUnit["spec"]) {
  const effects = ABILITY_EFFECTS_GENERATED[id];
  return (
    ((spellSchoolMask(id) ?? 0) & mask) !== 0 &&
    (effects?.healsSelf ||
      effects?.healsOthers ||
      effects?.absorbs ||
      dispelTypesRemovedBy(id, spec).size > 0)
  );
}

export type ManaDebit = { ms: number; lineIndex?: number; uncertain: boolean };

// Reconstruct a historical spend immediately before its SUCCESS, not at
// the end of the millisecond. DOSE amounts are remaining totals. A refresh
// after a decrement extends duration but does not create another layer.
function grantAtSpend(
  unit: ICombatUnit, source: string, from: number, to: number,
  debit: ManaDebit, consumesLayer: boolean,
): boolean | undefined {
  type Change = { ms: number; line?: number; layers?: number; spend?: boolean };
  const changes: Change[] = [];
  let removedAfter = false;
  for (const a of unit.auraEvents) {
    const { timestamp: ms, event, lineIndex: line } = a.logLine;
    if (ms < from || ms > debit.ms || a.spellId !== source ||
        a.srcUnitId !== unit.id || a.destUnitId !== unit.id) continue;
    if (ms === debit.ms) {
      if (line == null || debit.lineIndex == null || line === debit.lineIndex) return;
      // A consumable can report its own loss before SUCCESS. In 23/4
      // Flash Heal paid about half despite the loss three rows earlier.
      // An expiry cannot be distinguished from this spend by time alone.
      if (consumesLayer && line < debit.lineIndex &&
          (event === LogEvent.SPELL_AURA_REMOVED ||
           event === LogEvent.SPELL_AURA_REMOVED_DOSE)) return;
      if (line > debit.lineIndex) {
        if (event === LogEvent.SPELL_AURA_REMOVED) removedAfter = true;
        continue;
      }
    }
    if (event === LogEvent.SPELL_AURA_APPLIED)
      changes.push({ ms, line, layers: 1 });
    else if (event === LogEvent.SPELL_AURA_REMOVED)
      changes.push({ ms, line, layers: 0 });
    else if (event === LogEvent.SPELL_AURA_APPLIED_DOSE ||
             event === LogEvent.SPELL_AURA_REMOVED_DOSE) {
      if (!Number.isSafeInteger(a.amount) || !(Number(a.amount) > 0)) return;
      changes.push({ ms, line, layers: a.amount });
    }
  }
  if (to === debit.ms && !removedAfter) return false;
  if (consumesLayer) {
    for (const c of unit.spellCastEvents ?? []) {
      const { timestamp: ms, event, lineIndex: line } = c.logLine;
      if (ms < from || ms > debit.ms || event !== LogEvent.SPELL_CAST_SUCCESS ||
          c.srcUnitId !== unit.id || !c.spellId || !consumes.get(source)?.has(c.spellId)) continue;
      if (ms === debit.ms) {
        if (line == null || debit.lineIndex == null) return;
        if (line >= debit.lineIndex) continue;
      }
      changes.push({ ms, line, spend: true });
    }
  }
  changes.sort((a, b) => a.ms - b.ms || (a.line ?? 0) - (b.line ?? 0));
  let layers = 0;
  for (const [i, c] of changes.entries()) {
    const prev = changes[i - 1];
    if (prev?.ms === c.ms && (prev.line == null || c.line == null || prev.line === c.line)) return;
    if (c.spend) layers--;
    else layers = c.layers!;
    if (layers < 0) return;
  }
  return layers > 0;
}

export function manaDiscounts(
  unit: ICombatUnit,
  id: string,
  round?: Round,
  provenAura?: string,
  debit?: ManaDebit,
): Discount[] {
  const slot = manaCostRowFor(id, String(unit.spec))?.slot ?? 0;
  const result: Discount[] = [];
  for (const m of modifiers) {
    const rule = MANA_COST_SOURCES[m.source];
    if (!rule?.specs.includes(Number(unit.spec))) continue;
    if (
      m.school
        ? !matchesSchool(id, m.school, unit.spec)
        : m.slot !== slot || !m.targets.includes(id)
    )
      continue;
    if (rule.activation === "receipt" && !debit) {
      if (m.source === provenAura)
        result.push({ from: -Infinity, to: Infinity, pct: m.pct });
      continue;
    }
    if (rule.activation === "talent" || rule.activation === "pvp") {
      const rank =
        rule.activation === "talent"
          ? recordedPassiveRank(unit, m.source)?.count
          : Number(unit.info?.pvpTalents?.includes(m.source));
      if (debit && !rank && (rule.activation === "talent"
        ? talentOwnershipFromTables(unit, m.source) !== "no"
        : !unit.info?.pvpTalents)) debit.uncertain = true;
      if (rank)
        result.push({ from: -Infinity, to: Infinity, pct: rank * m.pct });
      continue;
    }
    if (!round) {
      if (debit && unit.auraEvents?.some(a => a.spellId === m.source)) debit.uncertain = true;
      continue;
    }
    const starts = result.length;
    if (rule.activation === "summon") {
      const seconds = buffFullDurationForCaster(m.source, unit);
      if (seconds !== undefined) {
        for (const c of unit.spellCastEvents ?? []) {
          const from = c.logLine.timestamp;
          if (c.spellId !== m.source || c.srcUnitId !== unit.id ||
            c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
            from < round.startTime || from >= round.endTime) continue;
          result.push({ from, to: Math.min(round.endTime, from + seconds * 1000), pct: m.pct });
        }
      }
      // Don't count the same summon again if a self aura is also present.
      if (result.length > starts) continue;
    }
    if (!unit.auraEvents?.length) continue;
    for (const iv of buildAuraIntervals(unit, round)) {
      if (
        iv.spellId !== m.source ||
        iv.srcUnitId !== unit.id
      )
        continue;
      const from = round.startTime + Math.round(iv.fromS * 1000);
      let to = round.startTime + Math.round(iv.toS * 1000);
      if (iv.inferredStart || isResyncBatchAt(unit, from)) {
        if (debit && from <= debit.ms && debit.ms <= to) debit.uncertain = true;
        continue;
      }
      if (debit) {
        if (from > debit.ms || to < debit.ms) continue;
        const active = grantAtSpend(unit, m.source, from, to, debit,
          rule.activation === "next" || rule.activation === "receipt");
        if (active === undefined) debit.uncertain = true;
        if (!active) continue;
        // Preserve an observed removal later in the same millisecond.
        if (to === debit.ms) to++;
        result.push({ from, to, pct: m.pct });
        break;
      }
      if (rule.activation === "next") {
        for (const cast of unit.spellCastEvents ?? []) {
          const ms = cast.logLine.timestamp;
          if (
            ms > from &&
            ms < to &&
            cast.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            cast.spellId &&
            consumes.get(m.source)?.has(cast.spellId)
          )
            to = ms;
        }
      }
      result.push({ from, to, pct: m.pct });
    }
  }
  return result;
}
