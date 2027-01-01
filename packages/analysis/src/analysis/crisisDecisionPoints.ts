/**
 * Crisis decision points — the ONE predicate behind `crisis-no-response`
 * (candidates/crisisNoResponse.ts) and the behavior-prior corpus scan
 * (packages/eval/scripts/behaviorPriorScan.ts). Both sides must consume this
 * module: the product says "you did not respond", the table says "top-10%
 * players respond X% here" — same crossing, same window, same response
 * taxonomy, or the two numbers are not comparable (CLAUDE.md shared-predicate
 * rule). Changing anything in here REQUIRES regenerating
 * data/behaviorPriorGenerated.json (spec §2 red line).
 *
 * Design: docs/superpowers/specs/2026-08-29-crisis-no-response-design.md.
 * Evidence: eval-private/reports/behavior-prior-2026-08-28/ (18,134 matches).
 */
import { type IAuraEvent, LogEvent } from "@gladlog/parser-compat";

import { type CrisisRole } from "../data/behaviorPrior";
import { castEffectPairs } from "../data/castEffectAuras";
import {
  CRISIS_PROC_ANSWERS,
  CRISIS_PROC_TRIGGER_TOL_MS,
  type CrisisProcAnswer,
} from "../data/crisisProcAnswers";
import { OWN_COOLDOWN_SILENCE_IDS } from "../data/ownCooldownSilences";
import { BREAK_RACIAL_SPELL_IDS } from "../data/racialAbilities";
import spellIdLists from "../data/spellIdLists";
import {
  ccSpellIds,
  officialSilenceIds,
  rootSpellIds,
  spells as spellMeta,
} from "../data/spellTags";
import { firstSampleAfter, nearestFirstSample } from "../utils/binarySearch";
import { controlTargetHitPressured } from "../utils/burstHit";
import { burstCastSpan } from "../utils/burstLedger";
import {
  buildCannotCastIntervals,
  couldReactWithin,
  enemySourceIds,
  freeMsWithin,
  isSilenceOnlyAura,
  namedCannotCastIntervals,
} from "../utils/cannotCastIntervals";
import { castControlsIn } from "../utils/castMissRows";
import { isFormReshiftCast } from "../utils/castPress";
import {
  cdIsProcOnly,
  cdReadinessInTime,
  extractMajorCooldowns,
  // The [STATE] tick's own HP sampler (`gridHpPct` = getUnitHpAtTimestamp +
  // HP_SAMPLE_RADIUS_MS + the 100 clamp; `gridHpSample` is the same pick with
  // its sample instant, the H3 damage window's end), imported rather than
  // re-derived so a crisis fact and the same-second [STATE] line cannot
  // disagree — CLAUDE.md Shared-Predicate Rule; see gridHpPct's doc comment
  // for the measured cost of the two sides sampling separately.
  gridHpSample,
  type IMajorCooldownInfo,
  // ...and its companion, the [STATE] tick's `unit:dead` predicate.
  isDeadAtRenderSecond,
} from "../utils/cooldowns";
import { reconstructEnemyCDTimeline } from "../utils/enemyCDs";
import {
  documentRecordsAttackSpell,
  incomingPressureBySchool,
  isRedistributedDamageRow,
} from "../utils/incomingPressure";
import { PVP_TRINKET_SPELL_IDS } from "../utils/killWindowTargetSelection";
import {
  isProcOwnActivationAt,
  ownProcMarkers,
  PROC_OWN_ACTIVATION_PAIR_MS,
} from "../utils/procTriggeredCast";
import { recordProductionFailure } from "../utils/productionDiagnostics";
import { rootIntervalsOf } from "../utils/rootReachability";
import { buildRosterSides } from "../utils/rosterSide";
import { playableEndMs } from "../utils/roundEnd";
import { OFFENSIVE_CD_SPELL_IDS } from "../utils/spellDanger";
import {
  PROVEN,
  type Say,
  stackOn,
  STANDING,
} from "../utils/stackReadiness";
import { buildFilteredAuraIntervals } from "../utils/utils";

/** Re-exported from data/behaviorPrior.ts (the non-cyclic home for this
 * type — see its doc comment) so callers of this module don't need a second
 * import just to name a role. */
export type { CrisisRole };

/** A friendly at or below this HP fraction opens a "crisis" (moved here from
 * packages/eval/src/explore/signalSkillGradient.ts, which now re-exports). */
export const CRISIS_HP_PCT = 0.4;
/** Two crossings closer than this belong to the same crisis. */
export const CRISIS_WINDOW_GAP_MS = 5000;
/** The response window after the crossing — user-ruled 3 s (2026-08-29). */
export const RESPONSE_WINDOW_MS = 3000;
/** A response landed just before the sampled crossing still counts. */
export const RESPONSE_PRE_MS = 1500;
export const DMG_WINDOW_MS = 2000;

/**
 * Share of a crisis point's `DMG_WINDOW_MS` damage whose school a
 * mitigation `schoolMask` covers (`MITIGATION_TABLE`, the log's own school
 * bits). Null when the window recorded no damage (no claim either way).
 * Reliability round 2 W1e: cd-hoarded offered Blessing of Protection
 * (physical only) for crises that were 78 % and 100 % magic (06bb9860,
 * a5a8d31b).
 */
export function schoolShareCoveredBy(
  point: { dmg2sBySchool?: Record<string, number> },
  schoolMask: number,
): number | null {
  const by = point.dmg2sBySchool;
  if (!by) return null;
  let total = 0;
  let covered = 0;
  for (const [school, amount] of Object.entries(by)) {
    total += amount;
    if ((Number(school) & schoolMask) !== 0) covered += amount;
  }
  return total > 0 ? covered / total : null;
}
/** "An enemy burst was PRESSED this close before the crossing" — the press
 * lookback the crisis-answer evidence scan reads (it was teammate-crisis's
 * burst fact until that code was deleted, 2026-11-18). The crisis point's
 * own `enemyBurst` reads a running span since fact4 D9 (`burstCastSpan`). */
export const ENEMY_BURST_LOOKBACK_MS = 8000;
/** Gate 2: an interrupt landing on the owner this close before the crossing
 * means the school is locked — handed to `kick-eaten`, never double-charged. */
export const LOCKOUT_LOOKBACK_MS = 1500;
export const SELF_HEAL_BIG = 0.15;

/**
 * N4: SPELL_HEAL effect → the explicit button that heals its caster.
 * Spell/SpellEffect 12.1.7.71319: direct tooltip references (Victory,
 * Shock), caster triggers (Vampiric Strike, Holy Nova), and the Death
 * Strike pair used by bloodShieldReceipt. No name matching, delayed
 * missiles, HoT blooms, channel ticks, or health rewinds.
 */
export const CRISIS_DIRECT_SELF_HEALS: ReadonlyMap<
  string,
  { press: string; aimedAtSelf: boolean }
> = new Map([
  ["202166", { press: "202168", aimedAtSelf: false }], // Impending Victory
  ["45470", { press: "49998", aimedAtSelf: false }], // Death Strike
  ["434422", { press: "433895", aimedAtSelf: false }], // Vampiric Strike
  ["281265", { press: "132157", aimedAtSelf: false }], // Holy Nova
  ["25914", { press: "20473", aimedAtSelf: true }], // Holy Shock
]);

// On 605 logs, 3,216 of 3,227 self-heal rows preceding a matching
// SUCCESS by at most 500 ms were within 3 ms. Leave the tail uncredited.
const DIRECT_HEAL_LEAD_MS = 3;
export const KITE_GAIN_YARDS = 8;
/** Gate 5 (spec §1b, user ruling 2026-08-29): a crossing below this 2s-damage
 * floor doesn't die at a different rate whether the player responded or not
 * (measured: <10% dmg2s died 8.8% unresponded vs 7.8% responded — no
 * gradient; ≥10% died 22–23%). Below the floor, the point is not "dangerous"
 * and never fires the product candidate, and never enters the reference
 * table either — both sides apply this gate, same predicate. */
export const CRISIS_MIN_DMG2S = 0.1;
/** Table-only outcome window (spec §1b): did the owner die within this many
 * ms after the crossing? The producer (candidates/crisisNoResponse.ts) must
 * NEVER read `diedWithin10s` — only the reference-table builder
 * (packages/eval/src/explore/behaviorPriorTable.ts) does. */
