import type { parseLine } from "@gladlog/parser";
import { CombatUnitSpec as Spec, type ICombatUnit } from "@gladlog/parser-compat";

import { reviewedBuild } from "../data/mechanismBuilds";
import { CAST_QUEUE_TOLERANCE_MS } from "../utils/castBarOutcomes";
import { rowIsPressEndingCast } from "../utils/castCommitSpans";
import { stasisReplayWindows } from "../utils/combatStates";
import {
  buffProofBroken, isResyncBatchAt, lowerBound, RESYNC_BATCH_MIN_APPLIED, RESYNC_BATCH_SPAN_MS,
  resyncBatchWitnessAt, upperBound,
} from "../utils/resyncBatch";
import { recordedPassiveRank } from "../utils/talentOwnership";
import { naturesSwiftness, regrowthConsumers, rootsConsumers } from "./actionNextUse";
import shapes from "./actionPower.json";
import { observationMs, validPool } from "./paymentReadings";
import generated from "./stepCosts.json";
import { essenceRecovery } from "./stepRecovery";

type Charge = { row: number; type: number; units: number; rate: boolean };
type Grant = { aura: string; ms: number; manaEffect?: number; effect: number };
type Price = { costs: Charge[]; grants?: Grant[]; period?: number; span?: number };
const entries: Record<string, Price> = generated.entries;
export function stepCost(id: string, spec: string, build: string) {
  return generated.build === build ? entries[id + "/" + spec] : undefined;
}

type Raw = NonNullable<ReturnType<typeof parseLine>>;
type Activity = { at: number; line: number; raw: Raw };
const manaOnly = new Set(shapes.manaOnly);
export const eruptionDiscountAuras = [392268, 417402, 459574];

const imminentDestruction = "411055";
// Regrowth's only active cost in each of these specs is Mana. SpellMod
// 14 selects original DB2 OrderIndex 0, while 39 selects OrderIndex 2.
// Keep the full class-mask families as possible consumers, including
// alternate IDs that are never themselves priced as this button.
export const regrowthManaRules = [
  { spec: "105", aura: naturesSwiftness.aura, effect: 170814, powerRow: 367, price: 6300, ms: Infinity,
    talent: [naturesSwiftness.nextUse.node, naturesSwiftness.nextUse.entry], activation: true,
    consumers: naturesSwiftness.consumers },
  { spec: "105", aura: "16870", effect: 8561, powerRow: 367, price: 6300, ms: 15000,
    talent: [104125, 128707], activation: false, consumers: regrowthConsumers },
  { spec: "103", aura: "69369", effect: 100285, powerRow: 305252, price: 25000, ms: 12000,
    activation: false, consumers: [...regrowthConsumers, ...rootsConsumers] },
];
const grantIds = new Set([
  ...Object.values(entries).flatMap(e => e.grants?.map(g => g.aura) ?? []),
  ...regrowthManaRules.map(rule => rule.aura),
]);
export function indexPower(byActor: Map<string, Activity[]>, raw: Raw, line: number, barrier?: string) {
  const add = (id: string) => {
    const list = byActor.get(id) ?? [];
    list.push({ at: raw.timestamp, line, raw });
    byActor.set(id, list);
  };
  if (barrier) add(barrier);
  const a = raw.advanced;
  if (a && a.actorGuid !== barrier && a.powers.some(p => p.powerType !== 0)) add(a.actorGuid);
  if (raw.params[4] !== barrier && (raw.eventName === "UNIT_DIED" || raw.eventName === "SPELL_RESURRECT" ||
      ((raw.eventName === "SPELL_DISPEL" || raw.eventName === "SPELL_STOLEN") &&
       grantIds.has(String(raw.extraSpell?.extraSpellId))))) add(raw.params[4]);
  // An unrelated application can complete a re-entry batch on this target.
  if (raw.eventName === "SPELL_AURA_APPLIED" || (raw.eventName.startsWith("SPELL_AURA_") &&
      (grantIds.has(String(raw.spell?.spellId)) || String(raw.spell?.spellId) === imminentDestruction ||
       raw.spell?.spellId === 459574 || raw.spell?.spellId === 417402)))
    add(raw.params[4]);
}

