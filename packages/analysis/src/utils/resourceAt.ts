import {
  CombatUnitPowerType,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { manaAfterPayment, statedManaDebit } from "../actionWindows/paymentReadings";
import { manaCostForCast, manaCostIsPercentage } from "../data/spellManaCost";
import uncertainManaIds from "../data/uncertainManaDebitsGenerated.json";
import { getSortedAdvancedActions } from "./advancedActions";
import { binarySearchClosest, sampleBoundary } from "./binarySearch";
import { HP_SAMPLE_RADIUS_MS } from "./cooldowns";
import { type ManaDebit, manaDiscounts } from "./manaModifiers";
import type { ManaSample, RawStreams } from "./rawStreams";

/**
 * resourceAt.ts — "what resource did this unit have at instant T".
 *
 * The sibling of `getUnitHpAtTimestamp`, and deliberately the same shape: same
 * `advancedActions` stream, same default `binarySearchClosest`, same
 * `HP_SAMPLE_RADIUS_MS` tolerance, same "no sample in range → null, never a
 * fabricated 0". Two facts sampled off one event stream must not drift apart on
 * how far a reading may be taken from.
 *
 * The readings themselves only exist as of 2026-08-23: the parser decoded no
 * power fields at all before that, so `advancedActorPowers` was always `[]` and
 * every mana question had to be answered from `rawStreams`' separate raw.txt
 * pass. Old archived docs still have empty powers, so every caller has to treat
 * `null` as "unknown", not as "empty".
 */

/** Mana is power type 0. Kept as its own constant so callers do not spell the
 * magic number, and so a spec that pays a different resource is a deliberate
 * choice at the call site rather than an accident. */
export const MANA_POWER_TYPE = CombatUnitPowerType.Mana;

interface IResourceReading {
  current: number;
  max: number;
  /** 0–100. */
  pct: number;
}

type AdvancedSample = ReturnType<typeof getSortedAdvancedActions>[number];

const uncertainManaDebits = new Set(uncertainManaIds);
type Bounds = { startTime: number; endTime: number };
type PaymentQuery = { round?: Bounds; cost?: number; uncertainBalance?: boolean };
type ManaUnit = Pick<ICombatUnit, "id" | "advancedActions"> &
  Partial<ICombatUnit>;

// parser-compat separates the cast and ADVANCED_SAMPLE. Match the exact
// source row, never merely the timestamp: a later row in the same ms can
// already include the debit. Older documents may lack this evidence.
type Casts = ICombatUnit["spellCastEvents"];
const debitCache = new WeakMap<Casts, {
  byLine: Map<number, Casts[number]>;
  unlinked: Set<number>;
}>();

// The caster states a nominal price, not necessarily the amount paid.
// Without a resolved reduction, never turn an interval straddling the
// next price into a definite no-mana tag.
function remainingMana(
  unit: ManaUnit, current: number, ms: number, id?: string,
  stated = 0, query?: PaymentQuery, lineIndex?: number,
): number | null {
  if (!stated) return current;
  // Unresolved net reductions in the 126-file check (season audit §7b).
  // Raw line numbers can be file-relative. Only a unique matching cast
  // can supply a round-relative key for comparison with the aura stream.
  if (lineIndex == null) {
    const matches = unit.spellCastEvents?.filter(c => c.logLine.timestamp === ms &&
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && c.srcUnitId === unit.id && c.spellId === id);
    if (matches?.length === 1) lineIndex = matches[0]!.logLine.lineIndex;
  }
  const debit = { ms, lineIndex, uncertain: id === undefined || uncertainManaDebits.has(id) };
  const quote = id && unit.spec
    ? manaPrice(unit as ICombatUnit, id, query?.round, "fact", { debit })
    : undefined;
  // A variable flat drain (e.g. Arcane Surge) states what it spent.
  const amount = id && manaCostIsPercentage(id, String(unit.spec))
    ? Math.min(stated, quote?.at(ms) ?? stated) : stated;
  const low = manaAfterPayment(current, amount);
  if (debit.uncertain && (query?.cost === undefined ||
      (low < query.cost && current >= query.cost))) return null;
  if (debit.uncertain && query) query.uncertainBalance = true;
  return low;
}

function balanceOnSample(unit: ManaUnit, sample: AdvancedSample, current: number, query?: PaymentQuery): number | null {
  const casts = unit.spellCastEvents;
  const { lineIndex, timestamp } = sample.logLine;
  if (!casts) return current;
  if (lineIndex == null) {
    // Legacy samples lack the join key. A same-time cast is a reason for
    // uncertainty, never proof that this reading belongs to that cast.
    return casts.some(c => c.logLine.timestamp === timestamp &&
      c.srcUnitId === unit.id && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
      ? null : current;
  }
  let index = debitCache.get(casts);
  if (!index) {
    index = { byLine: new Map(), unlinked: new Set() };
    for (const c of casts) {
      const line = c.logLine.lineIndex;
      if (line != null) index.byLine.set(line, c);
      else if (c.srcUnitId === unit.id && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
        index.unlinked.add(c.logLine.timestamp);
    }
    debitCache.set(casts, index);
  }
  const cast = index.byLine.get(lineIndex);
  if (!cast || cast.logLine.timestamp !== timestamp) {
    // Only fall back to an ambiguity check for a cast missing its own key.
    return index.unlinked.has(timestamp) ? null : current;
  }
  const stated = statedManaDebit(cast.logLine.event, cast.srcUnitId, unit.id,
    cast.powerCosts?.find(p => Number(p.type) === MANA_POWER_TYPE)?.cost);
  return remainingMana(unit, current, timestamp, cast.spellId, stated, query, lineIndex);
}

const powerEntry = (a: AdvancedSample, powerType: number) =>
  (a.advancedActorPowers ?? []).find(
    (p) => (p.type as unknown as number) === powerType,
  );

// sorted samples → per power type, the subset that can answer for it
const bearingCache = new WeakMap<
  readonly AdvancedSample[],
  Map<number, AdvancedSample[]>
>();
function samplesBearing(
  unitId: string,
  sorted: AdvancedSample[],
  powerType: number,
): AdvancedSample[] {
  let byType = bearingCache.get(sorted);
  if (!byType) bearingCache.set(sorted, (byType = new Map()));
  let list = byType.get(powerType);
  if (!list) {
    list = sorted.filter((a) => {
      if (a.advancedActorId !== unitId) return false;
      const e = powerEntry(a, powerType);
      return !!e && e.max > 0;
    });
    byType.set(powerType, list);
  }
  return list;
}

/**
 * The unit's reading for `powerType` at `timestampMs`, or null when no advanced
 * sample for THIS unit that CARRIES that power lands within `maxDtMs`.
 *
 * Payment mode takes the last sample at or before the query. Otherwise use
 * the nearest among the samples that can answer (reliability
 * audit D2, 2026-09-25): a druid's advanced block reports rage in Bear Form
 * and energy in Cat Form, so the nearest sample of all can carry no mana
 * while a mana sample sits 0.4 s away — e9ea8a0c 4:31, Innervate, then Bear
 * Form one second in, and the note printed "no resource reading". Same
 * `binarySearchClosest` (and its tie rules) over that subset, same radius.
 */
export function getUnitResourceAtTimestamp(
  unit: ManaUnit,
  timestampMs: number,
  powerType: number = MANA_POWER_TYPE,
  maxDtMs = HP_SAMPLE_RADIUS_MS,
  mode: "nearest" | "payment" = "nearest",
  query?: PaymentQuery,
): IResourceReading | null {
  const closest = resourceSample(
    samplesBearing(unit.id, getSortedAdvancedActions(unit), powerType),
    timestampMs,
    (a) => a.logLine.timestamp,
    mode,
  );
  if (!closest) return null;
  if (Math.abs(closest.logLine.timestamp - timestampMs) > maxDtMs) return null;

  const entry = powerEntry(closest, powerType);
  if (!entry || entry.max <= 0) return null;
  if (!Number.isFinite(entry.current) || !Number.isFinite(entry.max)) {
    return null;
  }
  const current = mode === "payment" && powerType === MANA_POWER_TYPE
    ? balanceOnSample(unit, closest, entry.current, query) : entry.current;
  if (current === null) return null;
  return {
    current,
    max: entry.max,
    pct: Math.round((current / entry.max) * 100),
  };
}

/** Where a unit's mana can also be read when its advanced samples carry none:
 * the round's raw.txt pass (`parseRawStreams`, seconds from `matchStartMs`). */
export interface ManaFallback {
  rawStreams?: RawStreams;
  matchStartMs: number;
}

const rawManaCache = new WeakMap<RawStreams, Map<string, ManaSample[]>>();
function rawManaSamplesOf(rs: RawStreams, unitId: string): ManaSample[] {
  let byUnit = rawManaCache.get(rs);
  if (!byUnit) rawManaCache.set(rs, (byUnit = new Map()));
  let list = byUnit.get(unitId);
  if (!list) {
    // raw.txt lines are chronological, so this stays time-ordered
    list = rs.manaSamples.filter((m) => m.unitGuid === unitId && m.manaMax > 0);
    byUnit.set(unitId, list);
  }
  return list;
}

/**
 * The unit's whole mana series, from the SAME source `manaReadingAt` answers
 * from: its advanced samples that carry mana, and only when there are none
 * the raw.txt pass (cast-success lines only). For tools that walk the
 * trajectory instead of asking one instant (triage 2026-09-29, other F-OT:
 * `matchExplore mana` read the cast-only raw pass, so a healer's trajectory
 * stopped at their last cast — 7f67e778 ended at 6:22 while heal lines carried
 * the monk's power to 6:30). Seconds from `matchStartMs`, time-ordered.
 */
export function manaSeriesOf(
  unit: Pick<ICombatUnit, "id" | "advancedActions">,
  fallback: ManaFallback,
): ManaSample[] {
  const advanced = samplesBearing(
    unit.id,
    getSortedAdvancedActions(unit),
    MANA_POWER_TYPE,
  );
  if (advanced.length === 0)
    return fallback.rawStreams?.available
      ? rawManaSamplesOf(fallback.rawStreams, unit.id)
      : [];
  const out: ManaSample[] = [];
  for (const a of advanced) {
    const e = powerEntry(a, MANA_POWER_TYPE);
    if (!e || !Number.isFinite(e.current) || !(e.max > 0)) continue;
    out.push({
      tSeconds: (a.logLine.timestamp - fallback.matchStartMs) / 1000,
      unitGuid: unit.id,
      mana: e.current,
      manaMax: e.max,
    });
  }
  return out;
}

// Descriptive markers use the nearest sample. A payment must not borrow
// the next regeneration tick. At equal timestamps both use the last row.
function resourceSample<T>(
  rows: T[],
  at: number,
  time: (row: T) => number,
  mode: "nearest" | "payment",
) {
  return mode === "payment"
    ? rows[sampleBoundary(rows, at, time, true) - 1]
    : binarySearchClosest(rows, at, time);
}

/**
 * The unit's MANA reading at `timestampMs` — the one mana sampler the context
 * lines read (reliability audit D2, 2026-09-25).
 *
 * Advanced samples first (`getUnitResourceAtTimestamp`). Only when the unit's
 * advanced stream carries NO mana at all — a document stored before the
 * parser decoded powers (2026-08-23), which is most of an older library — is
 * the raw.txt pass asked instead, under the same predicate: nearest sample,
 * same `binarySearchClosest` tie rules, same `HP_SAMPLE_RADIUS_MS`. 825ca842
 * had no [MANA] line at all while raw.txt read 91 % → 3 % across the round.
 * A unit whose advanced stream DOES carry mana is never overridden by the raw
 * pass: its null (no sample within the radius) is the answer. Payment mode
 * uses the same precedence and radius but excludes later samples in both paths.
 */
export function manaReadingAt(
  unit: ManaUnit,
  timestampMs: number,
  fallback?: ManaFallback,
  maxDtMs = HP_SAMPLE_RADIUS_MS,
  mode: "nearest" | "payment" = "nearest",
  query?: PaymentQuery,
): IResourceReading | null {
  const advanced = samplesBearing(
    unit.id,
    getSortedAdvancedActions(unit),
    MANA_POWER_TYPE,
  );
  if (advanced.length > 0 || !fallback?.rawStreams?.available)
    return getUnitResourceAtTimestamp(
      unit,
      timestampMs,
      MANA_POWER_TYPE,
      maxDtMs,
      mode,
      query,
    );
  const tSeconds = (timestampMs - fallback.matchStartMs) / 1000;
  const closest = resourceSample(
    rawManaSamplesOf(fallback.rawStreams, unit.id),
    tSeconds,
    (m) => m.tSeconds,
    mode,
  );
  if (!closest || Math.abs(closest.tSeconds - tSeconds) * 1000 > maxDtMs)
    return null;
  if (!Number.isFinite(closest.mana)) return null;
  const current = mode === "payment"
    ? remainingMana(unit, closest.mana, fallback.matchStartMs + Math.round(closest.tSeconds * 1000),
      closest.manaSpellId, closest.manaDebit, query) : closest.mana;
  if (current === null) return null;
  return {
    current,
    max: closest.manaMax,
    pct: Math.round((current / closest.manaMax) * 100),
  };
}

/** Mana percentage points gained/lost across [fromMs, toMs]; null when either
 * end has no reading — a one-ended window cannot be a delta. Mana only: it
 * reads `manaReadingAt`, so a stored document without powers falls back to
 * the raw pass exactly as the [MANA] markers do. */
export function resourceDeltaPct(
  unit: Pick<ICombatUnit, "id" | "advancedActions">,
  fromMs: number,
  toMs: number,
  fallback?: ManaFallback,
): { fromPct: number; toPct: number; deltaPct: number } | null {
  const a = manaReadingAt(unit, fromMs, fallback);
  const b = manaReadingAt(unit, toMs, fallback);
  if (!a || !b) return null;
  return { fromPct: a.pct, toPct: b.pct, deltaPct: b.pct - a.pct };
}

/** The unit's mana samples inside [fromMs, toMs], by the same precedence as
 * `manaReadingAt`: advanced samples when the unit's advanced stream carries
 * mana at all, otherwise the raw.txt pass. */
function timedManaSamplesWithin(
  unit: Pick<ICombatUnit, "id" | "advancedActions">,
  fromMs: number,
  toMs: number,
  fallback?: ManaFallback,
): Array<{ ms: number; current: number; max: number }> {
  const advanced = samplesBearing(
    unit.id,
    getSortedAdvancedActions(unit),
    MANA_POWER_TYPE,
  );
  if (advanced.length > 0 || !fallback?.rawStreams?.available)
    return advanced
      .filter(
        (a) => a.logLine.timestamp >= fromMs && a.logLine.timestamp <= toMs,
      )
      .map((a) => ({
        ms: a.logLine.timestamp,
        e: powerEntry(a, MANA_POWER_TYPE)!,
      }))
      .filter(({ e }) => e && e.max > 0 && Number.isFinite(e.current))
      .map(({ ms, e }) => ({ ms, current: e.current, max: e.max }));
  const fromS = (fromMs - fallback.matchStartMs) / 1000;
  const toS = (toMs - fallback.matchStartMs) / 1000;
  return rawManaSamplesOf(fallback.rawStreams, unit.id)
    .filter(
      (m) =>
        m.tSeconds >= fromS && m.tSeconds <= toS && Number.isFinite(m.mana),
    )
    .map((m) => ({
      ms: fallback.matchStartMs + m.tSeconds * 1000,
      current: m.mana,
      max: m.manaMax,
    }));
}

// cast events → per spell id, the mana costs its rows state (cost > 0 only)
const statedCostCache = new WeakMap<
  readonly unknown[],
  Map<string, Array<{ t: number; cost: number }>>
>();

/**
 * The mana cost the unit's OWN cast rows of `spellId` state inside the round
 * (`ISpellEvent.powerCosts`, the cost field of SPELL_CAST_SUCCESS), or null
 * when none states one: the spell was not cast in the round, every cast of it
 * was stated free, or the document was stored before the parser kept the
 * field (2026-10-11).
 *
 * What the number is (measured, parser `decodeCastCosts`): the spell's cost
 * before the caster's percentage reductions — for a spell DB2 prices as a
 * percentage, that percentage of BASE mana (250,000 on all 251,568 such rows
 * of the 605-file slice), not of the caster's current max. It is not always
 * what was taken: a reduction on the caster is not in it.
 *
 * The highest one, should they differ. They do not for a percentage-priced
 * spell (0 of 49,022 unit × spell × round groups on the slice); the one spell
 * whose rows differ, Arcane Surge, states what it SPENT — all the mana there
 * was — and is flat-priced, so `costFor` never asks for it.
 *
 * Only the round's own casts: a Solo Shuffle round's units keep the rows that
 * follow it, and talents can change between rounds.
 */
export function statedManaCostInRound(
  unit: Pick<ICombatUnit, "spellCastEvents">,
  spellId: string,
  round: { startTime: number; endTime: number },
): number | null {
  const events = unit.spellCastEvents ?? [];
  let bySpell = statedCostCache.get(events);
  if (!bySpell) {
    bySpell = new Map();
    for (const e of events) {
      if (e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !e.spellId)
        continue;
      const cost = e.powerCosts?.find(
        (c) => (c.type as unknown as number) === MANA_POWER_TYPE,
      )?.cost;
      if (cost === undefined || !(cost > 0)) continue;
      const list = bySpell.get(e.spellId) ?? [];
      list.push({ t: e.logLine.timestamp, cost });
      bySpell.set(e.spellId, list);
    }
    statedCostCache.set(events, bySpell);
  }
  let stated: number | null = null;
  for (const c of bySpell.get(spellId) ?? [])
    if (
      c.t >= round.startTime &&
      c.t <= round.endTime &&
      (stated === null || c.cost > stated)
    )
      stated = c.cost;
  return stated;
}

/**
 * What the spell costs this unit, in mana: the official row
 * (`manaCostForCast`: a PERCENTAGE row is that share of `BASE_MANA`,
 * 250,000 — never of the reading's max; GH #129 / T17, user ruling Q3), and
 * — FT F09, 2026-10-11 — for a percentage row the cost the unit's own cast
 * rows of that spell state in the round, when one does
 * (`statedManaCostInRound`; it states `pct × 250,000` on every such row
 * measured, so the two agree and the stated one only guards a stale table).
 *
 * Before T17 an unpressed spell was priced `pct × max`, and max is above
 * base on most healers (3282debd: Divine Toll printed `8.2k`, base prices it
 * 7,500). A flat row is left alone. No official row → null: the logged cost
 * does not create a gate where there was none. A reduction on the caster is
 * in neither number (`BASE_MANA`'s note).
 */
const costFor = (
  unit: Pick<ICombatUnit, "spec" | "spellCastEvents">,
  spellId: string,
  round?: { startTime: number; endTime: number },
  base?: number,
) => {
  const spec = String(unit.spec ?? "");
  const official = manaCostForCast(spellId, spec, base);
  if (official === null || !round || !manaCostIsPercentage(spellId, spec))
    return official;
  return statedManaCostInRound(unit, spellId, round) ?? official;
};

// A price is a resource fact, not permission to accuse. Pending a ruling,
// no newly inferred discount can reverse an existing mana exemption.
type ManaUse = "fact" | "accusation";
export function manaPrice(
  unit: ICombatUnit,
  id: string,
  round?: { startTime: number; endTime: number },
  use: ManaUse = "fact",
  // Verification may infer base from log rows independently. A receipt
  // applies only to sources requiring separate raw event evidence.
  evidence?: { base?: number; provenAura?: string; debit?: ManaDebit },
) {
  const nominal = costFor(unit, id, round, evidence?.base);
  if (nominal === null || nominal <= 0) return null;
  const discounts = manaDiscounts(unit, id, round, evidence?.provenAura, evidence?.debit);
  const at = (ms: number) => {
    let amount = nominal;
    for (const d of discounts) if (d.from <= ms && ms < d.to) amount *= (100 + d.pct) / 100;
    return Math.max(0, Math.round(amount));
  };
  return {
    nominal,
    at,
    required: (ms: number) =>
      use === "accusation" ? Math.max(nominal, at(ms)) : at(ms),
    boundaries:
      use === "accusation"
        ? []
        : discounts
            .flatMap((d) => [d.from, d.to])
            .filter(Number.isFinite)
            .sort((a, b) => a - b),
  };
}

/**
 * "Could the unit pay for this spell's mana at `tMs`" — the ONE affordability
 * predicate (triage 2026-09-29 F-H6 × res-readiness F-C3, user ruling
 * 2026-09-30, res R2 = A). The reading is `manaReadingAt` (the [MANA]
 * sampler); the cost is `manaPrice` — the official or stated nominal
 * amount adjusted for verified talents and active matching auras. Null = unknown (no cost row, or no reading): callers must not
 * gate on it. [RES] (res F-C3) keeps an unaffordable cooldown `rdy` and
 * annotates it with `mana` / `cost`. Innervate (29166, effect 18680) restores
 * mana periodically. Only a reading can establish that the tick has landed.
 * This is the end of the queried millisecond, not the state before a
 * particular press. An own SUCCESS still shows the pre-debit balance:
 * subtract at most its stated mana cost, priced at the cast, only if it is the selected sample.
 */
export function affordableAt(
  unit: ICombatUnit,
  spellId: string,
  tMs: number,
  fallback?: ManaFallback,
  /** Bounds for the unit's stated cast costs in this round. */
  combat?: { startTime: number; endTime: number },
): { affordable: boolean; mana: number | null; cost: number } | null {
  const cost = manaPrice(unit, spellId, combat)?.at(tMs);
  if (cost === undefined) return null;
  // Null result = undecidable. Null mana alone = both possible balances
  // imply the same verdict but neither amount is an observed balance.
  const query: PaymentQuery = { round: combat, cost };
  const r = manaReadingAt(unit, tMs, fallback, HP_SAMPLE_RADIUS_MS, "payment", query);
  if (!r) return null;
  return { affordable: r.current >= cost, mana: query.uncertainBalance ? null : r.current, cost };
}

/**
 * The stretches of [fromMs, toMs] the unit could NOT pay for `spellId`: from
 * a mana sample under the cost to the next sample (the reading holds until
 * it changes) — the same cost, samples and comparison as `affordableWithin`.
 * Empty when unknown (no cost row, no sample): no gate.
 * fact3 D12 (20e0f243 5:57): the priest's Guardian Spirit was "free to cast
 * 2.2 s" while 169 mana sat under its 2.3k cost.
 */
export function unaffordableIntervals(
  unit: ICombatUnit,
  spellId: string,
  fromMs: number,
  toMs: number,
  fallback?: ManaFallback,
  combat?: { startTime: number; endTime: number },
  use: ManaUse = "fact",
): Array<{ from: number; to: number }> {
  const price = manaPrice(unit, spellId, combat, use);
  if (!price) return [];
  // the reading in force at the window's start too
  const samples = timedManaSamplesWithin(unit, fromMs - 5000, toMs, fallback);
  const out: Array<{ from: number; to: number }> = [];
  for (let i = 0; i < samples.length; i++) {
    const smp = samples[i]!;
    const next = samples[i + 1]?.ms ?? toMs;
    if (next <= fromMs) continue;
    let from = Math.max(fromMs, smp.ms);
    const initial = out.length;
    for (const to of [...price.boundaries, next]) {
      if (to <= from || to > next) continue;
      if (smp.current < price.required(from)) {
        const prev = out.at(-1);
        if (out.length > initial && prev && prev.to === from) prev.to = to;
        else out.push({ from, to });
      }
      from = to;
    }
  }
  return out;
}

/**
 * Window form: an in-window sample must cover the price at observation
 * or at a price change before the next sample (F-H6: [t, t + CD_HOARD_RESPONSE_S]
 * — the player could have waited a second for the mana). Same cost, same
 * sample sources, same comparison. Null = unknown (no cost row or no sample
 * in the window): no gate.
 */
export function affordableWithin(
  unit: ICombatUnit,
  spellId: string,
  fromMs: number,
  toMs: number,
  fallback?: ManaFallback,
  /** Bounds for the unit's stated cast costs in this round. */
  combat?: { startTime: number; endTime: number },
  use: ManaUse = "fact",
): boolean | null {
  const price = manaPrice(unit, spellId, combat, use);
  if (!price) return null;
  const samples = timedManaSamplesWithin(unit, fromMs, toMs, fallback);
  if (!samples.length) return null;
  return samples.some(
    (s, i) =>
      s.current >= price.required(s.ms) ||
      price.boundaries.some(
        (ms) =>
          s.ms < ms &&
          ms <= toMs &&
          ms < (samples[i + 1]?.ms ?? Infinity) &&
          s.current >= price.required(ms),
      ),
  );
}
