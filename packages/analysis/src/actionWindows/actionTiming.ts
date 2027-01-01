import {
  type AtomicArenaCombat,
  CombatUnitPowerType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { CAST_PARAM_DURATIONS } from "../data/castParamDurations";
import { CURATED_ABILITY_FACTS } from "../data/curatedAbilityFacts";
import { PASSIVE_HASTE_TALENTS, ratingHasteFactorOf } from "../data/hasteRating";
import { reviewedBuild } from "../data/mechanismBuilds";
import { spellSchoolMask } from "../data/spellSchools";
import inventory from "../data/talentEffectInventoryGenerated.json";
import { buffFullDurationForCaster } from "../utils/buffDuration";
import {
  castCompletionTimes,
  COMPLETED_BAR_MIN_S,
  JUKE_LOOKBACK_MS,
} from "../utils/castBarOutcomes";
import { COMPANION_CAST_ROWS } from "../utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "../utils/castRowLag";
import { unitHoldsScriptedTalent } from "../utils/cooldowns";
import { logInstantOf } from "../utils/logEra";
import { isNoPlayerPressRow } from "../utils/pressRow";
import { stasisCastKind } from "../utils/rescueState";
import {
  buffProofBroken,
  isResyncBatchAt,
  RESYNC_BATCH_SPAN_MS,
  resyncBatchWitnessAt,
} from "../utils/resyncBatch";
import { healthSample, ownSamples } from "../utils/roundSamples";
import {
  baseCastSeconds,
  interruptibleCastOf,
} from "../utils/spellMechanics";
import { recordedPassiveRank, talentModifierOwnershipOf } from "../utils/talentOwnership";
import {
  choiceSelectionResolved,
  getPlayerTalentRanks,
  isLoadoutFullyResolved,
  talentsOf,
} from "../utils/talents";
import effects from "./actionEffects.json";
import { evangelismInstant, RADIANCE } from "./actionEvangelism";
import { buildNextUseProof, naturesSwiftness } from "./actionNextUse";
import { uniqueOpeningRoster, verifiedOpeningTalents } from "./actionOpening";
import { openingPassiveHaste, priestHasteRanks } from "./actionOpeningHaste";
import { SURGE_OF_LIGHT, surgeLayers } from "./actionSurge";
import procs from "./instantProcs.json";

const initialPeriods = new Set(effects.initialPeriods);
const pulses = new Map(Object.entries(effects.pulses));

export type ActionTimingRead = {
  key: "castTime";
  state: "supported" | "restricted" | "unknown";
  code: string;
  reason: string;
  refs: string[];
  required: true;
  modeledFirstPulseMs?: number;
  earliestFinishMs: number | null;
  latestFinishMs: number | null;
};

const rows = inventory.rows;
const SPELLMOD_CAST_TIME = 10;
const CAST_TIME_FLAT = new Set([107, 219]);
const CAST_TIME_PERCENT = new Set([108, 218]);
const SPELL_HASTE_AURA = 193;
const TIP_THE_SCALES = "370553";
const SPELL_EFFECT_SUMMON = 28;
const SPELL_EFFECT_APPLY_AURA = 6;
const summonParents = new Set(
  rows.filter((r) => r.effect === SPELL_EFFECT_SUMMON).map((r) => r.spellId),
);
const signedActiveEffects = new Set(
  CURATED_ABILITY_FACTS.filter((r) => r.kind === "save_role").map((r) => r.id),
);

const instantTargets = new Map<string, Set<string>>();
const positiveCastMs = new Map<string, number>();
const positiveCastPct = new Map<string, number>();
// Single-rank direct passives reviewed against 12.1.7 descriptions and
// masks. Do not infer unconditional activation from the passive flag alone
// (Unwavering Will, for example, also requires a health threshold).
export const directCastRows = new Map([
  ["1322570", "1298779"], // Grim Deliverance, +300 ms
  ["1073099", "390685"], // Enduring Luminescence, -30%
  ["1283344", "1270916"], // Divine Favor, -15%
  ["1282477", "1270447"], // Windspeaker, -10%
]);
// Verified unconditional cast-time effects on the selected spell only.
// These do not schedule a heal or imply that any target receives it.
export const selectedInstantRules = [
  {
    spec: 105, spell: "48438", talent: "203624", effect: "300375",
    aura: 108, route: "mask", nodes: [[82205, 103283]], pvp: 203624,
  },
  {
    spec: 270, spell: "399491", talent: "471761", effect: "1189515",
    aura: 218, route: "label", nodes: [[101120, 124904], [101118, 128344]],
  },
];
const selectedInstants = selectedInstantRules.filter((rule) => reviewedBuild("selectedInstants", inventory._meta.build) && rows.some((r) =>
  r.rowId === rule.effect && r.spellId === rule.talent && r.aura === rule.aura &&
  r.effect === 6 && r.misc0 === 10 && r.basePoints === -100 && r.pvpMultiplier === 1 &&
  r.activation === "passive" && r.targets.some((t) => t.spellId === rule.spell && t.via === rule.route),
));

const directCasts = new Map<string, (typeof rows)[number]>();
const hasteByAura = new Map<string, { pct: number; school: number; rowId: string }>();

// A school-specific cast bonus is insufficient for a global recovery clock.
export function unrestrictedHasteOf(id: string) {
  const modifier = hasteByAura.get(id);
  return modifier && !modifier.school ? { ...modifier } : undefined;
}

const empower = new Set(
  Object.values(CAST_PARAM_DURATIONS)
    .filter((r) => r.param === "empower")
    .flatMap((r) => r.castIds),
);
for (const r of rows) {
  const effective = r.basePoints * r.pvpMultiplier;
  if (
    r.aura === SPELL_HASTE_AURA &&
    r.activation === "whileAura" &&
    effective > 0
  ) {
    // Only a named aura's base rating is used. Do not multiply a stack
    // count or apply a class-mask row as general haste.
    if (
      r.masks.every((m) => m === 0) &&
      r.targets.every(
        (t) => t.via === "direct" && Number(t.spellId) === r.misc0,
      )
    ) {
      const entry = hasteByAura.get(r.spellId);
      if (!entry || entry.pct > effective)
        hasteByAura.set(r.spellId, {
          rowId: r.rowId,
          pct: effective,
          school: r.misc0 || r.schoolMask,
        });
    }
  }
  if (r.misc0 !== SPELLMOD_CAST_TIME) continue;
  if (
    CAST_TIME_PERCENT.has(r.aura) &&
    effective <= -100 &&
    r.targets.length &&
    r.effect === SPELL_EFFECT_APPLY_AURA &&
    !summonParents.has(r.spellId) &&
    (r.activation === "whileAura" || signedActiveEffects.has(r.spellId))
  ) {
    const targets = instantTargets.get(r.spellId) ?? new Set<string>();
    for (const target of r.targets) {
      if (!COMPANION_CAST_ROWS.get(target.spellId)?.includes(r.spellId))
        targets.add(target.spellId);
    }
    instantTargets.set(r.spellId, targets);
  }
  if (
    directCastRows.get(r.rowId) === r.spellId &&
    r.activation === "passive" &&
    r.effect === SPELL_EFFECT_APPLY_AURA &&
    ((CAST_TIME_FLAT.has(r.aura) && effective > 0) ||
      (CAST_TIME_PERCENT.has(r.aura) && effective < 0 && effective > -100))
  ) {
    for (const target of r.targets)
      if (target.via === "mask") directCasts.set(target.spellId, r);
  }
  if (effective > 0) {
    const values = CAST_TIME_FLAT.has(r.aura)
      ? positiveCastMs
      : CAST_TIME_PERCENT.has(r.aura)
        ? positiveCastPct
        : null;
    if (values)
      for (const target of r.targets)
        values.set(
          target.spellId,
          (values.get(target.spellId) ?? 0) + effective,
        );
  }
}
instantTargets.set(TIP_THE_SCALES, empower);
const TREE_FORM = "33891";
const INCARNATION = "117679";
const REGROWTH = "8936";
// A durationless aura is normally a point observation. Extend only the
// selected next-use effect when both raw activation and unspent use survive.
const natureInstant = reviewedBuild("naturesSwiftness", inventory._meta.build) && rows.find((r) =>
  r.rowId === "170811" && r.spellId === naturesSwiftness.aura &&
  r.effect === SPELL_EFFECT_APPLY_AURA && r.aura === 108 && r.misc0 === SPELLMOD_CAST_TIME &&
  r.basePoints === -100 && r.pvpMultiplier === 1 &&
  r.targets.some((t) => t.spellId === REGROWTH && t.via === "mask"));
const instantSources = natureInstant ? [...procs.sources, {
  ...naturesSwiftness, ms: -1, consumers: naturesSwiftness.consumers.map(String),
  buttons: [{ spell: REGROWTH, specs: ["105"], effect: natureInstant.rowId }],
}] : procs.sources;
// 392356 has the shortest signed matching transformation duration in
// 12.1.7.71319: 10s with 0.8 PvP multiplier. Other documented sources are
// 9, 12 or 30s. Require paired fresh self markers, and make removals
// authoritative. This does not model shapeshifting out or back from a cast.
const TREE_SNAPSHOT_MAX_MS = 8000;
const SPIRITFONT = "1260565";
const ENVELOPING_MIST = "124682";
const spiritfontEffect = reviewedBuild("spiritfont", inventory._meta.build) && rows.find((r) =>
  r.rowId === "1313044" && r.spellId === SPIRITFONT && r.aura === 108 &&
  r.effect === SPELL_EFFECT_APPLY_AURA && r.activation === "whileAura" &&
  r.misc0 === SPELLMOD_CAST_TIME && r.basePoints === -50 && r.pvpMultiplier === 1 &&
  r.targets.some((t) => t.spellId === ENVELOPING_MIST && t.via === "mask"));
// Unwavering Will modifies cast work, not haste. Its separate GCD row
// and the other spells sharing this mask do not authorize a faster bar.
// TraitDefinition 108852 curves 59107 and 59106 give -5/-10% at rank
// one/two, both with the same strict >75% threshold (build 71319).
const UNWAVERING_WILL = "373456";
const willEffect = reviewedBuild("unwaveringWill", inventory._meta.build) && rows.find((r) =>
  r.rowId === "998678" && r.spellId === UNWAVERING_WILL && r.aura === 108 &&
  r.effect === SPELL_EFFECT_APPLY_AURA && r.activation === "passive" &&
  r.misc0 === SPELLMOD_CAST_TIME && r.basePoints === -5 && r.pvpMultiplier === 1);
const willGate = rows.find((r) => r.rowId === "998679" && r.spellId === UNWAVERING_WILL &&
  r.effect === SPELL_EFFECT_APPLY_AURA && r.activation === "passive" && r.aura === 4 &&
  r.misc0 === 0 && r.basePoints === 75 && r.pvpMultiplier === 1);
const BORROWED_TIME = "390692";
const timedAuras = new Set([
  BORROWED_TIME,
  ...hasteByAura.keys(), ...instantTargets.keys(), TREE_FORM, INCARNATION, SPIRITFONT,
]);

const ref = (unit: string, t: number, spell: string) =>
  unit + "@" + t + "/" + spell;
const raw = (line: number | null | undefined) =>
  line == null ? [] : ["L" + line];

/** These are the same proof sources as the live timing reader. A DB2
 * instant by itself says nothing about the actor's selection or form. */
export function instantStepSource(
  id: string, actor: string, at: number, code: string | undefined, refs: readonly string[],
) {
  if (!refs.includes(ref(actor, at, id))) return;
  const lines = new Set(refs.filter(r => /^L[0-9]+$/.test(r)));
  if (code === "witnessed-instant-proc" && lines.size) return "proc";
  if (code === "opening-selected-instant" &&
      refs.some(r => /^roster-relative-line:[1-9][0-9]*$/.test(r)) &&
      selectedInstants.some(r => r.spell === id && refs.includes("talent:" + r.talent) &&
        refs.includes("DB2:SpellEffect/" + r.effect))) return "talent";
  if (code !== "witnessed-tree-form-instant" || id !== REGROWTH ||
      !refs.includes("DB2:Spell/" + id) || lines.size !== 2) return;
  const markers = [TREE_FORM, INCARNATION].map(aura => {
    const value = refs.find(r => r.startsWith(actor + "@") && r.endsWith("/" + aura));
    return Number(value?.slice(actor.length + 1, -aura.length - 1));
  });
  if (markers.every(t => Number.isSafeInteger(t) && t >= 0 &&
      t + RESYNC_BATCH_SPAN_MS < at && at - t < TREE_SNAPSHOT_MAX_MS) &&
      Math.abs(markers[0]! - markers[1]!) <= 1) return "form";
}

/** SimC action_t::schedule_execute fixes the bar at its start. A buff
 * expiring mid-cast does not change work that has already been scheduled. */
export function castWorkMs(workMs: number, rating: number, hastePct: number, buffMs: number) {
  return Math.ceil(workMs / (rating * (buffMs > 0 ? 1 + hastePct / 100 : 1)));
}

function priorIndex<T>(list: readonly T[], ms: number, at: (e: T) => number) {
  let lo = 0,
    hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (at(list[mid]!) < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Nominal completion after a hypothetical start. Report timing separately
 * from the GCD, a competing cast, resource, travel, targeting and control. */
export function buildActionTiming(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  cleanSince?: (ms: number) => number | null,
) {
  const start = combat.startTime;
  const end = combat.endTime;
  const opening = logInstantOf(combat, start);
  const metadata = {
    ...u,
    spellCastEvents: [],
    auraEvents: [],
    logStatedStartMs: typeof opening === "number" ? opening : opening.statedMs,
  };
  const rating = ratingHasteFactorOf(metadata);
  const passive = openingPassiveHaste(metadata);
  const speed = (rating ?? 1) * passive.factor;
  const talents = talentsOf(metadata);
  const spec = Number(u.spec);
  const resolved = !!talents?.some((t) => t?.count) &&
    isLoadoutFullyResolved(spec, talents);
  const instantRule = selectedInstants.find((r) => r.spec === spec);
  const workBySpell = new Map<string, { ms: number; refs: string[] }>();
  function castWork(id: string, base: number) {
    const known = workBySpell.get(id);
    if (known) return known;
    let flat = positiveCastMs.get(id) ?? 0;
    let pct = positiveCastPct.get(id) ?? 0;
    const row = directCasts.get(id);
    const refs: string[] = [];
    if (row && resolved && choiceSelectionResolved(spec, talents!, row.spellId)) {
      const held = talentModifierOwnershipOf(metadata, row.spellId);
      const value = row.basePoints * row.pvpMultiplier;
      if (value > 0 && held === "no") {
        flat -= value;
        refs.push("talent-absent:" + row.spellId);
      } else if (value < 0 && held === "yes" && unitHoldsScriptedTalent(metadata, row.spellId)) {
        pct += value;
        refs.push("talent:" + row.spellId);
      }
      if (refs.length) refs.push("loadout:" + u.id, "DB2:SpellEffect/" + row.rowId);
    }
    const work = { ms: (base * 1000 + flat) * (1 + pct / 100), refs };
    workBySpell.set(id, work);
    return work;
  }
  const order = (
    a: { timestamp: number; logLine: { lineIndex?: number } },
    b: { timestamp: number; logLine: { lineIndex?: number } },
  ) =>
    a.timestamp - b.timestamp ||
    (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0);
  const inRound = (ms: number) => ms >= start && ms <= end;
  const casts = u.spellCastEvents
    .filter(
      (r) =>
        r.srcUnitId === u.id &&
        r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        inRound(r.timestamp),
    )
    .sort(order);
  // These effect rows are absent from the talent graph. Only a
  // witnessed self buff authorizes a new bar, never a spell in flight.
  const modifiers = new Map<string, { source: typeof procs.sources[number]; effect: string }[]>();
  const marks = new Map<string, typeof u.auraEvents>();
  if (cleanSince && procs.build === inventory._meta.build) {
    for (const source of instantSources) for (const b of source.buttons) {
      if (!b.specs.includes(String(u.spec)) || (!source.nextUse && instantTargets.get(source.aura)?.has(b.spell))) continue;
      const list = modifiers.get(b.spell) ?? [];
      list.push({ source, effect: b.effect });
      modifiers.set(b.spell, list);
      marks.set(source.aura, []);
    }
  }
  const openings = new Map<string, number[]>();
  const auraById = new Map<string, typeof u.auraEvents>();
  for (const a of u.auraEvents) {
    if (a.destUnitId === u.id && inRound(a.timestamp)) marks.get(a.spellId)?.push(a);
    if (
      a.destUnitId !== u.id ||
      !inRound(a.timestamp) ||
      !timedAuras.has(a.spellId)
    )
      continue;
    if (
      a.logLine.lineIndex != null && a.auraType === "BUFF" &&
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
       a.logLine.event === LogEvent.SPELL_AURA_REFRESH)
    ) {
      for (const id of instantTargets.get(a.spellId) ?? []) {
        const times = openings.get(id) ?? [];
        times.push(a.timestamp);
        openings.set(id, times);
      }
    }
    const k = a.spellId + "/" + a.srcUnitId;
    const group = auraById.get(k);
    if (group) group.push(a);
    else auraById.set(k, [a]);
  }
  for (const aura of auraById.values()) aura.sort(order);
  function ownTreeProof(atMs: number) {
    if (spec !== 105 || !reviewedBuild("treeOfLife", inventory._meta.build)) return;
    const roster = uniqueOpeningRoster(combat, u, atMs);
    if (roster?.info.specId !== spec) return;
    function marker(id: string) {
      const rows = auraById.get(id + "/" + u.id);
      if (!rows) return;
      const latest = priorIndex(rows, atMs + 1, (r) => r.timestamp) - 1;
      const event = rows[latest];
      if (!event || event.timestamp >= atMs || event.logLine.lineIndex == null ||
          event.auraType !== "BUFF" ||
          event.logLine.event !== LogEvent.SPELL_AURA_APPLIED) return;
      // A replacement in the same batch cannot establish a fresh interval.
      const batch = priorIndex(rows, event.timestamp, (r) => r.timestamp);
      if (rows.slice(batch, latest).some((row) =>
        row.logLine.event !== LogEvent.SPELL_AURA_APPLIED)) return;
      return event;
    }
    const form = marker(TREE_FORM);
    const proxy = marker(INCARNATION);
    if (!form || !proxy || Math.abs(form.timestamp - proxy.timestamp) > 1) return;
    const opened = Math.min(form.timestamp, proxy.timestamp);
    if (atMs - opened >= TREE_SNAPSHOT_MAX_MS ||
        u.deathRecords.some(r => opened <= r.timestamp && r.timestamp <= atMs)) return;
    // Re-entry can re-state the markers, or omit both after a hidden exit.
    // Wait for the opening batch and veto later batches only once visible.
    if (Math.max(form.timestamp, proxy.timestamp) + RESYNC_BATCH_SPAN_MS >= atMs ||
        isResyncBatchAt(u, form.timestamp) || isResyncBatchAt(u, proxy.timestamp) ||
        restatedAfter(opened, atMs)) return;
    return [ref(u.id, form.timestamp, TREE_FORM), ...raw(form.logLine.lineIndex),
      ref(u.id, proxy.timestamp, INCARNATION), ...raw(proxy.logLine.lineIndex),
      "DB2:Spell/8936"];
  }

  for (const rows of marks.values()) rows.sort(order);
  const nextUseProof = buildNextUseProof(combat, u);
  function witnessed(id: string, at: number) {
    const mapped = modifiers.get(id);
    if (!mapped || !cleanSince) return;
    const since = cleanSince(at);
    if (since === null) return;
    for (const { source, effect } of mapped) {
      const rows = marks.get(source.aura)!;
      const i = priorIndex(rows, at + 1, r => r.timestamp) - 1;
      // Reconstruct only the uninterrupted two-dose history. A lone dose
      // or refresh cannot create an opening. Keep the original 20 s cap.
      let first = i;
      if (source.aura === SURGE_OF_LIGHT) {
        while (first > 0 && i - first < 3 && rows[first]!.logLine.event !== LogEvent.SPELL_AURA_APPLIED)
          first--;
      }
      const a = rows[first];
      if (!a || a.logLine.event !== LogEvent.SPELL_AURA_APPLIED || a.auraType !== "BUFF" ||
        a.srcUnitId !== u.id || a.timestamp !== a.logLine.timestamp || a.timestamp < since ||
        a.timestamp <= start + 1000 || !Number.isSafeInteger(a.logLine.lineIndex) ||
        at - a.timestamp <= RESYNC_BATCH_SPAN_MS ||
        (source.ms > 0 ? at - a.timestamp >= source.ms : !("nextUse" in source && source.ms === -1)) ||
        isResyncBatchAt(u, a.timestamp)) continue;
      const prev = rows[first - 1];
      if (prev && (prev.timestamp >= a.timestamp || prev.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
        prev.srcUnitId !== u.id || prev.logLine.lineIndex == null ||
        prev.logLine.lineIndex >= a.logLine.lineIndex!)) continue;
      if (buffProofBroken(u, source.aura, a.timestamp, at, restatedAfter)) continue;
      // Another consumer of the same effect can spend this opportunity.
      // A remaining stack requires an explicit decrease and matching use.
      const begin = priorIndex(casts, a.timestamp, r => r.timestamp);
      const stop = priorIndex(casts, at + 1, r => r.timestamp);
      const uses = casts.slice(begin, stop).filter(c => source.consumers.includes(c.spellId));
      const bars = starts.slice(priorIndex(starts, a.timestamp, r => r.timestamp),
        priorIndex(starts, at + 1, r => r.timestamp)).filter(c => source.consumers.includes(c.spellId));
      if (first !== i) {
        const chain = rows.slice(first, i + 1);
        const layers = surgeLayers(u, chain, at);
        const gain = layers?.gained;
        if (!layers || !gain || gain.timestamp <= a.timestamp + RESYNC_BATCH_SPAN_MS ||
            chain.some(row => !Number.isSafeInteger(row.logLine.lineIndex))) continue;
        const refs = chain.flatMap(row => raw(row.logLine.lineIndex));
        if (layers.spent) {
          // One observed instant may log START then SUCCESS. A second
          // consumer or a bar already in flight leaves attribution open.
          const [use] = uses, [bar] = bars;
          // The log carries nominal mana, not necessarily the final debit.
          // Only an actual button in this spec can explain the decrement.
          const cost = use?.powerCosts?.[0];
          if (!use || uses.length !== 1 || bars.length > 1 ||
              !source.buttons.some(b => b.spell === use.spellId && b.specs.includes(String(u.spec))) ||
              use.powerCosts?.length !== 1 || !cost || cost.type !== CombatUnitPowerType.Mana ||
              !Number.isSafeInteger(cost.cost) || cost.cost <= 0 ||
              use.timestamp !== use.logLine.timestamp || use.logLine.lineIndex == null ||
              use.timestamp <= gain.timestamp + RESYNC_BATCH_SPAN_MS ||
              use.logLine.lineIndex <= gain.logLine.lineIndex! ||
              !layers.matchesSpend(use.logLine.lineIndex, use.timestamp)) continue;
          if (bar) {
            if (bar.spellId !== use.spellId || bar.timestamp !== bar.logLine.timestamp ||
                bar.logLine.lineIndex == null || bar.logLine.lineIndex <= gain.logLine.lineIndex! ||
                bar.logLine.lineIndex >= use.logLine.lineIndex || bar.timestamp > use.timestamp ||
                use.timestamp - bar.timestamp > 1) continue;
          }
          refs.splice(2, 0, ...raw(bar?.logLine.lineIndex), ...raw(use.logLine.lineIndex));
        } else if (uses.length || bars.length) continue;
        return [ref(u.id, a.timestamp, source.aura), ...refs, "DB2:SpellEffect/" + effect];
      }
      if (uses.length || bars.length) continue;
      const activation = "nextUse" in source ? nextUseProof(source, a, at, since) : [];
      if (!activation) continue;
      return [ref(u.id, a.timestamp, source.aura), ...raw(a.logLine.lineIndex), "DB2:SpellEffect/" + effect, ...activation];
    }
  }
  for (const times of openings.values()) times.sort((a, b) => a - b);

  // These are scheduling hints only. An intervening cast or removal can
  // consume the proc, even in the same millisecond as the opening.
  function procTimes(id: string, from: number, until: number) {
    const times = openings.get(id) ?? [];
    const extra: number[] = [];
    for (const { source } of modifiers.get(id) ?? []) {
      for (const a of marks.get(source.aura)!) {
        const at = a.timestamp + RESYNC_BATCH_SPAN_MS + 1;
        if (at >= from && at <= until && witnessed(id, at)) extra.push(at);
      }
    }
    const i = priorIndex(times, from - 1, (t) => t);
    const j = priorIndex(times, until - 1, (t) => t);
    return [...new Set([...times.slice(i, j).map((t) => t + 1), ...extra])].sort((a,b) => a-b);
  }
  const ratingRef =
    rating === undefined ? [] : ["opening-rating:" + u.id + "@" + start];

  const starts = (u.castStartEvents ?? [])
    .filter((r) => r.srcUnitId === u.id && inRound(r.timestamp))
    .sort(order);
  let resyncWitnesses: number[] | undefined;
  function restatedAfter(openedAt: number, atMs: number) {
    if (!resyncWitnesses) {
      const centers = new Set(u.auraEvents.flatMap((row) =>
        row.destUnitId === u.id && row.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          inRound(row.logLine.timestamp) ? [row.logLine.timestamp] : []));
      resyncWitnesses = [...centers].flatMap((center) => {
        const witness = resyncBatchWitnessAt(u, center);
        // A window centered on an aura row is known only when that row
        // and the last application supporting the batch have arrived.
        return witness === null ? [] : [Math.max(center, witness)];
      }).sort((a, b) => a - b);
    }
    const before = priorIndex(resyncWitnesses, atMs + 1, (timestamp) => timestamp);
    return (resyncWitnesses[before - 1] ?? -Infinity) >= openedAt;
  }

  const will = cleanSince && (spec === 256 || spec === 257 || spec === 258)
    ? recordedPassiveRank(metadata, UNWAVERING_WILL) : undefined;
  const hp = will ? ownSamples(u) : [];
  function willAt(id: string, atMs: number) {
    if (!will || !willEffect || !willGate ||
        !willEffect.targets.some(t => t.spellId === id && t.via === "mask")) return;
    // Flash Heal and its Benediction upgrade, Shadow Mend for Discipline,
    // Prayer of Healing for Holy and Smite in the two healer specs.
    if (!(id === "2061" || (spec === 257 && (id === "1262763" || id === "596")) ||
        (spec === 256 && id === "186263") || (spec !== 258 && id === "585"))) return;
    // No persistence assumption across unobserved health changes. Require
    // an uncontested live sample from the immediately preceding millisecond.
    const i = priorIndex(hp, atMs, r => r.timestamp) - 1;
    const s = hp[i];
    if (!s || s.timestamp !== atMs - 1 || s.timestamp !== s.logLine.timestamp ||
        s.logLine.lineIndex == null || hp[i - 1]?.timestamp === s.timestamp ||
        hp[i + 1]?.timestamp === atMs || s.timestamp < start ||
        s.timestamp < (cleanSince?.(atMs) ?? Infinity) ||
        u.deathRecords.some(d => s.timestamp <= d.timestamp && d.timestamp <= atMs)) return;
    const live = healthSample(u, hp, i, "live", end);
    if (live.hpRatio == null || live.hpRatio <= willGate.basePoints / 100) return;
    const roster = verifiedOpeningTalents(combat, u, atMs);
    if (!roster || roster.row > s.logLine.lineIndex || roster.info.statValues.length !== 22 ||
        !roster.info.statValues.every((v, i) => v === metadata.info?.statValues?.[i])) return;
    return {
      factor: 1 + willEffect.basePoints * will.count / 100,
      refs: ["roster-relative-line:" + roster.row, ...raw(s.logLine.lineIndex),
        "talent:" + UNWAVERING_WILL, "DB2:SpellEffect/" + willEffect.rowId,
        "DB2:SpellEffect/" + willGate.rowId],
    };
  }

  function priestBarHaste(atMs: number) {
    if (rating === undefined || (spec !== 256 && spec !== 257 && spec !== 258)) return;
    const roster = uniqueOpeningRoster(combat, u, atMs);
    if (!roster || roster.info.specId !== spec || roster.info.statValues.length !== 22 ||
        !roster.info.statValues.every((v, i) => v === metadata.info?.statValues?.[i])) return;
    const ranks = priestHasteRanks(metadata, roster);
    if (!ranks) return;
    const refs: string[] = [];
    let factor = 1;
    if (ranks.darkRank === 1 && PASSIVE_HASTE_TALENTS[ranks.dark.spellId] === undefined) {
      factor *= 1 + ranks.dark.basePoints / 100;
      refs.push("passive-talent:" + ranks.dark.spellId, "DB2:SpellEffect/" + ranks.dark.rowId);
    }
    const rows = auraById.get(BORROWED_TIME + "/" + u.id);
    const since = cleanSince?.(atMs);
    if (spec === 256 && (ranks.borrowedRank === 1 || ranks.borrowedRank === 2) &&
        rows && since != null && !hasteByAura.has(BORROWED_TIME)) {
      // A same-ms removal can veto an earlier application. Neither a
      // refresh nor a new application at the query can grant the bonus.
      const i = priorIndex(rows, atMs + 1, r => r.timestamp) - 1;
      const open = rows[i];
      const life = open && buffFullDurationForCaster(BORROWED_TIME, u, open.timestamp);
      if (open && open.auraType === "BUFF" && open.logLine.lineIndex != null &&
          open.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          open.timestamp === open.logLine.timestamp && open.timestamp >= since &&
          life != null && atMs < open.timestamp + life * 1000 &&
          open.timestamp + RESYNC_BATCH_SPAN_MS < atMs &&
          (!i || rows[i - 1]!.timestamp < open.timestamp &&
            rows[i - 1]!.logLine.event === LogEvent.SPELL_AURA_REMOVED) &&
          !isResyncBatchAt(u, open.timestamp) && !restatedAfter(open.timestamp, atMs) &&
          !u.deathRecords.some(d => open.timestamp <= d.timestamp && d.timestamp <= atMs)) {
        factor *= 1 + ranks.borrowed.basePoints * ranks.borrowedRank / 100;
        refs.push(ref(u.id, open.timestamp, BORROWED_TIME), ...raw(open.logLine.lineIndex),
          "DB2:SpellEffect/" + ranks.borrowed.rowId);
      }
    }
    if (refs.length) return { factor, refs: ["roster-relative-line:" + roster.row, ...refs] };
  }

  function spiritfontAt(atMs: number) {
    if (spec !== 270 || !spiritfontEffect) return;
    const verified = uniqueOpeningRoster(combat, u, atMs);
    if (verified?.info.specId !== spec) return;
    const events = auraById.get(SPIRITFONT + "/" + u.id);
    if (!events) return;
    // At the read's exact millisecond a change can withdraw proof, never grant it.
    const last = priorIndex(events, atMs + 1, (r) => r.timestamp) - 1;
    const open = events[last];
    if (!open || open.logLine.lineIndex == null || open.auraType !== "BUFF" ||
        atMs - open.timestamp <= RESYNC_BATCH_SPAN_MS ||
        isResyncBatchAt(u, open.timestamp)) return;
    const ended = (row: (typeof events)[number]) =>
      row.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
      row.logLine.event === LogEvent.SPELL_AURA_BROKEN ||
      row.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL;
    const first = priorIndex(events, open.timestamp, (r) => r.timestamp);
    const batch = events.slice(first, last);
    if (batch.some(ended)) return;
    const extra: string[] = [];
    if (open.logLine.event === LogEvent.SPELL_AURA_REFRESH) {
      const dose = batch.find((row) => row.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE &&
        row.amount === 1 && row.logLine.lineIndex != null);
      const before = events[first - 1];
      if (!dose || !before || ended(before)) return;
      const payments = casts
        .slice(priorIndex(casts, dose.timestamp - CAST_ROW_LAG_MAX_MS, (r) => r.timestamp),
               priorIndex(casts, dose.timestamp + 1, (r) => r.timestamp))
        .filter((row) => row.spellId === ENVELOPING_MIST &&
          row.logLine.lineIndex != null && row.logLine.lineIndex < dose.logLine.lineIndex! &&
          row.powerCosts?.some((p) => Number.isFinite(p.cost) && p.cost > 0));
      if (payments.length !== 1) return;
      extra.push(...raw(dose.logLine.lineIndex), ...raw(payments[0]!.logLine.lineIndex));
    } else if (open.logLine.event !== LogEvent.SPELL_AURA_APPLIED &&
        !(open.logLine.event === LogEvent.SPELL_AURA_APPLIED_DOSE && open.amount === 2)) return;
    // A residual or additional charge does not by itself prove its lifetime
    // was renewed. Retain the witnessed lifetime of the first application
    // of this uninterrupted instance.
    let anchor = open;
    if (open.logLine.event !== LogEvent.SPELL_AURA_APPLIED) {
      const preceding = events.slice(0, first);
      let found: typeof open | undefined;
      for (let i = preceding.length - 1; i >= 0; i--) {
        const row = preceding[i]!;
        if (ended(row)) break;
        if (row.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
          found = row;
          break;
        }
      }
      if (!found || found.auraType !== "BUFF" || found.logLine.lineIndex == null ||
          isResyncBatchAt(u, found.timestamp)) return;
      anchor = found;
    }
    const length = buffFullDurationForCaster(SPIRITFONT, u, anchor.timestamp);
    if (length == null || atMs >= anchor.timestamp + 1000 * length ||
        restatedAfter(anchor.timestamp, atMs)) return;
    const openedAt = open.timestamp;
    // A start at the query can be the proposed bar itself. A success
    // there can already have spent the charge before a delayed dose row.
    const spent = (
      history: readonly { timestamp: number; spellId: string; logLine: { lineIndex?: number } }[],
      before: number,
    ) => history.slice(priorIndex(history, openedAt, (r) => r.timestamp),
                       priorIndex(history, before, (r) => r.timestamp)).some((r) =>
      r.spellId === ENVELOPING_MIST &&
      (r.timestamp > openedAt || (r.logLine.lineIndex ?? Infinity) >= open.logLine.lineIndex!));
    if (spent(casts, atMs + 1) || spent(starts, atMs) ||
        u.deathRecords.some((r) => anchor.timestamp <= r.timestamp && r.timestamp <= atMs)) return;
    return { factor: 1 + spiritfontEffect.basePoints / 100,
      refs: [ref(u.id, openedAt, SPIRITFONT), ...raw(open.logLine.lineIndex),
        "DB2:SpellEffect/" + spiritfontEffect.rowId, "roster-relative-line:" + verified.row,
        ...(anchor !== open ? raw(anchor.logLine.lineIndex) : []), ...extra] };
  }

  // Unlike measuring a bar, a veto needs no clean success. From the
  // second millisecond onward, an unmatched start contradicts the shortcut.
  // Use one receipt at most once and never read a future completion.
  let instantVeto = Infinity;
  if (instantRule) {
    const id = instantRule.spell;
    const receipts = casts.filter((row) => row.spellId === id);
    let next = 0;
    for (const row of starts) {
      if (row.spellId !== id) continue;
      const at = row.timestamp;
      while (next < receipts.length && receipts[next]!.timestamp < at) next++;
      if (!receipts[next] || receipts[next]!.timestamp > at + 1 ||
          (receipts[next + 1]?.timestamp ?? Infinity) <= at + 1) {
        instantVeto = at + 2;
        break;
      }
      next++;
    }
    for (const cut of u.actionIn)
      if (cut.logLine.event === LogEvent.SPELL_INTERRUPT &&
          cut.extraSpellId === id && cut.destUnitId === u.id && inRound(cut.timestamp))
        instantVeto = Math.min(instantVeto, cut.timestamp + 1);
  }

  const bySpell = new Map<
    string,
    { at: number; ms: number; start: number | null; end: number | null }[]
  >();
  let measured = false;
  function measure() {
    if (measured) return;
    measured = true;
    if (!starts.length) return;
    const pressRows = casts.map((e) => ({
      ...e,
      lineIndex: e.logLine.lineIndex,
    }));
    const completions = castCompletionTimes(
      starts.map((e) => ({ ...e, lineIndex: e.logLine.lineIndex })),
      pressRows,
      JUKE_LOOKBACK_MS,
    );
    const cuts = u.actionIn.filter(
      (e) => e.logLine.event === LogEvent.SPELL_INTERRUPT,
    );
    for (const [i, row] of starts.entries()) {
      const finish = completions[i];
      if (
        finish === undefined ||
        finish - row.timestamp <= COMPLETED_BAR_MIN_S * 1000
      )
        continue;
      if (starts[i + 1] && starts[i + 1]!.timestamp < finish) continue;
      const peers = casts
        .slice(
          priorIndex(casts, finish, (e) => e.timestamp),
          priorIndex(casts, finish + 1, (e) => e.timestamp),
        )
        .filter((s) => s.spellId === row.spellId);
      if (peers.length !== 1) continue;
      const success = peers[0]!;
      // Classify companions only from rows preceding the measured success.
      const prefix = casts.slice(
        0,
        priorIndex(casts, finish + 1, (e) => e.timestamp),
      );
      if (
        isNoPlayerPressRow(success, prefix) ||
        stasisCastKind(u, success, "live") !== "cast" ||
        cuts.some(
          (cut) =>
            cut.extraSpellId === row.spellId &&
            cut.timestamp >= row.timestamp &&
            cut.timestamp <= finish,
        )
      )
        continue;
      const list = bySpell.get(row.spellId) ?? [];
      list.push({
        at: finish,
        ms: finish - row.timestamp,
        start: row.logLine.lineIndex ?? null,
        end: success.logLine.lineIndex ?? null,
      });
      bySpell.set(row.spellId, list);
    }
    for (const times of bySpell.values()) times.sort((a, b) => a.at - b.at);
  }

  function at(
    spellId: string,
    atMs: number,
    deadlineMs: number,
    recipientId?: string,
  ): ActionTimingRead {
    const key = [ref(u.id, atMs, spellId)];
    const result = (
      state: ActionTimingRead["state"],
      code: string,
      reason: string,
      min: number | null = null,
      max: number | null = null,
      refs: string[] = [],
    ): ActionTimingRead => ({
      key: "castTime",
      state,
      code,
      reason,
      refs: [...key, ...refs],
      required: true,
      earliestFinishMs: min,
      latestFinishMs: max,
    });
    if (
      !Number.isFinite(atMs) ||
      !Number.isFinite(deadlineMs) ||
      !inRound(atMs)
    )
      return result(
        "unknown",
        "outside-timing-clock",
        "The proposed timing is outside the observed round",
      );
    if (atMs >= deadlineMs)
      return result(
        "restricted",
        "no-time-before-deadline",
        "Even an instant would not start before the strict deadline",
        atMs,
        null,
      );
    const mode = interruptibleCastOf(spellId);
    const empowerment =
      empower.has(spellId) ||
      u.empowerStarts?.some(
        (e) =>
          e.timestamp < atMs && inRound(e.timestamp) && e.spellId === spellId,
      );
    if (mode === "none" && !empowerment)
      return result(
        "supported",
        "base-instant",
        "DB2 records an instant, non-channeled activation; landing is separate",
        atMs,
        atMs,
      );

    if (mode === "bar" && !empowerment) {
      const proof = witnessed(spellId, atMs);
      if (proof) return result(
        "supported", "witnessed-instant-proc",
        "An unspent self aura removes cast time for this new start. Costs and cooldowns remain separate",
        atMs, atMs, proof,
      );
    }
    if (spellId === RADIANCE && mode === "bar" && cleanSince && !empowerment) {
      const proof = evangelismInstant(u, atMs, cleanSince(atMs));
      if (proof)
        return result(
          "supported",
          "witnessed-instant-proc",
          "The Evangelism grant and its companion are documented. The prefix retains an instant Radiance use, independent of charge availability",
          atMs,
          atMs,
          proof,
        );
    }
    let bonus = { pct: 0, remain: 0, refs: [] as string[] };
    for (const group of auraById.values()) {
      const opening = group[priorIndex(group, atMs, (a) => a.timestamp) - 1];
      if (
        !opening ||
        opening.auraType !== "BUFF" ||
        (opening.logLine.event !== LogEvent.SPELL_AURA_APPLIED &&
          opening.logLine.event !== LogEvent.SPELL_AURA_REFRESH)
      )
        continue;
      const full = buffFullDurationForCaster(
        opening.spellId,
        combat.units[opening.srcUnitId],
        opening.timestamp,
      );
      const remaining =
        full == null ? 0 : opening.timestamp + full * 1000 - atMs;
      // A duration-less application proves the aura only at its logged
      // point. Query precision is milliseconds, so use it immediately
      // after that point and never project its lifetime to a later tick.
      if (!(remaining > 0) && !(full == null && atMs - opening.timestamp === 1))
        continue;
      const refs = [
        ref(opening.srcUnitId, opening.timestamp, opening.spellId),
        ...raw(opening.logLine.lineIndex),
      ];
      const instant = instantTargets.get(opening.spellId);
      if (instant?.has(spellId)) {
        const later = priorIndex(casts, atMs, (r) => r.timestamp);
        const starting = priorIndex(
          casts,
          opening.timestamp,
          (r) => r.timestamp,
        );
        const consumed = casts
          .slice(starting, later)
          .some(
            (r) =>
              instant.has(r.spellId) &&
              (r.timestamp > opening.timestamp ||
                (r.logLine.lineIndex ?? Infinity) >=
                  (opening.logLine.lineIndex ?? -Infinity)),
          );
        // A catalogued percentage modification to a channel's cast bar
        // does not prove its future ticks complete instantly.
        if (
          !consumed &&
          ((mode === "bar" && !empowerment) ||
            opening.spellId === TIP_THE_SCALES)
        )
          return result(
            "supported",
            "witnessed-instant-proc",
            "A visible, unspent aura makes this particular spell instant",
            atMs,
            atMs,
            refs,
          );
      }
      // Holy Avenging Wrath has no verified 3% haste. The raw aura row
      // alone does not establish the specialization-specific modifier.
      if (spec === 65 && opening.spellId === "31884") continue;
      const modifier = hasteByAura.get(opening.spellId);
      // Do not extend a stale aura across the whole bar. An event at
      // this millisecond may withdraw proof, but cannot supply haste.
      if (modifier && (group[priorIndex(group, atMs, a => a.timestamp)]?.timestamp === atMs ||
          restatedAfter(opening.timestamp, atMs))) continue;
      const school = spellSchoolMask(spellId) ?? 0;
      if (
        modifier &&
        (!modifier.school || (school & modifier.school) !== 0) &&
        (modifier.pct > bonus.pct ||
          (modifier.pct === bonus.pct && remaining > bonus.remain))
      )
        bonus = { pct: modifier.pct, remain: remaining, refs };
    }

    if (spellId === REGROWTH && mode === "bar" && !empowerment) {
      const proof = ownTreeProof(atMs);
      if (proof) return result(
        "supported",
        "witnessed-tree-form-instant",
        "The actor's live Tree of Life form makes Regrowth instant",
        atMs,
        atMs,
        proof,
      );
    }
    // Preserve a live proc when available. A selected instant instead
    // cites the roster row and the specific talent effect.
    if (instantRule?.spell === spellId && mode === "bar" && !empowerment) {
      const roster = uniqueOpeningRoster(combat, u, atMs);
      const ranks = roster && getPlayerTalentRanks(roster.info.specId,
        roster.info.talents.map(([id1, id2, count]) => ({ id1, id2, count })));
      if (roster && roster.info.specId === spec && atMs < instantVeto &&
        ranks?.get(spellId) === 1 && (instantRule.pvp || ranks.get(instantRule.talent) === 1) &&
        instantRule.nodes.every(([node, entry]) => {
        const choices = roster.info.talents.filter(([id]) => id === node);
        return choices.length === 1 && choices[0]![1] === entry && choices[0]![2] === 1;
      }) && (!instantRule.pvp ||
          roster.info.pvpTalents.filter((id) => id === instantRule.pvp).length === 1))
        return result(
          "supported",
          "opening-selected-instant",
          "The selected talent removes this cast bar. Healing time and recipient coverage are separate",
          atMs, atMs,
          ["roster-relative-line:" + roster.row, "talent:" + instantRule.talent,
            "DB2:SpellEffect/" + instantRule.effect],
        );
    }

    if (empowerment)
      return result(
        "unknown",
        "empower-release",
        "Empower release time or an applicable instant effect is unobserved",
      );
    if (mode === "channel") {
      const pulse = pulses.get(spellId);
      // Extra Initial Period on a group trigger gives a pulse on
      // application. Budget row lag, and keep the deadline exclusive.
      // A direct self pulse cannot prove that healing reached an ally.
      if (pulse?.target === "self" && recipientId && recipientId !== u.id)
        return result("unknown", "channel-effects", "A self pulse cannot establish a healing period for another recipient");
      if (pulse && (pulse.target === "group" ||
          (pulse.target === "self" && recipientId === u.id)) && initialPeriods.has(spellId) &&
          atMs + CAST_ROW_LAG_MAX_MS < deadlineMs)
        return {
          ...result(
            "supported",
            "channel-initial-period",
            "The channel triggers an initial heal on application with room for row lag. Delivery and completion are unobserved",
            null, null,
            ["DB2:ExtraInitialPeriod/" + spellId, "pulse:" + pulse.effect + "/" + pulse.target,
              "row-lag-ms:" + CAST_ROW_LAG_MAX_MS],
          ),
          modeledFirstPulseMs: atMs,
        };
      // Other routes reserve a full unmodified period. No claim
      // about actual delivery, recipient choice or interruption.
      if (pulse && atMs + pulse.period < deadlineMs)
        return {
          ...result(
            "supported",
            "channel-first-period",
            "One nominal healing period fits if uninterrupted; the first effect, its recipient and channel completion are unobserved",
            null, null,
            ["DB2:EffectAuraPeriod/" + spellId + "/" + pulse.period,
              "pulse:" + pulse.effect + "/" + pulse.target],
          ),
          modeledFirstPulseMs: atMs + pulse.period,
        };
      return result(
        "unknown",
        "channel-effects",
        "The channel can begin independently of when its relevant effect lands",
      );
    }
    const base = baseCastSeconds(spellId);
    if (base === undefined)
      return result(
        "unknown",
        "no-cast-time",
        "No verified cast or instant timing for this ID",
      );

    // Unresolved loadouts retain the full positive modification.
    const work = castWork(spellId, base);
    const spirit = spellId === ENVELOPING_MIST ? spiritfontAt(atMs) : undefined;
    const priest = priestBarHaste(atMs);
    const willBonus = willAt(spellId, atMs);
    const modeled = castWorkMs(work.ms * (spirit?.factor ?? 1) * (willBonus?.factor ?? 1),
      speed * (priest?.factor ?? 1), bonus.pct, bonus.remain);
    measure();
    const bars = bySpell.get(spellId) ?? [];
    const past = bars[priorIndex(bars, atMs, (b) => b.at) - 1];
    const slower = past && past.ms > modeled ? past : null;
    const predicted = atMs + (slower?.ms ?? modeled);
    const refs = [
      "DB2:base-cast/" + spellId,
      ...work.refs,
      ...(spirit?.refs ?? []),
      ...ratingRef,
      ...passive.refs,
      ...(priest?.refs ?? []),
      ...(willBonus?.refs.filter(r => !priest?.refs.includes(r)) ?? []),
      ...bonus.refs,
      ...(slower
        ? [
            ref(u.id, slower.at, spellId),
            ...raw(slower.start),
            ...raw(slower.end),
          ]
        : []),
    ];
    // Buffs can be purged and there may be unmodeled reductions, slowing,
    // pushback or latency. An estimated finish after the deadline only
    // fails this model, not every possible path.
    if (predicted >= deadlineMs)
      return result(
        "unknown",
        "modeled-completion-too-late",
        "The estimated bar does not finish before the deadline; an unobserved modifier or instant proc may change it",
        null,
        predicted,
        refs,
      );
    return result(
      "supported",
      "modeled-completion-in-time",
      "The timed bar fits before the deadline under the modeled cast speed; uninterrupted casting and effect delivery are separate",
      null,
      predicted,
      refs,
    );
  }
  return Object.assign(at, {
    procTimes,
    // Admission to a fresh evaluation only. at() still has to prove
    // selection, a live form or a proc on this exact input.
    canCheckMedallionStep: (id: string, ms: number) =>
      (instantRule?.spell === id && ms < instantVeto) ||
      (id === REGROWTH && spec === 105 && !!ownTreeProof(ms)),
    hasPriorOpening: (id: string, ms: number) =>
      (openings.get(id)?.[0] ?? Infinity) < ms || !!witnessed(id, ms),
  });
}
