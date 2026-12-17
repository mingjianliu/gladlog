import { NOT_READY_REASONS } from "@gladlog/analysis/src/analysis/candidates/shared";
import { breakRemovesCc, CC_BREAK_CAST_IDS } from "@gladlog/analysis/src/data/ccBreakAbilities";
import { CHANNELED_SPELL_IDS } from "@gladlog/analysis/src/data/channeledGenerated";
import {
  OFF_GCD_SPELL_IDS,
  ON_GCD_SPELL_IDS,
} from "@gladlog/analysis/src/data/offGcdGenerated";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import {
  CAST_INTERRUPTED_REASONS,
  CAST_QUEUE_TOLERANCE_MS,
  castBarOutcomesOf,
  interveningCastPress,
  JUKE_LOOKBACK_MS,
} from "@gladlog/analysis/src/utils/castBarOutcomes";
import { isButtonPress } from "@gladlog/analysis/src/utils/castCommitSpans";
import {
  COMPANION_CAST_ROWS,
  companionLeadMs,
  companionTriggerOf,
  isFormReshiftCast,
  LOOSE_IMPACT_IDS,
} from "@gladlog/analysis/src/utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { GAP_CLOSER_SPELL_IDS } from "@gladlog/analysis/src/utils/gapClosers";
import {
  foldSamePressRows,
  GCD_FLOOR_MS,
  isNoPlayerPressRow,
} from "@gladlog/analysis/src/utils/pressRow";
import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import { stasisCastKind } from "@gladlog/analysis/src/utils/rescueState";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { isInstantCast } from "@gladlog/analysis/src/utils/spellMechanics";
import { SURVIVAL_OF_THE_FITTEST_ID } from "@gladlog/analysis/src/utils/survivalOfTheFittest";
import { talentRankOf } from "@gladlog/analysis/src/utils/talentOwnership";
import {
  CombatUnitPowerType,
  CombatUnitSpec,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import type { CatalogueGap } from "./actionGcdBudget";
import categories from "./actionGcdCategories.json";
import { openingGcdHaste } from "./actionGcdHaste";
import ordinary from "./actionGcdSpellHaste.json";
import timers from "./actionGcdTimers.json";
import { unrestrictedHasteOf } from "./actionTiming";

export type ActionGcdRead = {
  key: "gcd";
  state: "supported" | "restricted" | "unknown";
  code: string;
  required: boolean;
  reason: string;
  refs: string[];
};

/** DB2 12.1.7.71319 SpellCooldowns for the observed button inventory includes
 * native 250 ms rows, and a 2,000 ms maximum. Leave the shared cast-row
 * jitter around the catalogue durations. They describe normal timing, not
 * the client's actual GCD amid haste, procs, substitutions or queueing. */
const nativeBySpell = new Map(
  Object.entries(timers.byDurationMs).flatMap(([duration, ids]) =>
    ids.map((id) => [id, Number(duration)] as const),
  ),
);
const singleAllySpells = new Set(
  ordinary.build === timers.build ? ordinary.ids : [],
);
const paidSpells = {
  "78674": [CombatUnitSpec.Druid_Balance, CombatUnitPowerType.LunarPower],
  "197626": [CombatUnitSpec.Druid_Restoration, CombatUnitPowerType.Mana],
  "20473": [CombatUnitSpec.Paladin_Holy, CombatUnitPowerType.Mana],
  "1256581": [CombatUnitSpec.Evoker_Preservation, CombatUnitPowerType.Mana],
  "335467": [CombatUnitSpec.Priest_Shadow, CombatUnitPowerType.Insanity],
} as const;
const screamSpecs = new Set<string>([
  CombatUnitSpec.Priest_Discipline, CombatUnitSpec.Priest_Holy, CombatUnitSpec.Priest_Shadow,
]);
const paidSpecs = new Set<string>([...screamSpecs, ...Object.values(paidSpells).map(([spec]) => spec)]);
function isPaidSpell(id: string): id is keyof typeof paidSpells {
  return Object.prototype.hasOwnProperty.call(paidSpells, id);
}
const nativeDurations = [...nativeBySpell.values()];
const NATIVE_MIN_MS = Math.min(...nativeDurations);
const NATIVE_MAX_MS = Math.max(...nativeDurations);
const SHORT_PRESS_MS = NATIVE_MIN_MS - CAST_ROW_LAG_MAX_MS;
const CHECK_MS = NATIVE_MAX_MS + CAST_ROW_LAG_MAX_MS;
const GERMINATION = "155777";
const REJUVENATION = "774";
// A StartRecoveryTime is the duration of a recovery category. Only
// SpellCategory 133 is Global. Keep unsupported exceptions conservative.
// The three verified separate categories overlap Global in both directions
// on 12.1.7, including direct Survival of the Fittest with its self-aura.
const separateCategories = new Set([1614, 1830, 2534]);
const exceptions = new Map(Object.entries(categories.exceptions));
export function recoveryCategory(id: string) {
  if (!nativeBySpell.has(id) || categories.build !== timers.build) return;
  const category = exceptions.get(id);
  if (category === undefined) return categories.global;
  return separateCategories.has(category) ? category : undefined;
}

// Survival's own category is still a timer. Without a clear history or
// when that timer is recent, neither availability nor queueing is proved.
const disputed = new Set([SURVIVAL_OF_THE_FITTEST_ID]);

type Event = { logLine: { timestamp: number; lineIndex?: number } };
type Witness = {
  at: number;
  rows: ISpellEvent[];
  kind: "instant" | "cast-start" | "companion" | "unconfirmed" | "proc-repeat";
  nativeMs: number;
};

function order(a: Event, b: Event) {
  return (
    a.logLine.timestamp - b.logLine.timestamp ||
    (a.logLine.lineIndex ?? Infinity) - (b.logLine.lineIndex ?? Infinity) ||
    0
  );
}

function before(row: Event, ms: number, throughLine?: number) {
  const { timestamp, lineIndex } = row.logLine;
  return (
    timestamp < ms ||
    (timestamp === ms &&
      throughLine !== undefined &&
      lineIndex !== undefined &&
      lineIndex <= throughLine)
  );
}

function prefix<T extends Event>(rows: T[], ms: number, throughLine?: number) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (before(rows[mid]!, ms, throughLine)) lo = mid + 1;
    else hi = mid;
  }
  return rows.slice(0, lo);
}

// Even the shortest catalogue timer minus row lag is longer than
// some bursts of distinct paid globals. The logger can deliver a backlog
// on one compressed clock. Only flag spends bracketed by three different
// instant buttons on strictly increasing lines and timestamps. A witness
// takes effect after its final row, never on a shorter query prefix.
export function compressedSpendEvidence(unit: ICombatUnit, start: number) {
  const paid = unit.spellCastEvents.filter((r) =>
    r.srcUnitId === unit.id && r.timestamp >= start &&
    r.logLine.timestamp === r.timestamp && r.logLine.lineIndex != null &&
    r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    r.powerCosts?.some((p) => p.cost > 0) &&
    recoveryCategory(r.spellId) === categories.global &&
    (nativeBySpell.get(r.spellId) ?? 0) >= GCD_FLOOR_MS &&
    isButtonPress(r.spellId) && isInstantCast(r.spellId) &&
    !COMPANION_CAST_ROWS.has(r.spellId) && !LOOSE_IMPACT_IDS.has(r.spellId) &&
    !GAP_CLOSER_SPELL_IDS.has(r.spellId) && !CHANNELED_SPELL_IDS.has(r.spellId),
  ).sort(order);
  const spans: ISpellEvent[][] = [];
  for (let i = 2; i < paid.length; i++) {
    const a = paid[i - 2]!, b = paid[i - 1]!, c = paid[i]!;
    if (
      c.timestamp - a.timestamp >= SHORT_PRESS_MS ||
      a.timestamp >= b.timestamp || b.timestamp >= c.timestamp ||
      a.logLine.lineIndex! >= b.logLine.lineIndex! || b.logLine.lineIndex! >= c.logLine.lineIndex! ||
      new Set([a.spellId, b.spellId, c.spellId]).size !== 3
    ) continue;
    const rows = unit.spellCastEvents.filter((r) =>
      r.srcUnitId === unit.id && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      before(r, c.timestamp, c.logLine.lineIndex),
    );
    if (![a, b, c].some((r) => isNoPlayerPressRow(r, rows))) spans.push([a, b, c]);
  }
  return (spend: number, ms: number) => spans.find((rows) =>
    rows[0]!.timestamp <= spend && spend <= rows[2]!.timestamp && rows[2]!.timestamp < ms,
  );
}