export const DEATH_LOOKAHEAD_MS = 10_000;
/** Table-only outcome window (spec §1c, Solo Shuffle only): did ANY friendly
 * player — same `reaction` as the owner, owner included — have a
 * `deathRecords` entry within this many ms after the crossing? A healer
 * diving to 40% in Solo Shuffle usually isn't the kill target (measured:
 * healer-death ÷ crossing is 0.11 in Solo vs 0.29 in 3v3); the cost lands on
 * a teammate instead, so the reference-table builder counts the whole team
 * for Solo cells. The producer (candidates/crisisNoResponse.ts) must NEVER
 * read `friendDiedWithin15s` — only the reference-table builder
 * (packages/eval/src/explore/behaviorPriorTable.ts) does. */
export const TEAM_DEATH_LOOKAHEAD_MS = 15_000;
const POS_TOLERANCE_MS = 1500;
const ATTACKER_POS_TOLERANCE_MS = 2500;

export interface DecisionPointResponses {
  /** the owner's own healing from spells CAST inside the response window
   * reached SELF_HEAL_BIG (GH #93: an earlier HoT no longer counts here) */
  selfHeal: boolean;
  /** GH #93 (user ruling 2026-09-15, same shape as BACKLOG #43's procs): the
   * owner's healing only reached SELF_HEAL_BIG with heals from spells pressed
   * BEFORE the window (a ticking HoT). Still counts as answered — never an
   * accusation — but it is not a press and must not be described as one. */
  carriedHeal: boolean;
  /** GH #93: the distance gain kitedAway saw is explained by the ATTACKERS
   * moving away (kiteAttribution), not by the owner. Counts as answered,
   * never described as the owner kiting. */
  attackerMoved: boolean;
  wall: boolean;
  /** the owner pressed a protective ability outside the wall / external lists
   * that the user ruled counts as an answer (`CRISIS_PROTECTIVE_ANSWER_IDS`) */
  protective: boolean;
  external: boolean;
  control: boolean;
  peel: boolean;
  kite: boolean;
  /** BACKLOG #43 (user ruling 2026-09-14/17): a low-HP protection talent
   * TRIGGERED on its own inside the window (`CRISIS_PROC_ANSWERS` marker aura
   * applied to the owner). Counts as answered — "你自动触发了 X,这一波不需要再
   * 交别的" — but it is not a press and must never be described as one; the
   * spell the proc cast (Frenzied Regeneration, Regrowth) is subtracted from
   * the owner's own presses so it cannot double as `selfHeal` / `wall`. */
  proc: boolean;
  /** same mechanism, `kind: "cheatDeath"` (Cauterize, Purgatory, Defy Fate,
   * Last Resort, Cheat Death): a killing blow was converted into survival.
   * Counts as answered; phrased as "X saved you from a killing blow", never
   * as "nothing else needed" — the crisis reached the death line. */
  cheatDeath: boolean;
}
export interface DecisionPoint {
  /** the crossing re-anchored onto the prompt's render grid — always
   * `combat.startTime + tSec * 1000` (see `anchorToRenderGrid`) */
  tMs: number;
  /** WHOLE seconds since round start; this is the second `fmtTime` will
   * display, so it is safe to render directly and to re-derive from the
   * rendered text */
  tSec: number;
  /** the [STATE] tick's own reading at `tSec` (`gridHpPct`), never the raw
   * advancedAction sample — the two disagreed on 155/167 cd-hoarded lines
   * before 2026-08-30 */
  hpPct: number;
  dmg2s: number;
  /**
   * What was aimed at the unit in `dmg2s`'s window, per school mask
   * (`incomingPressureBySchool`; 0x1 = physical, a swing is 0x1): the hits
   * that landed AND the hits a shield ate, a teammate's redistribution left
   * out. Not a split of `dmg2s` — that stays landed damage, the number the
   * reference tables were built on. A school-limited save is judged by what
   * the enemy was throwing, and a Power Word: Shield on the unit ate exactly
   * the school the save would have covered (user ruling U-KA2, 2026-10-06:
   * the same reading KILL ATTEMPTS has had since F-E22 / F-E24). Read by
   * `schoolShareCoveredBy`; the reference tables never read it. Optional so
   * hand-built fixtures need not carry it.
   */
  dmg2sBySchool?: Record<string, number>;
  attackers2s: number;
  /** an enemy burst cooldown RUNNING at the crossing (`burstCastSpan`, fact4
   * D9) — not "pressed in the last 8 s" */
  enemyBurst: boolean;
  /** the owner was in hard CC / a silence at the crossing instant `t` (what
   * cd-hoarded's crisis-unit gate and the context read) */
  inCC: boolean;
  /** the owner was kicked within `LOCKOUT_LOOKBACK_MS` before `t`, or
   * silenced at `t` */
  lockedOut: boolean;
  /** fact4 D28: the owner could act inside the response window — at least
   * REACTION_WINDOW_S of [t, t + RESPONSE_WINDOW_MS] outside every
   * cannot-cast interval (`couldReactWithin` over `buildCannotCastIntervals`,
   * the predicate cd-hoarded's owner gate reads). Gate 1 + 2 of `feasible`.
   * Optional (as `dmg2sBySchool`) so hand-built fixtures need not carry it. */
  couldActInWindow?: boolean;
  /** seconds of that window the owner was free (`freeMsWithin`) */
  freeInWindowS?: number;
  diedInWindow: boolean;
  responses: DecisionPointResponses;
  /** owner's own active answer: selfHeal ∨ wall ∨ external ∨ control ∨ kite
   * (peel is a teammate's action — rendered, never credited to the owner) */
  responded: boolean;
  /** the low-HP procs that fired in the window (BACKLOG #43), by talent
   * name — for the "you auto-triggered X" phrasing; empty when none */
  procNames: string[];
  selfHealPct: number;
  /** the max HP every percent of this point is read against (the
   * crossing's sample) — scan5/t293 prices a follow-up with it (T428) */
  maxHp?: number;
  /** `selfHealFresh` as a whole percent of max HP — the value the `selfHeal`
   * response test compares with SELF_HEAL_BIG: heals from spells the owner
   * pressed inside the window, a proc's healing and HoTs already ticking
   * excluded (GH #93). Not `selfHealPct`, which counts all of those. Floored,
   * not rounded: 14.6 % is not a response and must not print as 15 on a line
   * that says the bar is 15.
   * Optional (as `dmg2sBySchool`) so hand-built fixtures need not carry it. */
  selfHealFreshPct?: number;
  /** How many of the owner's presses in the window healed the owner in it —
   * the presses behind `selfHealFreshPct` (crisis-external F-C1). */
  selfHealCasts?: number;
  /** gate 3, "has a tool" (spec §1d, GH #59): trivially true for a healer
   * (self-heal always exists). For a DPS owner: `!rooted || wallReady ||
   * controlReady` — not rooted (still free to move/act), or a personal wall
   * is off cooldown, or a Control-tagged major CD is off cooldown. */
  hasTool: boolean;
  /** with the action stack on: the buttons `hasTool` rests on — none where
   * being free to move or a self-heal is the tool */
  tools?: { spellId: string; name: string; proven: boolean }[];
  /** gates 1, 2, 3 and 4 all pass: `couldActInWindow`, alive through the
   * window, a tool */
  feasible: boolean;
  /** gate 5: dmg2s >= CRISIS_MIN_DMG2S (spec §1b). Independent of `feasible`
   * — a point can be dangerous but infeasible (e.g. CC'd), or feasible but
   * not dangerous (low damage). The product fires on feasible && dangerous. */
  dangerous: boolean;
  /** OUTCOME — for the reference table only (packages/eval's
   * behaviorPriorTable.ts). The producer must never read this field. */
  diedWithin10s: boolean;
  /** OUTCOME (spec §1c, Solo Shuffle) — for the reference table only
   * (packages/eval's behaviorPriorTable.ts). The producer must never read
   * this field. */
  friendDiedWithin15s: boolean;
}

const PERSONAL_WALL_IDS = new Set<string>(
  spellIdLists.bigDefensiveSpellIds.map(String),
);
/**
 * Healer crisis answers outside the wall / external lists — USER RULINGS
 * 2026-09-14 (GH #96 M4): "这 5 个技能我觉得都算是", then the second group below. Found by
 * packages/eval/scripts/crisisUnlistedDefensiveProbe.ts: 16 of 149 accusable
 * healer crisis points (S2 every 30) carried one of them, plus Power Word:
 * Shield on 10 more points the probe's pressable test missed. Only the owner's
 * own SPELL_CAST_SUCCESS inside the response window counts, like a wall.
 * Registered in curatedIdRegistry.
 */
