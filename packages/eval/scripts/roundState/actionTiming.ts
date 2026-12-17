import { CAST_PARAM_DURATIONS } from "@gladlog/analysis/src/data/castParamDurations";
import { CURATED_ABILITY_FACTS } from "@gladlog/analysis/src/data/curatedAbilityFacts";
import { ratingHasteFactorOf } from "@gladlog/analysis/src/data/hasteRating";
import { spellSchoolMask } from "@gladlog/analysis/src/data/spellSchools";
import inventory from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import {
  castCompletionTimes,
  COMPLETED_BAR_MIN_S,
  JUKE_LOOKBACK_MS,
} from "@gladlog/analysis/src/utils/castBarOutcomes";
import { COMPANION_CAST_ROWS } from "@gladlog/analysis/src/utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { unitHoldsScriptedTalent } from "@gladlog/analysis/src/utils/cooldowns";
import { logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import { isNoPlayerPressRow } from "@gladlog/analysis/src/utils/pressRow";
import { stasisCastKind } from "@gladlog/analysis/src/utils/rescueState";
import {
  baseCastSeconds,
  interruptibleCastOf,
} from "@gladlog/analysis/src/utils/spellMechanics";
import { talentModifierOwnershipOf } from "@gladlog/analysis/src/utils/talentOwnership";
import {
  choiceSelectionResolved,
  isLoadoutFullyResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import effects from "./actionEffects.json";
import { evangelismInstant, RADIANCE } from "./actionEvangelism";
import { openingPassiveHaste } from "./actionOpeningHaste";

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
const directCastRows = new Map([
  ["1322570", "1298779"], // Grim Deliverance, +300 ms
  ["1073099", "390685"], // Enduring Luminescence, -30%
  ["1283344", "1270916"], // Divine Favor, -15%
  ["1282477", "1270447"], // Windspeaker, -10%
]);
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
const timedAuras = new Set([...hasteByAura.keys(), ...instantTargets.keys()]);

const ref = (unit: string, t: number, spell: string) =>
  unit + "@" + t + "/" + spell;
const raw = (line: number | null | undefined) =>
  line == null ? [] : ["L" + line];

/** Cast work at the rating rate, with one independently known haste buff
 * until its own estimated cutoff. Multiple temporary effects are not stacked.
 */
export function castWorkMs(
  workMs: number,
  rating: number,
  hastePct: number,
  buffMs: number,
) {
  const boosted = rating * (1 + hastePct / 100);
  const free = Math.min(workMs / boosted, buffMs);
  return Math.ceil(free + Math.max(0, workMs - free * boosted) / rating);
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
  const openings = new Map<string, number[]>();
  const auraById = new Map<string, typeof u.auraEvents>();
  for (const a of u.auraEvents) {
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
  for (const times of openings.values()) times.sort((a, b) => a - b);

  // These are scheduling hints only. An intervening cast or removal can
  // consume the proc, even in the same millisecond as the opening.
  function procTimes(id: string, from: number, until: number) {
    const times = openings.get(id);
    if (!times) return [];
    const i = priorIndex(times, from - 1, (t) => t);
    const j = priorIndex(times, until - 1, (t) => t);
    return [...new Set(times.slice(i, j).map((t) => t + 1))];
  }
  const ratingRef =
    rating === undefined ? [] : ["opening-rating:" + u.id + "@" + start];

  const starts = (u.castStartEvents ?? [])
    .filter((r) => r.srcUnitId === u.id && inRound(r.timestamp))
    .sort(order);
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
      const modifier = hasteByAura.get(opening.spellId);
      const school = spellSchoolMask(spellId) ?? 0;
      if (
        modifier &&
        (!modifier.school || (school & modifier.school) !== 0) &&
        (modifier.pct > bonus.pct ||
          (modifier.pct === bonus.pct && remaining > bonus.remain))
      )
        bonus = { pct: modifier.pct, remain: remaining, refs };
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
    const modeled = castWorkMs(work.ms, speed, bonus.pct, bonus.remain);
    measure();
    const bars = bySpell.get(spellId) ?? [];
    const past = bars[priorIndex(bars, atMs, (b) => b.at) - 1];
    const slower = past && past.ms > modeled ? past : null;
    const predicted = atMs + (slower?.ms ?? modeled);
    const refs = [
      "DB2:base-cast/" + spellId,
      ...work.refs,
      ...ratingRef,
      ...passive.refs,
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
    hasPriorOpening: (id: string, ms: number) =>
      (openings.get(id)?.[0] ?? Infinity) < ms,
  });
}