function germinationOf(row: ISpellEvent, rows: ISpellEvent[]) {
  if (row.spellId !== REJUVENATION || !row.destUnitId) return undefined;
  const trigger = companionTriggerOf(row, rows);
  return trigger?.spellId === GERMINATION &&
    trigger.destUnitId === row.destUnitId
    ? trigger
    : undefined;
}

function immatureCompanion(row: ISpellEvent, ms: number): boolean {
  return (
    COMPANION_CAST_ROWS.has(row.spellId) &&
    ms - row.logLine.timestamp <= companionLeadMs(row.spellId)
  );
}

/** A GCD reading about actual history. All linked rows must already have
 * arrived. The caller can supply a trusted raw line cutoff in the current
 * millisecond; a time-only query uses the strict timestamp prefix. */
export function buildActionGcd(
  unit: ICombatUnit,
  startMs: number,
  endMs: number,
  failed: readonly CastFailedEvent[] | null = null,
) {
  const inside = (row: Event) =>
    row.logLine.timestamp >= startMs && row.logLine.timestamp <= endMs;
  const own = (row: ISpellEvent, event: LogEvent) =>
    inside(row) && row.srcUnitId === unit.id && row.logLine.event === event;
  const casts = unit.spellCastEvents
    .filter((r) => own(r, LogEvent.SPELL_CAST_SUCCESS))
    .sort(order);
  const starts = (unit.castStartEvents ?? [])
    .filter((r) => own(r, LogEvent.SPELL_CAST_START))
    .sort(order);
  const interrupts = unit.actionIn
    .filter(
      (r) =>
        inside(r) &&
        r.destUnitId === unit.id &&
        r.logLine.event === LogEvent.SPELL_INTERRUPT,
    )
    .sort(order);
  const auras = unit.auraEvents.filter(inside).sort(order);
  const heals = unit.healOut.filter(inside).sort(order);
  const empowerStarts = (unit.empowerStarts ?? []).filter(inside).sort(order);
  const empowerEnds = (unit.empowerEnds ?? []).filter(inside).sort(order);
  const empowerInterrupts = (unit.empowerInterrupts ?? [])
    .filter(inside)
    .sort(order);
  const ownFailures = (failed ?? []).filter((r) => r.unitGuid === unit.id);
  const stops = ownFailures.filter((r) =>
    CAST_INTERRUPTED_REASONS.has(r.reason.trim()),
  );
  const samples = unit.advancedActions
    .filter((r) => inside(r) && r.advancedActorId === unit.id)
    .sort(order);
  const memo = new Map<string, ReturnType<typeof snapshot>>();

  // A stop does not refund the GCD at START. It does stop that bar
  // absorbing a later instant success of the same spell (e.g. Lava Burst).
  // All ownership decisions end at the successful row, even on later reads.
  function ownsSuccess(bar: ISpellEvent, row: ISpellEvent, queued: boolean) {
    const from = bar.logLine.timestamp;
    const { timestamp: at, lineIndex } = row.logLine;
    if (
      stops.some(
        (f) =>
          String(f.spellId) === row.spellId &&
          startMs + Math.round(f.tSeconds * 1000) > from &&
          startMs + Math.round(f.tSeconds * 1000) < at,
      )
    )
      return false;
    const kicks = prefix(interrupts, at, lineIndex);
    if (
      kicks.some(
        (kick) => kick.extraSpellId === row.spellId && order(kick, bar) > 0,
      )
    )
      return false;
    if (!queued && at - from <= JUKE_LOOKBACK_MS) return true;
    const history = {
      ...unit,
      castStartEvents: prefix(starts, at, lineIndex),
      spellCastEvents: prefix(casts, at, lineIndex),
      actionIn: kicks,
      auraEvents: prefix(auras, at, lineIndex),
      healOut: prefix(heals, at, lineIndex),
      empowerStarts: prefix(empowerStarts, at, lineIndex),
      empowerEnds: prefix(empowerEnds, at, lineIndex),
      empowerInterrupts: prefix(empowerInterrupts, at, lineIndex),
      damageIn: [],
      deathRecords: [],
      missesIn: [],
    };
    // Match the desktop's long-bar guard. A later press that ends the
    // cast prevents a distant same-spell success reusing the old start.
    if (!queued) return interveningCastPress(history, from, at) === undefined;
    if (lineIndex === undefined || bar.logLine.lineIndex === undefined)
      return false;
    const owner = castBarOutcomesOf({
      unit: history,
      startMs,
      failed: ownFailures.filter(
        (f) => startMs + Math.round(f.tSeconds * 1000) < at,
      ),
    }).at(-2);
    return (
      owner?.line === bar.logLine.lineIndex &&
      owner.id === row.spellId &&
      owner.end.kind === "completed" &&
      owner.end.queued === true &&
      startMs + Math.round(owner.end.atS * 1000) === at
    );
  }

  // A completed bar can grant Surge of Light and be followed by a
  // second success even within the duplicate-row interval. Do not
  // promote either to a new observed press. Preserve the possible
  // second timer, starting only once all four rows are visible.
  const repeats: Witness[] = [];
  const grants = auras.filter((r) =>
    r.spellId === "114255" && r.srcUnitId === unit.id && r.destUnitId === unit.id,
  );
  if (grants.length) {
    const consumers = casts.filter((r) => r.spellId === "2061" || r.spellId === "1262763");
    const kept = new Set(foldSamePressRows(consumers));
    for (let i = 1; i < consumers.length; i++) {
      const first = consumers[i - 1]!, again = consumers[i]!;
      if (
        first.spellId !== again.spellId || !kept.has(first) || kept.has(again) ||
        recoveryCategory(again.spellId) !== categories.global ||
        !first.destUnitId?.startsWith("Player-") || !again.destUnitId?.startsWith("Player-")
      ) continue;
      const grant = grants.filter((r) => order(r, again) < 0).at(-1);
      // A second logged start already has its own timer.
      const bar = starts.filter((r) => order(r, again) < 0).at(-1);
      if (
        !grant || grant.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
        !bar || bar.spellId !== first.spellId ||
        (i > 1 && order(consumers[i - 2]!, bar) >= 0) ||
        first.timestamp - bar.timestamp <= CAST_ROW_LAG_MAX_MS ||
        first.timestamp - bar.timestamp > 12_000 ||
        order(first, grant) >= 0 || !ownsSuccess(bar, first, false)
      ) continue;
      const steps = [bar, first, grant, again];
      if (steps.some((r, j) =>
        r.timestamp !== r.logLine.timestamp || r.logLine.lineIndex == null ||
        (j > 0 && steps[j - 1]!.logLine.lineIndex! >= r.logLine.lineIndex)
      )) continue;
      repeats.push({
        at: again.timestamp, kind: "proc-repeat", rows: [again, bar, first, grant],
        nativeMs: nativeBySpell.get(again.spellId)!,
      });
    }
  }

  // Unhinged can cast Mortal Strike during Bladestorm. Require both
  // independent self records and an explicit zero Rage debit. Check
  // every raw strike in range, including rows folded from the ledger.
  const unhinged = unit.spec === CombatUnitSpec.Warrior_Arms &&
    talentRankOf(unit, "386628") > 0;
  function automaticStrikes(checked: ICombatUnit, seen: ISpellEvent[], bars: ISpellEvent[], ms: number) {
    if (!unhinged) return;
    const strikes = seen.filter((r) => r.spellId === "12294" &&
      ms <= r.logLine.timestamp + NATIVE_MAX_MS + CAST_ROW_LAG_MAX_MS);
    if (!strikes.length) return;
    // Restated aura batches can hide competing casts in the normal
    // ledger. Never clear across such a success or start.
    const hidden = (r: ISpellEvent) => r.logLine.timestamp >= ms - CHECK_MS &&
      isResyncBatchAt(checked, r.logLine.timestamp);
    if (seen.some(hidden) || bars.some(hidden)) return;
    const refs = ["DB2:Spell/386628", "DB2:SpellDuration/32"];
    for (const r of strikes) {
      const line = r.logLine.lineIndex;
      const cost = r.powerCosts?.[0];
      if (line == null || r.timestamp !== r.logLine.timestamp ||
          r.powerCosts?.length !== 1 || cost?.type !== CombatUnitPowerType.Rage ||
          cost.cost !== 0) return;
      const aura = checked.auraEvents.filter((a) => a.spellId === "446035" &&
        a.destUnitId === unit.id && a.srcUnitId === unit.id &&
        a.logLine.timestamp <= r.timestamp &&
        (a.logLine.lineIndex == null || order(a, r) < 0)).at(-1);
      if (!aura || aura.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
          aura.logLine.lineIndex == null || aura.logLine.lineIndex >= line ||
          aura.timestamp !== aura.logLine.timestamp || r.timestamp - aura.timestamp >= 6000) return;
      const blade = seen.find((b) => b.spellId === "446035" && order(b, r) < 0 &&
        b.logLine.lineIndex != null && b.logLine.lineIndex < line &&
        b.timestamp === b.logLine.timestamp &&
        Math.abs(b.timestamp - aura.timestamp) <= CAST_ROW_LAG_MAX_MS);
      if (!blade || [aura, blade, r].some((e) => isResyncBatchAt(checked, e.timestamp))) return;
      if (checked.auraEvents.some((a) => a.destUnitId === unit.id &&
          a.logLine.timestamp >= Math.min(aura.timestamp, blade.timestamp, ms - CHECK_MS) &&
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          isResyncBatchAt(checked, a.logLine.timestamp))) return;
      refs.push(unit.id + "@" + r.timestamp + "/12294",
        "L" + aura.logLine.lineIndex, "L" + blade.logLine.lineIndex, "L" + line);
    }
    return { strikes, refs };
  }

  function snapshot(ms: number, line: number | undefined) {
    const seen = prefix(casts, ms, line);
    const bars = prefix(starts, ms, line);
    const checked: ICombatUnit = {
      ...unit,
      spellCastEvents: seen,
      auraEvents: prefix(auras, ms, line),
      healOut: prefix(heals, ms, line),
      empowerStarts: prefix(empowerStarts, ms, line),
      empowerEnds: prefix(empowerEnds, ms, line),
      empowerInterrupts: prefix(empowerInterrupts, ms, line),
    };
    const witnesses = repeats.filter((w) =>
      ms < firstOutside(w) && before(w.rows[0]!, ms, line) &&
      w.rows.every((r) => !isResyncBatchAt(checked, r.timestamp)),
    );
    const germination = new Set<ISpellEvent>();
    const confirmedBars = new Set<ISpellEvent>();
    const usedThrough = new Map<string, ISpellEvent>();
    const early = ms - CHECK_MS;
    const inSight = (row: ISpellEvent) =>
      !isResyncBatchAt(checked, row.logLine.timestamp);
    for (const row of foldSamePressRows(
      seen.filter((r) => r.logLine.timestamp >= early - 12_000),
    )) {
      if (!ON_GCD_SPELL_IDS.has(row.spellId) || !inSight(row)) continue;
      const nativeMs = nativeBySpell.get(row.spellId) ?? NATIVE_MAX_MS;
      if (row.logLine.timestamp < early) {
        usedThrough.set(row.spellId, row);
        continue;
      }
      const at = row.logLine.timestamp;
      const trigger = germinationOf(row, seen);
      if (trigger && inSight(trigger) && !isNoPlayerPressRow(trigger, seen)) {
        germination.add(trigger);
        witnesses.push({
          at: Math.min(at, trigger.logLine.timestamp),
          rows: [trigger, row],
          kind: "companion",
          nativeMs,
        });
        continue;
      }
      if (
        !isButtonPress(row.spellId) ||
        isNoPlayerPressRow(row, seen) ||
        isFormReshiftCast(checked, row) ||
        stasisCastKind(checked, row, "live") !== "cast"
      )
        continue;
      const previous = usedThrough.get(row.spellId);
      usedThrough.set(row.spellId, row);
      const instant = isInstantCast(row.spellId);
      if (!instant) {
        // The preceding bar can own a queued completion even if the next
        // spell has already started. Never claim an already spent start.
        let latest = bars.length - 1;
        while (latest >= 0 && order(bars[latest]!, row) > 0) latest--;
        const next = bars[latest];
        const queued =
          next !== undefined &&
          next.spellId !== row.spellId &&
          at - next.logLine.timestamp <= CAST_QUEUE_TOLERANCE_MS;
        const bar = bars[queued ? latest - 1 : latest];
        if (
          bar?.spellId === row.spellId &&
          at - bar.logLine.timestamp <= 12_000 &&
          (!previous || order(previous, bar) < 0) &&
          inSight(bar) &&
          // Missing stops cannot rule out a new instant after a cancelled
          // bar. Only gate absorption, never the possible repeat above.
          failed !== null &&
          ownsSuccess(bar, row, queued)
        ) {
          confirmedBars.add(bar);
          if (bar.logLine.timestamp >= early)
            witnesses.push({
              at: bar.logLine.timestamp,
              rows: [bar, row],
              kind: "cast-start",
              nativeMs,
            });
          continue;
        }
      }
      const direct =
        instant &&
        !disputed.has(row.spellId) &&
        !CHANNELED_SPELL_IDS.has(row.spellId) &&
        !GAP_CLOSER_SPELL_IDS.has(row.spellId) &&
        !LOOSE_IMPACT_IDS.has(row.spellId) &&
        !immatureCompanion(row, ms);
      witnesses.push({
        at,
        rows: [row],
        kind: direct ? "instant" : "unconfirmed",
        nativeMs,
      });
    }
    const kicks = prefix(interrupts, ms, line);
    for (const bar of bars) {
      if (
        bar.logLine.timestamp < early ||
        !ON_GCD_SPELL_IDS.has(bar.spellId) ||
        !isButtonPress(bar.spellId) ||
        confirmedBars.has(bar) ||
        !inSight(bar)
      )
        continue;
      const kick = kicks.find(
        (r) =>
          order(r, bar) > 0 &&
          r.extraSpellId === bar.spellId &&
          !bars.some((other) => order(other, bar) > 0 && order(other, r) <= 0),
      );
      witnesses.push({
        at: bar.logLine.timestamp,
        rows: kick ? [bar, kick] : [bar],
        kind: kick ? "cast-start" : "unconfirmed",
        nativeMs: nativeBySpell.get(bar.spellId) ?? NATIVE_MAX_MS,
      });
    }
    return {
      witnesses: witnesses.sort((a, b) => a.at - b.at),
      automatic: automaticStrikes(checked, seen, bars, ms),
      germination: germination.size > 0,
      ownSample: prefix(samples, ms, line).at(-1),
    };
  }

  // The lag allowance is inclusive. Only re-query on the next millisecond,
  // and then use the new prefix: this boundary does not establish readiness.
  function firstOutside(w: Witness) {
    return w.at + w.nativeMs + CAST_ROW_LAG_MAX_MS + 1;
  }

  const haste = openingGcdHaste(unit, startMs, timers.build);
  const notReady = ownFailures
    .filter((f) => NOT_READY_REASONS.has(f.reason))
    .map((f) => startMs + Math.round(f.tSeconds * 1000));
  const measured = new WeakMap<ISpellEvent, ReturnType<typeof priorCadence>>();

  // A positive cost and the correct specialization identify a paid
  // instant. Holy Shock can damage or heal. Its timing says nothing
  // about allegiance, the effect delivered or a subsequent refund.
  function paidCyclone(row: ISpellEvent | undefined) {
    if (ordinary.build !== timers.build || !row || row.spellId !== "33786" || row.srcUnitId !== unit.id ||
        (unit.spec !== CombatUnitSpec.Druid_Restoration && unit.spec !== CombatUnitSpec.Druid_Balance) ||
        row.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || row.destUnitId === unit.id ||
        !row.destUnitId?.startsWith("Player-") || row.powerCosts?.length !== 1) return false;
    const cost = row.powerCosts[0]!;
    return cost.type === CombatUnitPowerType.Mana && Number.isFinite(cost.cost) && cost.cost > 0;
  }

  function paidInstant(row: ISpellEvent) {
    const id = row.spellId;
    // A missing attempt stream cannot rule out an earlier not-ready reply.
    if (failed === null || ordinary.build !== timers.build) return;
    if (id !== "8122" && !isPaidSpell(id)) return;
    if (row.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
        row.srcUnitId !== unit.id || row.powerCosts?.length !== 1 ||
        !isInstantCast(row.spellId)) return;
    const payment = row.powerCosts[0]!;
    if (!Number.isFinite(payment.cost) || payment.cost <= 0) return;
    if (id === "8122") {
      // Psychic Scream records no selected target. Only time the caster.
      if (!unit.spec || !screamSpecs.has(unit.spec) || row.destUnitId !== "0000000000000000" ||
          payment.type !== CombatUnitPowerType.Mana) return;
    } else {
      // Merithra's Blessing can heal other allies. A cast does not identify them.
      const [spec, resource] = paidSpells[id];
      if (unit.spec !== spec || payment.type !== resource || row.destUnitId === unit.id ||
          !row.destUnitId?.startsWith("Player-")) return;
    }
    const route = ordinary.paidInstants[id];
    return ["DB2:SpellEffect/" + route.effect, "DB2:SpellPower/" + route.power];
  }

  // A normal spell flag alone does not establish this player's timing.
  // Look for a prior, completed interval starting with exactly this button,
  // ending on a distinct confirmed 133 press. Re-read through that line so
  // a later companion cannot turn an ambiguous press into a witness.
  function priorCadence(trigger: ISpellEvent, duration: number, rapid = false) {
    const visible = prefix(casts, trigger.logLine.timestamp);
    // Prefer the original instant pair whenever it exists. A cast bar may
    // corroborate the second press only after its own success is witnessed.
    // Its completion timestamp is never a GCD start.
    const fromBar = trigger.logLine.event === LogEvent.SPELL_CAST_START;
    const paid = paidInstant(trigger);
    const modes = paid || fromBar ? ["direct"] : ["direct", "bar", "interleaved"];
    for (const mode of modes) {
      const useBar = mode === "bar";
      for (let i = visible.length - 2; i >= 0; i--) {
        const first = visible[i]!;
        let from = first;
        if (from.spellId !== trigger.spellId ||
            (trigger.spellId === "33786" && !paidCyclone(first))) continue;
        let end = i + 1;
        const intervening: string[] = [];
        // Fallback for two instant presses only. A success in between
        // needs its own zero-start-recovery row or a non-press binding
        // already visible on that line. Do not skip unknown buttons.
        if (mode === "interleaved") {
          let previous = first.logLine.lineIndex;
          while (end < visible.length) {
            const row = visible[end]!;
            const line = row.logLine.lineIndex;
            if (previous == null || line == null || line <= previous) break;
            const off = OFF_GCD_SPELL_IDS.has(row.spellId);
            if (!off && !isNoPlayerPressRow(row, visible.slice(0, end + 1))) break;
            intervening.push((off ? "off-global:" : "non-press:") + row.spellId, "L" + line);
            previous = line;
            end++;
          }
          const last = visible[end];
          if (
            !intervening.length || !last || !isInstantCast(last.spellId) ||
            previous == null || last.logLine.lineIndex == null ||
            last.logLine.lineIndex <= previous
          ) continue;
        }
        // Reclamation logs a passive resource gain just after Holy
        // Shock. Skip at most one verified row, never another button.
        if (paid && trigger.spellId === "20473" && visible[end]?.spellId === "415388") {
          const rebate = visible[end]!;
          const line = rebate.logLine.lineIndex;
          if (line == null || first.logLine.lineIndex == null || line <= first.logLine.lineIndex ||
              rebate.timestamp !== rebate.logLine.timestamp ||
              rebate.timestamp < first.timestamp || rebate.timestamp - first.timestamp > CAST_ROW_LAG_MAX_MS ||
              !isNoPlayerPressRow(rebate, visible.slice(0, end + 1))) continue;
          const next = visible[++end];
          if (!next || next.logLine.lineIndex == null || next.logLine.lineIndex <= line) continue;
          intervening.push("non-press:415388", "L" + line);
        }
        const done = visible[end]!;
        if (paid && (!paidInstant(first) ||
            (done.spellId === trigger.spellId && !paidInstant(done)))) continue;
        if (
          from.logLine.lineIndex === undefined ||
          done.logLine.lineIndex === undefined ||
          done.logLine.lineIndex >= trigger.logLine.lineIndex! ||
          recoveryCategory(done.spellId) !== categories.global
        )
          continue;
        // A clock reversal can sort a raw intervening success outside
        // the pair, bypassing the passive-row checks above.
        if ((paid || trigger.spellId === "33786") && visible.some((row, index) => {
          const line = row.logLine.lineIndex;
          return (index < i || index > end) && line != null &&
            line > first.logLine.lineIndex! && line < done.logLine.lineIndex!;
        })) continue;
        // For a repeated cast, both starts must own a real completion.
        // Pair the earlier start only with a following direct instant.
        if (fromBar) {
          // Completion plus an instant in the same lag window can be
          // a queued transition, not an independent timing sample.
          if (
            !isInstantCast(done.spellId) ||
            done.timestamp - first.timestamp <= CAST_ROW_LAG_MAX_MS ||
            done.timestamp - first.timestamp >= 1500
          ) continue;
          const owner = history(done.timestamp, done.logLine.lineIndex).witnesses.find(
            (w) => w.kind === "cast-start" && w.rows[1] === first,
          );
          if (!owner) continue;
          from = owner.rows[0]!;
          if (rapid) {
            // A reversed timestamp can move an intervening line beyond the
            // instant. Scan both streams visible before the current bar.
            const insidePair = (r: ISpellEvent) => r !== first &&
              r.logLine.lineIndex != null && r.logLine.lineIndex > from.logLine.lineIndex! &&
              r.logLine.lineIndex < done.logLine.lineIndex!;
            if (visible.some(insidePair) ||
                prefix(starts, trigger.logLine.timestamp).some(insidePair)) continue;
          }
          if (
            (rapid
              ? !rapidPayment(owner) || !isolated(owner, done.timestamp, done.logLine.lineIndex - 1)
              : first.timestamp - from.timestamp <= CAST_ROW_LAG_MAX_MS) ||
            from.logLine.lineIndex === undefined ||
            from.logLine.lineIndex >= first.logLine.lineIndex! ||
            first.logLine.lineIndex! >= done.logLine.lineIndex
          ) continue;
        }
        let to = done;
        if (useBar) {
          if (isInstantCast(done.spellId) || done.timestamp - from.timestamp <= GCD_FLOOR_MS)
            continue;
          const owner = history(done.timestamp, done.logLine.lineIndex).witnesses.find(
            (w) => w.kind === "cast-start" && w.rows[1] === done,
          );
          if (!owner) continue;
          to = owner.rows[0]!;
          if (
            to.timestamp >= done.timestamp ||
            to.logLine.lineIndex === undefined ||
            to.logLine.lineIndex >= done.logLine.lineIndex
          ) continue;
        }
        const gap = to.timestamp - from.timestamp;
        if (
          Math.abs(gap - duration) > CAST_ROW_LAG_MAX_MS ||
          gap < GCD_FLOOR_MS ||
          gap >= 1500 ||
          to.logLine.lineIndex === undefined ||
          from.logLine.lineIndex >= to.logLine.lineIndex
        )
          continue;
        const pair = history(to.timestamp, to.logLine.lineIndex).witnesses.filter(
          (w) => w.at >= from.timestamp,
        );
        if (
          pair.length !== 2 ||
          pair[0]!.kind !== (fromBar ? "cast-start" : "instant") ||
          pair[1]!.kind !== (useBar ? "unconfirmed" : "instant") ||
          pair[0]!.rows[0] !== from ||
          pair[1]!.rows[0] !== to
        )
          continue;
        return {
          from: from.timestamp,
          duration: Math.max(duration, gap),
          refs: [
            "DB2:SpellMisc/" + trigger.spellId,
            ...(paid ?? []),
            ...(trigger.spellId === "33786"
              ? ["DB2:SpellEffect/" + ordinary.cyclone.effect, "DB2:SpellPower/" + ordinary.cyclone.power]
              : []),
            ...intervening,
            ...(fromBar ? [from, first, to] : useBar ? [from, to, done] : [from, to]).flatMap((r) => [
              "DB2:StartRecoveryCategory/" + r.spellId + "/" + categories.global,
              unit.id + "@" + r.timestamp + "/" + r.spellId,
              "L" + r.logLine.lineIndex,
            ]),
          ],
        };
      }
    }
    return null;
  }
  // A rapid START/SUCCESS pair need not be a normal hard cast. Require
  // payment on both occurrences and count from the later current row.
  function rapidPayment(w: Witness) {
    const [bar, done] = w.rows;
    if (w.kind !== "cast-start" || w.nativeMs !== 1500 || w.rows.length !== 2 ||
        !bar || !done || !singleAllySpells.has(bar.spellId) ||
        recoveryCategory(bar.spellId) !== categories.global ||
        disputed.has(bar.spellId) || CHANNELED_SPELL_IDS.has(bar.spellId) ||
        GAP_CLOSER_SPELL_IDS.has(bar.spellId) || LOOSE_IMPACT_IDS.has(bar.spellId) ||
        COMPANION_CAST_ROWS.has(bar.spellId) ||
        bar.logLine.event !== LogEvent.SPELL_CAST_START || done.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
        bar.srcUnitId !== unit.id || done.srcUnitId !== unit.id || done.spellId !== bar.spellId ||
        !done.destUnitId?.startsWith("Player-") || done.powerCosts?.length !== 1 ||
        bar.logLine.lineIndex == null || done.logLine.lineIndex == null ||
        bar.logLine.lineIndex >= done.logLine.lineIndex ||
        bar.timestamp !== w.at || done.timestamp !== done.logLine.timestamp ||
        done.timestamp < w.at || done.timestamp - w.at > CAST_ROW_LAG_MAX_MS) return false;
    const cost = done.powerCosts[0]!;
    return cost.type === CombatUnitPowerType.Mana && Number.isFinite(cost.cost) && cost.cost > 0;
  }

  function isolated(w: Witness, ms: number, line?: number) {
    const other = (r: ISpellEvent) => !w.rows.includes(r) &&
      (r.timestamp >= w.at || (r.logLine.lineIndex != null &&
        r.logLine.lineIndex > w.rows[0]!.logLine.lineIndex!));
    return !prefix(starts, ms, line).some(other) && !prefix(casts, ms, line).some(other) &&
      !ownFailures.some((f) => {
        const t = startMs + Math.round(f.tSeconds * 1000);
        return t >= w.at && t < ms;
      });
  }

  const measuredRapid = new WeakMap<ISpellEvent, ReturnType<typeof priorCadence>>();
  function rapidClock(w: Witness, ms: number, line?: number) {
    if (!haste || failed === null || !rapidPayment(w) || !isolated(w, ms, line)) return;
    const trigger = w.rows[0]!;
    if (haste.row(trigger.spellId)) return;
    if (!measuredRapid.has(trigger))
      measuredRapid.set(trigger, priorCadence(trigger, haste.duration, true));
    const prior = measuredRapid.get(trigger);
    if (!prior) return;
    return {
      from: prior.from,
      at: w.rows[1]!.timestamp + prior.duration + CAST_ROW_LAG_MAX_MS + 1,
      refs: [...prior.refs, "rapid-paid-bar", ...w.rows.flatMap((r) => [
        unit.id + "@" + r.timestamp + "/" + r.spellId, "L" + r.logLine.lineIndex,
      ])],
    };
  }

  // The paid Rejuvenation row may accompany Germination. Treat the
  // two rows as one interval, and require the same layout on the
  // historical press. No evidence here grants a second action.
  function renewal(w: Witness, ms: number, throughLine?: number) {
    if (!haste || failed === null || w.nativeMs !== 1500 ||
        !singleAllySpells.has(REJUVENATION) || disputed.has(REJUVENATION) ||
        recoveryCategory(REJUVENATION) !== categories.global ||
        (w.kind !== "instant" && w.kind !== "companion")) return;
    const paired = w.kind === "companion";
    const row = w.rows[paired ? 1 : 0]!;
    const trigger = w.rows[0]!;
    if (w.rows.length !== (paired ? 2 : 1) || row.spellId !== REJUVENATION ||
        !row.destUnitId?.startsWith("Player-") || row.powerCosts?.length !== 1 ||
        w.rows.some((r) => r.srcUnitId !== unit.id || r.logLine.lineIndex == null ||
          r.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || r.timestamp !== r.logLine.timestamp) ||
        (paired && (trigger.spellId !== GERMINATION || trigger.destUnitId !== row.destUnitId ||
          trigger.logLine.lineIndex! >= row.logLine.lineIndex! ||
          trigger.timestamp > row.timestamp || row.timestamp - trigger.timestamp > companionLeadMs(REJUVENATION) ||
          trigger.powerCosts?.length !== 1 || trigger.powerCosts[0]!.cost !== 0 ||
          trigger.powerCosts[0]!.type !== CombatUnitPowerType.Mana))) return;
    const cost = row.powerCosts[0]!;
    if (cost.type !== CombatUnitPowerType.Mana || !Number.isFinite(cost.cost) || cost.cost <= 0 ||
        ms <= row.timestamp + CAST_ROW_LAG_MAX_MS || !isolated(w, ms, throughLine)) return;
    // No other nearby row may compete for the same debit.
    if (prefix(casts, ms, throughLine).some((r) =>
      (r.spellId === REJUVENATION || r.spellId === GERMINATION) &&
      r.timestamp >= w.at - CAST_ROW_LAG_MAX_MS && !w.rows.includes(r))) return;
    return row;
  }

  function priorRenewal(w: Witness, duration: number) {
    const prior = prefix(casts, w.at);
    const barLine = w.rows[0]!.logLine.lineIndex!;
    for (let j = prior.length - 2; j >= 0; j--) {
      const first = prior[j]!, next = prior[j + 1]!;
      if (first.spellId !== REJUVENATION || next.spellId === REJUVENATION ||
          next.srcUnitId !== unit.id || next.logLine.lineIndex == null ||
          first.logLine.lineIndex == null || first.logLine.lineIndex >= next.logLine.lineIndex ||
          next.logLine.lineIndex >= barLine || next.timestamp !== next.logLine.timestamp ||
          recoveryCategory(next.spellId) !== categories.global ||
          !isInstantCast(next.spellId)) continue;
      const gap = next.timestamp - first.timestamp;
      if (gap < GCD_FLOOR_MS || gap >= 1500 || Math.abs(gap - duration) > CAST_ROW_LAG_MAX_MS) continue;
      const pair = history(next.timestamp, next.logLine.lineIndex).witnesses.filter(
        (x) => x.at >= first.timestamp - CAST_ROW_LAG_MAX_MS);
      const a = pair[0]!, b = pair[1]!;
      if (pair.length !== 2 || a.kind !== w.kind || b.kind !== "instant" || b.rows[0] !== next ||
          renewal(a, next.timestamp, next.logLine.lineIndex - 1) !== first) continue;
      const interleaved = (r: ISpellEvent) => !a.rows.includes(r) &&
        r.logLine.lineIndex != null && r.logLine.lineIndex > a.rows[0]!.logLine.lineIndex! &&
        r.logLine.lineIndex < next.logLine.lineIndex!;
      if (prior.some(interleaved) || prefix(starts, w.at).some(interleaved)) continue;
      return { from: a.at, duration: Math.max(duration, gap), rows: [...a.rows, next] };
    }
  }

  const renewalHistory = new WeakMap<ISpellEvent, ReturnType<typeof priorRenewal>>();
  function renewalClock(w: Witness, ms: number, line?: number) {
    if (!haste) return;
    const row = renewal(w, ms, line);
    if (!row) return;
    if (!renewalHistory.has(row)) renewalHistory.set(row, priorRenewal(w, haste.duration));
    const prior = renewalHistory.get(row);
    if (!prior) return;
    return {
      from: prior.from,
      at: row.timestamp + prior.duration + CAST_ROW_LAG_MAX_MS + 1,
      refs: ["paid-renewal", "DB2:SpellMisc/" + REJUVENATION,
        ...[...prior.rows, ...w.rows].flatMap((r) => [
          unit.id + "@" + r.timestamp + "/" + r.spellId, "L" + r.logLine.lineIndex,
        ])],
    };
  }

  function hasted(w: Witness, includePaid = true, ms?: number, throughLine?: number) {
    if (
      !haste ||
      w.nativeMs !== 1500 ||
      (w.kind !== "instant" && w.kind !== "cast-start") ||
      w.rows.some((r) => r.logLine.lineIndex === undefined)
    )
      return;
    const id = w.rows[0]!.spellId;
    if (recoveryCategory(id) !== categories.global) return;
    const row = haste.row(id);
    if (row)
      return {
        refs: ["DB2:SpellEffect/" + row],
        at: w.at + haste.duration + CAST_ROW_LAG_MAX_MS + 1,
      };
    // Only the rating calculation above is independent of not-ready
    // replies. Do not schedule or use observed timing without that stream.
    if (failed === null) return;
    if (
      (w.kind === "cast-start" &&
        (w.rows[1]?.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
          w.rows[1].timestamp - w.at <= CAST_ROW_LAG_MAX_MS ||
          w.rows[1].logLine.lineIndex! <= w.rows[0]!.logLine.lineIndex!)) ||
      (!singleAllySpells.has(id) &&
        !(includePaid && w.kind === "cast-start" && id === "33786" && paidCyclone(w.rows[1])) &&
        !(includePaid && w.kind === "instant" && paidInstant(w.rows[0]!))) ||
      COMPANION_CAST_ROWS.has(id)
    )
      return;
    // A completed Cyclone can be followed by a separate action that
    // the global ledger filters out. Do not extend this extra timing
    // estimate across even an off-global success or another cast start.
    if (id === "33786") {
      if (ms == null) return;
      const intervenes = (row: ISpellEvent) => !w.rows.includes(row) &&
        (row.logLine.timestamp >= w.at ||
          (row.logLine.lineIndex != null && row.logLine.lineIndex > w.rows[0]!.logLine.lineIndex!));
      if (prefix(casts, ms, throughLine).some(intervenes) ||
          prefix(starts, ms, throughLine).some(intervenes)) return;
    }
    const trigger = w.rows[0]!;
    if (!measured.has(trigger))
      measured.set(trigger, priorCadence(trigger, haste.duration));
    const prior = measured.get(trigger);
    if (prior)
      return {
        refs: prior.refs,
        from: prior.from,
        at: w.at + prior.duration + CAST_ROW_LAG_MAX_MS + 1,
      };
  }

  // Class skill lines are independent of specialization passives.
  // Only the resource recorded on the triggering success counts.
  const classRoute = ordinary.build === timers.build && unit.spec
    ? [
        { mask: ordinary.warrior, type: CombatUnitPowerType.Rage },
        { mask: ordinary.deathKnight, type: CombatUnitPowerType.RunicPower },
        { mask: ordinary.enhancement, type: CombatUnitPowerType.Mana },
      ].find((route) => route.mask.specs.includes(unit.spec!))
    : undefined;
  function classClock(recent: readonly Witness[], ms: number, clean: number) {
    if (!classRoute || !haste || failed === null || recent.length !== 1) return;
    const w = recent[0]!;
    const row = w.rows[0]!;
    if (
      w.kind !== "instant" || w.nativeMs !== 1500 || w.rows.length !== 1 ||
      w.at < clean || row.timestamp !== w.at || row.logLine.lineIndex == null ||
      row.powerCosts?.length !== 1 || recoveryCategory(row.spellId) !== categories.global
    ) return;
    const cost = row.powerCosts[0]!;
    if (cost.type !== classRoute.type || !Number.isFinite(cost.cost) || cost.cost <= 0) return;
    const passive = classRoute.mask;
    const targets: Readonly<Record<string, string>> = passive.targets;
    const mask = targets[row.spellId];
    if (!mask || hasted(w) || ownFailures.some((f) => {
      const t = startMs + Math.round(f.tSeconds * 1000);
      return t >= w.at && t < ms;
    })) return;
    return {
      at: w.at + haste.duration + CAST_ROW_LAG_MAX_MS + 1,
      refs: [
        haste.ref, "DB2:SkillRaceClassInfo/" + passive.skill,
        "DB2:SkillLineAbility/" + passive.ability, "DB2:SpellEffect/" + passive.effect,
        "DB2:SpellClassOptions/" + mask, unit.id + "@" + w.at + "/" + row.spellId,
        "L" + row.logLine.lineIndex,
      ],
    };
  }

  // Rush of Light needs a visible, uninterrupted self buff. Do not
  // extrapolate from a talent or treat a refresh as a new application.
  const rush = "407065";
  const bonus = String(unit.spec) === "70" ? unrestrictedHasteOf(rush) : undefined;
  const changes = bonus ? auras.filter((a) => a.destUnitId === unit.id && a.spellId === rush) : [];
  const loadout = changes.length ? { ...unit, auraEvents: [], spellCastEvents: [] } : undefined;
  const duration = loadout && buffFullDurationForCaster(rush, loadout);

  function activeClock(witnesses: readonly Witness[], ms: number, clean: number, line?: number) {
    if (failed === null || !haste || bonus?.rowId !== "1070296" || bonus.pct !== 5 || duration !== 10 || !witnesses.length) return;
    const events = prefix(changes, ms, line);
    let start = events.length - 1;
    while (start >= 0 && events[start]!.logLine.event === LogEvent.SPELL_AURA_REFRESH) start--;
    const grant = events[start], last = events.at(-1);
    const first = witnesses[0]!.at;
    if (!grant || !last || grant.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
        (start > 0 && events[start - 1]!.timestamp >= grant.timestamp) ||
        grant.timestamp < clean || first - last.timestamp <= CAST_ROW_LAG_MAX_MS ||
        last.timestamp + duration * 1000 <= ms + CAST_ROW_LAG_MAX_MS) return;
    const active = events.slice(start);
    const visible = { id: unit.id, auraEvents: prefix(auras, ms, line) };
    for (const [i, a] of active.entries()) {
      const prev = active[i - 1];
      if (a.srcUnitId !== unit.id || a.auraType !== "BUFF" || a.logLine.lineIndex == null ||
          a.timestamp !== a.logLine.timestamp || isResyncBatchAt(visible, a.timestamp) ||
          (prev && (prev.timestamp >= a.timestamp || prev.logLine.lineIndex! >= a.logLine.lineIndex ||
            a.timestamp - prev.timestamp >= duration * 1000))) return;
    }
    const rate = haste.speed * (1 + bonus.pct / 100);
    const interval = Math.max(GCD_FLOOR_MS, Math.ceil(1500 / rate));
    const combined = haste.permanent
      ? Math.max(GCD_FLOOR_MS, Math.ceil(1500 / (rate * haste.permanent.factor)))
      : undefined;
    const refs = ["DB2:SpellEffect/" + bonus.rowId, ...active.flatMap((r) =>
      [unit.id + "@" + r.timestamp + "/" + rush, "L" + r.logLine.lineIndex])];
    let at = 0;
    for (const w of witnesses) {
      if (w.kind !== "instant" || w.nativeMs !== 1500) return;
      const row = w.rows[0]!;
      const mask = haste.row(row.spellId);
      if (!mask || recoveryCategory(row.spellId) !== categories.global ||
          row.logLine.lineIndex == null || row.logLine.lineIndex <= last.logLine.lineIndex!) return;
      at = Math.max(at, w.at + interval + CAST_ROW_LAG_MAX_MS + 1);
      refs.push("DB2:SpellEffect/" + mask, unit.id + "@" + w.at + "/" + row.spellId,
        "L" + row.logLine.lineIndex);
    }
    // Every confirmed trigger above shares the same base timer and
    // uninterrupted buff. Keep the original independent checks too.
    return { refs, at, together: combined === undefined ? undefined : at - interval + combined };
  }

  // Keep the original rating-only and measured clocks intact. Only
  // direct instant triggers with their own spec mask can use Solar Grace.
  function passiveClock(witnesses: readonly Witness[], ms: number) {
    if (failed === null || !haste?.permanent || !witnesses.length) return;
    if (notReady.some((t) => t >= witnesses[0]!.at && t < ms)) return;
    let at = 0;
    const refs = [...haste.permanent.refs];
    for (const w of witnesses) {
      if (w.kind !== "instant" || w.nativeMs !== 1500) return;
      const row = w.rows[0]!;
      const mask = haste.row(row.spellId);
      if (!mask || recoveryCategory(row.spellId) !== categories.global ||
          row.logLine.lineIndex == null) return;
      at = Math.max(at, w.at + haste.permanent.duration + CAST_ROW_LAG_MAX_MS + 1);
      refs.push("DB2:SpellEffect/" + mask, unit.id + "@" + w.at + "/" + row.spellId,
        "L" + row.logLine.lineIndex);
    }
    return { refs, at };
  }

  function history(ms: number, throughLine?: number) {
    const key = `${ms}|${throughLine ?? ""}`;
    let read = memo.get(key);
    if (!read) {
      read = snapshot(ms, throughLine);
      memo.set(key, read);
      if (memo.size > 48) memo.delete(memo.keys().next().value!);
    }
    return read;
  }

  const query = (
    spellId: string,
    ms: number,
    cleanSinceMs: number | null,
    throughLine?: number,
  ): ActionGcdRead => {
    const source = `${unit.id}@${ms}/${spellId}`;
    function result(
      state: ActionGcdRead["state"],
      code: string,
      reason: string,
      required: boolean,
      witness?: Witness,
      refs: string[] = [],
    ): ActionGcdRead {
      return {
        key: "gcd",
        state,
        code,
        reason,
        required,
        refs: [
          ...new Set([
            source,
            ...refs,
            ...(witness?.rows ?? []).flatMap((r) => [
              `${unit.id}@${r.logLine.timestamp}/${r.spellId}`,
              ...(r.logLine.lineIndex === undefined
                ? []
                : [`L${r.logLine.lineIndex}`]),
            ]),
          ]),
        ],
      };
    }
    if (OFF_GCD_SPELL_IDS.has(spellId))
      return result(
        "supported",
        "gcd-off",
        "The candidate is catalogued off the global cooldown",
        false,
      );
    if (!Number.isFinite(ms) || ms < startMs || ms > endMs)
      return result(
        "unknown",
        "gcd-outside-history",
        "No GCD reading outside the round history",
        true,
      );
    if (!ON_GCD_SPELL_IDS.has(spellId) && spellId !== GERMINATION)
      return result(
        "unknown",
        "gcd-unknown-button",
        "The candidate's GCD relation is unverified",
        false,
      );

    const read = history(ms, throughLine);
    if (spellId === GERMINATION && !read.germination)
      return result(
        "unknown",
        "gcd-unknown-button",
        "No matched companion establishes this button's GCD",
        false,
      );
    const recent = read.witnesses.filter((w) => ms < firstOutside(w));
    const last = recent.at(-1);
    const ownSample = read.ownSample;
    const category = recoveryCategory(spellId);
    const continuous =
      cleanSinceMs !== null &&
      cleanSinceMs <= ms - CHECK_MS &&
      ownSample &&
      ownSample.logLine.timestamp >= ms - NATIVE_MAX_MS &&
      ownSample.logLine.lineIndex !== undefined;
    if (
      continuous &&
      category !== undefined &&
      (last || disputed.has(spellId))
    ) {
      // The paired Rejuvenation row prices Germination. A kick, in
      // contrast, is evidence for the preceding bar, never its timer.
      const others = recent.map((w) => {
        const id = w.rows[w.kind === "companion" ? 1 : 0]!.spellId;
        return { id, category: recoveryCategory(id) };
      });
      if (
        others.every((o) => o.category !== undefined && o.category !== category)
      )
        return result(
          "supported",
          "gcd-separate-category",
          "No visible press on this recovery category in the recorded prefix. Separate button timers do not establish cooldown charges or queue state",
          false,
          last,
          [
            "DB2:StartRecoveryCategory/" + spellId + "/" + category,
            ...others.map(
              (o) => "DB2:StartRecoveryCategory/" + o.id + "/" + o.category,
            ),
            "L" + ownSample.logLine.lineIndex,
            "history:" + cleanSinceMs,
          ],
        );
    }
    if (disputed.has(spellId))
      return result(
        "unknown",
        "gcd-disputed-button",
        "Observed successful uses conflict with the catalogue's GCD relation",
        Boolean(last),
        last,
      );
    if (last?.kind === "proc-repeat")
      return result(
        "unknown",
        "gcd-proc-repeat",
        "A self Surge of Light grant separates a bar completion and another success. A second global timer is possible",
        true,
        last,
      );
    if (last && continuous && haste && category === categories.global) {
      const prices = recent.map((w) => hasted(w, true, ms, throughLine));
      const observed = prices.some((p) => p?.from !== undefined);
      if (
        prices.every(
          (p, i) =>
            p !== undefined &&
            p.at <= ms &&
            (p.from === undefined ||
              (p.from >= cleanSinceMs &&
                !notReady.some((t) => t >= recent[i]!.at && t < ms))),
        )
      )
        return result(
          "supported",
          observed
            ? "gcd-observed-spell-cadence"
            : "gcd-hasted-recorded-history",
          observed
            ? "A prior pair of confirmed global presses corroborates the opening-rating spell interval. Both estimates plus row lag have elapsed. Assumes stable haste and complete logging; no queue or spell cooldown inferred"
            : "All recent confirmed presses are past their spec-specific GCD at opening haste rating plus row lag. Assumes complete logging and no slowing effects. Queue and spell cooldown remain separate",
          false,
          undefined,
          [
            haste.ref,
            "L" + ownSample.logLine.lineIndex,
            "history:" + cleanSinceMs,
            ...prices.flatMap((p) => p!.refs),
            ...recent.flatMap((w) =>
              w.rows.flatMap((r) => [
                unit.id + "@" + r.logLine.timestamp + "/" + r.spellId,
                "L" + r.logLine.lineIndex,
              ]),
            ),
          ],
        );
      const fast = recent.length === 1 && rapidClock(last, ms, throughLine);
      if (fast && fast.from >= cleanSinceMs && fast.at <= ms)
        return result(
          "supported",
          "gcd-observed-spell-cadence",
          "An earlier paid rapid cast of the same spell followed by a direct global corroborates the opening rating. Both intervals plus row lag have elapsed since the latest completion, assuming stable haste and complete logging. No queue or spell cooldown inferred",
          false,
          undefined,
          [haste.ref, "L" + ownSample.logLine.lineIndex, "history:" + cleanSinceMs, ...fast.refs],
        );
      const renewed = recent.length === 1 && renewalClock(last, ms, throughLine);
      if (renewed && renewed.from >= cleanSinceMs && renewed.at <= ms)
        return result(
          "supported",
          "gcd-observed-spell-cadence",
          "A matching paid Rejuvenation followed by a distinct global instant corroborates the opening rating. Both estimates plus row lag have elapsed, assuming stable haste and complete logging. No queue or spell cooldown inferred",
          false,
          undefined,
          [haste.ref, "L" + ownSample.logLine.lineIndex, "history:" + cleanSinceMs, ...renewed.refs],
        );
      const spend = classClock(recent, ms, cleanSinceMs);
      if (spend && spend.at <= ms)
        return result(
          "supported",
          "gcd-hasted-recorded-history",
          "A confirmed resource spend matches the class haste mask. The opening-rating estimate plus row lag has elapsed, assuming stable haste and complete logging",
          false,
          undefined,
          ["L" + ownSample.logLine.lineIndex, "history:" + cleanSinceMs, ...spend.refs],
        );
      const adjusted = activeClock(recent, ms, cleanSinceMs, throughLine);
      if (
        adjusted && adjusted.at <= ms &&
        !notReady.some((t) => t >= recent[0]!.at && t < ms)
      )
        return result(
          "supported",
          "gcd-hasted-recorded-history",
          "The opening rating and visible Rush of Light interval plus row lag have elapsed for each confirmed instant. Assumes complete logging and no slowing effects. Queue and spell cooldown remain separate",
          false,
          undefined,
          [haste.ref, "L" + ownSample.logLine.lineIndex, "history:" + cleanSinceMs, ...adjusted.refs],
        );
      const solar = passiveClock(recent, ms);
      if (solar && solar.at <= ms)
        return result(
          "supported",
          "gcd-hasted-recorded-history",
          "The opening rating and passive Solar Grace interval plus row lag have elapsed for each confirmed instant. Assumes complete logging and no slowing effects. Queue and spell cooldown remain separate",
          false,
          undefined,
          [haste.ref, "L" + ownSample.logLine.lineIndex, "history:" + cleanSinceMs, ...solar.refs],
        );
      if (solar && adjusted?.together !== undefined && adjusted.together <= ms)
        return result(
          "supported",
          "gcd-hasted-recorded-history",
          "The confirmed instant interval at opening rating with Solar Grace and uninterrupted Rush of Light plus row lag has elapsed. Assumes complete logging and no slowing effects. Queue and spell cooldown remain separate",
          false,
          undefined,
          [haste.ref, "L" + ownSample.logLine.lineIndex, "history:" + cleanSinceMs,
            ...new Set([...solar.refs, ...adjusted.refs])],
        );
    }
    // Only Rallying Cry has been checked during the active channel.
    // Leave the ordinary history, schedule and actual actions intact.
    if (continuous && spellId === "97462" && read.automatic && recent.length &&
        failed !== null && !notReady.some((t) => t >= recent[0]!.at &&
          (t < ms || (throughLine !== undefined && t === ms))) &&
        recent.every((w) => w.kind === "instant" && w.rows.length === 1 &&
          read.automatic!.strikes.includes(w.rows[0]!)))
      return result(
        "supported",
        "gcd-clear-recorded-history",
        "Only automatic Unhinged strikes remain in the recorded interval. Rallying Cry has no other visible global press in range, assuming complete logging",
        false,
        undefined,
        ["L" + ownSample.logLine.lineIndex, "history:" + cleanSinceMs, ...read.automatic.refs],
      );
    if (
      last &&
      cleanSinceMs !== null &&
      cleanSinceMs <= last.at &&
      ms - last.at < SHORT_PRESS_MS &&
      last.kind !== "unconfirmed" &&
      last.rows.every((r) => r.logLine.lineIndex !== undefined)
    )
      return result(
        "unknown",
        "gcd-recent-confirmed-press",
        "A confirmed GCD press is very recent; the active timer and whether this input can queue are unobserved",
        true,
        last,
      );
    if (last)
      return result(
        "unknown",
        "gcd-recent-press",
        "A recent button or cast start leaves the exact GCD end and input queue unobserved",
        true,
        last,
      );
    if (continuous)
      return result(
        "supported",
        "gcd-clear-recorded-history",
        "No visible press is inside its catalogue GCD interval, allowing for row lag; assumes complete button logging",
        false,
        undefined,
        [`L${ownSample.logLine.lineIndex}`, `history:${cleanSinceMs}`],
      );
    return result(
      "unknown",
      "gcd-missing-history",
      "The record does not establish the current GCD",
      false,
    );
  };

  // Live controls include removals at ms, whereas a time-only GCD
  // query excludes the entire batch. Never use both sides of that split
  // to insert a second global action. The ordering within ms is unknown.
  const releases = new Map<number, ISpellEvent[]>();
  for (const r of auras) {
    if (
      r.destUnitId !== unit.id ||
      r.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
      r.logLine.timestamp !== r.timestamp ||
      r.logLine.lineIndex === undefined
    ) continue;
    const batch = releases.get(r.timestamp) ?? [];
    batch.push(r);
    releases.set(r.timestamp, batch);
  }
  query.atRelease = (
    id: string,
    ms: number,
    since: number | null,
    removedBlockers: () => readonly { id: string; source: string; fromLine?: number | null }[],
  ): ActionGcdRead => {
    const before = query(id, ms, since);
    const batch = releases.get(ms);
    if (!batch || before.required || ms <= startMs || recoveryCategory(id) !== categories.global)
      return before;
    for (const row of casts) {
      const line = row.logLine.lineIndex;
      if (row.logLine.timestamp > ms) break;
      if (
        row.timestamp !== ms || row.logLine.timestamp !== ms || line === undefined ||
        row.spellId === id || recoveryCategory(row.spellId) !== categories.global
      ) continue;
      const witness = history(ms, line).witnesses.find((w) => w.rows[0] === row);
      // A movement success can have uncertain timing. For a known
      // control break it may still occupy the shared slot. Never use
      // an ordinary bar completion as another press.
      const uncertainBreak = witness?.kind === "unconfirmed" &&
        CC_BREAK_CAST_IDS.has(row.spellId);
      if (witness?.kind !== "instant" && !uncertainBreak) continue;
      const refs = removedBlockers().flatMap((c) =>
        batch.filter((r) => r.spellId === c.id && r.srcUnitId === c.source &&
          (!uncertainBreak || breakRemovesCc(row.spellId, c.id)))
          .flatMap((r) => c.fromLine == null ? [] : ["L" + c.fromLine, "L" + r.logLine.lineIndex]),
      );
      if (!refs.length) continue;
      return {
        key: "gcd",
        state: "unknown",
        code: "gcd-control-release",
        required: true,
        reason: "A blocking control ended in the same millisecond as another global action. The pre-press GCD and post-release eligibility cannot establish a common slot",
        refs: [...before.refs, ...refs, unit.id + "@" + ms + "/" + row.spellId, "L" + line],
      };
    }
    return before;
  };

  // Keep the diagnostic independent of query(). Compare the latest end,
  // not just the last press. Mixed or ambiguous clocks stay unpriced.
  query.catalogueGap = (id: string, ms: number): CatalogueGap | undefined => {
    if (recoveryCategory(id) !== categories.global || disputed.has(id)) return;
    let longest: CatalogueGap | undefined;
    for (const w of history(ms).witnesses) {
      if (ms >= firstOutside(w)) continue;
      const row = w.rows[0]!;
      const line = row.logLine.lineIndex;
      if (
        (w.kind !== "instant" && w.kind !== "cast-start") || line == null ||
        w.at >= ms || recoveryCategory(row.spellId) !== categories.global ||
        nativeBySpell.get(row.spellId) !== w.nativeMs
      ) return;
      if (!longest || w.at + w.nativeMs > longest.startMs + longest.nativeMs)
        longest = {
          atMs: ms, startMs: w.at, nativeMs: w.nativeMs,
          spellId: row.spellId, line, kind: w.kind,
        };
    }
    return longest;
  };

  query.nextCheckMs = (ms: number) => {
    let next = ms;
    for (const w of history(ms).witnesses)
      next = Math.max(next, firstOutside(w));
    return next > ms ? next : null;
  };
  // An extra probe only. Keep the native boundary even if a new
  // unpriced press intervenes or the earlier history proves insufficient.
  function nextHaste(ms: number, includePaid: boolean) {
    if (!haste) return null;
    let adjusted = ms,
      native = ms;
    for (const w of history(ms).witnesses) {
      native = Math.max(native, firstOutside(w));
      adjusted = Math.max(adjusted, hasted(w, includePaid, ms)?.at ?? firstOutside(w));
    }
    return adjusted > ms && adjusted < native ? adjusted : null;
  }
  query.nextHasteCheckMs = (ms: number) => nextHaste(ms, false);
  const renewals = haste && failed !== null ? casts.filter((r) =>
    r.spellId === REJUVENATION).map((r) => r.timestamp + CAST_ROW_LAG_MAX_MS + 1) : [];
  query.passiveChecksMs = (ms: number): number[] => {
    if (!haste || (!haste.permanent && !scaledBars.size && !renewals.length)) return [];
    const recent = history(ms).witnesses.filter((w) => ms < firstOutside(w));
    if (recent.length === 1 && !haste.permanent && renewals.length) {
      const w = recent[0]!;
      const price = renewalClock(w, ms);
      if (price && price.at > ms && price.at < firstOutside(w)) return [price.at];
    }
    if (recent.length === 1 && recent[0]!.kind === "cast-start") {
      const w = recent[0]!;
      const fast = rapidClock(w, ms);
      return fast && fast.at > ms && fast.at < firstOutside(w) ? [fast.at] : [];
    }
    const price = passiveClock(recent, ms);
    if (!price || price.at <= ms) return [];
    const both = activeClock(recent, ms, startMs)?.together;
    return both !== undefined && both > ms && both < price.at ? [both, price.at] : [price.at];
  };
  query.nextActiveCheckMs = (ms: number) => {
    // Keep the old schedule intact. An additional paid-press check is
    // private to a global button or a break with a global follow-up.
    if (unit.spec && paidSpecs.has(unit.spec)) {
      if (!history(ms).witnesses.some((w) =>
        (w.kind === "instant" && paidInstant(w.rows[0]!)) ||
        (w.kind === "cast-start" && paidCyclone(w.rows[1]))))
        return null;
      return nextHaste(ms, true);
    }
    if (classRoute) {
      const recent = history(ms).witnesses.filter((w) => ms < firstOutside(w));
      const price = classClock(recent, ms, startMs);
      return price && price.at > ms && price.at < firstOutside(recent[0]!) ? price.at : null;
    }
    if (!changes.length) return null;
    const price = activeClock(history(ms).witnesses.filter((w) => ms < firstOutside(w)), ms, startMs);
    return price && price.at > ms ? price.at : null;
  };
  // A control transition may land exactly on the kick row. A time-only
  // read there still sees an unconfirmed bar, and the next grid point
  // can be later than its entire adjusted opening. Revisit only confirmed
  // bars with a supported clock, after the confirmation batch becomes visible.
  const scaledBars = new Set(
    starts
      .filter(
        (r) => haste && (haste.row(r.spellId) || singleAllySpells.has(r.spellId)) &&
          nativeBySpell.get(r.spellId) === 1500,
      )
      .map((r) => r.spellId),
  );
  const confirmations = scaledBars.size
    ? new Set(
        [
          ...casts.filter((r) => scaledBars.has(r.spellId)),
          ...interrupts.filter(
            (r) => r.extraSpellId && scaledBars.has(r.extraSpellId),
          ),
        ].map((r) => r.logLine.timestamp),
      )
    : undefined;
  query.confirmedHasteChecks = (fromMs: number, toMs: number): number[] => {
    if (!(fromMs < toMs)) return [];
    const checks = new Set<number>();
    for (const t of renewals) {
      if (t < fromMs || t >= toMs) continue;
      for (const w of history(t).witnesses) {
        if (w.rows.at(-1)?.timestamp !== t - CAST_ROW_LAG_MAX_MS - 1) continue;
        const price = renewalClock(w, t);
        if (price && price.at < firstOutside(w) && price.at < toMs && price.at <= endMs)
          checks.add(price.at);
      }
    }
    for (const t of confirmations ?? []) {
      // Earlier confirmations are already visible on the first grid read.
      if (t < fromMs || t + 1 >= toMs) continue;
      for (const w of history(t + 1).witnesses) {
        if (w.kind !== "cast-start" || w.rows[1]?.logLine.timestamp !== t)
          continue;
        const price = hasted(w, false) ?? rapidClock(w, t + 1);
        if (!price) continue;
        const at = Math.max(t + 1, price.at);
        if (at < firstOutside(w) && at < toMs && at <= endMs) checks.add(at);
      }
    }
    return [...checks].sort((a, b) => a - b);
  };
  return query;
}