export type TokenBudget = {
  type: number;
  required: number;
  state: "granted" | "covered" | "short" | "missing" | "stale" | "intervening";
  recovery?: ReturnType<typeof essenceRecovery>;
  sample?: { line: number; ageMs: number; current: number; debit: number };
  waiver?: { aura: string; manaEffect?: number; effect: number; line: number; ageMs: number; remaining: number };
};

function grantProofBroken(unit: ICombatUnit, events: Activity[], aura: string, gained: number, ms: number) {
  // The sixth application may arrive after the center of a resync batch.
  const restated = (from: number, to: number) => {
    if (unit.auraEvents.some(a =>
      a.destUnitId === unit.id && a.logLine.event === "SPELL_AURA_APPLIED" &&
      a.timestamp >= from && a.timestamp <= to && (resyncBatchWitnessAt(unit, a.timestamp) ?? Infinity) <= to)) return true;
    // Converted streams can omit rows. Count the raw prefix separately,
    // never adding the same application twice across representations.
    const span = RESYNC_BATCH_SPAN_MS;
    const applied = events.filter(e => e.at >= from - span && e.raw.eventName === "SPELL_AURA_APPLIED" &&
      e.raw.params[4] === unit.id).map(e => e.at).sort((a, b) => a - b);
    return applied.length >= RESYNC_BATCH_MIN_APPLIED && applied.some(t => t >= from &&
      upperBound(applied, t + span) - lowerBound(applied, t - span) >= RESYNC_BATCH_MIN_APPLIED);
  };
  return buffProofBroken(unit, aura, gained, ms, restated) ||
      events.some(({ at, raw }) => at >= gained && raw.params[4] === unit.id &&
        (raw.eventName === "UNIT_DIED" || raw.eventName === "SPELL_RESURRECT" ||
          ((raw.eventName === "SPELL_DISPEL" || raw.eventName === "SPELL_STOLEN") &&
            String(raw.extraSpell?.extraSpellId) === aura)));
}

export type ManaWaiver = {
  aura: string;
  effect: number;
  powerRow: number;
  line: number;
  activationLine?: number;
  rosterLine: number;
};

export function regrowthManaWaiver(
  unit: ICombatUnit, activity: Activity[], since: number, ms: number, breakId: string, price: number,
  roster: { row: number; info: { talents: number[][] } },
): ManaWaiver | undefined {
  if (!reviewedBuild("regrowthManaWaiver", shapes.build)) return;
  const events = activity.filter(event => event.at >= since && event.at <= ms);
  const eligible = regrowthManaRules.filter(rule => rule.spec === String(unit.spec) && rule.price === price &&
    !rule.consumers.includes(Number(breakId)));
  const proofs = eligible.flatMap(rule => {
    if (rule.talent) {
      const [node, entry] = rule.talent;
      const owned = roster.info.talents.filter(([id]) => id === node);
      if (owned.length !== 1 || owned[0][1] !== entry || owned[0][2] !== 1) return [];
    }
    const changes = events.filter(({ raw }) => raw.eventName.startsWith("SPELL_AURA_") &&
      String(raw.spell?.spellId) === rule.aura && raw.params[4] === unit.id);
    const gain = changes.at(-1);
    if (!gain || gain.raw.eventName !== "SPELL_AURA_APPLIED" || gain.raw.params[0] !== unit.id ||
        gain.raw.params[11]?.trim() !== "BUFF" || ms <= gain.at + RESYNC_BATCH_SPAN_MS ||
        ms >= gain.at + rule.ms || isResyncBatchAt(unit, gain.at)) return [];
    // Nature's Swiftness needs its own activation in the closed batch.
    // The activation can precede the aura, so both observations bound the
    // possible start of consumption or loss.
    const activations = rule.activation ? events.filter(({ at, raw }) =>
      Math.abs(at - gain.at) <= RESYNC_BATCH_SPAN_MS && raw.eventName === "SPELL_CAST_SUCCESS" &&
      raw.params[0] === unit.id && String(raw.spell?.spellId) === rule.aura) : [];
    if (rule.activation && activations.length !== 1) return [];
    const activation = activations[0];
    const opened = Math.min(gain.at, activation?.at ?? gain.at);
    const openingLine = Math.min(gain.line, activation?.line ?? gain.line);
    const prior = changes.at(-2);
    if (prior && (prior.raw.eventName !== "SPELL_AURA_REMOVED" || prior.raw.params[0] !== unit.id ||
        prior.raw.params[11]?.trim() !== "BUFF" || prior.at >= opened || prior.line >= openingLine)) return [];
    if (grantProofBroken(unit, events, rule.aura, opened, ms)) return [];

    const casts = events.filter(({ raw }) => raw.params[0] === unit.id &&
      (!raw.spell || rule.consumers.includes(raw.spell.spellId)) && /^SPELL_(CAST_(START|SUCCESS)|EMPOWER_)/.test(raw.eventName));
    // An already queued consumer can spend the charge once it finishes.
    // Use the raw order and reject both endpoints of the queried interval.
    if (casts.some(({ at, line }) => at >= opened || line >= openingLine)) return [];
    const start = casts.filter(({ raw }) => raw.eventName === "SPELL_CAST_START").at(-1);
    if (start && (!start.raw.spell || !casts.some(({ at, line, raw }) => line > start.line && at >= start.at &&
        raw.eventName === "SPELL_CAST_SUCCESS" && raw.spell?.spellId === start.raw.spell?.spellId &&
        (start.raw.params[4] === "0000000000000000" || start.raw.params[4] === raw.params[4])))) return [];

    return [{ aura: rule.aura, effect: rule.effect, powerRow: rule.powerRow, line: gain.line,
      rosterLine: roster.row, ...(activation && { activationLine: activation.line }) }];
  });
  return proofs.length === 1 ? proofs[0] : undefined;
}