export const CRISIS_PROTECTIVE_ANSWER_IDS: ReadonlySet<string> = new Set([
  "17", // Power Word: Shield
  "1253593", // Void Shield — Power Word: Shield upgraded by Master the Darkness (same button)
  "586", // Fade
  "215769", // Spirit of Redemption (PvP talent, pressed)
  "366155", // Reversion
  "64843", // Divine Hymn
  "64844", // Divine Hymn (channel id the log also reports as a cast)
  // second ruling 2026-09-14 ("一里的都算,二里的都不算"), from the
  // full-archive completeness scan: the damage-reduction / absorb /
  // big-cooldown group counts; Sanctified Ground (289655) does not
  "33891", // Incarnation: Tree of Life ("树肯定算,是大技能")
  "5487", // Bear Form
  "473909", // Ancient of Lore
  "421453", // Ultimate Penitence
  "740", // Tranquility
]);
/**
 * Presses that are not an answer on their own but OPEN one — USER RULING
 * 2026-09-14 (GH #96 M4): "交了徽章或者种族技能的话,后续有没有其他动作?如果只交徽章,
 * 什么都不干的话,不是有反应" and "给位移或者自由祝福的话,看有没有拉开距离".
 * A press inside the response window gets its own RESPONSE_WINDOW_MS to pay
 * off: a CC break (PvP trinket / break racial) counts when a credited action
 * follows within it; a mobility press counts when `kitedAway` holds from the
 * press to press + RESPONSE_WINDOW_MS. Measured before the change
 * (crisisFollowUpProbe.ts, 1/5 of the 63,303-file archive, 2,960 accusable
 * healer points): break presses at 75 points, 22 followed up only after the
 * window closed; mobility presses at 147, 38 opened distance only after it.
 * Registered in curatedIdRegistry.
 */
export const CRISIS_MOBILITY_PRESS_IDS: ReadonlySet<string> = new Set([
  "1044", // Blessing of Freedom (on self only)
  "115008", // Chi Torpedo
  "109132", // Roll
  "58875", // Spirit Walk
  "768", // Cat Form
  "210053", // Mount Form
  "190784", // Divine Steed
  "121536", // Angelic Feather
  "1850", // Dash
  "252216", // Tiger Dash
  "358267", // Hover
]);
/** the presses whose `RESPONSE_WINDOW_MS` follow-up is credited to the
 * crisis (trinket, break racial); scan5/t293 reads the same set */
export const CRISIS_BREAK_PRESS_IDS = new Set<string>([
  ...PVP_TRINKET_SPELL_IDS,
  ...BREAK_RACIAL_SPELL_IDS,
]);
const EXTERNAL_IDS = new Set<string>(
  spellIdLists.externalDefensiveSpellIds.map(String),
);
// 2026-09-17 (GH #95 hand-read): this module still built its OWN 34-id
// offensive-cooldown set from classMetadata's Offensive tag, so `enemyBurst`
// was false on 12/12 cards of the (since deleted) teammate-crisis-idle type
// while the enemy had pressed real cooldowns. The predicate index closed that divergence for every other
// consumer on 2026-09-02 (GH #60 tail) — this was the fourth consumer it
// missed. One table: the canonical 47-id `OFFENSIVE_CD_SPELL_IDS`.
const OFFENSIVE_CD_IDS: ReadonlySet<string> = OFFENSIVE_CD_SPELL_IDS;
/** hand-typed `interrupts` set (spellTags) — shared by CONTROL_IDS ("owner
 * used an interrupt on an enemy") and SILENCE_IDS ("owner is silenced") so
 * the filter is computed once, not twice. */
const INTERRUPT_IDS = new Set<string>(
  Object.entries(spellMeta)
    .filter(([, m]) => m.type === "interrupts")
    .map(([id]) => id),
);
/** "stop the damage" tools the owner can point at an enemy */
const CONTROL_AURA_IDS = new Set<string>([
  ...ccSpellIds,
  ...rootSpellIds,
  ...INTERRUPT_IDS,
]);
// The owner's PRESS is a cast id, and some CC casts apply a differently
// numbered aura (Blinding Light 115750 → 105421, Shockwave → 132168, Capacitor
// Totem → 118905 …): add the cast ids whose effect aura is a control aura, from
// the one cast→effect table (castEffectAuras.ts). Talent impact audit
// 2026-09-26: a Holy Paladin who pressed Blinding Light was told "no CC on an
// enemy".
// fact2 C10 (2026-10-20): through the one cast→control reading
// (`castControlsIn`): the effect must be the cast's own same-named control and
// its usual result — not Summon Infernal's triggered Infernal Awakening, not
// Wake of Ashes' demon-and-undead stun.
const CONTROL_IDS = new Set<string>([
  ...CONTROL_AURA_IDS,
  ...castEffectPairs()
    .map(([cast]) => cast)
    .filter((cast) => castControlsIn(cast, CONTROL_AURA_IDS)),
]);
// C1 (2026-08-29): the hand-typed `interrupts` set alone covered 3/61 of the
// official DR `silence` category (measured) — Strangulate 47476,
// Garrote-Silence 1330, 356727, 374776 are all observed in the corpus and
// were uncovered, so a silenced healer read as `lockedOut=false`. Union in
// the official category exactly the way spellTags.ts builds
// `officialHardCcIds`: sourced from data/drCategories (not utils/drAnalysis
// — that module imports spellTags, which would cycle).
/** silence-type auras also lock the school: hand `interrupts` type
 * (spellTags) ∪ official DR `silence` category (`officialSilenceIds`, shared
 * with the [SILENCE] line since 2026-09-25). */
const SILENCE_IDS = new Set<string>([...INTERRUPT_IDS, ...officialSilenceIds]);

interface Sample {
  timestamp: number;
  hp: number;
  max: number;
  x: number | null;
  y: number | null;
}

/** Resolve a damage source to the player id it should be attributed to: the
 * unit itself if it's a player (`info` present), else its owning player if
 * it's a pet/guardian (`unit.ownerId` → owner has `info`), else `null` for
 * environment/unknown sources. Measured 2026-08-29: a 3-enemy Solo Shuffle
 * round rendered "from 15 attackers" — 13 of the 15 raw damage sources were
 * one demonology warlock's imps/hounds, not distinct enemy players. */
function resolveAttackerId(
  src: string,
  unitById: Map<string, any>,
): string | null {
  const u = unitById.get(src);
  if (u?.info) return src;
  if (u?.ownerId) {
    const owner = unitById.get(u.ownerId);
    if (owner?.info) return u.ownerId;
  }
  return null;
}

/** Per-unit memo for `samplesOf`. Keyed on the unit object, so it costs
 * nothing when the same round is walked twice (this module's own crossings,
 * and burstWindowDecisionPoints' kite test through `kitedAway`) and cannot
 * outlive the parsed combat. */
const SAMPLE_CACHE = new WeakMap<object, Sample[]>();

