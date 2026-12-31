import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { CASTLESS_NO_SPEND, CASTLESS_PRESSES } from "../data/auraActivation";
import { classMetadata } from "../data/classSpells";
import { FORM_COOLDOWN_BUFF_BY_CAST_ID } from "../data/druidForms";
import {
  racialTrinketLockoutMs,
  SHARED_CD_RACIAL_SPELL_IDS,
} from "../data/racialAbilities";
import { autoStrike, replayBuildMatches } from "../data/replayRechargeRules";
import {
  effectiveCooldownSeconds,
  getEnglishSpellName,
  spellEffectData,
} from "../data/spellEffectData";
import { SpellTag } from "../data/spellTypes";
import { type IEventTrigger } from "../data/talentScriptedCooldowns";
import { auraOnlyActivationIdsAt, auraPressEraIsKnown } from "./auraActivationEra";
import { SAVE_CAST_AURA_PAIR_S } from "./auraIntervals";
import { automaticStrikeOrigin } from "./automaticStrike";
import {
  isFormReshiftCast,
  isNoPressRow,
  radianceRows,
  radianceTrigger,
} from "./castPress";
import { breakAbilityPressEvidence } from "./ccTrinketAnalysis";
import {
  canonicalSpellId,
  castlessPressesMs,
  CD_INSTANT_SLACK_S,
  cdIsProcOnly,
  type ChargeEvent,
  chargeHistoryAt,
  chargeStateAt,
  cooldownMayReturnEarlyFor,
  extractMajorCooldowns,
  FEIGN_DEATH_ROW_PAIR_MS,
  GUARDIAN_ANGEL_TALENT_ID,
  GUARDIAN_SPIRIT_SAVE_WINDOW_S,
  GUARDIAN_SPIRIT_SPELL_ID,
  guardianSpiritCastCooldownSeconds,
  isHealerSpec,
  isPassiveProcCast,
  isPressOfCooldown,
  kitSpellNameOf,
  playerTalentIdSets,
  talentReplacementsOf,
  unitCooldownOf,
  unitHoldsScriptedTalent,
} from "./cooldowns";
import { METAMORPHOSIS_ID } from "./demonForm";
import { castlessMarkerAt } from "./hiddenPress";
import { logInstantOf } from "./logEra";
import { directResetTargets } from "./mechanismRegistry";
import {
  ascendanceGiftMs,
  castRowActivationMs,
  METAMORPHOSIS_LANDING_DUE,
  metamorphosisLandingDue,
} from "./offensiveAuraOccurrences";
import { historyClock } from "./openingHistory";
import { packRecovery } from "./packRecovery";
import {
  ADAPTATION_LOCKOUT_AURA_ID,
  ADAPTATION_TRIGGER_AURA_ID,
  MEDALLION_SPELL_ID,
  medallionHiddenPressMs,
  pvpTrinketUses,
  trinketLockReadyAt,
} from "./pvpTrinketUses";
import { type CastFailedEvent, replayFailuresOf } from "./rawStreams";
import {
  CLOCK_ROLLBACK_BASIS,
  REPLAY_OTHER_MIN_SECONDS,
} from "./replayCooldownGap";
import { type GrantContext, indexRecharge, type RechargeEvidence, recoveryEffects, restoredChargeBounds, type TemporaryCapacity } from "./replayRecharge";
import { replayReductions } from "./replayReductions";
import { roundEndMs } from "./roundEnd";
import { roundLinesOf } from "./roundLines";
import { OFFENSIVE_CD_SPELL_IDS } from "./spellDanger";
import { swiftRecallTriggers, tremorWindows } from "./swiftRecall";
import { talentRankOf } from "./talentOwnership";
import { isLoadoutFullyResolved, talentsOf } from "./talents";
import { DPS_TRINKET_CD_S, HEALER_TRINKET_CD_S } from "./trinketCooldown";
import {
  detectTrinketType,
  equippedBadgeCount,
  GLADIATOR_BADGE_SPELL_ID,
} from "./trinketType";

type ReplayMode = "live" | "review";

/** The nominal ledger is deliberately separate from readiness. Never use
 * the modeled return alone to resolve a variable or disputed timer. */
export interface RechargeTrace {
  packRecovery?: ReturnType<typeof packRecovery>;
  id: string;
  atMs: number;
  /** All observed presses, including casts paid by temporary grants. */
  spendsMs: number[];
  paidMs?: number[];
  instantCast?: import("./surgeRecharge").InstantCast;
  possibleGrant?: { id: string; startLine: number; gainLine: number; successLine: number };
  grantContext?: GrantContext;
  heldGrant?: { id:string; line:number };
  /** The upper limit can be observed without knowing the current extra charge. */
  temporaryCapacity?: TemporaryCapacity;
  adjustments?: RechargeEvidence[];
  resetsMs: number[];
  resetSources: { atMs: number; spellId: string; line: number | null }[];
  credits: {
    atMs: number;
    seconds: number | null;
    oneCharge: boolean;
    pressAtMs?: number;
    earnedAtMs?: number;
    earnedByCastIds?: string[];
  }[];
  capacity: number;
  recoverySeconds: number;
  modeledCharges: number;
  modeledNextMs: number | null;
  /** Counterfactual inventory only. Neither clock proves input eligibility. */
  rateStock?: {
    kind: "retained" | "recharge" | "credit";
    capacity: number;
    charges: number;
    paidMs: number;
    sinceMs: number;
    withoutRateReadyMs: number;
  };
  startMs: number;
  history: ChargeEvent[];
  /** Audit only. Cumulative additions and bounds on how many remain, never extra charges. */
  restored?: ReturnType<typeof restoredChargeBounds>;
  variable: boolean;
  pending: boolean;
  clockUncertain: boolean;
}

type ReplayCooldownRead = {
  id: string;
  name: string;
  kind: "trinket" | "defensive" | "other";
  state: string;
  pressMs: number | null;
  readyMs: number | null;
  /** Replay-only estimate. Spacing never consumes or replenishes a charge. */
  chargeStock?: { remaining: number; capacity: number; spacingUntilMs?: number };
  /** Recheck the unaccelerated clock even if the revised estimate already crossed zero. */
  recheckMs?: number;
  variableRecovery?: boolean;
  uncertainAdjustment?: boolean;
  basis: string;
  possibleRecall?: { nominalMs: number; lines: number[] };
  returnWithinSlack?: boolean;
  nextPressMs?: number | null;
};

type ReplaySpell = Pick<ReplayCooldownRead, "id" | "name" | "kind"> & {
  knownFromMs: number;
  cooldownSeconds: number;
  charges: number;
  spacingMs?: number;
  mayReturnEarly: boolean;
  presses: number[];
  livePresses?: number[];
  /** a press dated before the row that shows it: that row's instant */
  knownAt?: Map<number, number>;
  /** where evidence of a press stands and is not yet known to be one */
  rowDue?: ReadonlyArray<{ from: number; to: number }>;
  adjust?: ReturnType<ReturnType<typeof indexRecharge>>;
  resets: number[];
  resetSources?: RechargeTrace["resetSources"];
  credits?: IEventTrigger[];
};