// Each component needs a separate DB2 mask. Re-statements, ambiguous
// sources, endpoint changes and a later possible consumer invalidate it.
function waiver(unit: ICombatUnit, events: Activity[], g: Grant, ms: number): TokenBudget["waiver"] {
  const rows = events.filter(e => e.raw.eventName.startsWith("SPELL_AURA_") &&
    String(e.raw.spell?.spellId) === g.aura && e.raw.params[4] === unit.id);
  const application = rows.map(e => e.raw.eventName).lastIndexOf("SPELL_AURA_APPLIED");
  if (application < 0) return;
  const last = rows[rows.length - 1];
  if (application > 0) {
    const close = rows[application - 1];
    if (close.raw.eventName !== "SPELL_AURA_REMOVED" || close.raw.params[0] !== unit.id ||
        close.raw.params[11]?.trim() !== "BUFF" || close.line >= rows[application].line ||
        rows[application].at <= close.at + (g.manaEffect ? RESYNC_BATCH_SPAN_MS : 0)) return;
  }
  const gain = rows[application];
  // A refresh or dose can update a balance, never repair a broken chain.
  if (grantProofBroken(unit, events, g.aura, gain.at, ms)) return;
  let balance = gain;
  let remaining = 0;
  let renewed = -Infinity;
  let previous = -Infinity;
  for (const { at, raw, line } of rows.slice(application)) {
    if (raw.params[0] !== unit.id || raw.params[11]?.trim() !== "BUFF" ||
        at < previous || ms <= at + RESYNC_BATCH_SPAN_MS || isResyncBatchAt(unit, at)) return;
    const event = raw.eventName;
    if (event === "SPELL_AURA_APPLIED") {
      remaining = 1;
      renewed = at;
    } else {
      if (at >= renewed + g.ms) return;
      if (event === "SPELL_AURA_REFRESH") {
        renewed = at;
      } else if (event === "SPELL_AURA_APPLIED_DOSE" || event === "SPELL_AURA_REMOVED_DOSE") {
        const n = Number(raw.params[12]);
        if (!Number.isSafeInteger(n) || n < 1 ||
            n !== remaining + (event === "SPELL_AURA_APPLIED_DOSE" ? 1 : -1)) return;
        // Essence Attunement (375722) permits two. A refresh alone
        // cannot establish a new balance after an unseen consumption.
        if (g.manaEffect && (g.aura !== "369299" || n > 2)) return;
        balance = { at, raw, line };
        remaining = n;
      } else return;
    }
    previous = at;
  }
  if (!remaining || ms >= renewed + g.ms || events.some(({ at, line, raw }) =>
    (line > balance.line || at > balance.at) &&
    raw.params[0] === unit.id && (/^SPELL_(CAST_SUCCESS|EMPOWER_)/.test(raw.eventName) ||
       (raw.eventName === "SPELL_CAST_START" && !manaOnly.has(String(raw.spell?.spellId)))))) return;
  return { aura: g.aura, effect: g.effect, ...(g.manaEffect && { manaEffect: g.manaEffect }), line: last.line, ageMs: ms - last.at, remaining };
}

