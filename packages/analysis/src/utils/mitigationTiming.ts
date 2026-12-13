import {
  type AtomicArenaCombat,
  CombatUnitReaction,
  type ICombatUnit,
  type IHpEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { abilityProfile } from "../data/abilityProfile";
import { resolveMitigation } from "../data/mitigationComponents";
import { MITIGATION_TABLE } from "../data/mitigationData";
import { OFF_GCD_SPELL_IDS, ON_GCD_SPELL_IDS } from "../data/offGcdGenerated";
import { getEnglishSpellName } from "../data/spellEffectData";
import { schoolLockedBy, spellSchoolMask } from "../data/spellSchools";
import { buildAuraIntervals } from "./auraIntervals";
import { buffFullDurationForCaster } from "./buffDuration";
import { controlRestrictsSpell } from "./controlLifecycle";
import { cooldownMayReturnEarlyFor, unitCooldownOf } from "./cooldowns";
import { specToString } from "./cooldowns";
import {
  hitSchoolId,
  isDeferredTickId,
  isRedistributedDamageRow,
} from "./incomingPressure";
import { makeReplayControl } from "./replayControl";
import { isResyncBatchAt } from "./resyncBatch";
import { buildRosterSides, isSameSideSource } from "./rosterSide";
import { roundEndMs } from "./roundEnd";
import { vitalTimeline } from "./roundState";
import { isInstantCast, isSchoolLockableCast } from "./spellMechanics";

type Window = { from: number; to: number };
interface Hit {
  at: number;
  amount: number;
  base: number;
  school: number;
  line: number;
  clean: boolean;
  legacyEligible?: boolean;
}
interface Vitals {
  hp: number | null;
  maxHp: number | null;
  dead: boolean;
  sampleMs: number | null;
}

export interface MitigationDamageEvidence {
  baseAmount: number;
  school: number;
  eligible: boolean;
}

export interface MitigationTimingOptions {
  /** Optional older-archive adapter. A missing row in a supplied reader
   * stays unverified. Recent parsed reports carry the same evidence. */
  damageEvidence?: (hit: IHpEvent) => MitigationDamageEvidence | undefined;
  /** A bounded earlier end or sampling grid for deterministic replay. */
  endMs?: number;
  players?: readonly ICombatUnit[];
  sampleAt?: (unitId: string, atMs: number) => Vitals | undefined;
  /** The corpus backtest requires independently logged pre-reduction values.
   * Older reports may still show a labeled conditional estimate. */
  includeEstimates?: boolean;
}
const shifts = [-2000, -1000, 1000, 2000];
const baselineTolerance = 0.15;
const inside = (window: Window, t: number) => t > window.from && t < window.to;
const shift = (w: Window, movement: number): Window => ({
  from: w.from + movement,
  to: w.to + movement,
});
const counter = (counts: Record<string, number>, name: string) => {
  counts[name] = (counts[name] ?? 0) + 1;
};
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

export function checkObserved(
  hits: readonly Hit[],
  actual: Window,
  factor: number,
) {
  const schoolClass = (h: Hit) => (h.school === 1 ? "physical" : "magic");
  const groups = new Map<string, number[]>();
  for (const h of hits) {
    if (!h.clean || (h.at >= actual.from && h.at <= actual.to)) continue;
    const key = schoolClass(h);
    const ratios = groups.get(key) ?? [];
    ratios.push(h.amount / h.base);
    groups.set(key, ratios);
  }
  const neutral = new Map(
    [...groups]
      .filter(([, values]) => values.length >= 5)
      .map(([key, values]) => [key, median(values)]),
  );
  let n = 0,
    observed = 0,
    predicted = 0,
    error = 0,
    errorNoWall = 0;
  for (const h of hits) {
    const ratio = neutral.get(schoolClass(h));
    if (!h.clean || !inside(actual, h.at) || ratio === undefined) continue;
    const noWall = h.base * ratio;
    const withWall = noWall * factor;
    n++;
    observed += h.amount;
    predicted += withWall;
    error += Math.abs(withWall - h.amount);
    errorNoWall += Math.abs(noWall - h.amount);
  }
  if (n < 3 || observed <= 0) return undefined;
  return {
    n,
    observed,
    predicted,
    wape: error / observed,
    nullWape: errorNoWall / observed,
    error,
    errorNoWall,
  };
}

/** Retain the actual per-hit amount as the starting point. The separate
 * checkObserved backtest uses independently logged base amounts. */
export function pressureDelta(
  hits: readonly Hit[],
  actual: Window,
  replacement: Window,
  factor: number,
) {
  let n = 0,
    unknown = 0,
    lostProtection = 0,
    gainedProtection = 0;
  const events: { at: number; delta: number; line: number }[] = [];
  const boundaries = [actual.from, actual.to, replacement.from, replacement.to];
  if (actual.from === replacement.from && actual.to === replacement.to)
    return { n, unknown, delta: 0, lostProtection, gainedProtection, events };
  for (const h of hits) {
    if (boundaries.includes(h.at)) {
      unknown++;
      continue;
    }
    const was = inside(actual, h.at);
    const would = inside(replacement, h.at);
    if (was === would) continue;
    if (!h.clean) {
      unknown++;
      continue;
    }
    n++;
    const value = was ? h.amount * (1 / factor - 1) : h.amount * (1 - factor);
    if (was) lostProtection += value;
    else gainedProtection += value;
    events.push({ at: h.at, line: h.line, delta: was ? value : -value });
  }
  return {
    n,
    unknown,
    delta: lostProtection - gainedProtection,
    lostProtection,
    gainedProtection,
    events,
  };
}

export function availabilityWindow(
  candidate: number,
  original: number,
  previous: number | undefined,
  next: number | undefined,
  recovery: number,
  mutable: boolean,
) {
  const priorConflict =
    previous !== undefined && candidate - previous < recovery;
  const nextConflict = next !== undefined && next - candidate < recovery;
  if (priorConflict || nextConflict)
    return mutable ? "uncertain" : "cooldown-conflict";
  if (candidate < original && previous === undefined) return "uncertain";
  if (mutable && next !== undefined) return "uncertain";
  return "modeled";
}

function readHits(
  start: number,
  end: number,
  u: ICombatUnit,
  sides: ReturnType<typeof buildRosterSides>,
  evidence: MitigationTimingOptions["damageEvidence"],
) {
  const hits: Hit[] = [];
  for (const d of u.damageIn) {
    const at = d.timestamp;
    if (
      at < start ||
      at > end ||
      d.srcUnitId === u.id ||
      isSameSideSource(
        u,
        d.srcUnitId,
        d.srcUnitFlags,
        sides,
        d.destUnitFlags,
      ) ||
      isRedistributedDamageRow(u, d, sides) ||
      isDeferredTickId(d.spellId)
    )
      continue;
    const line = d.logLine.lineIndex;
    const amount = Math.abs(d.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const school = Number(hitSchoolId(d)) || 0;
    const fromLog = evidence?.(d);
    const stored = !evidence ? d.mitigationBaseAmount : undefined;
    const base = fromLog?.baseAmount ?? stored ?? 0;
    const clean =
      (fromLog?.school ?? school) > 0 &&
      Number.isFinite(base) &&
      base > 0 &&
      (fromLog?.eligible ?? (!evidence && stored != null));
    hits.push({
      at,
      amount,
      line: line ?? -1,
      clean,
      legacyEligible:
        !evidence &&
        stored === undefined &&
        school > 0 &&
        !d.crit &&
        !d.absorbed,
      base,
      school: fromLog?.school ?? school,
    });
  }
  return hits;
}

function pairedWall(
  u: ICombatUnit,
  cast: ICombatUnit["spellCastEvents"][number],
  intervals: ReturnType<typeof buildAuraIntervals>,
  start: number,
) {
  const id = cast.spellId;
  if (!id || !MITIGATION_TABLE[id] || !isInstantCast(id)) return undefined;
  if (
    cast.destUnitId &&
    cast.destUnitId !== u.id &&
    cast.destUnitId !== "0000000000000000"
  )
    return undefined;
  const profile = abilityProfile(id);
  if (
    profile.absorbs ||
    profile.healsSelf ||
    profile.healsOthers ||
    profile.healingReceivedPct ||
    profile.immuneSchools ||
    profile.immuneMechanics?.length ||
    profile.dealsDamage ||
    profile.moveSpeedPct
  )
    return undefined;
  const application = u.auraEvents.find(
    (a) =>
      a.spellId === id &&
      a.destUnitId === u.id &&
      a.srcUnitId === u.id &&
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      a.timestamp >= cast.timestamp - 50 &&
      a.timestamp <= cast.timestamp + 350,
  );
  if (!application || isResyncBatchAt(u, application.timestamp))
    return undefined;
  const duration = buffFullDurationForCaster(id, u, application.timestamp);
  const actual = intervals.find(
    (iv) =>
      iv.srcUnitId === u.id &&
      !iv.inferredStart &&
      iv.spellId === id &&
      Math.abs(start + iv.fromS * 1000 - application.timestamp) <= 1,
  );
  if (
    !actual ||
    !duration ||
    !actual.toRow ||
    actual.inferredEnd ||
    Math.abs((actual.toS - actual.fromS - duration) * 1000) > 450
  )
    return undefined;
  const priced = resolveMitigation(id, {
    carrierIsCaster: true,
    caster: u,
    atMs: application.timestamp,
    application: { sourceId: u.id, targetId: u.id },
  });
  const comp = priced?.components[0];
  if (
    !priced ||
    priced.positional ||
    priced.unresolved.length ||
    priced.components.length !== 1 ||
    !comp ||
    comp.kind !== "pct" ||
    comp.schoolMask !== 127 ||
    comp.pctMin <= 0 ||
    comp.pctMin >= 100 ||
    comp.pctMin !== comp.pctMax
  )
    return undefined;
  return {
    id,
    actual,
    from: application.timestamp,
    to: actual.toRow.ms,
    factor: 1 - comp.pctMin / 100,
    appLine: application.logLine.lineIndex ?? null,
    endLine: actual.toRow.lineIndex,
  };
}

/** Read-only self-wall timing sensitivity. The alternative never changes
 * observed attacks or actions. Initialize analysis data before use. */
export function analyzeMitigationTiming(
  combat: AtomicArenaCombat,
  options: MitigationTimingOptions = {},
) {
  const { startTime: start, units } = combat;
  const players =
    options.players ??
    Object.values(units).filter(
      (u) =>
        u.info &&
        (u.reaction === CombatUnitReaction.Friendly ||
          u.reaction === CombatUnitReaction.Hostile),
    );
  const casterMap = new Map(Object.values(units).map((u) => [u.id, u]));
  const sides = buildRosterSides(casterMap.values());
  const end = Math.min(roundEndMs(combat), options.endMs ?? Infinity);
  const allowEstimate = options.includeEstimates ?? !options.damageEvidence;
  const counts: Record<string, number> = {};
  const results = [];
  let checkedHits = 0,
    checkedDamage = 0,
    withError = 0,
    withoutError = 0;
  for (const u of players) {
    const casts = u.spellCastEvents.filter(
      (e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    );
    const walls = casts.filter(
      (e) =>
        e.timestamp >= start &&
        e.timestamp < end &&
        !!MITIGATION_TABLE[e.spellId!],
    );
    if (!walls.length) continue;
    const sampleAt = options.sampleAt
      ? (ms: number) => options.sampleAt?.(u.id, ms)
      : vitalTimeline(u);
    counts.actualWallCasts = (counts.actualWallCasts ?? 0) + walls.length;
    const intervals = buildAuraIntervals(u, combat, casterMap);
    const active = intervals.filter((iv) => MITIGATION_TABLE[iv.spellId]);
    const hits = readHits(start, end, u, sides, options.damageEvidence);
    const controlAt = makeReplayControl(
      combat,
      u,
      players.filter((p) => sides.get(p.id) !== sides.get(u.id)),
    );
    for (const cast of walls) {
      const wall = pairedWall(u, cast, intervals, start);
      if (!wall) {
        counter(counts, "unsupportedEffectOrPair");
        continue;
      }
      counter(counts, "paired");
      const isolated = hits.map((h) => {
        const overlaps = active.some(
          (iv) =>
            iv !== wall.actual &&
            start + iv.fromS * 1000 <= h.at &&
            h.at <= start + iv.toS * 1000,
        );
        return {
          ...h,
          clean: h.clean && !overlaps,
          legacyEligible: h.legacyEligible && !overlaps,
        };
      });
      const base = checkObserved(isolated, wall, wall.factor);
      if (!base) {
        counter(counts, "insufficientBaselineHits");
        if (!allowEstimate || !isolated.some((h) => h.legacyEligible)) continue;
      } else {
        counter(counts, "baselineChecked");
        checkedHits += base.n;
        checkedDamage += base.observed;
        withError += base.error;
        withoutError += base.errorNoWall;
        if (base.wape > baselineTolerance || base.wape > base.nullWape) {
          counter(counts, "baselineDidNotReconcile");
          continue;
        }
        counter(counts, "baselinePassed");
      }
      const timedHits = base
        ? isolated
        : isolated.map((h) => ({
            ...h,
            clean: h.clean || h.legacyEligible === true,
          }));
      const variants = [];
      const cd = unitCooldownOf(u, wall.id);
      const same = casts.filter((row) => row.spellId === wall.id);
      const previous = same
        .filter((row) => row.timestamp < cast.timestamp)
        .at(-1)?.timestamp;
      const next = same.find(
        (row) => row.timestamp > cast.timestamp,
      )?.timestamp;
      const school = spellSchoolMask(wall.id);

      for (const movement of shifts) {
        const at = cast.timestamp + movement;
        if (at < start || at >= end) {
          counter(counts, "outOfRound");
          continue;
        }
        const sample = sampleAt(at);
        if (
          !sample ||
          sample.dead ||
          sample.hp === null ||
          sample.hp === 0 ||
          sample.sampleMs === null ||
          at - sample.sampleMs > 1500
        ) {
          counter(counts, "missingOrDeadAtCandidate");
          continue;
        }
        const control = controlAt(at, "review");
        const blockers = control.controls.filter(
          (a) => controlRestrictsSpell(a.id, u, wall.id, true) === true,
        );
        const locks = control.locks.filter(
          (l) =>
            school !== undefined &&
            isSchoolLockableCast(wall.id) &&
            schoolLockedBy(school, l.schoolMask),
        );
        if (blockers.length || locks.length || control.casting) {
          counter(counts, "controlLockOrExistingCast");
          continue;
        }
        // Unknown GCD classification is not read as off-GCD. A 1.5 s
        // clear slot on each side preserves the other observed cast rows.
        if (
          !OFF_GCD_SPELL_IDS.has(wall.id) &&
          (!ON_GCD_SPELL_IDS.has(wall.id) ||
            [...casts, ...(u.castStartEvents ?? [])].some(
              (row) =>
                row !== cast &&
                row.spellId !== wall.id &&
                Math.abs(row.timestamp - at) < 1500 &&
                !OFF_GCD_SPELL_IDS.has(row.spellId!),
            ))
        ) {
          counter(counts, "otherActionOrUnpricedGcd");
          continue;
        }
        const status =
          cd?.charges === 1 && cd.cooldownSeconds > 0
            ? availabilityWindow(
                at,
                cast.timestamp,
                previous,
                next,
                cd.cooldownSeconds * 1000,
                cooldownMayReturnEarlyFor(u, wall.id) || !cd.talentsKnown,
              )
            : "uncertain";
        if (status === "cooldown-conflict") {
          counter(counts, "cooldownConflict");
          continue;
        }
        const replacement = shift(wall, movement);
        // A second same-source application cannot be kept unchanged when
        // the moved application runs into it or into a dispel on the old one.
        if (
          active.some(
            (iv) =>
              iv !== wall.actual &&
              iv.spellId === wall.id &&
              iv.srcUnitId === u.id &&
              start + iv.fromS * 1000 < replacement.to &&
              start + iv.toS * 1000 > replacement.from,
          )
        ) {
          counter(counts, "overlappingOwnApplication");
          continue;
        }
        const outcome = pressureDelta(
          timedHits,
          wall,
          replacement,
          wall.factor,
        );
        const low = Math.min(wall.from, replacement.from),
          high = Math.max(wall.to, replacement.to);
        const excludedAbsorbs = (u.absorbsIn ?? []).filter(
          (a) =>
            a.timestamp >= low &&
            a.timestamp <= high &&
            inside(wall, a.timestamp) !== inside(replacement, a.timestamp),
        );
        const excluded = outcome.unknown + excludedAbsorbs.length;
        if (!outcome.n || Math.abs(outcome.delta) < 1) {
          counter(counts, "noMeasuredDelta");
          continue;
        }
        counter(counts, base ? "verifiedVariants" : "estimatedVariants");
        counter(counts, "variants");
        counter(
          counts,
          status === "modeled" ? "modeledReadiness" : "unknownReadiness",
        );
        variants.push({
          at,
          movement,
          status,
          ...outcome,
          excluded,
          hp: sample.hp,
          maxHp: sample.maxHp,
          sampleMs: sample.sampleMs,
          nextPress: next ?? null,
        });
      }
      if (variants.length)
        results.push({
          unit: u.name,
          unitId: u.id,
          spec: specToString(u.spec),
          id: wall.id,
          name: getEnglishSpellName(wall.id, cast.spellName),
          logName: cast.spellName,
          at: cast.timestamp,
          line: cast.logLine.lineIndex ?? null,
          appLine: wall.appLine,
          endLine: wall.endLine,
          factor: wall.factor,
          from: wall.from,
          to: wall.to,
          baseline: base ?? null,
          variants,
        });
    }
  }
  return {
    counts,
    results,
    checkedHits,
    checkedDamage,
    withError,
    withoutError,
  };
}
export type MitigationTimingReport = ReturnType<typeof analyzeMitigationTiming>;
