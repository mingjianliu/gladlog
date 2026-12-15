import { FORM_COOLDOWN_BUFF_BY_CAST_ID } from "@gladlog/analysis/src/data/druidForms";
import {
  selfAuraUpAt,
  TIME_SPIRAL_FREE_PRESSES,
  UNPRICED_COOLDOWN_TALENTS,
  upToCooldownPctFor,
} from "@gladlog/analysis/src/data/talentScriptedCooldowns";
import { FORM_COOLDOWN_BUFF_PAIR_MS } from "@gladlog/analysis/src/utils/castPress";
import {
  CD_INSTANT_SLACK_S,
  cdMaybeAvailableAt,
  chargeStateAt,
  COOLDOWN_ON_DISPEL_IDS,
  cooldownEntryExactAt,
  cooldownMayReturnEarlyFor,
  earliestCooldownSecondsFor,
  lockCastsOf,
  ownShortestRecast,
  unitCooldownEntry,
  unitCooldownOf,
  unitHoldsScriptedTalent,
  warpClock,
} from "@gladlog/analysis/src/utils/cooldowns";
import type { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import {
  isResyncBatchAt,
  RESYNC_BATCH_SPAN_MS,
} from "@gladlog/analysis/src/utils/resyncBatch";
import {
  isLoadoutFullyResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { openingSide } from "./actionOpening";

type Reading = ReturnType<ReturnType<typeof makeReplayCooldown>>[number];
type Entry = NonNullable<ReturnType<typeof unitCooldownEntry>>;
type Result = {
  state: "supported" | "restricted" | "unknown";
  code: string;
  reason: string;
  refs: string[];
};

const GAP_ALLOWANCE_S = 2;
const FLOOR_ALLOWANCE_FRACTION = 0.2;

function rowTime(row: {
  timestamp?: number;
  logLine?: { timestamp?: number };
}) {
  return row?.logLine?.timestamp ?? row?.timestamp ?? Infinity;
}

type TimedRow = Parameters<typeof rowTime>[0];
const rowLists = new WeakMap<
  ICombatUnit,
  Array<{ key: string; rows: TimedRow[]; ordered: boolean }>
>();
function prefixUnit(unit: ICombatUnit, beforeMs: number): ICombatUnit {
  let lists = rowLists.get(unit);
  if (!lists) {
    lists = Object.entries(unit).flatMap(([key, rows]) =>
      Array.isArray(rows)
        ? [
            {
              key,
              rows,
              ordered: rows.every(
                (row, i) => !i || rowTime(rows[i - 1]) <= rowTime(row),
              ),
            },
          ]
        : [],
    );
    rowLists.set(unit, lists);
  }
  const result = { ...unit };
  for (const { key, rows, ordered } of lists) {
    let clipped: TimedRow[];
    if (!ordered) clipped = rows.filter((row) => rowTime(row) < beforeMs);
    else {
      let lo = 0;
      let hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (rowTime(rows[mid]!) < beforeMs) lo = mid + 1;
        else hi = mid;
      }
      clipped = lo === rows.length ? rows : rows.slice(0, lo);
    }
    (result as unknown as Record<string, unknown>)[key] = clipped;
  }
  return result;
}

// Common snapshots are reused across actors and spells. Retaining a whole
// round for every sample would keep all of its event arrays and ledger caches.
const snapshots = new WeakMap<
  AtomicArenaCombat,
  Map<number, AtomicArenaCombat>
>();
function prefixCombat(combat: AtomicArenaCombat, beforeMs: number) {
  let cache = snapshots.get(combat);
  if (!cache) snapshots.set(combat, (cache = new Map()));
  const cached = cache.get(beforeMs);
  if (cached) return cached;
  const units = Object.fromEntries(
    Object.entries(combat.units).map(([id, unit]) => [
      id,
      prefixUnit(unit, beforeMs),
    ]),
  );
  const endTime = beforeMs - 1;
  const prefix = {
    ...combat,
    endTime,
    durationInSeconds: (endTime - combat.startTime) / 1000,
    units,
    rawLines: [],
  };
  cache.set(beforeMs, prefix);
  if (cache.size > 16) cache.delete(cache.keys().next().value!);
  return prefix;
}

function knownFloor(unit: ICombatUnit, id: string) {
  const base = unitCooldownOf(unit, id);
  if (!base || !base.talentsKnown || base.cooldownSeconds <= 0)
    return undefined;
  const corpus = earliestCooldownSecondsFor(
    id,
    unit.spec,
    base.cooldownSeconds,
    base.unhastedCooldownSeconds,
  );
  const pct = upToCooldownPctFor(id, (t) => unitHoldsScriptedTalent(unit, t));
  const known = pct ? base.cooldownSeconds * (1 - pct / 100) : undefined;
  const floor = Math.min(corpus ?? Infinity, known ?? Infinity);
  if (Number.isFinite(floor) && floor < base.cooldownSeconds)
    return {
      floor,
      capacity: base.charges,
      source: "validated corpus / stated maximum",
    };
  // The caller already observed variable replay. With no corpus floor,
  // retain a lower-bound model only where the existing predicate identifies
  // a dynamic ledger rule. The prefix ledger reads those rules and all
  // real resets/reductions before the safety margin is applied.
  return cooldownMayReturnEarlyFor(unit, id)
    ? {
        floor: base.cooldownSeconds,
        capacity: base.charges,
        source: "static base and registered effects",
      }
    : undefined;
}

/** An optimistic, deliberately shortened clock. Observed reductions are
 * credited in addition to the corpus floor, even if the floor's training
 * rounds already contained those reductions. This can withhold a negative
 * answer but cannot make the optimized clock end later. */
export function variableLowerBound(
  entry: Entry,
  baseFloorS: number,
  queryS: number,
  assumeFullAt = 0,
): { remainingS: number; floorS: number } | undefined {
  // Grants and free releases require a separate proof of consumption.
  const spending = lockCastsOf(entry).filter(
    (c) => c.timeSeconds >= assumeFullAt,
  );
  if (
    !spending.length ||
    spending.some(
      (c) =>
        c.timedAtLatest ||
        c.freeRecast ||
        c.freeRecastUntil !== undefined ||
        c.bonusChargeHeld ||
        c.bonusChargeSpent ||
        c.unreleased,
    )
  )
    return undefined;
  const cap = entry.charges ?? 1;
  let observed = ownShortestRecast(entry, queryS)?.gapSeconds ?? Infinity;
  if (cap > 1)
    for (let i = cap; i < spending.length; i++)
      observed = Math.min(
        observed,
        spending[i]!.timeSeconds - spending[i - cap]!.timeSeconds,
      );
  const floorS = Math.min(
    baseFloorS,
    entry.earliestCooldownSeconds ?? Infinity,
    observed,
  );
  const accelerated =
    floorS - Math.max(GAP_ALLOWANCE_S, floorS * FLOOR_ALLOWANCE_FRACTION);
  if (accelerated <= 0 || cdMaybeAvailableAt(entry, queryS)) return undefined;

  const effects = entry.chargeEffects?.reductions?.length
    ? entry.chargeEffects.reductions
    : spending.flatMap((c) => [
        ...(c.reductions ?? []),
        ...(c.idleCreditSeconds
          ? [{ atSeconds: c.timeSeconds, seconds: c.idleCreditSeconds }]
          : []),
        ...(c.cooldownSecondsOverride !== undefined &&
        !c.reductions &&
        !c.idleCreditSeconds
          ? [
              {
                atSeconds: c.timeSeconds,
                seconds: Math.max(
                  0,
                  entry.cooldownSeconds - c.cooldownSecondsOverride,
                ),
              },
            ]
          : []),
      ]);
  // Exact per-press durations can also represent a snapshot rather than an
  // event. Give any shorter priced press the earliest of both readings.
  const minPrice = Math.min(
    accelerated,
    ...spending.map((c) => c.cooldownSecondsOverride ?? Infinity),
  );
  if (minPrice <= 0) return undefined;
  const { tau } = warpClock(
    (entry.rateWindows ?? []).filter(
      (w) => w.mult > 1 && w.fromSeconds < queryS,
    ),
  );
  const now = tau(queryS);
  const state = chargeStateAt(
    spending.map((c) => tau(c.timeSeconds)),
    minPrice,
    cap,
    now,
    {
      idleCapSeconds: entry.chargeEffects?.idleCapSeconds,
      reductions: effects
        .filter((r) => r.atSeconds < queryS)
        .map((r) => ({ ...r, atSeconds: tau(r.atSeconds) }))
        .sort((a, b) => a.atSeconds - b.atSeconds),
    },
  );
  return state.charges === 0 &&
    Number.isFinite(state.nextRecharge) &&
    state.nextRecharge > now
    ? { remainingS: state.nextRecharge - now, floorS }
    : undefined;
}

// Errors here mean "predicted seconds still on the clock immediately
// before a real recast". These are empirical tolerances for the offline
// experiment, not game rules. Key on spec AND stock. Never extrapolate to
// another talent bank or a possible external movement charge.
const tolerances = new Map<string, number>([
  ["256/33206/2", 3],
  ["1468/357170/2", 2],
  ["257/2050/2", 6],
  ["270/116849/1", 2],
  ["71/107574/1", 2],
  ["72/107574/1", 2],
  ["62/235450/2", 2],
  ["63/235313/2", 9],
  ["64/11426/2", 8],
  ["62/1953/2", 11],
  ["63/1953/2", 13],
  ["64/1953/2", 3],
  ["269/109132/3", 3],
  ["65/190784/2", 4],
  ["70/190784/2", 4],
  ["256/121536/3", 2],
  ["257/121536/3", 2],
]);
export function empiricalWait(
  spec: string,
  entry: Entry,
  remainingS: number,
  hasEvoker: boolean,
) {
  const id = entry.spellId;
  const tolerance = tolerances.get([spec, id, entry.charges ?? 1].join("/"));
  if (
    !tolerance ||
    !Number.isFinite(remainingS) ||
    remainingS <= tolerance ||
    remainingS > entry.cooldownSeconds + 0.5 ||
    (hasEvoker &&
      Object.values(TIME_SPIRAL_FREE_PRESSES).some((g) =>
        g.spellIds.includes(id),
      )) ||
    entry.casts.some(
      (c) =>
        c.freeRecast ||
        c.freeRecastUntil !== undefined ||
        c.unreleased ||
        c.timedAtLatest ||
        c.bonusChargeHeld ||
        c.bonusChargeSpent,
    )
  )
    return;
  return tolerance;
}

// Form re-entry shares the activation's spell id. Until the press-paired
// Incarnation buff has actually ended a running timer cannot deny the shift.
// A later free activation (Reforestation) can open that opportunity again.
function closedFormRefs(
  unit: ICombatUnit,
  id: string,
  carrier: string,
  spendMs: number,
  ms: number,
) {
  const rows = unit.auraEvents.filter(
    (a) =>
      a.destUnitId === unit.id &&
      (a.spellId === carrier || a.spellId === id) &&
      a.timestamp >= spendMs - FORM_COOLDOWN_BUFF_PAIR_MS &&
      a.timestamp <= ms,
  );
  const applied = rows.find(
    (a) =>
      a.spellId === carrier &&
      a.srcUnitId === unit.id &&
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      Math.abs(a.timestamp - spendMs) <= FORM_COOLDOWN_BUFF_PAIR_MS,
  );
  const end = rows
    .filter(
      (a) =>
        a.spellId === carrier &&
        a.srcUnitId === unit.id &&
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED,
    )
    .sort((a, b) => a.timestamp - b.timestamp)
    .at(-1);
  if (
    !applied ||
    !end ||
    applied.logLine.lineIndex == null ||
    end.logLine.lineIndex == null ||
    end.timestamp <= Math.max(spendMs, applied.timestamp) ||
    ms - end.timestamp <= CD_INSTANT_SLACK_S * 1000 ||
    isResyncBatchAt(unit, applied.timestamp) ||
    isResyncBatchAt(unit, end.timestamp) ||
    rows.some(
      (a) =>
        a.timestamp >= end.timestamp &&
        a.logLine.event !== LogEvent.SPELL_AURA_REMOVED,
    )
  )
    return;
  return ["L" + applied.logLine.lineIndex, "L" + end.logLine.lineIndex];
}

export function buildVariableProbe(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
) {
  const loadout = talentsOf(unit);
  const known =
    !!loadout?.some((t) => t?.count) &&
    isLoadoutFullyResolved(Number(unit.spec), loadout);
  const base = new Map<string, ReturnType<typeof knownFloor>>();
  const evokers = Object.values(combat.units).filter((u) =>
    ["1467", "1468", "1473"].includes(String(u.spec)),
  );
  return (
    id: string,
    ms: number,
    past: ISpellEvent | undefined,
    read: Reading,
    cleanSince: number | null,
  ): Result | undefined => {
    if (
      !known ||
      read.state !== "unknown" ||
      read.basis !== "recovery can vary; exact time unobserved" ||
      read.nextPressMs != null ||
      !past ||
      past.srcUnitId !== unit.id ||
      past.spellId !== id ||
      past.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      past.timestamp !== read.pressMs ||
      past.logLine.lineIndex == null ||
      past.timestamp < combat.startTime ||
      ms <= past.timestamp + RESYNC_BATCH_SPAN_MS ||
      ms > combat.endTime ||
      cleanSince === null ||
      cleanSince > past.timestamp ||
      isResyncBatchAt(unit, past.timestamp)
    )
      return undefined;
    if (!base.has(id)) base.set(id, knownFloor(unit, id));
    const price = base.get(id);
    const capacity = price?.capacity ?? unitCooldownOf(unit, id)?.charges ?? 1;
    const completeStock = capacity <= 1 || cleanSince <= combat.startTime;
    const prefix = prefixCombat(combat, ms);
    const actor = prefix.units[unit.id];
    if (!actor) return undefined;
    const entry = unitCooldownEntry(actor, prefix, id);
    if (!entry || entry.neverUsed || entry.isProcOnly) return undefined;
    const queryS = (ms - combat.startTime) / 1000;
    const anchor = entry.casts.at(-1);
    if (
      !anchor ||
      anchor.timedAtLatest ||
      (anchor.unreleased &&
        // The ledger also calls interrupted empower holds "unreleased".
        // Only accept a failed-to-cleanse press after the entire dispel
        // pairing interval, with no history gap or unresolved stock.
        (!COOLDOWN_ON_DISPEL_IDS.has(id) ||
          !anchor.freeRecast ||
          anchor.cooldownSecondsOverride !== 0 ||
          cleanSince !== combat.startTime ||
          ms - past.timestamp <= CD_INSTANT_SLACK_S * 1000 ||
          actor.actionOut.some(
            (row) =>
              row.logLine.event === LogEvent.SPELL_DISPEL &&
              row.spellId === id &&
              Math.abs(row.logLine.timestamp - past.timestamp) <=
                CD_INSTANT_SLACK_S * 1000,
          ))) ||
      Math.round(anchor.timeSeconds * 1000) + combat.startTime !==
        past.timestamp
    )
      return undefined;
    const reductions =
      entry.chargeEffects?.reductions ??
      entry.casts.flatMap((c) => c.reductions ?? []);
    const refs = [
      `${unit.id}@${past.timestamp}/${id}`,
      `L${past.logLine.lineIndex}`,
      `${unit.id}@${ms}/${id}`,
      ...reductions
        .filter((r) => r.atSeconds < queryS)
        .slice(-6)
        .map(
          (r) =>
            `ledger-reduction@${combat.startTime + Math.round(r.atSeconds * 1000)}:${r.seconds}s`,
        ),
    ];
    const exact = cooldownEntryExactAt(entry, queryS);
    if (anchor.unreleased && exact?.remainingS !== 0) return;
    if (completeStock && exact?.remainingS === 0)
      return {
        state: "supported",
        code: "variable-prefix-ready",
        reason:
          "The shared ledger returns a charge using only the recorded history before this instant",
        refs: [...refs, `return:${exact.readySinceS ?? "available-charge"}`],
      };
    if (
      !price ||
      !exact ||
      id in UNPRICED_COOLDOWN_TALENTS ||
      Object.entries(TIME_SPIRAL_FREE_PRESSES).some(
        ([aura, grant]) =>
          grant.spellIds.includes(id) && selfAuraUpAt(actor, aura, ms),
      )
    )
      return undefined;
    // A logger gap can hide spends but cannot leave more than a full stock.
    // Ignore any spends before the clean suffix. If that optimistic stock
    // would still have a charge, leave it unknown.
    const assumeFullAt = Math.max(0, (cleanSince - combat.startTime) / 1000);
    // Swiftmend's unpriced accelerated bank contradicts even the
    // shortened floor in real rounds.
    if (id === "18562") return;
    const formBuff = FORM_COOLDOWN_BUFF_BY_CAST_ID[id];
    if (formBuff) {
      const closed = closedFormRefs(unit, id, formBuff, past.timestamp, ms);
      if (!closed) return;
      refs.push(...closed);
    }
    const bound = variableLowerBound(entry, price.floor, queryS, assumeFullAt);
    // A clean suffix containing every recorded spend also starts
    // with the most optimistic possible stock for a negative check.
    const allSpendsInSuffix = entry.casts.every(
      (c) => c.timeSeconds >= assumeFullAt,
    );
    if (
      !bound &&
      (completeStock || allSpendsInSuffix) &&
      entry.spellId === id &&
      (entry.charges ?? 1) === capacity &&
      exact.remainingS > 0
    ) {
      // Only allies can grant a movement press via Time Spiral. Keep
      // the original veto if any side is unverified or an actual grant
      // contradicts the roster. Other free-press mechanisms stay separate.
      const rosterRefs: string[] = [];
      const grants = Object.entries(TIME_SPIRAL_FREE_PRESSES).filter(([, g]) =>
        g.spellIds.includes(id),
      );
      const side =
        evokers.length && grants.length && cleanSince === combat.startTime
          ? openingSide(combat, unit, ms)
          : undefined;
      if (
        side &&
        grants.every(([, g]) => !g.notMovement) &&
        !actor.auraEvents.some((row) => grants.some(([a]) => a === row.spellId))
      ) {
        const sources = evokers.map((u) => openingSide(combat, u, ms));
        if (sources.every((s) => s && s.side !== side.side))
          rosterRefs.push(
            "roster-relative-line:" + side.row,
            ...sources.map(
              (s) => `opponent-relative-line:${s!.row}:${s!.actor}`,
            ),
          );
      }
      const tolerance = empiricalWait(
        String(unit.spec),
        entry,
        exact.remainingS,
        evokers.length > 0 && !rosterRefs.length,
      );
      if (tolerance !== undefined)
        return {
          state: "restricted",
          code: "variable-prefix-estimate",
          reason:
            "Empirical estimate only. The prefix ledger exceeds the observed recast error allowance. Unmodeled refunds can invalidate it",
          refs: [
            ...refs,
            ...rosterRefs,
            "spec:" + unit.spec,
            "capacity:" + capacity,
            "modeledRemaining:" + exact.remainingS + "s",
            "allowance:" + tolerance + "s",
          ],
        };
    }
    return bound
      ? {
          state: "restricted",
          code: "variable-prefix-floor",
          reason:
            "Even the shortened cooldown model, credited with observed reductions and a safety margin, is still recharging",
          refs: [
            ...refs,
            `floor:${bound.floorS}s`,
            price.source,
            `fullStockFrom:${combat.startTime + assumeFullAt * 1000}`,
            `modelClockRemaining:${bound.remainingS}s`,
          ],
        }
      : undefined;
  };
}