// Reuse the replay clock's press predicate. Earlier successes can be
// queued completions, and Stasis copies never prove a new button press.
function castEnded(unit: ICombatUnit, events: Activity[], start: Activity, ms: number) {
  const copies = stasisReplayWindows(unit);
  const rows = events.filter(e => e.raw.params[0] === unit.id && e.raw.eventName === "SPELL_CAST_SUCCESS" &&
    !copies.some(w => w.from <= e.at && e.at <= w.to)).map(e => ({
    spellId: String(e.raw.spell?.spellId), destUnitId: e.raw.params[4], line: e.line,
    logLine: { event: e.raw.eventName, timestamp: e.at },
  }));
  // Even a same-id receipt inside the queue overlap cannot settle
  // a payment unambiguously. This is stricter than bar attribution.
  return rows.some(e => e.line > start.line && e.logLine.timestamp > start.at + CAST_QUEUE_TOLERANCE_MS &&
    e.logLine.timestamp < ms && (e.spellId === String(start.raw.spell?.spellId) || rowIsPressEndingCast(e, rows)));
}

// In 71319, a Disintegrate success can still display the nominal three
// while Imminent Destruction consumes one dose. SimC gives Essence Burst
// priority. Keep the two paths exclusive and the raw sample unchanged.
function recoveryDiscount(unit: ICombatUnit, events: Activity[], last: Activity, debit: number) {
  const spell = last.raw.spell?.spellId;
  if (debit !== 3 || (spell !== 356995 && spell !== 395160)) return;
  const rows = events.filter(e => e.raw.params[4] === unit.id && e.raw.eventName.startsWith("SPELL_AURA_"));
  // Eruption can log the pre-talent cost. Volcanism is a permanent
  // one-point reduction. Do not infer an extra reduction or free cast.
  if (spell === 395160) {
    if (unit.spec !== Spec.Evoker_Augmentation || recordedPassiveRank(unit, "406904")?.count !== 1) return null;
    for (const id of eruptionDiscountAuras) {
      const seen = rows.filter(e => e.raw.spell?.spellId === id).at(-1);
      if (seen && (seen.raw.eventName !== "SPELL_AURA_REMOVED" || seen.at >= last.at - RESYNC_BATCH_SPAN_MS ||
          seen.line >= last.line || seen.raw.params[0] !== unit.id)) return null;
    }
    return { talent: "406904", effect: 1070005, units: 1 };
  }
  if (unit.spec !== Spec.Evoker_Devastation) return;
  const free = rows.filter(e => e.raw.spell?.spellId === 359618).at(-1);
  if (free && (free.raw.eventName !== "SPELL_AURA_REMOVED" || free.at >= last.at - RESYNC_BATCH_SPAN_MS ||
      free.line >= last.line || free.raw.params[0] !== unit.id)) return null;
  const receipts = rows.filter(e => String(e.raw.spell?.spellId) === imminentDestruction &&
    Math.abs(e.at - last.at) <= RESYNC_BATCH_SPAN_MS);
  if (!receipts.length) return;
  const [receipt] = receipts;
  const raw = receipt.raw;
  if (receipts.length !== 1 || receipt.line !== last.line + 1 || receipt.at !== last.at ||
      raw.params[0] !== unit.id || raw.eventName !== "SPELL_AURA_REMOVED_DOSE" ||
      raw.params[11]?.trim() !== "BUFF" || !/^[1-7]$/.test(raw.params[12]?.trim() ?? "")) return null;
  return { aura: imminentDestruction, effect: 1077334, units: 1, line: receipt.line };
}