function samplesOf(u: any): Sample[] {
  const hit = u && typeof u === "object" ? SAMPLE_CACHE.get(u) : undefined;
  if (hit) return hit;
  const out = ((u?.advancedActions ?? []) as any[])
    .filter((a) => (a.advancedActorMaxHp ?? 0) > 0)
    .map((a) => ({
      timestamp: a.timestamp,
      hp: a.advancedActorCurrentHp / a.advancedActorMaxHp,
      max: a.advancedActorMaxHp,
      x: a.advancedActorPositionX ?? null,
      y: a.advancedActorPositionY ?? null,
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
  if (u && typeof u === "object") SAMPLE_CACHE.set(u, out);
  return out;
}

/** `CRISIS_HP_PCT` on the scale [STATE] rounds to — an integer percent. The
 * crossing test must compare like with like: 0.4 → 40.
 * Exported 2026-09-01 (GH #60 phase 2): `burstWindowDecisionPoints`'s severity
 * triage asks the SAME question ("is this friendly's rendered HP at or under
 * the crisis line") against the SAME `gridHpPct` samples, so it must ask it
 * with this number, not a second `Math.round(CRISIS_HP_PCT * 100)`. */
export const CRISIS_HP_PCT_RENDERED = Math.round(CRISIS_HP_PCT * 100);

/** How many whole seconds forward the grid re-anchor may search from the
 * crossing's own second. Derived from `CRISIS_WINDOW_GAP_MS` — anything
 * further away would already be a separate crisis by the merge rule. */
const GRID_ANCHOR_MAX_S = Math.ceil(CRISIS_WINDOW_GAP_MS / 1000);

/**
 * Re-anchor a raw crossing instant onto the prompt's render grid: the first
 * whole second at or after the crossing's own second (bounded by
 * `GRID_ANCHOR_MAX_S`) at which `gridHpPct` — the [STATE] tick's sampler —
 * still reads at or below `CRISIS_HP_PCT`.
 *
 * Returns null when no such second exists: the rendered prompt cannot show a
 * crisis there, so neither may a candidate that cites it (the alternative —
 * printing a number no [STATE] line agrees with — is exactly the defect this
 * function exists to remove).
 */
function anchorToRenderGrid(
  unit: any,
  startMs: number,
  rawMs: number,
): { tMs: number; tSec: number; hpPct: number; sampleMs: number } | null {
  const s0 = Math.floor((rawMs - startMs) / 1000);
  for (let s = s0; s <= s0 + GRID_ANCHOR_MAX_S; s++) {
    if (s < 0) continue;
    // [STATE] prints `unit:dead` from this second on, so no numeric HP claim
    // can be anchored here (measured: the whole residual 6/158 after the
    // HP-side anchor landed — see isDeadAtRenderSecond). A crisis is over
    // once the unit is dead; stop rather than search past it.
    if (isDeadAtRenderSecond(unit, startMs, s)) break;
    const tMs = startMs + s * 1000;
    const sample = gridHpSample(unit, tMs);
    const hp = sample?.pct ?? null;
    // `hp > 0` mirrors the raw crossing's own `c.hp > 0` guard: 0% is a
    // corpse, not a crisis.
    if (sample && hp !== null && hp > 0 && hp <= CRISIS_HP_PCT_RENDERED)
      return { tMs, tSec: s, hpPct: hp, sampleMs: sample.sampleMs };
  }
  return null;
}

function nearestSample(
  samples: Sample[],
  t: number,
  tol: number,
  /** no sample logged after this instant is taken (a round's end) */
  notAfterMs = Infinity,
): Sample | null {
  const end = firstSampleAfter(samples, notAfterMs);
  const bounded = end === samples.length ? samples : samples.slice(0, end);
  const best = nearestFirstSample(bounded, t);
  return best && Math.abs(best.timestamp - t) <= tol ? best : null;
}

/**
 * "Did `target` open at least `KITE_GAIN_YARDS` of distance from the nearest
 * of `attackers` between `t0Ms` and `t1Ms`?" — the ONE kite predicate.
 *
 * Extracted 2026-08-31 (GH #60 phase 1) so the enemy-burst-window engine
 * (`burstWindowDecisionPoints.ts`) tests kiting with exactly this code rather
 * than a second copy of it: same position sampler, same two tolerances, same
 * "nearest attacker at each endpoint" reduction, same gain threshold
 * (CLAUDE.md shared-predicate rule). `crisisDecisionPoints` below is the other
 * caller and its behaviour is unchanged — it used to inline this block.
 *
 * Returns false whenever either endpoint has no position sample within
 * tolerance, or no attacker does: an unmeasurable distance is not a kite.
 *
 * `sampleEndMs`: no position logged after it is read, on either unit — the
 * nearest sample to an instant at the round's end can be one logged after
 * it (pipeline T431, codex 85-tk-L3-T431-1 #1, 0ca4975c r2 2:18: the
 * attacker's position 0.38 s after the deciding death decided the kite).
 */
export function kitedAway(
  target: any,
  attackers: any[],
  t0Ms: number,
  t1Ms: number,
  sampleEndMs = Infinity,
): boolean {
  if (!attackers.length) return false;
  const samples = samplesOf(target);
  const p0 = nearestSample(samples, t0Ms, POS_TOLERANCE_MS, sampleEndMs);
  const p1 = nearestSample(samples, t1Ms, POS_TOLERANCE_MS, sampleEndMs);
  if (p0?.x == null || p1?.x == null) return false;
  const near = (p: Sample, tt: number) => {
    let m = Infinity;
    for (const u of attackers) {
      if (!u) continue;
      const q = nearestSample(
        samplesOf(u),
        tt,
        ATTACKER_POS_TOLERANCE_MS,
        sampleEndMs,
      );
      if (q?.x != null) m = Math.min(m, Math.hypot(p.x! - q.x, p.y! - q.y!));
    }
    return m;
  };
  const d0 = near(p0, t0Ms),
    d1 = near(p1, t1Ms);
  return isFinite(d0) && isFinite(d1) && d1 - d0 >= KITE_GAIN_YARDS;
}

/**
 * GH #93 measurement helper: who moved? Same sampler and tolerances as
 * `kitedAway`. Taking the attacker nearest at `t0Ms`, split the distance change
 * into the part the target's own movement explains (target at t1 vs attacker
 * at t0) and the part the attacker's movement explains (target at t0 vs
 * attacker at t1). Null when either endpoint lacks a position.
 */
export function kiteAttribution(
  target: any,
  attackers: any[],
  t0Ms: number,
  t1Ms: number,
  /** as in `kitedAway`: no position logged after it is read */
  sampleEndMs = Infinity,
): { gain: number; ownerGain: number; attackerGain: number } | null {
  const samples = samplesOf(target);
  const p0 = nearestSample(samples, t0Ms, POS_TOLERANCE_MS, sampleEndMs);
  const p1 = nearestSample(samples, t1Ms, POS_TOLERANCE_MS, sampleEndMs);
  if (p0?.x == null || p1?.x == null) return null;
  let best: { q0: Sample; q1: Sample; d0: number } | null = null;
  for (const u of attackers) {
    if (!u) continue;
    const s = samplesOf(u);
    const q0 = nearestSample(s, t0Ms, ATTACKER_POS_TOLERANCE_MS, sampleEndMs);
    const q1 = nearestSample(s, t1Ms, ATTACKER_POS_TOLERANCE_MS, sampleEndMs);
    if (q0?.x == null || q1?.x == null) continue;
    const d0 = Math.hypot(p0.x - q0.x, p0.y! - q0.y!);
    if (!best || d0 < best.d0) best = { q0, q1, d0 };
  }
  if (!best) return null;
  const { q0, q1, d0 } = best;
  const d = (a: Sample, b: Sample) => Math.hypot(a.x! - b.x!, a.y! - b.y!);
  return {
    gain: d(p1, q1) - d0,
    ownerGain: d(p1, q0) - d0,
    attackerGain: d(p0, q1) - d0,
  };
}

/**
 * "Could this player have acted at this instant?" — the same three blockers
 * crisisDecisionPoints gates its own crossings on (gate 1 hard CC, gate 2
 * interrupt lockout / silence, gate 4 dead), exposed for consumers that ask
 * the question about SOMEONE ELSE at an arbitrary time. GH #95 needs it for
 * the healer while a TEAMMATE is the one crossing: a healer who was stunned or
 * kicked when the teammate dropped must never be told they did nothing.
 * Registered as a shared predicate — same id sets, same lookback constant.
 */
export {
  CRISIS_PROC_ANSWERS,
  CRISIS_PROC_TRIGGER_TOL_MS,
  type CrisisProcAnswer,
};
/** The three id sets above, exported under crisis-prefixed names (GH #95,
 * 2026-09-17) so a reader that judges a healer's answer TOWARD a teammate
 * uses the same external / control / enemy-burst sets the teammate's own
 * crossing was judged with. The product reader (`analysis/teammateCrisis.ts`)
 * was deleted 2026-11-18; the GH #95 probe scripts in packages/eval still
 * import them. */
export const CRISIS_EXTERNAL_IDS: ReadonlySet<string> = EXTERNAL_IDS;
export const CRISIS_CONTROL_IDS: ReadonlySet<string> = CONTROL_IDS;
export const CRISIS_OFFENSIVE_CD_IDS: ReadonlySet<string> = OFFENSIVE_CD_IDS;

export function actionBlockedAt(
  unit: any,
  combat: any,
  tMs: number,
): { inCC: boolean; lockedOut: boolean; dead: boolean; blocked: boolean } {
  // work order 2026-10-14d Part 2 (preview): the unit's own cannot-cast
  // reading is the shared one (`namedCannotCastIntervals`: hard CC and
  // silences from the other side, capped at their official length; each kick
  // at its modelled lockout; the unit's own flight) — it used to be any
  // silence aura, 1.5 s after any interrupt, and no flight
  const units: any[] = Object.values(combat?.units ?? {});
  const hostile = new Set<string>(
    units
      .filter((u) => u.id !== unit.id && u.reaction !== unit.reaction)
      .map((u) => u.id as string),
  );
  const at = namedCannotCastIntervals(unit, hostile, units).filter(
    (iv) => iv.from <= tMs && tMs < iv.to,
  );
  const inCC = at.some(
    (iv) => !iv.lockout && !iv.self && !isSilenceOnlyAura(iv.spellId),
  );
  const lockedOut = at.some(
    (iv) => iv.lockout || iv.self || isSilenceOnlyAura(iv.spellId),
  );
  const dead = ((unit?.deathRecords ?? []) as any[]).some(
    (d) => (d.timestamp as number) <= tMs,
  );
  return { inCC, lockedOut, dead, blocked: inCC || lockedOut || dead };
}

export function crisisDecisionPoints(
  owner: any,
  combat: any,
  role: CrisisRole = "healer",
): DecisionPoint[] {
  const start: number = combat?.startTime ?? 0;
  const samples = samplesOf(owner);
  if (samples.length < 2) return [];

  const crossings: Sample[] = [];
  let last = -Infinity;
  for (let i = 1; i < samples.length; i++) {
    const p = samples[i - 1]!,
      c = samples[i]!;
    if (p.hp > CRISIS_HP_PCT && c.hp <= CRISIS_HP_PCT && c.hp > 0) {
      if (c.timestamp - last > CRISIS_WINDOW_GAP_MS) crossings.push(c);
      last = c.timestamp;
    }
  }
  if (!crossings.length) return [];

  const units: any[] = Object.values(combat?.units ?? {});
  const players = units.filter((u) => u.info);
  const friendIds = new Set(
    players.filter((u) => u.reaction === owner.reaction).map((u) => u.id),
  );
  // Spec §1c: Solo Shuffle's outcome cells count ANY friendly death, owner
  // included — so this collects deathRecords across every friendly player,
  // not just the owner's own (which `deaths` below still does, for
  // diedInWindow / diedWithin10s).
  const friendDeaths: number[] = [];
  for (const u of players) {
    if (!friendIds.has(u.id)) continue;
    for (const d of (u.deathRecords ?? []) as any[]) {
      friendDeaths.push(d.timestamp as number);
    }
  }
  const unitById = new Map(units.map((u) => [u.id, u]));
  // A damage source → the enemy PLAYER behind it (itself, or its pet's /
  // summon's owner) — the burst engine's reading, for the control answer
  // below (`controlTargetHitPressured`)
  const enemyPlayerIds = new Set(
    players.filter((u) => !friendIds.has(u.id)).map((u) => u.id as string),
  );
  const enemyPlayerOf = (srcUnitId: string): string | undefined =>
    enemyPlayerIds.has(srcUnitId)
      ? srcUnitId
      : unitById.get(srcUnitId)?.ownerId &&
          enemyPlayerIds.has(unitById.get(srcUnitId).ownerId)
        ? (unitById.get(srcUnitId).ownerId as string)
        : undefined;

  // whose side a redistribution row's source is on — read off the round, not
  // the crisis unit; the school split (`incomingPressureBySchool`) reads it too
  const rosterSides = units.length > 0 ? buildRosterSides(units) : undefined;
  // health MOVED onto the unit by its own side (Spirit Link, Void Leech,
  // Tempered in Battle) is no hit it took: out of `dmg2s` and its attackers,
  // as out of every other landed-damage reader (`isRedistributedDamageRow`,
  // pipeline T223; here with pipeline T227 — the crisis reference tables are
  // regenerated with it, GH #115)
  const dmgIn = ((owner.damageIn ?? []) as any[])
    .filter((d) => !isRedistributedDamageRow(owner, d, rosterSides))
    .map((d) => ({
      t: d.timestamp,
      src: d.srcUnitId,
      a: Math.abs(d.effectiveAmount ?? d.amount ?? 0),
    }));
  // …and whether this document records an absorbed attack's spell
  const recordsAttackSpell =
    units.length > 0 ? documentRecordsAttackSpell(units) : undefined;
  const healIn = ((owner.healIn ?? []) as any[]).map((h) => ({
    t: h.timestamp,
    src: h.srcUnitId,
    id: String(h.spellId ?? ""),
    a: Math.abs(h.effectiveAmount ?? h.amount ?? 0),
    directSelf:
      h.logLine?.event === LogEvent.SPELL_HEAL &&
      h.srcUnitId === owner.id &&
      h.destUnitId === owner.id,
    periodic: h.logLine?.event === LogEvent.SPELL_PERIODIC_HEAL,
    /** the row's event is known (codex 20-F15-23: a row with no log line
     * is neither a known tick nor a known direct heal — never fresh) */
    kindKnown: !!h.logLine?.event,
    line: h.logLine?.lineIndex as number | undefined,
  }));
  /** `x` was logged before `y`: an earlier ms, or the same ms with both line
   * indexes saying so (codex 20-F15-20: a refresh logged after a tick in its
   * ms must not claim that tick) */
  const loggedBefore = (
    x: { t: number; line?: number },
    y: { t: number; line?: number },
  ): boolean =>
    x.t < y.t ||
    (x.t === y.t &&
      x.line !== undefined &&
      y.line !== undefined &&
      x.line < y.line);
  // codex post-hoc 60-POSTHOC-03 U3: a HoT tick on the owner belongs to the
  // owner's latest (re)application of that HoT ON THE OWNER — not to any
  // cast of the spell id. A self-Rejuvenation from before the window ticked
  // on while the owner cast Rejuvenation on an ally inside it, and read as
  // a fresh self-heal press (`selfHealCasts` 1, `selfHealFreshPct` 5).
  const ownHotApplies = (
    (owner.auraEvents ?? []) as Array<
      Pick<IAuraEvent, "srcUnitId" | "spellId" | "timestamp" | "logLine">
    >
  )
    .filter(
      (a) =>
        a.srcUnitId === owner.id &&
        (a.logLine?.event === LogEvent.SPELL_AURA_APPLIED ||
          a.logLine?.event === LogEvent.SPELL_AURA_REFRESH),
    )
    .map((a) => ({
      t: a.timestamp,
      id: String(a.spellId ?? ""),
      line: a.logLine?.lineIndex,
    }));
  /** the (re)application of HoT `h.id` on the owner that the tick `h`
   * belongs to: the latest one logged before it */
  const hotAppliedFor = (h: (typeof healIn)[number]) => {
    let at: (typeof ownHotApplies)[number] | undefined;
    for (const a of ownHotApplies)
      if (a.id === h.id && loggedBefore(a, h) && (!at || loggedBefore(at, a)))
        at = a;
    return at;
  };
  const ownerCasts = ((owner.spellCastEvents ?? []) as any[]).map((c) => ({
    t: c.timestamp,
    id: String(c.spellId ?? ""),
    success:
      c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.srcUnitId === owner.id,
    dest: c.destUnitId,
    line: c.logLine?.lineIndex as number | undefined,
    // B6 (user 2026-10-24): a shift back into a form whose cooldown buff is
    // still up (Incarnation: Tree of Life, `isFormReshiftCast`) presses
    // nothing — it answers no crisis
    reshift: isFormReshiftCast(owner, c),
  }));
  /**
   * The press a heal on the owner belongs to (codex 20-F15-20): the owner's
   * latest press of that spell before the heal's own evidence — a HoT tick's
   * (re)application on the owner (`hotAppliedFor`; a press of the spell on
   * an ally after it does not take it), a direct heal's own row (a Chain
   * Heal or smart heal cast on an ally that lands on the owner is its
   * press; a later press of the spell is not). One association for the
   * fresh amount and the press count.
   */
  const pressOf = (h: (typeof healIn)[number]) => {
    if (!h.kindKnown) return undefined;
    const evidence = h.periodic ? hotAppliedFor(h) : h;
    if (!evidence) return undefined;
    // a HoT's application on the owner comes from a press aimed at the
    // owner (or at no one): an ally's cast of the spell in the same ms is
    // not it (codex 20-F15-27, no line indexes: self-Rejuvenation at 490 ms,
    // its application and an ally's Rejuvenation cast both at 510 ms)
    const same = ownerCasts.filter(
      (c) =>
        c.id === h.id &&
        (!h.periodic || !c.dest || /^0+$/.test(c.dest) || c.dest === owner.id),
    );
    const inMs = same
      .filter(
        (c) =>
          c.t === evidence.t &&
          c.line !== undefined &&
          evidence.line !== undefined,
      )
      .sort((a, b) => a.line! - b.line!);
    if (inMs.length > 0) {
      // in its own ms, with the log's order, presses and their evidence pair
      // one to one in order — the log writes an instant spell's aura and heal
      // rows before its CAST_SUCCESS (103-5 2:31, Eternal Flame on lines
      // 18401–18403) or after it, and two presses of one ms keep their own
      // heals either way (codex 20-F15-23: heal 100, cast 101, heal 102,
      // cast 103; 20-F15-27: cast 100, heal 101, cast 102, heal 103)
      const peers = (
        h.periodic
          ? ownHotApplies.filter((a) => a.id === h.id)
          : healIn.filter(
              (x) =>
                x.id === h.id &&
                x.src === owner.id &&
                !x.periodic &&
                x.kindKnown,
            )
      )
        .filter((x) => x.t === evidence.t && x.line !== undefined)
        .sort((a, b) => a.line! - b.line!);
      const rank = peers.findIndex((x) => x.line === evidence.line);
      if (peers.length === inMs.length && rank >= 0) return inMs[rank];
      // … the presses aimed at the owner (or at no one) when another went to
      // an ally in that ms (codex 20-F15-34: a third Flash Heal on an ally
      // took both self-heals' pairing away)
      const aimed = inMs.filter(
        (c) => !c.dest || /^0+$/.test(c.dest) || c.dest === owner.id,
      );
      if (peers.length === aimed.length && rank >= 0) return aimed[rank];
      // counts differ: the nearest press logged before it, else after it
      const before = inMs.filter((c) => c.line! < evidence.line!).pop();
      if (before) return before;
      const after = inMs.find((c) => c.line! > evidence.line!);
      if (after) return after;
    }
    // else the latest press before it (in its ms when the order is unknown)
    let press: (typeof ownerCasts)[number] | undefined;
    for (const c of same)
      if (
        (c.t < evidence.t ||
          (c.t === evidence.t &&
            (c.line === undefined || evidence.line === undefined))) &&
        (!press || loggedBefore(press, c))
      )
        press = c;
    return press;
  };
  // Effect rows for these instant heals come BEFORE their own SUCCESS
  // (7d64bd8a r2, 140.343 s: Shock heal line 22889, cast 22891).
  // Require a unique pair in both directions across the whole round.
  // A second pulse after SUCCESS or a Shock aimed elsewhere is no press.
  const directEffectPress = (h: (typeof healIn)[number]) => {
    if (!h.directSelf) return undefined;
    const pair = CRISIS_DIRECT_SELF_HEALS.get(h.id);
    if (!pair) return undefined;
    const precedes = (row: typeof h, c: (typeof ownerCasts)[number]) =>
      loggedBefore(row, c) && c.t - row.t <= DIRECT_HEAL_LEAD_MS;
    const possible = ownerCasts.filter(
      (c) => c.success && c.id === pair.press && precedes(h, c),
    );
    const cast = possible[0];
    if (
      !cast ||
      possible.length !== 1 ||
      (pair.aimedAtSelf && cast.dest !== owner.id)
    )
      return undefined;
    if (
      healIn.some(
        (other) =>
          other !== h &&
          other.directSelf &&
          other.id === h.id &&
          precedes(other, cast),
      )
    )
      return undefined;
    return cast;
  };
  const deaths = ((owner.deathRecords ?? []) as any[]).map(
    (d) => d.timestamp as number,
  );
  const interruptsOnOwner = ((owner.actionIn ?? []) as any[])
    .filter((a) => a.logLine?.event === LogEvent.SPELL_INTERRUPT)
    .map((a) => a.timestamp as number);

  // enemy hard-CC and silence intervals on the owner. I2 (2026-08-29): pairing
  // lives only in auraIntervals.ts's buildAuraIntervals (CLAUDE.md
  // shared-predicate rule) — it handles APPLIED_DOSE, SPELL_AURA_BROKEN,
  // orphan REMOVED (aura already up at round start, backdated by official
  // duration), and the official-duration cap for an aura that never closes,
  // none of which the old hand-rolled APPLIED/REMOVED pairing here did.
  // buildFilteredAuraIntervals (utils/utils.ts) is the ms-shaped thin adapter
  // over it, already used by candidateFindings.ts's burst-ledger path.
  const cc = buildFilteredAuraIntervals(owner, ccSpellIds, combat);
  const silence = buildFilteredAuraIntervals(owner, SILENCE_IDS, combat);
  // fact4 D28 (2026-10-22): could the owner act inside the response window?
  // The one cannot-cast predicate cd-hoarded's owner gate reads
  // (`buildCannotCastIntervals`: enemy hard CC and silences — pets' and
  // totems' included — a kick's school lockout for its kicker's length, the
  // owner's own flight), with the one reaction standard (`couldReactWithin`:
  // REACTION_WINDOW_S free inside [t, t + RESPONSE_WINDOW_MS]). Until then
  // CC and lockout were read at the crossing instant only: 4184d534 1:54, a
  // Void Nova landing 79 ms after t held the healer 4 s, five Rewind presses
  // refused "can't do that while stunned", and the menu said the player was
  // free. Null when the intervals cannot be built: the instant reading then.
  const enemyPlayers = players.filter((u) => !friendIds.has(u.id));
  let cannotCast: Array<{ from: number; to: number }> | null = null;
  try {
    cannotCast = buildCannotCastIntervals(
      owner,
      enemySourceIds(enemyPlayers, units),
      units,
    );
  } catch {
    recordProductionFailure("crisisDecisionPoints.blockedIntervals");
    cannotCast = null;
  }
  // the last playable instant (codex 20-F17-01 #1): a Solo Shuffle round's
  // ending death or a 3v3's deciding friendly death, else the log's end — a
  // crossing 0.5 s before the round ended read 2 s free off the log's tail
  const roundEndAt: number = Math.min(
    typeof combat?.endTime === "number" && combat.endTime > 0
      ? combat.endTime
      : Infinity,
    playableEndMs(combat, units) ?? Infinity,
  );
  // fact4 D9: an enemy burst RUNNING at the crossing — the span the burst
  // ledger, kick-eaten's `enemyBurst` and KILL ATTEMPTS read
  // (`burstCastSpan`: cast → observed effect end). The 8 s press lookback it
  // replaces printed `burst=no` under a 24 s Avenging Wrath pressed 19 s
  // earlier (2d25d01a 4:34), against a legend that says "active".
  let enemyBurstSpansMs: Array<{ from: number; to: number }> = [];
  try {
    enemyBurstSpansMs = reconstructEnemyCDTimeline(
      enemyPlayers,
      combat,
    ).players.flatMap((pl) =>
      pl.offensiveCDs.map((cd) => {
        const sp = burstCastSpan(cd);
        return { from: start + sp.from * 1000, to: start + sp.to * 1000 };
      }),
    );
  } catch {
    recordProductionFailure("crisisDecisionPoints.enemyBurst");
    enemyBurstSpansMs = [];
  }

  // Gate 3 for a DPS owner (spec §1d, GH #59): rooted intervals + the
  // owner's Defensive-wall / Control-CD ledger, both computed once for the
  // whole round (not per-crossing) the same way `cc`/`silence` are above.
  // Skipped entirely for a healer owner — gate 3 is trivially true there.
  let rootIntervals: Array<{ startMs: number; endMs: number }> = [];
  let wallCds: IMajorCooldownInfo[] = [];
  let controlCds: IMajorCooldownInfo[] = [];
  if (role === "dps") {
    // the one root predicate (`rootIntervalsOf`, shared with [ROOT] and the
    // kick run budget), converted the way buildFilteredAuraIntervals converts
    rootIntervals = rootIntervalsOf(owner as never, combat).map((iv) => ({
      startMs: combat.startTime + iv.fromS * 1000,
      endMs: combat.startTime + iv.toS * 1000,
    }));
    let cds: IMajorCooldownInfo[] = [];
    try {
      cds = extractMajorCooldowns(owner, combat);
    } catch {
      recordProductionFailure("crisisDecisionPoints.cooldowns");
      // kit not resolvable (e.g. unknown class/spec) → both stay empty,
      // hasTool then reduces to `!rooted`.
      cds = [];
    }
    wallCds = cds.filter(
      (cd) =>
        cd.tag === "Defensive" &&
        !cd.isThroughput &&
        !cdIsProcOnly(cd) &&
        PERSONAL_WALL_IDS.has(cd.spellId),
    );
    // the silences R107 added to the kit (pipeline T254) are not read as a
    // tool here: the ruling names CC USE and the kit, and this reading
    // feeds the crisis candidates and their reference table
    controlCds = cds.filter(
      (cd) => cd.tag === "Control" && !OWN_COOLDOWN_SILENCE_IDS.has(cd.spellId),
    );
  }

  const friendControlCasts: { t: number; dest: string }[] = [];
  for (const u of players) {
    for (const c of (u.spellCastEvents ?? []) as any[]) {
      const sid = String(c.spellId ?? "");
      if (friendIds.has(u.id) && u.id !== owner.id && CONTROL_IDS.has(sid))
        friendControlCasts.push({ t: c.timestamp, dest: c.destUnitId });
    }
  }

  // BACKLOG #43: proc markers on the owner (self-sourced) — the one
  // reading, shared with the cooldown ledger (`ownProcMarkers`, T134)
  const procMarkers = ownProcMarkers(owner);

  /**
   * The owner's own press of a spell a proc also casts (Frenzied
   * Regeneration beside Well-Honed Instincts): the cast row `c` has its own
   * application on the owner (`applied`, or any within one log batch of the
   * row) and that application is not the proc's own activation
   * (`isProcOwnActivationAt`). 47955c2f r5 1:12: the proc's Frenzied
   * Regeneration ended 0.25 s after it fired and the druid pressed the spell
   * again — a new aura and a SUCCESS row (codex 85-tk-L9-T293-1 #1).
   */
  const ownPressOfProcSpell = (
    c: { t: number; id: string },
    applied?: { t: number; id: string },
  ): boolean =>
    (applied ? [applied] : ownHotApplies).some(
      (a) =>
        a.id === c.id &&
        Math.abs(a.t - c.t) <= PROC_OWN_ACTIVATION_PAIR_MS &&
        !isProcOwnActivationAt(owner, a.id, a.t),
    );
  const out: DecisionPoint[] = [];
  const emittedSeconds = new Set<number>();
  for (const x of crossings) {
    // Render-grid discipline (CLAUDE.md): everything below — the response
    // window, the 2s damage window, the CC/lockout tests, the position
    // samples, `tSec` for cooldown readiness — is anchored at the SECOND the
    // prompt will display, not at the raw advancedAction timestamp, so the
    // rendered `hpPct` is by construction the number the same-second [STATE]
    // tick prints.
    const anchor = anchorToRenderGrid(owner, start, x.timestamp);
    // No grid second in reach still reads <= CRISIS_HP_PCT → the rendered
    // prompt cannot support this crisis; drop it rather than cite an HP no
    // [STATE] line agrees with.
    if (!anchor) continue;
    // Two raw crossings >CRISIS_WINDOW_GAP_MS apart can still land on one
    // grid second; keep the first, the merge rule's intent.
    if (emittedSeconds.has(anchor.tSec)) continue;
    emittedSeconds.add(anchor.tSec);
    const t = anchor.tMs;
    const w0 = t - RESPONSE_PRE_MS,
      w1 = t + RESPONSE_WINDOW_MS;
    const inWin = (tt: number) => tt >= w0 && tt <= w1;
    // Triage 2026-09-29 H3: the damage "in the prior 2 s" is the 2 s before
    // the HP reading `hpPct` is — the advanced action `gridHpPct` picked
    // (±HP_SAMPLE_RADIUS_MS, possibly after `t`) — not before the whole
    // second. Ending at `t` dropped the hit that caused the crossing whenever
    // it landed just after the second (95127ab4: 12 % beside a reading that
    // had just taken 33 %). Attackers and the school split read the same
    // window; the anchor second and `hpPct` are untouched. The end never
    // passes the displayed second itself (t + 999 ms): the reading can sit up
    // to HP_SAMPLE_RADIUS_MS away, and a sample seconds after t would count
    // damage that landed after the crossing — inside the response window the
    // candidates judge from t (codex review of F-H3: a crisis-no-response
    // whose "prior 2 s" hit came 2.7 s after t, and whose self-heal 0.4 s
    // after that hit fell outside the window).
    const dmgEnd = Math.min(anchor.sampleMs, t + 999);
    const recent = dmgIn.filter(
      (d) => d.t > dmgEnd - DMG_WINDOW_MS && d.t <= dmgEnd,
    );
    const attackers = new Set(
      recent
        .map((d) => resolveAttackerId(d.src, unitById))
        .filter((id): id is string => id != null),
    );
    const dmg2s = recent.reduce((n, d) => n + d.a, 0) / x.max;
    // Round before comparing against the floor — the rounded value is what
    // gets rendered (facts.dmg2sPct), so `dangerous` must agree with it.
    const dmg2sRounded = Math.round(dmg2s * 100) / 100;
    const dangerous = dmg2sRounded >= CRISIS_MIN_DMG2S;
    // BACKLOG #43: a proc that fired in the window, and the cast(s) it made —
    // those casts are the proc's, not the owner's press
    const procsIn = procMarkers.filter((m) => inWin(m.t));
    // the spells the procs of a span healed with: never the owner's press
    // (one reading for the window's own heals and a break press's follow-up)
    const procHealIdsUpTo = (toMs: number): Set<string> =>
      new Set(
        procMarkers
          .filter((m) => m.t >= w0 && m.t <= toMs)
          .flatMap((m) => [...m.triggers]),
      );
    const procTriggered = (c: { t: number; id: string }) =>
      procsIn.some(
        (m) =>
          m.triggers.has(c.id) &&
          Math.abs(c.t - m.t) <= CRISIS_PROC_TRIGGER_TOL_MS,
      );
    const castsIn = ownerCasts.filter(
      (c) => inWin(c.t) && (!procTriggered(c) || ownPressOfProcSpell(c)),
    );
    const ownHealInWin = healIn.filter(
      (h) => h.t > t && h.t <= w1 && h.src === owner.id,
    );
    const procHealIds = procHealIdsUpTo(w1);
    /** the owner's own press of the proc's spell a tick belongs to: the
     * cast row paired with the tick's application (`ownPressOfProcSpell`;
     * the row may sit a millisecond after its aura, where `pressOf` — the
     * latest press before the evidence — misses it: 47955c2f r5, aura
     * 72.939 s, SUCCESS 72.940 s, codex 85-tk-L9-T293-1b #1) */
    const ownPressOfProcTick = (h: (typeof healIn)[number]) => {
      const applied = h.periodic ? hotAppliedFor(h) : undefined;
      return applied
        ? ownerCasts.find(
            (c) => c.id === h.id && ownPressOfProcSpell(c, applied),
          )
        : undefined;
    };
    /** a heal row a proc of `ids` made: its spell is one the proc heals
     * with, and it is no tick of the owner's own press of that spell */
    const isProcHeal = (h: (typeof healIn)[number], ids: Set<string>) =>
      ids.has(h.id) && !ownPressOfProcTick(h);
    const selfHeal = ownHealInWin.reduce((n, h) => n + h.a, 0) / x.max;
    // healing the proc produced is neither a press nor a carried HoT
    const selfHealOwn =
      ownHealInWin
        .filter((h) => !isProcHeal(h, procHealIds))
        .reduce((n, h) => n + h.a, 0) / x.max;
    // GH #93: only heals from spells the owner cast inside the window are a
    // press; the rest was already ticking
    // a heal is fresh when the press it belongs to (`pressOf`) is one of
    // the owner's presses inside the window (U3 + codex 20-F15-20)
    const freshPressOf = (h: (typeof healIn)[number]) => {
      const p = procHealIds.has(h.id)
        ? ownPressOfProcTick(h)
        : (pressOf(h) ?? directEffectPress(h));
      return p && castsIn.includes(p) ? p : undefined;
    };
    const freshHeals = ownHealInWin
      .map((h) => ({ h, press: freshPressOf(h) }))
      .filter((f) => f.press !== undefined);
    const selfHealFresh = freshHeals.reduce((n, f) => n + f.h.a, 0) / x.max;

    // one kite predicate, shared with burstWindowDecisionPoints (see kitedAway)
    const attackerUnits = [...attackers].map((id) => unitById.get(id));
    const kiteGain = kitedAway(owner, attackerUnits, t, w1);
    const kiteWho = kiteGain
      ? kiteAttribution(owner, attackerUnits, t, w1)
      : null;
    // GH #93: attacker-explained only when the attackers' own movement opens
    // the gain and the owner's does not; unknown or mixed stays "kite"
    const attackerMoved =
      !!kiteWho &&
      kiteWho.ownerGain < KITE_GAIN_YARDS &&
      kiteWho.attackerGain >= KITE_GAIN_YARDS;
    const kite = kiteGain && !attackerMoved;

    // User ruling 2026-09-14: a break or mobility press inside the window gets
    // its own RESPONSE_WINDOW_MS to pay off (see CRISIS_MOBILITY_PRESS_IDS).
    // B5 (user 2026-10-24, 「全按建议」): a control answers the crisis only
    // when its target, or the target's pets, was hitting the owner — the
    // burst engine's rule (FT-T12 D3, `controlTargetHitPressured`), over
    // this crisis's span: the 2 s of damage before the reading to the
    // response window's end. Before, any control on a non-friendly unit
    // counted, whoever it was hitting.
    const controlAnswers = (c: { id: string; dest?: string }) =>
      CONTROL_IDS.has(c.id) &&
      !!c.dest &&
      !friendIds.has(c.dest) &&
      controlTargetHitPressured(
        owner,
        c.dest,
        enemyPlayerOf,
        dmgEnd - DMG_WINDOW_MS,
        w1,
        units,
      );
    const credited = (c: { id: string; dest?: string; reshift?: boolean }) => ({
      wall: PERSONAL_WALL_IDS.has(c.id),
      protective: CRISIS_PROTECTIVE_ANSWER_IDS.has(c.id) && !c.reshift,
      external: EXTERNAL_IDS.has(c.id),
      control: controlAnswers(c),
    });
    const followUp = {
      selfHeal: false,
      wall: false,
      protective: false,
      external: false,
      control: false,
      kite: false,
    };
    for (const press of castsIn) {
      const p1 = press.t + RESPONSE_WINDOW_MS;
      if (CRISIS_BREAK_PRESS_IDS.has(press.id)) {
        for (const c of ownerCasts) {
          if (c.t <= press.t || c.t > p1) continue;
          const k = credited(c);
          followUp.wall ||= k.wall;
          followUp.protective ||= k.protective;
          followUp.external ||= k.external;
          followUp.control ||= k.control;
        }
        // a proc's healing is no answer of the press either (pipeline T293):
        // the procs from the crisis window's start to this follow-up's end
        const followUpProcHealIds = procHealIdsUpTo(p1);
        const heal =
          healIn
            .filter(
              (h) =>
                h.t > press.t &&
                h.t <= p1 &&
                h.src === owner.id &&
                !isProcHeal(h, followUpProcHealIds),
            )
            .reduce((n, h) => n + h.a, 0) / x.max;
        followUp.selfHeal ||= heal >= SELF_HEAL_BIG;
      }
      if (
        CRISIS_MOBILITY_PRESS_IDS.has(press.id) &&
        !(press.id === "1044" && press.dest && press.dest !== owner.id)
      )
        followUp.kite ||= kitedAway(
          owner,
          [...attackers].map((id) => unitById.get(id)),
          press.t,
          p1,
        );
    }

    const freshSelfHeal = selfHealFresh >= SELF_HEAL_BIG || followUp.selfHeal;
    const responses: DecisionPointResponses = {
      selfHeal: freshSelfHeal,
      carriedHeal: !freshSelfHeal && selfHealOwn >= SELF_HEAL_BIG,
      proc: procsIn.some((m) => m.kind === "proc"),
      cheatDeath: procsIn.some((m) => m.kind === "cheatDeath"),
      attackerMoved: attackerMoved && !followUp.kite,
      wall: castsIn.some((c) => PERSONAL_WALL_IDS.has(c.id)) || followUp.wall,
      protective:
        castsIn.some(
          (c) => CRISIS_PROTECTIVE_ANSWER_IDS.has(c.id) && !c.reshift,
        ) || followUp.protective,
      external:
        castsIn.some((c) => EXTERNAL_IDS.has(c.id)) || followUp.external,
      control: castsIn.some(controlAnswers) || followUp.control,
      peel: friendControlCasts.some((c) => inWin(c.t) && attackers.has(c.dest)),
      kite: kite || followUp.kite,
    };
    const inCC = cc.some((i) => i.startMs <= t && i.endMs >= t);
    const lockedOut =
      interruptsOnOwner.some(
        (it) => it >= t - LOCKOUT_LOOKBACK_MS && it <= t,
      ) || silence.some((i) => i.startMs <= t && i.endMs >= t);
    const diedInWindow = deaths.some((d) => d >= t && d < w1);
    const actTo = Math.min(w1, roundEndAt);
    const freeInWindowMs = cannotCast
      ? freeMsWithin(cannotCast, t, actTo)
      : inCC || lockedOut
        ? 0
        : actTo - t;
    const couldActInWindow = cannotCast
      ? couldReactWithin(cannotCast, t, actTo)
      : !inCC && !lockedOut;
    // Table-only outcome (spec §1b): a death strictly after t, within
    // DEATH_LOOKAHEAD_MS. `(t, t+10000]` — t itself is excluded (that's
    // diedInWindow's job at a shorter horizon), the far edge is inclusive.
    const diedWithin10s = deaths.some(
      (d) => d > t && d <= t + DEATH_LOOKAHEAD_MS,
    );
    // Table-only outcome (spec §1c): same (t, t+…] shape as diedWithin10s,
    // wider horizon, and across every friendly player instead of just the
    // owner.
    const friendDiedWithin15s = friendDeaths.some(
      (d) => d > t && d <= t + TEAM_DEATH_LOOKAHEAD_MS,
    );
    const responded =
      responses.selfHeal ||
      responses.carriedHeal ||
      responses.attackerMoved ||
      responses.wall ||
      responses.protective ||
      responses.external ||
      responses.control ||
      responses.kite ||
      responses.proc ||
      responses.cheatDeath;
    const tSec = anchor.tSec;
    // Gate 3 (spec §1d): trivially true for a healer (self-heal is always a
    // tool). For a DPS owner, `!rooted` alone already satisfies it — being
    // free to move/act is a tool — so `rooted` only matters when a wall or a
    // Control CD could substitute for mobility.
    let hasTool = true;
    let tools: DecisionPoint["tools"] = stackOn() ? [] : undefined;
    if (role === "dps") {
      const rooted = rootIntervals.some((i) => i.startMs <= t && i.endMs >= t);
      // Reaction window (REACTION_WINDOW_S, user ruling 2026-09-23; codex
      // astra GH #103 follow-up: "has a tool" is an instant actionable
      // judgement, not a state): a wall back within 1 s is not a tool.
      const inHand = (say: Say) =>
        [...wallCds, ...controlCds].filter((cd) =>
          say.ready(cdReadinessInTime(cd, tSec)),
        );
      if (rooted) {
        const ready = inHand(STANDING);
        hasTool = ready.length > 0;
        if (stackOn()) {
          const shown = inHand(PROVEN);
          tools = ready.map((cd) => ({
            spellId: cd.spellId,
            name: cd.spellName,
            proven: shown.includes(cd),
          }));
        }
      }
    }
    out.push({
      tMs: t,
      tSec,
      hpPct: anchor.hpPct,
      dmg2s: dmg2sRounded,
      // the window of `recent`: (dmgEnd − DMG_WINDOW_MS, dmgEnd]
      dmg2sBySchool: incomingPressureBySchool(
        owner,
        dmgEnd - DMG_WINDOW_MS,
        dmgEnd,
        rosterSides,
        recordsAttackSpell,
        true,
      ),
      attackers2s: attackers.size,
      enemyBurst: enemyBurstSpansMs.some((sp) => sp.from <= t && t < sp.to),
      inCC,
      lockedOut,
      couldActInWindow,
      freeInWindowS: Math.round(freeInWindowMs / 100) / 10,
      diedInWindow,
      dangerous,
      diedWithin10s,
      friendDiedWithin15s,
      responses,
      responded,
      procNames: [...new Set(procsIn.map((m) => m.name))],
      selfHealPct: Math.round(selfHeal * 100),
      maxHp: x.max,
      selfHealFreshPct: Math.floor(selfHealFresh * 100),
      // distinct presses — the cast rows themselves, so two presses of one
      // spell in one ms count twice (codex 20-F15-23)
      selfHealCasts: new Set(freshHeals.map((f) => f.press)).size,
      hasTool,
      ...(tools && { tools }),
      feasible: couldActInWindow && !diedInWindow && hasTool,
    });
  }
  return out;
}