function byTime(a: number, b: number): number {
  return a - b;
}

function backBy(readyMs: number, atMs: number) {
  return readyMs <= atMs + CD_INSTANT_SLACK_S * 1000;
}

function upperBound(times: readonly number[], at: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (times[mid] <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Evangelism can follow the Radiance it triggered. A read inside
 * that gap must still price the apparent spend. Bind the visible rows
 * again when the prefix changes, including for backwards seeks. */
function replayRadiance(unit: ICombatUnit, start: number, end: number) {
  const rows = radianceRows(unit, start, end);
  const times = rows.map((r) => r.logLine.timestamp);
  let count = -1;
  let presses: number[] = [];
  return (atMs: number) => {
    const seen = upperBound(times, atMs);
    if (seen !== count) {
      count = seen;
      presses = [];
      const prefix = rows.slice(0, seen);
      for (const row of prefix) {
        if (row.spellId !== "194509" || radianceTrigger(row, prefix)) continue;
        const ms = row.logLine.timestamp;
        if (ms - (presses.at(-1) ?? -Infinity) > 100) presses.push(ms);
      }
    }
    return presses;
  };
}

// A line-ordered rollback is evidence of ambiguous elapsed time, not a new
// time base. Require adjacent log rows and samples on both sides so a single
// delayed event cannot shift a timer. Cache only on the immutable round.
type Rollback = { high: number; low: number; observed: number };
const clockCache = new WeakMap<AtomicArenaCombat, Rollback[]>();
function replayClockBreaks(combat: AtomicArenaCombat): readonly Rollback[] {
  const cached = clockCache.get(combat);
  if (cached) return cached;
  const times = new Map<number, number>();
  for (const u of Object.values(combat.units)) {
    for (const row of u.advancedActions ?? []) {
      const line = row.logLine.lineIndex;
      if (
        line != null &&
        row.timestamp >= combat.startTime &&
        row.timestamp <= combat.endTime
      )
        times.set(line, row.timestamp);
    }
  }
  const ordered = [...times.entries()].sort(([a], [b]) => a - b);
  const breaks: Rollback[] = [];
  for (let i = 2; i + 1 < ordered.length; i++) {
    const [line, low] = ordered[i]!;
    const [before, high] = ordered[i - 1]!;
    if (line !== before + 1 || backBy(high, low)) continue;
    const prior = ordered[i - 2]![1],
      next = ordered[i + 1]![1];
    if (prior <= high && low <= next && next < prior)
      breaks.push({ high, low, observed: Math.max(high, next) });
  }
  clockCache.set(combat, breaks);
  return breaks;
}

const POWER_INFUSION = "10060";

function metadataAtOpen(unit: ICombatUnit): ICombatUnit {
  // All array fields on a combat unit are event streams. Loadout arrays
  // live inside info. Never let new optional streams enter roster discovery.
  const open = { ...unit };
  for (const [key, value] of Object.entries(unit))
    if (Array.isArray(value)) Object.assign(open, { [key]: [] });
  return open;
}

/** What a reading says in place of "ready" while evidence of a cast-less press
 * stands that is not, or not yet, known to be one. */
const PRESS_ROW_DUE = "evidence of a press went up; no row says whether it was one";

/** Which presses beyond a cast row's own a reading spends. Every reader of the
 * product reads without them, as it did before the action stack: only the
 * stack asks (stackOffSurface.test.ts holds the rest to that). */
export interface ReplayEvidence {
  /** a Metamorphosis logged by its landing is dated at its form, and an
   * unlanded form is a doubt about "ready" */
  landings?: boolean;
  /** the buttons of `CASTLESS_PRESSES` that mostly do write their cast row,
   * and the doubt evidence nobody can place leaves */
  castless?: boolean;
}
/** Every press the action stack can tell from what it left. */
export const STACK_EVIDENCE: ReplayEvidence = { landings: true, castless: true };

/** F5: cast IDs with a separately observed short recovery in 890 files.
 * Of four categories with a DB2 gap >= 2 s below their recharge time,
 * only these two had adjacent casts in the sample. */
export const REPLAY_CHARGE_SPACING: Readonly<Record<string, CombatUnitSpec>> = {
  "1249625": CombatUnitSpec.Monk_Windwalker,
  "185313": CombatUnitSpec.Rogue_Subtlety,
};

/** Pre-index the holder's observed events. Live reads use round-opening
 * metadata and chronological evidence; review can point to the next actual
 * press as an upper bound on availability. */
export function makeReplayCooldown(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  /** Optional, explicit additional button ids for offline queries. Preserve
   * the default replay menu and share prefix, charge and reduction logic. */
  additionalButtons?: (id: string) => boolean,
  castFailures?: readonly CastFailedEvent[],
  /** Only the round display opts in. Offline audits also call the default reader. */
  display?: "round-display",
  evidenceOf: ReplayEvidence = {},
) {
  const start = combat.startTime;
  const end = roundEndMs(combat);
  const inRound = (ms: number) => ms >= start && ms <= end;
  const inPrefix = metadataAtOpen(unit);
  const packLoadout = unit.spec === "253" && talentRankOf(inPrefix, "472358") === 1 && talentsOf(inPrefix);
  const checkPack = packLoadout && isLoadoutFullyResolved(253, packLoadout);
  let packClock: ReturnType<typeof historyClock> | undefined;
  const breaks = replayClockBreaks(combat);
  const menu = (holder: ICombatUnit) =>
    extractMajorCooldowns(
      holder,
      { ...combat, units: { [unit.id]: holder } },
      { withBaselineOnly: true },
    );
  const open = menu(inPrefix);
  // UNIT_DIED with the unconscious flag can establish Feign Death without
  // a success row. Preserve its review entry, but date any new membership
  // from the first in-round witness. Membership alone does not price a CD.
  const first = unit.unconsciousRecords
    ?.filter((row) => inRound(row.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp)[0];
  const discovered = first
    ? menu({ ...inPrefix, unconsciousRecords: [first] }).filter(
        (entry) => !open.some((cd) => cd.spellId === entry.spellId),
      )
    : [];
  const epoch = logInstantOf(combat, start);
  const canonical = (id: string) => canonicalSpellId(id, epoch);
  // Presses that leave no cast row (`CASTLESS_PRESSES`): the own applications
  // of the button's evidence, inside the round, that the ledger's predicate
  // itself returns as a press — at that very instant, asked without the
  // unit's unconscious rows (those list Feign Death and price nothing here, so
  // they must not lend a press to an aura row the predicate turned down; a
  // hunter without Survival Tactics therefore has the button listed and not
  // spent, cooldownLifecycle.test.ts). Review asks the predicate with the
  // whole round. Live asks it with the rows stamped up to that application
  // only, so a row that arrives later never adds, moves or removes a press a
  // live reading already gave.
  interface Evidence {
    live: number[];
    review: number[];
    knownAt: Map<number, number>;
    /** (no end: as long as the button's cooldown would run) */
    due: Array<{ from: number; to?: number }>;
  }
  const evidencePresses = new Map<string, Evidence>();
  const ownApplications = (ids: readonly string[]) =>
    [
      ...new Set(
        (unit.auraEvents ?? [])
          .filter(
            (a) =>
              !!a.spellId &&
              ids.includes(a.spellId) &&
              a.srcUnitId === unit.id &&
              a.destUnitId === unit.id &&
              a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
              inRound(a.logLine.timestamp),
          )
          .map((a) => a.logLine.timestamp),
      ),
    ].sort(byTime);
  const castRowsOf = (id: string) =>
    (unit.spellCastEvents ?? [])
      .filter(
        (c) =>
          c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && c.spellId === id,
      )
      .map((c) => c.logLine.timestamp)
      .sort(byTime);
  const auraOnly: ICombatUnit = { ...unit, unconsciousRecords: [] };
  const upTo = (ms: number): ICombatUnit => ({
    ...auraOnly,
    auraEvents: (unit.auraEvents ?? []).filter(
      (a) => a.logLine.timestamp <= ms,
    ),
    spellCastEvents: (unit.spellCastEvents ?? []).filter(
      (c) => c.logLine.timestamp <= ms,
    ),
  });
  const gives = (holding: ICombatUnit, id: string, endMs: number, ms: number) =>
    castlessPressesMs(holding, id, start, endMs).includes(ms);
  /**
   * A button that mostly does write a cast row. The evidence raises a doubt
   * about "ready" at once, whatever the ledger will make of the round: until
   * the row comes; until the pairing has run out, when it is the press the
   * ledger prices (`knownAt`); or, where the ledger does not take it for one
   * (it reads no evidence in a round that has a logged press), for as long as
   * the press it may be would keep the button down.
   */
  const pairedEvidence = (id: string, instants: readonly number[], waitMs: number) => {
    const rows = castRowsOf(id);
    const beside = (ms: number, before = waitMs) =>
      rows.find((c) => c >= ms - before && c - ms <= waitMs);
    const gift = (ms: number) =>
      id === "384352" ? ascendanceGiftMs(unit, ms) : undefined;
    // (a log that may be from either side of the change: a doubt, no press)
    const dated = auraPressEraIsKnown(id, epoch);
    const evidence: Evidence = {
      live: [],
      review: instants.filter(
        (ms) =>
          dated &&
          beside(ms) === undefined &&
          gift(ms) === undefined &&
          gives(auraOnly, id, end, ms),
      ),
      knownAt: new Map(),
      due: [],
    };
    for (const ms of instants) {
      // a cast row beside the evidence is the press, and is read as one
      const row = beside(ms);
      const given = gift(ms);
      const said = Math.min(row ?? Infinity, given ?? Infinity);
      if (said <= ms) continue;
      // (an extension of a buff still up is no evidence: the ledger's own
      // reading of the auras, without what the cast rows would settle)
      if (!gives({ ...upTo(ms), spellCastEvents: [] }, id, ms, ms)) continue;
      if (said < Infinity) {
        evidence.due.push({ from: ms, to: said });
        continue;
      }
      // (past the last millisecond the row may be stamped)
      const known = ms + waitMs + 1;
      if (dated && gives(upTo(known), id, known, ms)) {
        evidence.due.push({ from: ms, to: known });
        evidence.live.push(ms);
        evidence.knownAt.set(ms, known);
      } else evidence.due.push({ from: ms });
    }
    return evidence;
  };
  for (const [rawId, { holder, rowWithinPairs }] of Object.entries(
    CASTLESS_PRESSES,
  )) {
    if (unit.class !== holder || (rowWithinPairs && !evidenceOf.castless))
      continue;
    const auraIds = auraOnlyActivationIdsAt(rawId, epoch);
    if (!auraIds) continue;
    const instants = ownApplications(auraIds);
    if (!instants.length) continue;
    const evidence: Evidence = rowWithinPairs
      ? pairedEvidence(
          rawId,
          instants,
          rowWithinPairs * SAVE_CAST_AURA_PAIR_S * 1000,
        )
      : {
          live: instants.filter((ms) => gives(upTo(ms), rawId, ms, ms)),
          review: instants.filter((ms) => gives(auraOnly, rawId, end, ms)),
          knownAt: new Map(),
          due: [],
        };
    if (evidence.live.length || evidence.review.length || evidence.due.length)
      evidencePresses.set(canonical(rawId), evidence);
  }
  // A marker a trigger puts up too (`CASTLESS_NO_SPEND`) is no press beside
  // that trigger, one beside a cast row, and neither known alone: a doubt.
  if (evidenceOf.castless)
    for (const [rawId, { trigger }] of Object.entries(CASTLESS_NO_SPEND)) {
      if (!trigger || unit.class !== trigger.holder) continue;
      const due = ownApplications([rawId])
        .filter((ms) => castlessMarkerAt(unit, rawId, ms) === "unexplained")
        .map((from) => ({ from }));
      if (due.length)
        evidencePresses.set(canonical(rawId), {
          live: [],
          review: [],
          knownAt: new Map(),
          due,
        });
    }
  // a live reading lists the button from live evidence only
  const evidenceKnownFrom = (id: string) => {
    const evidence = evidencePresses.get(id);
    const [ms = Infinity] = evidence?.live ?? [];
    return evidence?.knownAt.get(ms) ?? ms;
  };
  const spells: ReplaySpell[] = [];
  const byId = new Map<string, ReplaySpell>();
  const catalog = new Map(
    classMetadata
      .find((entry) => entry.unitClass === unit.class)
      ?.abilities.map((entry) => [canonical(entry.spellId), entry]) ?? [],
  );
  // Expanded offline readers apply their own evidence requirements for a
  // restriction (actionCooldown.chargeButtonRecovery). Keep those separate.
  const spacingFor = (id: string) => {
    if (display !== "round-display" || additionalButtons || !REPLAY_CHARGE_SPACING[id] ||
        REPLAY_CHARGE_SPACING[id] !== unit.spec) return undefined;
    const effect = spellEffectData[id];
    const gap = effect?.cooldownSeconds;
    const recharge = effect?.charges?.chargeCooldownSeconds;
    return gap && recharge && gap > 0 && gap < recharge ? gap * 1000 : undefined;
  };
  function register(
    id: string,
    name: string,
    kind: ReplaySpell["kind"],
    knownFromMs: number,
  ): ReplaySpell | undefined {
    const own = unitCooldownOf(inPrefix, id);
    const spacingMs = own && own.charges > 1 ? spacingFor(id) : undefined;
    if (
      !own ||
      own.cooldownSeconds <= 0 ||
      (kind === "other" &&
        own.cooldownSeconds < REPLAY_OTHER_MIN_SECONDS &&
        !spacingMs &&
        !additionalButtons?.(id))
    )
      return undefined;
    const spell: ReplaySpell = {
      id,
      name,
      kind,
      knownFromMs,
      cooldownSeconds: own.cooldownSeconds,
      charges: own.charges,
      spacingMs,
      mayReturnEarly: cooldownMayReturnEarlyFor(inPrefix, id),
      presses: [],
      resets: [],
    };
    spells.push(spell);
    byId.set(id, spell);
    return spell;
  }
  const casts = (unit.spellCastEvents ?? [])
    .filter(
      (row) =>
        row.srcUnitId === unit.id &&
        row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        inRound(row.logLine.timestamp),
    )
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);
  const passiveIds = new Set<string>();
  for (const cd of [...open, ...discovered]) {
    const id = canonical(cd.spellId);
    if (cdIsProcOnly(cd)) {
      passiveIds.add(id);
      continue;
    }
    if (id === MEDALLION_SPELL_ID || byId.has(id)) continue;
    const kind = cd.tag === SpellTag.Defensive ? "defensive" : "other";
    const knownFrom =
      first && discovered.includes(cd) ? first.timestamp : -Infinity;
    // A prior direct cast registers its own catalog entry in press order.
    // Do not hoist it ahead of badges or other buttons because an
    // unconscious row will arrive later in the log.
    if (
      knownFrom !== -Infinity &&
      catalog.has(id) &&
      casts.some(
        (row) =>
          row.logLine.timestamp < knownFrom &&
          canonical(row.spellId) === id &&
          !isPassiveProcCast(row),
      )
    )
      continue;
    const spell = register(id, kitSpellNameOf(cd, inPrefix), kind, knownFrom);
    if (spell && cd.kitSpellId) byId.set(canonical(cd.kitSpellId), spell);
  }
  // An aura press of a button neither the opening menu nor an unconscious
  // row lists: registered here, after the menu's entries and before any
  // button its first cast registers — the place an unconscious row puts
  // Feign Death, so a later row of either kind does not reorder the list.
  // (A live reading lists a button from its first press seen, whatever
  // `knownFromMs` says.)
  for (const [id, { live, review }] of evidencePresses) {
    if (byId.has(id) || !(live.length || review.length)) continue;
    const entry = catalog.get(id);
    register(
      id,
      entry?.name ?? getEnglishSpellName(id, ""),
      entry?.tags.includes(SpellTag.Defensive) ? "defensive" : "other",
      evidenceKnownFrom(id),
    );
  }
  const badges = equippedBadgeCount(inPrefix);
  if (badges) {
    const id = GLADIATOR_BADGE_SPELL_ID;
    const badge: ReplaySpell = {
      id,
      name: "Gladiator's Badge",
      kind: "trinket",
      knownFromMs: -Infinity,
      cooldownSeconds: unitCooldownOf(inPrefix, id)?.cooldownSeconds ?? 0,
      charges: badges,
      mayReturnEarly: badges > 1,
      presses: [],
      resets: [],
    };
    spells.push(badge);
    byId.set(id, badge);
  }

  const shellReplacements =
    unit.class === CombatUnitClass.DeathKnight
      ? talentReplacementsOf(inPrefix)
      : undefined;
  let infusionOnAlly: (typeof casts)[number] | undefined;
  const trinketRows: number[] = [];
  // The racial presses that lock the trinket are the ones the prompt's
  // trinket ledger reads (`breakAbilityPresses`): Stoneform and Fireblood are
  // never logged as a cast, only their buff goes up, and a cast-keyed reader
  // left the Medallion "ready" through their lock (a healer's Medallion back
  // at 138.9 s read ready from 139 s with Stoneform pressed at 135.5 s).
  // Each press counts from the row that first shows it (`seenMs`): a live
  // reading must not know a press whose cast row is not logged yet. Buff rows
  // are read from the round's start, so a buff listed again in the round
  // after going up just before it still locks.
  const racialRows: Array<{ atMs: number; id: string }> =
    breakAbilityPressEvidence(unit, start)
      .filter(
        (p) => SHARED_CD_RACIAL_SPELL_IDS.has(p.spellId) && inRound(p.seenMs),
      )
      .map((p) => ({ atMs: p.seenMs, id: p.spellId }));
  for (let i = 0; i < casts.length; i++) {
    const row = casts[i];
    const ms = row.logLine.timestamp;
    const id = canonical(row.spellId);
    if (id === MEDALLION_SPELL_ID) {
      trinketRows.push(ms);
      continue;
    }
    if (passiveIds.has(id) || isPassiveProcCast(row)) continue;
    // A direct cast of the active reset talent is its evidence. Restrict
    // this reader to the simple full-reset rows; other trigger shapes rely
    // on interval, target or proc pairing and remain unknown in replay.
    for (const target of directResetTargets(id)) {
      const tracked = byId.get(canonical(target));
      if (tracked && tracked.presses.at(-1) !== ms) {
        tracked.resets.push(ms);
        (tracked.resetSources ??= []).push({
          atMs: ms, spellId: row.spellId, line: row.logLine.lineIndex ?? null,
        });
      }
    }
    const entry = catalog.get(id);
    let spell = byId.get(id);
    if (
      !spell &&
      (entry || OFFENSIVE_CD_SPELL_IDS.has(id) || spacingFor(id) || additionalButtons?.(id))
    ) {
      const kind = entry?.tags.includes(SpellTag.Defensive)
        ? "defensive"
        : "other";
      spell = register(
        id,
        entry?.name ?? getEnglishSpellName(id, row.spellName),
        kind,
        Infinity,
      );
    }
    if (!spell || id === "194509") continue;
    const prefix = casts.slice(0, i + 1);
    if (isNoPressRow(row, prefix)) continue;
    if (
      FORM_COOLDOWN_BUFF_BY_CAST_ID[row.spellId] &&
      isFormReshiftCast(
        {
          id: unit.id,
          auraEvents: unit.auraEvents.filter(
            (aura) => aura.logLine.timestamp <= ms,
          ),
        },
        row,
      )
    )
      continue;
    // Twins of the Sun Priestess can log the self SUCCESS after the ally
    // press. Require the caster’s own buff between the two lines. Never
    // use an aura after the self SUCCESS, including in review.
    if (id === POWER_INFUSION) {
      if (row.destUnitId === unit.id) {
        const first = infusionOnAlly;
        infusionOnAlly = undefined;
        if (
          first !== undefined &&
          ms > first.timestamp &&
          unit.auraEvents.some(
            (a) =>
              a.spellId === id &&
              a.srcUnitId === unit.id &&
              a.destUnitId === unit.id &&
              (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
                a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
              a.timestamp >= first.timestamp &&
              a.logLine.lineIndex != null &&
              first.logLine.lineIndex != null &&
              row.logLine.lineIndex != null &&
              a.logLine.lineIndex > first.logLine.lineIndex &&
              a.logLine.lineIndex < row.logLine.lineIndex &&
              a.timestamp <= ms &&
              (backBy(ms, first.timestamp) ||
                // After a logging stall, both halves can arrive seconds
                // apart. Require the actual talent and two adjacent
                // SUCCESS/APPLIED pairs inside one buff lifetime.
                (a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
                  a.timestamp === ms &&
                  a.logLine.lineIndex + 1 === row.logLine.lineIndex &&
                  ms - first.timestamp <
                    (spellEffectData[id]?.durationSeconds ?? 0) * 1000 &&
                  unitHoldsScriptedTalent(inPrefix, "373466") &&
                  combat.units[first.destUnitId]?.auraEvents.some(
                    (ally) =>
                      ally.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
                      ally.spellId === id &&
                      ally.srcUnitId === unit.id &&
                      ally.destUnitId === first.destUnitId &&
                      ally.timestamp >= first.timestamp &&
                      ally.timestamp < ms &&
                      backBy(ally.timestamp, first.timestamp) &&
                      ally.logLine.lineIndex === first.logLine.lineIndex! + 1 &&
                      ally.logLine.lineIndex < a.logLine.lineIndex!,
                  ))),
          )
        )
          continue;
      } else
        infusionOnAlly =
          combat.units[row.destUnitId]?.reaction === unit.reaction &&
          combat.units[row.destUnitId]
            ? row
            : undefined;
    }
    // Spellwarden can target an ally. Share only an observed spend with
    // the other shell row if already registered. Never discover a button
    // from a future cast or treat the recipient's aura as their press.
    const otherShell =
      id === "410358"
        ? byId.get("48707")
        : id === "48707"
          ? byId.get("410358")
          : undefined;
    if (
      otherShell &&
      otherShell !== spell &&
      shellReplacements &&
      isPressOfCooldown(
        row,
        otherShell.id,
        otherShell.name,
        shellReplacements,
        unit,
      ) &&
      ms - (otherShell.presses.at(-1) ?? -Infinity) > 100
    )
      otherShell.presses.push(ms);
    // A press logged by its landing (Havoc Metamorphosis) is dated where the
    // prompt's ledger dates it, off the rows up to that landing. A live
    // reading learns of it from the landing row on (`knownAt`).
    const pressMs = evidenceOf.landings
      ? castRowActivationMs(
          { ...unit, spellCastEvents: prefix },
          row.spellId,
          ms,
        )
      : ms;
    if (pressMs !== ms) {
      if (pressMs - (spell.presses.at(-1) ?? -Infinity) > 100) {
        spell.presses.push(pressMs);
        (spell.knownAt ??= new Map()).set(pressMs, ms);
      }
      continue;
    }
    const last = spell.presses.at(-1) ?? -Infinity;
    const lastLive = spell.livePresses?.at(-1) ?? last;
    let keepReview = ms - last > 100;
    let keepLive = ms - lastLive > 100;
    // A Rage payment can follow an automatic delivery inside the duplicate
    // guard. Review keeps its full-round evidence. Live fixes the identity
    // at the payment row, before later re-stating batches can be seen.
    if (
      (!keepReview || !keepLive) &&
      id === autoStrike.target && replayBuildMatches &&
      unit.spec === autoStrike.spec && talentRankOf(inPrefix, autoStrike.source) > 0 &&
      row.timestamp === ms && row.powerCosts?.length === 1 &&
      row.powerCosts[0]?.type === CombatUnitPowerType.Rage && row.powerCosts[0].cost > 0
    ) {
      if (!keepReview && ms > last)
        keepReview = casts.some(c => c.timestamp === last && c.spellId === id &&
          automaticStrikeOrigin(unit, casts, c) !== undefined);
      if (!keepLive && ms > lastLive) {
        const line = row.logLine.lineIndex;
        const beforePayment = (logLine: typeof row.logLine) =>
          logLine.timestamp <= ms &&
          (line == null || logLine.lineIndex == null || logLine.lineIndex < line);
        const visible = {
          ...unit,
          auraEvents: unit.auraEvents.filter(a => beforePayment(a.logLine)),
        };
        keepLive = prefix.some(c => c.timestamp === lastLive && c.spellId === id &&
          beforePayment(c.logLine) && automaticStrikeOrigin(visible, prefix, c) !== undefined);
      }
    }
    if (keepLive !== keepReview) spell.livePresses ??= spell.presses.slice();
    if (keepLive) spell.livePresses?.push(ms);
    if (keepReview) spell.presses.push(ms);
  }
  // The aura presses of `CASTLESS_PRESSES` join the cast-row presses
  // in time order. A cast row and the aura it puts up are one press, counted
  // at whichever is stamped first: a row no further than
  // FEIGN_DEATH_ROW_PAIR_MS after a press already counted adds nothing, so a
  // cast row that turns up after the aura never takes the aura's press away.
  for (const [id, evidence] of evidencePresses) {
    const spell = byId.get(id);
    if (!spell) continue;
    if (evidence.due.length)
      spell.rowDue = evidence.due.map(({ from, to }) => ({
        from,
        to: to ?? from + spell.cooldownSeconds * 1000,
      }));
    for (const [ms, known] of evidence.knownAt)
      (spell.knownAt ??= new Map()).set(ms, known);
    const joined = (base: readonly number[], extra: readonly number[]) => {
      const out: number[] = [];
      for (const ms of [...base, ...extra].sort(byTime))
        if (ms - (out.at(-1) ?? -Infinity) > FEIGN_DEATH_ROW_PAIR_MS)
          out.push(ms);
      return out;
    };
    const fromCasts = spell.presses;
    const livePresses = joined(spell.livePresses ?? fromCasts, evidence.live);
    spell.presses = joined(fromCasts, evidence.review);
    if (
      spell.livePresses ||
      livePresses.length !== spell.presses.length ||
      livePresses.some((ms, i) => ms !== spell.presses[i])
    )
      spell.livePresses = livePresses;
  }
  const radiance = byId.get("194509");
  const radianceAt = radiance && replayRadiance(unit, start, end);
  if (radiance && radianceAt) radiance.presses = radianceAt(end);
  // The recovery of this one-charge button depends on its own expiration
  // or save. Never expose the eventual result while the save is pending.
  const angel =
    byId.has(GUARDIAN_SPIRIT_SPELL_ID) &&
    playerTalentIdSets(inPrefix).talentedSpellIds?.has(
      GUARDIAN_ANGEL_TALENT_ID,
    );
  const recoveries = new Map<number, number>();
  function spiritRecovery(press: number, fast: number) {
    const cached = recoveries.get(press);
    if (cached !== undefined) return cached;
    const cutoff = press + GUARDIAN_SPIRIT_SAVE_WINDOW_S * 1000;
    const seconds = guardianSpiritCastCooldownSeconds(
      {
        ...inPrefix,
        spellCastEvents: casts.filter((row) => row.logLine.timestamp <= press),
        healOut: unit.healOut.filter((h) => h.timestamp <= cutoff),
      },
      Object.values(combat.units).map((u) => ({
        id: u.id,
        auraEvents: u.auraEvents.filter((a) => a.timestamp <= cutoff),
      })),
      (press - start) / 1000,
      start,
      effectiveCooldownSeconds(GUARDIAN_SPIRIT_SPELL_ID) ?? fast,
      fast,
    );
    recoveries.set(press, seconds);
    return seconds;
  }
  const trinketType = detectTrinketType(inPrefix);
  const healer = isHealerSpec(unit.spec);
  const trinketCooldown =
    (healer ? HEALER_TRINKET_CD_S : DPS_TRINKET_CD_S) * 1000;
  const hidden = medallionHiddenPressMs(unit, start, end).sort(byTime);
  const tremor = tremorWindows(unit, combat, unitHoldsScriptedTalent(inPrefix, "445027"), end);
  const recharge = indexRecharge(
    unit, inPrefix, casts, start, canonical, () => castFailures ?? replayFailuresOf(combat), combat.units, combat,
  );
  const reductions = replayReductions(unit, inPrefix, start, end);
  for (const spell of spells)
    if (spell.presses.length) {
      spell.adjust = recharge(spell.id);
      spell.credits = [
        ...reductions(spell.id),
        ...swiftRecallTriggers(
          unit,
          combat,
          spell.id,
          (id) => unitHoldsScriptedTalent(inPrefix, id),
          end,
          CD_INSTANT_SLACK_S * 1000,
        ),
      ].sort((a, b) => a.atMs - b.atMs);

    }
  const adaptationUses = pvpTrinketUses(unit).filter(
    (p) => p.kind === "adaptation" && inRound(p.atMs),
  );
  const adaptationLockouts = (unit.auraEvents ?? [])
    .filter(
      (a) =>
        a.spellId === ADAPTATION_LOCKOUT_AURA_ID && a.destUnitId === unit.id,
    )
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);

  return (
    atMs: number,
    mode: ReplayMode,
    trace?: { id: string; beforeLine?: number; record: (row: RechargeTrace) => void },
  ): ReplayCooldownRead[] => {
    const index = upperBound(trinketRows, atMs);
    const last = trinketRows[index - 1];
    const hiddenLast =
      mode === "review" ? hidden[upperBound(hidden, atMs) - 1] : undefined;
    const latest = Math.max(last ?? -Infinity, hiddenLast ?? -Infinity);
    const future = mode === "review" ? trinketRows[index] : undefined;
    const trinket = {
      id: MEDALLION_SPELL_ID,
      name: "Gladiator's Medallion",
      kind: "trinket" as const,
    };
    const readings: ReplayCooldownRead[] = [];
    const racialReady = trinketLockReadyAt(racialRows, atMs, (row) =>
      row.atMs > latest
        ? {
            countFrom: row.atMs,
            readyAt: row.atMs + racialTrinketLockoutMs(row.id, healer),
          }
        : undefined,
    );
    if (
      Number.isFinite(latest) ||
      (trinketType === "Gladiator" && racialReady > atMs)
    ) {
      const modeledReady = Math.max(latest + trinketCooldown, racialReady);
      const fasterRecast =
        future !== undefined && !backBy(modeledReady, future);
      const ready = backBy(modeledReady, atMs);
      readings.push({
        ...trinket,
        state: fasterRecast
          ? "unknown"
          : ready
            ? "ready-modeled"
            : "on-cooldown-modeled",
        pressMs: latest === last ? last : null,
        readyMs:
          fasterRecast || (hiddenLast !== undefined && latest === hiddenLast)
            ? null
            : modeledReady,
        basis: fasterRecast
          ? `next observed press by ${future} ms`
          : hiddenLast !== undefined && latest === hiddenLast
            ? `aura relisted at ${latest} ms; press time is unknown`
            : racialReady === modeledReady
              ? "observed racial shared lockout"
              : "observed press and role-specific cooldown",
        returnWithinSlack: !fasterRecast && ready && modeledReady > atMs,
        nextPressMs: future ?? null,
      });
    } else if (trinketType === "Adaptation") {
      const lockout = adaptationLockouts
        .filter((a) => a.logLine.timestamp <= atMs)
        .at(-1);
      const applied = lockout?.logLine.event === LogEvent.SPELL_AURA_APPLIED;
      const corroborated =
        mode === "review"
          ? adaptationUses.filter((p) => p.atMs <= atMs).at(-1)
          : undefined;
      readings.push({
        id: ADAPTATION_TRIGGER_AURA_ID,
        name: "Adaptation",
        kind: "trinket",
        state: applied ? "passive-lockout-observed" : "passive",
        pressMs: null,
        readyMs: null,
        basis: corroborated
          ? `passive activation at ${corroborated.atMs} ms`
          : applied
            ? "lockout aura applied"
            : "equipment",
      });
    } else {
      readings.push({
        ...trinket,
        state:
          trinketType === "Relentless" || trinketType === "None"
            ? "unavailable"
            : "unknown",
        pressMs: null,
        readyMs: null,
        basis:
          trinketType === "None"
            ? "no PvP trinket in known slots"
            : trinketType === "Relentless"
              ? "Relentless is passive"
              : trinketType === "Gladiator"
                ? "equipped; use state unobserved"
                : "trinket slots unknown",
      });
    }

    for (const spell of spells) {
      const presses = spell === radiance && radianceAt
        ? radianceAt(atMs)
        : mode === "live" && spell.livePresses
          ? spell.livePresses
          : spell.presses;
      let seen = upperBound(presses, atMs);
      if (mode === "live" && spell.knownAt)
        while ((spell.knownAt.get(presses[seen - 1]!) ?? -Infinity) > atMs)
          seen--;
      if (atMs < spell.knownFromMs && !seen && mode === "live") continue;
      const previous = presses[seen - 1];
      const next =
        mode === "review"
          ? spell.presses[
              spell === radiance ? upperBound(spell.presses, atMs) : seen
            ]
          : undefined;
      const display = { id: spell.id, name: spell.name, kind: spell.kind };
      if (!seen || spell.cooldownSeconds <= 0) {
        readings.push({
          ...display,
          state: "unknown",
          pressMs: previous ?? null,
          readyMs: null,
          basis:
            next === undefined
              ? "no prior observed spend"
              : `next observed press by ${next} ms`,
          nextPressMs: next ?? null,
        });
        continue;
      }
      const spirit = angel && spell.id === GUARDIAN_SPIRIT_SPELL_ID;
      const pending =
        spirit && atMs < previous + GUARDIAN_SPIRIT_SAVE_WINDOW_S * 1000;
      const recovery =
        spirit && !pending
          ? spiritRecovery(previous, spell.cooldownSeconds)
          : spell.cooldownSeconds;
      const resetIndex = upperBound(spell.resets, atMs);
      const resets = spell.resets.slice(0, resetIndex);
      const credits = spell.credits?.filter((g) => g.atMs <= atMs) ?? [];
      const effects = (elapsed: (ms: number) => number) => [
        ...resets.map((ms) => ({ atSeconds: elapsed(ms), seconds: Infinity })),
        ...credits.map((g) => ({
          atSeconds: elapsed(g.atMs),
          seconds: g.seconds,
          oneCharge: g.oneCharge,
        })),
      ];
      const capture = mode === "live" && trace?.id === spell.id;
      const checkBeasts = checkPack && spell.id === "217200";
      const simulate = capture || checkBeasts ? chargeHistoryAt : chargeStateAt;
      const observed = presses.slice(0, seen);
      const correction = !pending && !breaks.some(b => b.observed <= atMs)
        ? spell.adjust?.(observed, atMs, spell.charges, credits, resets, recovery, capture ? trace?.beforeLine : undefined)
        : undefined;
      const adjusted = correction?.evidence.length || correction?.held || correction?.temporaryCapacity || correction?.possibleGrant
        ? correction : undefined;
      const paid = adjusted?.paid ?? observed;
      const extra = recoveryEffects(adjusted?.evidence ?? [], start);
      const elapsed = (ms: number) => (ms - start) / 1000;
      const baseline = effects(elapsed);
      const officialModel = simulate(paid.map(elapsed), recovery, spell.charges, elapsed(atMs), {
        reductions: [...baseline, ...extra],
      });
      const auditEstimates = capture
        ? recoveryEffects(adjusted?.evidence.filter(e => e.estimateOnly) ?? [], start, true)
        : [];
      const model = auditEstimates.length
        ? simulate(paid.map(elapsed), recovery, spell.charges, elapsed(atMs), {
            reductions: [...baseline, ...extra, ...auditEstimates],
          })
        : officialModel;
      // The accelerated clock can refute a restriction. The independent
      // display deadline and slack still come from the ordinary clock.
      const ordinary = adjusted
        ? chargeStateAt(observed.map(elapsed), recovery, spell.charges, elapsed(atMs), { reductions: baseline })
        : officialModel;
      const modeledReady =
        Number.isFinite(ordinary.nextRecharge) && ordinary.charges === 0
          ? Math.round(start + ordinary.nextRecharge * 1000)
          : null;
      // Count only spends and resets already visible at this instant. The
      // shared tolerance applies on return, without pulling in a future cast.
      // The existing instant tolerance covers the ordinary timer. Do not
      // stack it on top of an inferred early return: the server can still
      // refuse the press in that window. Retain any independent baseline.
      const returnWithinSlack =
        modeledReady !== null &&
        modeledReady > atMs &&
        backBy(modeledReady, atMs) &&
        (!credits.length ||
          (() => {
            const ordinary = chargeStateAt(
              presses.slice(0, seen).map((ms) => (ms - start) / 1000),
              recovery,
              spell.charges,
              (atMs - start) / 1000,
              {
                reductions: resets.map((ms) => ({
                  atSeconds: (ms - start) / 1000,
                  seconds: Infinity,
                })),
              },
            );
            return (
              ordinary.charges > 0 ||
              backBy(Math.round(start + ordinary.nextRecharge * 1000), atMs)
            );
          })());
      // A fractional second can sort just after its own integer-ms
      // boundary. The displayed ready instant and the predicate must agree.
      const ready =
        ordinary.charges > 0 ||
        returnWithinSlack ||
        (modeledReady !== null && modeledReady <= atMs);
      // Compare two possible timelines only when recharge spans a clock
      // break. Shift later spends and resets as well as the query, so a
      // rollback before a fresh timer cannot make that timer return early.
      const clockUncertain =
        !ready &&
        modeledReady !== null &&
        breaks.some(({ high, low, observed }) => {
          if (
            observed > atMs ||
            presses[0]! > high ||
            !backBy(modeledReady, atMs + high - low)
          )
            return false;
          const elapsed = (ms: number) =>
            (ms - start + (ms > high ? high - low : 0)) / 1000;
          const alternative = chargeStateAt(
            presses.slice(0, seen).map(elapsed),
            recovery,
            spell.charges,
            elapsed(atMs),
            {
              reductions: effects(elapsed),
            },
          );
          return (
            alternative.charges > 0 ||
            backBy(
              Math.round(alternative.nextRecharge * 1000),
              Math.round(elapsed(atMs) * 1000),
            )
          );
        });
      let packConflict = false;
      if ((capture || checkBeasts) && "history" in model && Array.isArray(model.history)) {
        const spendsMs = presses.slice(0, seen);
        const audit: RechargeTrace = {
          id: spell.id, atMs, spendsMs, resetsMs: resets.slice(),
          ...(correction?.instantCast && { instantCast: correction.instantCast }),
          ...(adjusted && {
            paidMs: paid, adjustments: adjusted.evidence,
            ...(adjusted.grantContext && { grantContext: adjusted.grantContext }),
            ...(adjusted.held && { heldGrant: adjusted.held }),
            ...(adjusted.temporaryCapacity && { temporaryCapacity: adjusted.temporaryCapacity }),
            ...(adjusted.possibleGrant && { possibleGrant: adjusted.possibleGrant }),
          }),
          resetSources: (spell.resetSources ?? []).slice(0, resetIndex).map(r => ({ ...r })),
          credits: credits.map((c) => ({
            atMs: c.atMs,
            seconds: Number.isFinite(c.seconds) ? c.seconds : null,
            oneCharge: !!c.oneCharge,
            pressAtMs: c.pressAtMs,
            earnedAtMs: c.earnedAtMs,
            earnedByCastIds: c.earnedByCastIds?.slice(),
          })),
          capacity: spell.charges, recoverySeconds: recovery,
          modeledCharges: model.charges,
          modeledNextMs: Number.isFinite(model.nextRecharge) && model.charges < spell.charges
            ? Math.round(start + model.nextRecharge * 1000) : null,
          startMs: start, history: model.history,
          restored: restoredChargeBounds(spell.charges, model.history),
          variable: !!spell.mayReturnEarly, pending: !!pending, clockUncertain,
        };
        // Change exactly one input. Keep the same paid casts, ordinary
        // credits, refunds and resets, with no display tolerance on either
        // clock. The ordinary UI model can differ in all of these respects.
        const last = paid.at(-1);
        if (capture && last !== undefined && last === previous && !auditEstimates.length &&
            model.charges > 0 && extra.some(r => "rateFromSeconds" in r)) {
          const withoutRate = chargeStateAt(paid.map(elapsed), recovery, spell.charges, elapsed(atMs), {
            reductions: [...baseline, ...extra.filter(r => !("rateFromSeconds" in r))],
          });
          const due = Math.round(start + withoutRate.nextRecharge * 1000);
          const journal = audit.history;
          let spend = journal.length - 1;
          while (spend >= 0 && journal[spend]!.kind !== "spend" && journal[spend]!.kind !== "reanchor") spend--;
          const held = journal[spend];
          const gain = held?.charges ? held : journal.slice(spend + 1).find(e => e.charges > 0);
          if (!withoutRate.charges && Number.isSafeInteger(due) && due > atMs && held && gain?.charges) {
            audit.rateStock = {
              kind: held.charges ? "retained" : gain.kind === "recharge" ? "recharge" : "credit",
              capacity: spell.charges, charges: model.charges, paidMs: last,
              sinceMs: Math.round(start + gain.atSeconds * 1000), withoutRateReadyMs: due,
            };
          }
        }
        if (checkBeasts) {
          packClock ??= historyClock(start, roundLinesOf(combat));
          const pack = packRecovery(combat, unit, audit, packClock(atMs));
          if (pack) {
            audit.packRecovery = pack;
            // The competing rates may only disprove a confident restriction.
            // Never give the speculative time back to the ordinary charge bank.
            packConflict = pack.baselineMs > 0 && pack.tooltipMs === 0 && pack.simulationMs === 0;
          }
        }
        if (capture) trace!.record(audit);
      }
      // Audit annotation only. Do not change the timer, replace its basis,
      // grant a charge or carry a possible reduction to a later spend.
      const witness = spell.id === "8143" ? tremor.get(previous) : undefined;
      const possibleRecall = witness && witness.at <= atMs && !ready &&
        modeledReady !== null && backBy(modeledReady - 5000, atMs)
        ? { nominalMs: modeledReady, lines: witness.lines } : undefined;
      // A repaired timer is not sufficient evidence for a newly available
      // button. Never convert an otherwise blocked or disputed reading into
      // advice from a rate assumption or inferred consumption alone.
      const accelerated = officialModel.charges > 0 || Math.round(start + officialModel.nextRecharge * 1000) <= atMs;
      const capacityUncertain = adjusted?.temporaryCapacity && !adjusted.temporaryCapacity.afterConsumption;
      const adjustmentOnly = !ready && (packConflict ||
        (!!adjusted && (accelerated || !!adjusted.held || !!capacityUncertain || !!adjusted.possibleGrant)));
      const recheckMs = adjustmentOnly && modeledReady !== null && !spell.mayReturnEarly
        ? modeledReady : undefined;
      const uncertain = adjustmentOnly || !ready &&
        (clockUncertain ||
          spell.mayReturnEarly ||
          (modeledReady !== null &&
            next !== undefined &&
            !backBy(modeledReady, next)));
      // The row that logs a press is still to come (a Metamorphosis' landing, a
      // Sacrifice's cast row after its aura): the last press known by now has
      // recharged, but the button may be spent again.
      const dueBasis =
        evidenceOf.landings &&
        spell.id === METAMORPHOSIS_ID &&
        metamorphosisLandingDue(unit, atMs)
          ? METAMORPHOSIS_LANDING_DUE
          : spell.rowDue?.some((d) => d.from <= atMs && atMs < d.to)
            ? PRESS_ROW_DUE
            : undefined;
      if (mode === "live" && ready && !uncertain && dueBasis) {
        readings.push({
          ...display,
          state: "unknown",
          pressMs: previous,
          readyMs: null,
          basis: dueBasis,
          nextPressMs: null,
        });
        continue;
      }
      // Apply the short interval after the stock calculation. Never replace
      // a later recharge or turn an unresolved timer into a known one.
      const spacingEnd = spell.spacingMs && previous + spell.spacingMs;
      const spacingUntilMs = spacingEnd && spacingEnd > atMs ? spacingEnd : undefined;
      const stock = spell.spacingMs && !uncertain ? {
        remaining: ordinary.charges,
        capacity: spell.charges,
        ...(spacingUntilMs !== undefined && { spacingUntilMs }),
      } : undefined;
      if (stock && spacingUntilMs !== undefined) {
        readings.push({
          ...display,
          state: "on-cooldown-modeled",
          pressMs: previous,
          readyMs: Math.max(spacingUntilMs, modeledReady ?? spacingUntilMs),
          chargeStock: stock,
          basis: "modeled charge recovery and interval between spends",
          nextPressMs: next ?? null,
        });
        continue;
      }
      readings.push({
        ...display,
        // The existing half-second display slack can mark a charge ready
        // just before the exact stock ticks up from zero. Avoid conflicting
        // readouts while that boundary is being rounded.
        ...(stock && !returnWithinSlack && { chargeStock: stock }),
        state: uncertain
          ? "unknown"
          : ready
            ? "ready-modeled"
            : "on-cooldown-modeled",
        pressMs: previous,
        readyMs: uncertain || pending ? null : modeledReady,
        ...(recheckMs !== undefined && {recheckMs}),
        ...(uncertain && spell.mayReturnEarly && !clockUncertain && !pending && next === undefined &&
          {variableRecovery:true}),
        ...(adjustmentOnly && { uncertainAdjustment: true }),
        ...(possibleRecall && !uncertain && { possibleRecall }),
        basis: adjustmentOnly
          ? adjusted?.held ? "temporary charge observed, consumption unresolved"
            : capacityUncertain ? "temporary capacity observed, current charges unconfirmed"
            : "recovery depends on a grant or a dynamic modifier"
          : pending
          ? "Guardian Spirit save window still open"
          : clockUncertain
            ? CLOCK_ROLLBACK_BASIS
            : uncertain
              ? next === undefined
                ? "recovery can vary; exact time unobserved"
                : `next observed press by ${next} ms`
              : credits.some((g) => g.atMs > previous)
                ? "observed spends and talent cooldown reductions"
                : resets.length && resets[resets.length - 1] > previous
                  ? `observed reset at ${resets[resets.length - 1]} ms`
                  : "observed spends and modeled recharge",
        returnWithinSlack,
        nextPressMs: next ?? null,
      });
    }
    return readings;
  };
}