export function tokenBudget(unit: ICombatUnit, activity: Activity[], since: number, ms: number,
  cost: Charge, noBaseDebit: (id: string, spec: string) => boolean, grants: Grant[] = []): TokenBudget {
  const events = activity.filter(e => e.at >= since && e.at <= ms);
  const type = cost.type;
  const required = cost.units;
  const base = { type, required };
  // A cast may already be in flight when the grant appears. A later
  // start supersedes the old cast, but an unrelated success (proc) does not.
  const start = events.filter(e => e.raw.params[0] === unit.id && e.raw.eventName === "SPELL_CAST_START").at(-1);
  if (start && !manaOnly.has(String(start.raw.spell?.spellId)) &&
      !noBaseDebit(String(start.raw.spell?.spellId), String(unit.spec)) && !castEnded(unit, events, start, ms))
    return { ...base, state: "intervening" };
  const active = grants.map(g => waiver(unit, events, g, ms)).filter(Boolean);
  if (active.length === 1) return { ...base, state: "granted", waiver: active[0] };
  const pools = (r: Raw) => r.advanced?.actorGuid === unit.id
    ? r.advanced.powers.filter(p => p.powerType === type) : [];
  const last = events.filter(e => e.at < ms && pools(e.raw).length > 0).at(-1);
  if (!last) return { ...base, state: "missing" };
  const [p, duplicate] = pools(last.raw);
  if (duplicate || !validPool(p)) return { ...base, state: "missing" };
  const ageMs = ms - last.at;
  const stale = ageMs > observationMs;
  const unavailable: TokenBudget = { ...base, state: stale ? "stale" : "intervening" };
  if (stale && type !== 19) return unavailable;
  // A success sample reports the pre-spend pool. Subtract its own
  // explicit debit exactly once. Never credit inferred regeneration.
  let debit = 0;
  if (last.raw.eventName === "SPELL_CAST_SUCCESS") {
    const costs = last.raw.castCosts?.filter(c => c.powerType === type);
    if (last.raw.params[0] !== unit.id || costs?.length !== 1 ||
        !Number.isSafeInteger(costs[0].cost) || costs[0].cost <= 0)
      return unavailable;
    debit = costs[0].cost;
  } else if (/CAST_|EMPOWER_|DRAIN|LEECH|ENERGIZE|DIED|RESURRECT/.test(last.raw.eventName)) {
    return unavailable;
  }
  if (events.some(e => e !== last && (e.line > last.line || e.at >= last.at) &&
      (pools(e.raw).length || /CAST_|EMPOWER_|DRAIN|LEECH|ENERGIZE|DIED|RESURRECT/.test(e.raw.eventName))))
    return unavailable;
  const discount = type === 19 ? recoveryDiscount(unit, events, last, debit) : undefined;
  // The success row can quote three Essence even with just two in the
  // pool. Only an independently witnessed reduction may reconcile that
  // difference, and only for the projection. Keep the original verdict.
  const overdrawn = debit > p.current;
  if (overdrawn && (!discount || p.current !== debit - discount.units ||
      (p.max !== 5 && p.max !== 6))) return unavailable;
  const recovery = type === 19 && debit > 0 && discount !== null
    ? essenceRecovery(unit, since, last.at, ms, last.line, p.current - debit, p.max, discount) : undefined;
  if (overdrawn) return recovery ? { ...unavailable, recovery } : unavailable;
  const evidence = recovery ? { ...base, recovery } : base;
  if (stale) return { ...evidence, state: "stale" };
  return { ...evidence, state: p.current - debit >= required ? "covered" : "short",
    sample: { line: last.line, ageMs, current: p.current, debit } };
}

// Price a fresh channel from zero on every query. These are nominal
// funding horizons, never predictions that a tick or a heal will land.
export function channelCost(cost: Charge, price: Price) {
  if (!cost.rate || !price.period || !price.span) return;
  return { type: cost.type, perSecond: cost.units, firstMs: price.period, durationMs: price.span,
    firstUnits: Math.ceil(cost.units * price.period / 1000),
    fullUnits: Math.ceil(cost.units * price.span / 1000) };
}
