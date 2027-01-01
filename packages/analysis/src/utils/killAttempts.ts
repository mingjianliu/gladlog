/**
 * Kill attempts, anchored on control flow (2026-08-18 redesign, user ruling:
 * "没有控制流的伤害基本没有任何意义" — damage without control is mostly
 * meaningless; only very high burst is an exception).
 *
 * This replaces the analysis UNIT, not just a threshold: the old "kill
 * window" (`computeOffensiveWindows`) is a long-lived STATE — "this enemy has
 * no major defensive up" — with a corpus median of 36s, 80.3% of windows
 * overlapping another enemy's and 37% fully covered by one (2026-08-18
 * measurement), which made every per-window exclusivity judgement
 * arithmetically self-contradictory. A kill attempt is an EVENT: a stun chain
 * landing on one target with real team damage behind it, lasting seconds.
 *
 * Anchor = STUNS ONLY, not "hard CC". Corpus validation (same day, 8,791
 * hard-CC landings): kills convert through stuns at 4.8% (prime tier) while
 * Incapacitate converts at 1.1% and Cyclone at 0.0% — breakable/
 * damage-immune CC is setup, not a kill window. See GH #16 tier-validation
 * report.
 *
 * Deliberately reused predicates (CLAUDE.md shared-predicate rule — every
 * number here is somebody else's established constant, none invented):
 *  - chain grouping: two stuns on the same target belong to one attempt iff
 *    they belong to one DR chain — `drResetMsAt` (era-aware 16s/20s), the
 *    same window `getDRLevel` walks;
 *  - "real damage behind it": `KW_BURST_MIN_DAMAGE` (30k), offensiveWindows'
 *    existing "qualifies as a kill attempt" floor. 2026-08-20 接地(GH #16,
 *    用户裁定保留):n=7695 条门前晕链(12.1 语料)实测,地板仅丢 10.1% 的
 *    链、其中 2 次击杀 —— 作为「排除纯 peel」的宽松定义地板几乎无害;
 *    转化率随伤害平滑上升(30–120k ≈0.1% → ≥500k 3.9%)无尖锐膝点,故不
 *    收紧。⚠ 绝对伤害值会随赛季装备膨胀腐烂(同 DISPEL_PENALTY 换号腐烂
 *    的数值形态)—— 每次大版本/赛季复查一次本数字;
 *    候选替代形态是目标最大血量百分比,登记待议。
 *  - kill credit: death within `KILL_CREDIT_SLACK_S` (5s) after the span —
 *    burstLedger's existing credit slack;
 *  - opportunity tier at attempt start: `killOpportunityAt` (the corpus-
 *    validated three-tier model, single source in killWindowTargetSelection).
 *
 * Failure attribution answers "this attempt did NOT convert — why", from
 * flags observable inside the span. `defensivePopped` / `externalReceived` /
 * `outhealed` are exactly the facts the 2026-08-18 tier validation showed to
 * be REVERSE-causal as prospective signals (already-active DR converts at
 * 8.4%, the highest of any cut, because it marks a kill already in progress)
 * — they belong here, after the fact, and must never migrate into the
 * opportunity tier.
 *
 * v2 (2026-08-20, user ruling 建): the second anchor path — "no control but
 * an offensive-cooldown burst with real damage" (用户主判据:看大技能使用)。
 * Team offensive major casts are pooled and clustered by the SAME
 * active-span-overlap walk analyzeBurstLedger uses per player
 * (`burstCastSpan` reach — zero new numbers); a cluster whose dominant
 * target took >= KW_BURST_MIN_DAMAGE becomes a burst-anchored attempt,
 * unless a stun-anchored attempt already covers that target in an
 * overlapping span (stun anchor wins — richer DR/chain attribution).
 * Grounding (12.1 corpus, 2114 rounds / 1139 enemy kills): stun anchor
 * covered 20.1% of kills; this anchor lifts coverage to 80.5%; the
 * remaining 19.5% are grind kills (neither anchor) and stay unmodelled.
 * 辅判据(dps 事后分布的速率分位)未实现 —— 需要自己的接地轮,留档。
 */
import {
  CombatUnitSpec,
  IArenaMatch,
  ICombatUnit,
  IShuffleRound,
  LogEvent,
} from "@gladlog/parser-compat";

import { SCHOOL_SAVE_MIN_SHARE } from "../analysis/candidates/cooldownTiming";
import { isDamageImmuneControl } from "../analysis/candidates/massDispel";
import { schoolShareCoveredBy } from "../analysis/crisisDecisionPoints";
import { damageSpellIdsForCast } from "../data/castDamageSpells";
import {
  castAndEffectIds,
  castKeyOfAura,
  nominatedEffectAurasOfCast,
} from "../data/castEffectAuras";
import { CLOAK_OF_SHADOWS_ID } from "../data/cloakOfShadowsLabel";
import {
  resolveMitigation,
  strongestComponentPct,
} from "../data/mitigationComponents";
import { immunityMaskStopsSchool } from "../data/mitigationData";
import { refusedHitCorpusMedian } from "../data/refusedHitCorpusMedian";
import { getEnglishSpellName } from "../data/spellEffectData";
import {
  ENEMY_AREA_SAVE_IDS,
  ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS,
  procSaveLastsItsAura,
} from "../data/spellIdLists";
import { buffFullDurationForCaster } from "./buffDuration";
import {
  burstCastSpan,
  type IAuraCloseRow,
  immunityWallOfMask,
  isLoggedOutsideAuraRows,
  KILL_CREDIT_SLACK_S,
  petsOf,
  roundDamageEvidenceOf,
  wallRefusedAttackOf,
  wallRefusedAttackRows,
} from "./burstLedger";
import { enemySourceIds, silenceIntervals } from "./cannotCastIntervals";
import { isPressHitRow, pressRefusedImmuneOn } from "./castMissRows";
import {
  analyzePlayerCCAndTrinket,
  breakAbilityPresses,
  ccsRemovedByPress,
  disarmsRemovedByPress,
  hiddenTrinketPressRemainingSeconds,
  type ICCInstance,
  type IPlayerCCTrinketSummary,
  pressEndedSilence,
  promptUnitName,
  racialTrinketLockUntilSeconds,
  readyTrinketRacialNameAt,
  renderedCcSeconds,
} from "./ccTrinketAnalysis";
import { cloakLandedThroughRows } from "./cloakLandedMagic";
import {
  extractSpiritOfRedemptionIntervals,
  type ISpiritOfRedemptionInterval,
  PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS,
} from "./combatStates";
import { cdWholeSecond } from "./cooldowns";
import { DefensiveState } from "./defensiveLifecycle";
import {
  DRLevel,
  drResetMsAt,
  isStunCcInstance,
  STUN_DR_CATEGORY,
} from "./drAnalysis";
import { reconstructEnemyCDTimeline } from "./enemyCDs";
import {
  areaSaveSpansOnS,
  AURA_EMPOWERING_WALLS,
  effectSaves,
  empoweredAuraSpansOnS,
  ENEMY_PROC_SAVE_NAMES,
  enemyDefensiveEvents,
  externalAuraOfEvent,
  fullImmunityIntervals,
  type IEnemyDefensiveEvent,
  immunityCountsWhenAlreadyUp,
  type ISaveAuraInterval,
  isBelowWallFloorExternal,
  isFoldedRiderShieldId,
  isImmunitySaveAura,
  isIntervalFrom,
  isOwnPressedShieldRun,
  KW_UNTARGETABLE_AURA_IDS,
  limitedAbsorbSchoolMask,
  limitedImmunitySchoolMask,
  MITIGATION_AURA_IDS,
  MITIGATION_AURA_MIN_PCT,
  ownWallSpanS,
  readDefensiveAuraIntervals,
  SAVE_AURA_END_UNSEEN_NAMES,
  SAVE_CAST_AURA_PAIR_S,
  saveAuraCountsWhenAlreadyUp,
  selfSaveCasts,
  untargetableEndS,
  wallTableIdOfAura,
} from "./enemyDefensives";
import {
  damageSentAmount,
  documentRecordsAttackSpell,
  incomingPressureBySchool,
  isDamageTakenRow,
  sentSharePct,
} from "./incomingPressure";
import {
  accountedSave,
  type IAccountedSave,
  judgeAlreadyUpExternals,
} from "./killAttemptSaveAccount";
import {
  getHpPercentAtTime,
  IKillOpportunity,
  killOpportunityAt,
  KillOpportunityTier,
  WALL_IN_HAND_MIT_IDS,
} from "./killWindowTargetSelection";
import { KW_BURST_MIN_DAMAGE } from "./offensiveWindows";
import { analyzeOutgoingCCChains } from "./outgoingCcChains";
import {
  type IOwnShieldAbsorbed,
  ownShieldAbsorbedIn,
  ownShieldAbsorbedText,
} from "./ownShieldAbsorb";
import { pvpTrinketUses } from "./pvpTrinketUses";
import { fmtTime, toRenderSecond } from "./renderGrid";
import { buildRosterSides, type RosterSides } from "./rosterSide";
import { roundEndMs } from "./roundEnd";
import {
  BLESSING_OF_SANCTUARY_ID,
  sanctuaryRemovalPairs,
} from "./sanctuaryRemovals";
import { selfCastRedirectIsNoSave } from "./selfDefensiveMechanism";
import { offensiveEffectCdId } from "./spellDanger";
import { type Say, STANDING, toldOf } from "./stackReadiness";
import { hasPressablePvpTrinket } from "./trinketType";

// The defensive sets live in enemyDefensives.ts since GH #97 (2026-09-15):
// the timeline's [ENEMY DEF] line and this attribution must agree on what a
// wall is, so both import the same objects.

export interface IKillAttemptStun {
  atSeconds: number;
  durationSeconds: number;
  spellName: string;
  casterName: string;
  drLevel: DRLevel;
}
import { splitSmokeScreenMitigation } from "./survivalOfTheFittest";

/** Why a non-converted attempt failed. Flags are independently observable;
 * `primary` picks the first true one in declaration order (trinket beats
 * defensive beats external beats healing), `"pressure"` is the residual —
 * nothing visible saved the target, the damage simply wasn't enough. When
 * both `trinketed` and `immunityBaited` hold the rendered cause names both
 * (ruling A29); `primary` stays `"trinketed"`. What each flag's window is:
 * see `attributeFailure`. */
export interface IKillAttemptAttribution {
  trinketed: boolean;
  /** Enemy-def F-E21 (ruling A′15): racials / class abilities that removed a
   * control of this attempt (Will to Survive, Blink, Berserker Shout …) —
   * `breakAbilityUses` bound by the same binder as the trinket. A break that
   * is itself a wall or a self-save (Icebound Fortitude, Lichborne) is not
   * listed here: it is credited as that. Optional for hand-built fixtures. */
  brokeOut?: string[];
  immunityBaited: boolean;
  /** Round seconds the immunity went up, set only when it was already up when
   * the attempt began and none went up inside the credit window (F-E22
   * rule 2) — rendered `forced a full immunity [up since m:ss]`. Optional for
   * hand-built fixtures. */
  immunityUpSinceS?: number;
  /** the auras that made `immunityBaited` true, by rendered name — what the
   * immunity clause stands for, so the same cast is not named again as an
   * external beside a trinket or a break (T235). Optional for hand-built
   * fixtures. */
  immunityNames?: string[];
  /** the immunity auras themselves, by rendered name, in the order they
   * counted — what `forced a full immunity (A/B, a win — …)` names (user
   * ruling R162, 2026-12-05: the verdict names the immunity). Optional for
   * hand-built fixtures. */
  immunityAuraNames?: string[];
  /** Pipeline T325 (user-approved wording 2026-11-28): the stealth-kind
   * immunities that would have stood here as the full immunity but whose
   * unseen end was the target's own action (`untargetableEndS`) — each
   * rendered `stealthSelfEndedClause` in the immunity's place, with its
   * precedence; the causes below the immunity are listed after it (user
   * ruling 2026-11-28, option 2), not hidden as a forced immunity hides
   * them. Absent when there is none. */
  stealthSelfEnded?: IStealthSelfEnded[];
  defensivePopped: string[];
  /** round seconds of each `defensivePopped` entry's aura start (parallel array) */
  defensivePoppedAtS: number[];
  externalReceived: string[];
  /** round seconds of each `externalReceived` cast (parallel array) */
  externalReceivedAtS: number[];
  /** GH #146 item 2 (user 2026-11-04): the already-up externals of
   * `externalReceived` that are named only TOGETHER with the other
   * already-up reductions — none decides the attempt alone, all of them do
   * (`judgeAlreadyUpExternals`). `with` = the target's own reductions of
   * that set, named after them. Absent when there is none. */
  externalTogether?: { names: string[]; with: string[] };
  /** an already-up external the damage account took off this attempt
   * (it would not have died without it) — the target's own saves are then
   * all named, as beside an external (B16b), so taking it off cannot drop
   * them (user 2026-11-04). Absent otherwise. */
  externalAccountDropped?: true;
  /** B4a (2026-09-25): the target's own no-%-mitigation saves in the span
   * (`selfSaveCasts`, the same predicate the [ENEMY DEF] self-save line uses)
   * — and, since ruling D8 (2026-10-10), its effect saves (`effectSaves`:
   * Feign Death's shield, a Nature's Guardian / Cheat Death / Cauterize
   * proc), which were `immunityBaited` before it. */
  selfSaved: string[];
  selfSavedAtS: number[];
  /** the `selfSaved` names whose kept activation was its proc's own
   * (`selfSaveCasts`' `procOwned`: Well-Honed Instincts' Frenzied
   * Regeneration) — worded as a proc, `self-saved (X)`, not `popped X`
   * (B192 review 3, b4112ca9 r1 0:39) */
  selfSavedByProc?: string[];
  /** The target's own pressed shields that absorbed at least
   * `OWN_SHIELD_MIN_ABSORBED` of the team's hits inside the rendered bracket
   * (`ownShieldAbsorbedIn`), largest first: a `not enough damage` clause
   * appends them (pipeline T511, ruling R147). */
  ownShieldAbsorbed?: IOwnShieldAbsorbed[];
  outhealed: boolean;
  primary:
    | "trinketed"
    | "broke-out"
    | "immunity-baited"
    | "defensive"
    | "external"
    | "self-saved"
    | "outhealed"
    | "pressure";
}

export interface IKillAttemptSofterTarget {
  name: string;
  tier: Exclude<KillOpportunityTier, "locked">;
  wallsInHand: string[];
}

export interface IKillAttempt {
  targetUnitId: string;
  targetName: string;
  /** What anchors this attempt: a stun chain (v1) or an offensive-CD burst
   * cluster (v2, 2026-08-20). */
  anchor: "stun" | "burst";
  /** The opener's spell name — stuns[0] for stun anchor, the cluster's first
   * offensive cast for burst anchor. */
  anchorSpellName: string;
  /** Stun anchor: first stun landing → last stun expiry.
   * Burst anchor: first offensive cast → cluster reach (burstCastSpan).
   * Neither runs past the round's end (`roundEndMs`), nor past a death of
   * the target that falls inside it — a KILL ends at the death it is
   * credited with (T12 ① d). */
  fromSeconds: number;
  toSeconds: number;
  /** Empty for burst-anchored attempts. */
  stuns: IKillAttemptStun[];
  /** Opportunity tier of the target when the attempt STARTED (prospective —
   * the corpus-validated model; see killOpportunityAt). */
  opportunity: IKillOpportunity;
  /** A `locked` tier whose trinket could not be pressed at the start: a
   * category-1166 racial's shared lock runs to this round second. The tier
   * stays (ruling P-b7: a racial press does not make the target PRIME); only
   * the words beside it say so (user ruling 2026-10-30, fact7 D17 / D43). */
  trinketRacialLockUntilSeconds?: number;
  /** pipeline T368 (codex -1b #1, ccada8e6 r0): the round second a
   * Medallion pressed unseen (`hiddenTrinketPressRemainingSeconds`) holds
   * the trinket until, on a `locked` tier with no racial lock — the tier
   * stays (a hidden press must not widen PRIME), the words say it */
  trinketHiddenPressBackSeconds?: number;
  /** a `locked` tier whose trinket an unseen Medallion press may still hold
   * at the start — its return lies between the earliest and the latest the
   * press allows (`pvpTrinketStateAt` uncertain): the clause names the press
   * and no return, never `trinket up` (pipeline T368, codex -1d #4) */
  trinketHiddenPressUncertain?: true;
  /** the target holds no PvP trinket to press (`hasPressablePvpTrinket`) */
  noPressableTrinket?: boolean;
  /** A `prime` tier whose target held a trinket-equivalent racial ready at
   * the start (`readyTrinketRacialNameAt`), by name. The tier stays (ruling
   * P-b7); only the words beside it say so (user ruling 2026-11-06, fact11
   * D11). */
  readyTrinketRacial?: string;
  /** The softest OTHER enemy alive at the attempt start, present only when
   * its tier was strictly softer than the target's (see softerTargetAt).
   * Absent = nobody was a softer target, which at a match opener is the
   * normal state — every trinket is up — and therefore not a targeting
   * question (user ruling 2026-09-22). */
  softerTarget?: IKillAttemptSofterTarget;
  /** turns on a button nothing is said of (`untold`): `who` it was, or
   * `whether` anybody — neither a name nor "no softer target" is printed */
  softerUntold?: "who" | "whether";
  /** DR level of the opening stun (Full = the chain started clean).
   * Absent for burst-anchored attempts (no stun to grade). */
  openingDrLevel?: DRLevel;
  /** Team damage inside [from, to + KILL_CREDIT_SLACK_S] — `to` as the
   * anchor set it, before a KILL's `toSeconds` is cut at the death. */
  teamDamageToTarget: number;
  /** Team damage on the target inside the bracket as printed,
   * [fromSeconds, toSeconds] — after a KILL's `toSeconds` is cut at the death.
   * A second reading beside `teamDamageToTarget`, for the line only (T12 ④):
   * the 30k floor, `teamOnTargetPct`, the kill credit and the failure
   * attribution all stay on [from, to + KILL_CREDIT_SLACK_S] (ruling A29). */
  teamDamageToTargetInBracket: number;
  teamDamageTotal: number;
  /** 0–100: share of team damage that landed on the attempt's target. */
  teamOnTargetPct: number;
  killed: boolean;
  /** The death this attempt is credited with, match-relative seconds —
   * present exactly when `killed` (one death, one KILL). */
  killedAtSeconds?: number;
  /** Present exactly when !killed. */
  attribution?: IKillAttemptAttribution;
  /** I10: the attackers' own damage-immune controls (Cyclone) on the target
   * whose printed seconds meet the printed bracket
   * (`ownImmuneControlsOverBracket`). A fact beside the outcome — the
   * attribution does not read it. Absent when there is none. */
  ownImmuneControl?: IKillAttemptOwnControl[];
  /** GH #167 (user ruling 2026-11-07): a burst anchor every one of whose
   * presses into the target the game refused as IMMUNE there, none landing
   * anyway — the anchor stays, the line says so (`killAttemptAllImmuneClause`).
   * Absent otherwise. */
  anchorAllImmune?: true;
  /** with `anchorAllImmune`: the refused press's own name (the anchor can
   * read `X (cast into …)`) */
  anchorPressName?: string;
}

/** One of the attackers' own damage-immune controls on an attempt's target,
 * on the render grid: the second its `[CC ON ENEMY]` line sits at, and that
 * second plus the whole seconds the line prints. */
export interface IKillAttemptOwnControl {
  spellName: string;
  fromSecond: number;
  toSecond: number;
}

/**
 * Does a control printed `ccFrom … ccTo` meet the span a bracket printed
 * `[bracketFrom–bracketTo]` is judged over — the bracket and the
 * `KILL_CREDIT_SLACK_S` after it, where `team focus`, `healed through`, `not
 * enough damage` and the KILL are read (B4, user 2026-10-24: a Cyclone of
 * ours that began in those 5 s was not stated on 232 lines of the 605
 * capture, 145 of them `not enough damage` / `healed through`)? All four are
 * whole render seconds, both ends included — the numbers the two lines
 * print, so the gate (`checkKillAttemptOwnControlClause`) asks the same
 * question of the text.
 */
export function killAttemptBracketMeetsControl(
  bracketFromSecond: number,
  bracketToSecond: number,
  ccFromSecond: number,
  ccToSecond: number,
): boolean {
  return (
    ccFromSecond <= bracketToSecond + KILL_CREDIT_SLACK_S &&
    ccToSecond >= bracketFromSecond
  );
}

/**
 * I10 (user ruling 2026-10-11, option b): the target's instances of a
 * control that makes it immune to damage (`isDamageImmuneControl` — the
 * predicate behind `[CC NOT LANDED] … Cyclone was on the target`) that meet
 * the attempt's bracket. `ccInstances` are the target's CC instances with
 * the attackers as sources — the ones `[CC ON ENEMY]` renders — and each
 * interval is that line's own: its second, and that second plus the whole
 * seconds it prints (`renderedCcSeconds`). An instance that prints `<1s` is
 * no stretch to be "in" and is left out.
 */
export function ownImmuneControlsOverBracket(
  ccInstances: ReadonlyArray<
    Pick<ICCInstance, "spellId" | "spellName" | "atSeconds" | "durationSeconds">
  >,
  fromSeconds: number,
  toSeconds: number,
): IKillAttemptOwnControl[] {
  const out: IKillAttemptOwnControl[] = [];
  for (const cc of ccInstances) {
    if (!isDamageImmuneControl(cc.spellId)) continue;
    const printed = renderedCcSeconds(cc);
    if (printed < 1) continue;
    const fromSecond = toRenderSecond(cc.atSeconds);
    const toSecond = fromSecond + printed;
    if (
      killAttemptBracketMeetsControl(
        toRenderSecond(fromSeconds),
        toRenderSecond(toSeconds),
        fromSecond,
        toSecond,
      )
    )
      out.push({ spellName: cc.spellName, fromSecond, toSecond });
  }
  return out.sort((a, b) => a.fromSecond - b.fromSecond);
}

/**
 * F17 (user ruling 2026-10-11, option b): the part of an anchor's span
 * `[fromSeconds, toSeconds]` its target could be attacked in, given when the
 * target was in Spirit of Redemption form (`extractSpiritOfRedemptionIntervals`
 * — the `[STATE]` tick's `:ghost` source). It starts where a form the target
 * is in at `fromSeconds` ends, and ends where the next form begins; `null`
 * when the form holds the whole span. With no form meeting the span it is the
 * span itself, untouched.
 */
export function attemptSpanOutsideForm(
  forms: ReadonlyArray<ISpiritOfRedemptionInterval>,
  fromSeconds: number,
  toSeconds: number,
): { fromSeconds: number; toSeconds: number } | null {
  let from = fromSeconds;
  for (const g of forms)
    if (g.startSeconds <= from && from < g.endSeconds) from = g.endSeconds;
  // nothing of the span is left outside the form: an anchor the form covers
  // to its last second must not survive as a zero-length attempt (codex
  // review 40-FT-74 — `[18–18]`, no bracket damage, admitted on the 5 s
  // after it). A span that was a single instant to begin with is untouched.
  if (from > toSeconds || (from !== fromSeconds && from >= toSeconds))
    return null;
  let to = toSeconds;
  for (const g of forms)
    if (g.startSeconds > from && g.startSeconds < to) to = g.startSeconds;
  return { fromSeconds: from, toSeconds: to };
}

/** How the clause opens — `… | FAILED: not enough damage | target in your
 * team's Cyclone 0:42–0:47`. */
export const KILL_ATTEMPT_OWN_CONTROL_LEAD = "target in your team's ";

/** The trailing clause of a KILL ATTEMPTS line for `ownImmuneControl`: each
 * control once, with every interval of it that meets the bracket. */
export function killAttemptOwnControlClause(
  controls: readonly IKillAttemptOwnControl[],
): string {
  const spansOf = new Map<string, string[]>();
  for (const c of controls)
    spansOf.set(c.spellName, [
      ...(spansOf.get(c.spellName) ?? []),
      `${fmtTime(c.fromSecond)}–${fmtTime(c.toSecond)}`,
    ]);
  return (
    KILL_ATTEMPT_OWN_CONTROL_LEAD +
    [...spansOf]
      .map(([name, spans]) => `${name} ${spans.join(", ")}`)
      .join("; ")
  );
}

/** The legend sentence for the clause, printed only when a line carries it. */
/** The tier `trinket up` when the racial's shared lock holds the trinket:
 * the same tier, printed true (fact7 D17 / D43). */
export const TRINKET_RACIAL_LOCK_WORDS = "trinket locked by a racial";
/** The tier `trinket up` on a unit with no PvP trinket to press
 * (`hasPressablePvpTrinket`): the same tier, printed true. */
export const NO_PRESSABLE_TRINKET_WORDS = "no pressable PvP trinket";
export const KILL_ATTEMPTS_NO_TRINKET_LEGEND = `  \`${NO_PRESSABLE_TRINKET_WORDS}\` = the target's trinket slots hold no PvP trinket it can press: the same reading as \`trinket up\` for the attempt's tier, but there is no trinket to bait.`;
/**
 * What holds a `locked` attempt's PvP trinket at `fromS`, as the one field
 * its clause prints: the lock that holds it longer — a category-1166
 * racial's (`racialTrinketLockUntilSeconds`) or an unseen Medallion press's
 * (`hiddenTrinketPressRemainingSeconds`, the `out` claim). Codex T368-1c #2:
 * a Will of the Forsaken at 45 s ends at 75 s while a Medallion pressed
 * unseen at 13.745 s holds the trinket to 132.645 s — the racial clause
 * printed `back 1:15`. Empty when neither holds it.
 */
export function lockedTierTrinketHold(
  summary: Parameters<typeof racialTrinketLockUntilSeconds>[0] &
    Parameters<typeof hiddenTrinketPressRemainingSeconds>[0],
  fromS: number,
): Pick<
  IKillAttempt,
  | "trinketRacialLockUntilSeconds"
  | "trinketHiddenPressBackSeconds"
  | "trinketHiddenPressUncertain"
> {
  const lockUntil = racialTrinketLockUntilSeconds(summary, fromS);
  const left = hiddenTrinketPressRemainingSeconds(summary, fromS);
  const hiddenBack = left > 0 ? fromS + left : undefined;
  if (
    hiddenBack === undefined &&
    lockUntil === undefined &&
    hiddenTrinketPressRemainingSeconds(summary, fromS, "ready") > 0
  )
    return { trinketHiddenPressUncertain: true };
  if (
    hiddenBack !== undefined &&
    (lockUntil === undefined || hiddenBack > lockUntil)
  )
    return { trinketHiddenPressBackSeconds: hiddenBack };
  return lockUntil === undefined
    ? {}
    : { trinketRacialLockUntilSeconds: lockUntil };
}

/** T368: the tier `trinket up` on a target whose Medallion was pressed out
 * of sight (`trinketHiddenPressBackSeconds`). */
export const TRINKET_HIDDEN_PRESS_WORDS = "trinket pressed unseen";
export const KILL_ATTEMPTS_HIDDEN_PRESS_LEGEND = `  \`${TRINKET_HIDDEN_PRESS_WORDS} (back m:ss; …)\` = the target's Medallion was pressed where the log has no cast row for it (its aura shows when the target is back in sight): the same reading as \`trinket up\` for the attempt's tier, but the trinket could not be pressed again before m:ss; without \`back\`, the log cannot tell whether it was back yet.`;
export const KILL_ATTEMPTS_RACIAL_LOCK_LEGEND = `  \`${TRINKET_RACIAL_LOCK_WORDS} (back m:ss; …)\` = the target pressed a racial that shares the trinket's lock: the same reading as \`trinket up\` for the attempt's tier, but the trinket itself could not be pressed before m:ss.`;
/** fact11 D11: the ready racial beside a PRIME tier — `PRIME (no trinket,
 * no 20-99% wall in hand; Will to Survive ready)`. */
export const killAttemptRacialReadyFact = (name: string): string =>
  `${name} ready`;
export const KILL_ATTEMPTS_RACIAL_READY_LEGEND = `  \`PRIME (…; X ready)\` = the target held X, a racial that breaks control as the PvP trinket does (it was seen pressing it this round), ready when the attempt began. The tier stays PRIME — it reads the PvP trinket and walls only — but the target could still break one control with X.`;
/** GH #167: the clause after a burst opener whose every press into the
 * target logged IMMUNE on it (`IKillAttempt.anchorAllImmune`). */
export const KILL_ATTEMPT_ALL_IMMUNE_TAIL =
  " press into the target logged IMMUNE";
export function killAttemptAllImmuneClause(pressName: string): string {
  return `every ${pressName}${KILL_ATTEMPT_ALL_IMMUNE_TAIL}`;
}
/** The words after a burst-anchored attempt's cooldown. */
export const KILL_ATTEMPT_BURST_ANCHOR_WORDS = "burst (no stun)";
/**
 * What `X burst (no stun)` says (advice repair 03, C13): the attempt is
 * anchored on an offensive cooldown, not on a stun opener. It read as "no
 * stun inside the bracket" — fdfc394d r0: `[0:15–0:31] … Breath of Eons
 * burst (no stun)` beside a 2.1 s stun on the same target at 0:17, which
 * had its own attempt row. Legended when a row carries the words; the words
 * are unchanged (scan5 readers find the rows by them). It does not say the
 * bracket starts at X: `attemptSpanOutsideForm` moves a start past a
 * Spirit of Redemption form while the anchor keeps X (codex 03c-r1).
 */
export const KILL_ATTEMPTS_BURST_ANCHOR_LEGEND = `  \`X ${KILL_ATTEMPT_BURST_ANCHOR_WORDS}\` = the attempt was found from the offensive cooldown X, not from a stun chain. The words say nothing about the bracket: it need not start at X's press, and the target may have been stunned or otherwise controlled at its start or inside it — the timeline's control lines say.`;
export const KILL_ATTEMPTS_ALL_IMMUNE_LEGEND = `  \`| every X${KILL_ATTEMPT_ALL_IMMUNE_TAIL}\` after a burst opener = every press of X your team aimed at the target in that burst was refused by the game (its \`[IMMUNE]\` press lines) and none of its hits landed anyway: the burst is still dated from X, but X itself did nothing to the target.`;
export const KILL_ATTEMPTS_OWN_CONTROL_LEGEND = `  \`| target in your team's Cyclone a–b\` at the end of a line = your own team's Cyclone was on that target from a to b (its [CC ON ENEMY] line), and those seconds meet this attempt's bracket or the ${KILL_CREDIT_SLACK_S} s after it — the span the outcome is read over (a Cyclone that began after the bracket's last second is one of those). A cycloned unit takes no damage from anyone while it lasts. It is a fact beside the outcome: \`FAILED:\` still names what its fixed order picked, and does not weigh the Cyclone.`;

interface StunApp {
  atSeconds: number;
  durationSeconds: number;
  spellId: string;
  spellName: string;
  casterName: string;
  drLevel: DRLevel;
  /** in the stun DR family (a stun by mechanic only — Infernal Awakening —
   * is not, and does not extend a DR chain) */
  drStun: boolean;
}

const TIER_RANK: Record<KillOpportunityTier, number> = {
  prime: 0,
  gated: 1,
  locked: 2,
};

/** The DR categories of a CC damage breaks (or, Cyclone, that cannot be
 * hit): an enemy in one of OUR CCs of these is no softer target (F-K6). */
const BREAKABLE_DR_CATEGORIES: ReadonlySet<string> = new Set([
  "Disorient",
  "Incapacitate",
]);

/**
 * Among the OTHER enemies still alive at `atSeconds`, the one in a strictly
 * softer tier than `target` (prime beats gated beats locked; ties break on
 * lowest HP, the betterTargetExists rule; not inside a full immunity then).
 * `null` when nobody was softer.
 *
 * Why this exists (user ruling 2026-09-22): the [KILL ATTEMPTS] block used
 * to stamp every attempt on a trinket-up target `locked (trinket up)` and
 * count them in its summary — including the 0:05 opener, where every enemy's
 * trinket is up by definition (cooldowns reset at the gates). The model read
 * that as "you should not have opened on someone with a trinket", an
 * accusation the user called absurd: forcing the trinket with the opener IS
 * the play. The tier only carries coaching information relative to the
 * alternatives, so the block now names the softer alternative when one
 * existed and says "no softer target" otherwise.
 */
export function softerTargetAt(
  target: ICombatUnit,
  enemies: readonly ICombatUnit[],
  atSeconds: number,
  /** the round — its start, and each unit's cooldown ledger in it (the tier
   * reads which walls a unit owns, `killOpportunityAt`) */
  combat: IArenaMatch | IShuffleRound,
  /** death-kill F-K6 (ruling A′7 = A): an enemy sitting in a CC our team
   * applied that damage would break (DR Disorient / Incapacitate; Cyclone
   * cannot be hit at all) is no softer target — the team could not act on
   * it without breaking its own control. Absent ⇒ nobody is skipped. */
  inOurBreakableCc?: (e: ICombatUnit, atMs: number) => boolean,
  defensiveState?: DefensiveState,
  /** what an unknown counts as (`stackReadiness.ts`) */
  say: Say = STANDING,
): IKillAttemptSofterTarget | null {
  const matchStartMs = combat.startTime;
  const atMs = matchStartMs + atSeconds * 1000;
  const targetRank =
    TIER_RANK[killOpportunityAt(target, atSeconds, combat, say).tier!];
  let best: IKillAttemptSofterTarget | null = null;
  let bestRank = targetRank;
  let bestHp = Infinity;
  for (const e of enemies) {
    if (e.id === target.id) continue;
    if (e.deathRecords.some((rec) => rec.timestamp <= atMs)) continue;
    if (inOurBreakableCc?.(e, atMs)) continue;
    // T105 (fact13 D23, e2047b8b-r0 1:21): an enemy inside a FULL immunity
    // (`fullImmunityIntervals`: Divine Shield, Ice Block — a
    // school-limited one still dies to the other schools, ruling
    // F-K9b-B) could not be killed then. The tier reads what a unit HOLDS,
    // so a running Divine Shield left its paladin `PRIME` and the line named
    // it the softer target.
    if (
      fullImmunityIntervals(e, combat, defensiveState).some(
        (iv) => iv.fromS <= atSeconds && atSeconds < iv.toS,
      )
    )
      continue;
    const opp = killOpportunityAt(e, atSeconds, combat, say);
    if (!opp.tier || opp.tier === "locked") continue;
    const rank = TIER_RANK[opp.tier];
    if (rank >= targetRank) continue; // not strictly softer than the target
    if (best !== null && rank > bestRank) continue;
    const hp = getHpPercentAtTime(e, atSeconds, matchStartMs) ?? Infinity;
    if (best !== null && rank === bestRank && hp >= bestHp) continue;
    best = { name: e.name, tier: opp.tier, wallsInHand: opp.wallsInHand };
    bestRank = rank;
    bestHp = hp;
  }
  return best;
}

function softerField(
  target: ICombatUnit,
  enemies: readonly ICombatUnit[],
  atSeconds: number,
  combat: IArenaMatch | IShuffleRound,
  inOurBreakableCc: (e: ICombatUnit, atMs: number) => boolean,
  defensiveState: DefensiveState,
): Pick<IKillAttempt, "softerTarget" | "softerUntold"> {
  const read = (say: Say) => ({
    of: softerTargetAt(
      target,
      enemies,
      atSeconds,
      combat,
      inOurBreakableCc,
      defensiveState,
      say,
    ),
  });
  const told = toldOf(read);
  if (!told)
    return {
      softerUntold:
        toldOf((say) => read(say).of !== null) === undefined
          ? "whether"
          : "who",
    };
  const softer = told.of;
  return softer ? { softerTarget: softer } : {};
}

/** One press as the kill-attempt anchor reads it: who pressed what, the cast
 * row's own ms and the unit that row names. */
export interface IKillAttemptPress {
  caster: ICombatUnit;
  spellId: string;
  spellName: string;
  castMs: number;
  destId?: string;
}

/** the caster's next press of the same spell (its own hits are its own) */
function nextPressMsOfPress(c: IKillAttemptPress): number {
  return (c.caster.spellCastEvents ?? [])
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        e.spellId === c.spellId &&
        e.logLine.timestamp > c.castMs + 5,
    )
    .reduce((m, e) => Math.min(m, e.logLine.timestamp), Infinity);
}

/** Did the press put its own aura (its id, or an effect aura of the cast) on
 * `holder` — within `SAVE_CAST_AURA_PAIR_S` of the cast row? */
function pressAuraOnHolder(c: IKillAttemptPress, holder: ICombatUnit): boolean {
  const ids = castAndEffectIds(c.spellId);
  return (holder.auraEvents ?? []).some(
    (a) =>
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
      !!a.spellId &&
      ids.has(a.spellId) &&
      a.srcUnitId === c.caster.id &&
      Math.abs(a.logLine.timestamp - c.castMs) <= SAVE_CAST_AURA_PAIR_S * 1000,
  );
}

/**
 * T104 (fact13 D9, 36e987ca 3:17): a self-buff whose cast row names an enemy
 * unit only because it was its caster's current target — the press put its
 * own aura on its caster, and no damage or miss row of it (`isPressHitRow`:
 * its ids, an effect aura's, its name) from the caster or a unit it owns met
 * that unit before the caster's next press of it. Voidform's row named a
 * Grounding Totem; the totem ate the Shadow Word: Madness of the same
 * millisecond. A press the unit took, or refused (Mindgames into the same
 * totem: its MISSED row), stays aimed at it.
 *
 * Module-level so the scan that checks where a `<Spell> burst` anchor went
 * (`fact2Scan`'s `killAnchorInto`) asks the producer's own question (T202):
 * `extractKillAttempts` never prints such a press as `(cast into X)`, and
 * the scan does not hold it to having gone into anybody.
 */
export function pressIsSelfBuffNamingEnemy(
  units: Record<string, ICombatUnit> | undefined,
  c: IKillAttemptPress,
): boolean {
  if (!pressAuraOnHolder(c, c.caster) || c.destId === undefined) return false;
  const nextMs = nextPressMsOfPress(c);
  type HitRow = { attackSpellId?: string; attackSpellName?: string };
  // its pets' rows too: a pet's damage is merged into its owner's, its
  // misses stay on the pet (codex 85-tk-L-T104-1 #2: Bestial Wrath's
  // 344572 refused IMMUNE by a totem, logged on the pet)
  const owned = Object.values(units ?? {}).filter(
    (u) => u.ownerId === c.caster.id,
  );
  return ![c.caster, ...owned]
    .flatMap((u) => [
      ...((u.damageOut ?? []) as unknown as HitRow[]),
      ...((u.missesOut ?? []) as unknown as HitRow[]),
    ])
    .some((d) => {
      const r = d as HitRow & {
        destUnitId?: string;
        logLine?: { timestamp: number };
        timestamp?: number;
      };
      const ts = r.logLine?.timestamp ?? r.timestamp ?? -Infinity;
      return (
        r.destUnitId === c.destId &&
        ts >= c.castMs &&
        ts < nextMs &&
        isPressHitRow(c.spellId, c.spellName, r as never)
      );
    });
}

/** `teamOnTargetPct`: the share of the team's sent damage that went into
 * the target, 0–100. Sent damage is signed for a deferral shield's rows
 * (T283), so a target's net can fall below zero, or past the team's, over a
 * span whose corrections land on it (codex 85-tk-L1-T283-b263f: a Fel Armor
 * +40k / −40k pair across a re-cut's start printed `team focus -100%`); the
 * share is held to its range. */
function teamFocusPct(sentOnTarget: number, total: number): number {
  return Math.round(sentSharePct(sentOnTarget, total));
}

/** The team's damage per enemy over one span — what the kill-attempt pick,
 * its floor and its focus share are read from. */
export interface IKillTeamDamageSums {
  /** what the team SENT each enemy (`damageSentAmount`): the ranking
   * and the focus share */
  byEnemy: Map<string, number>;
  /** what each enemy TOOK (`isDamageTakenRow`): the M figure, the floor */
  takenByEnemy: Map<string, number>;
  total: number;
}

/** Team damage per enemy inside [fromMs, toMs], both ends inclusive (one
 * pass). The one sum the producer and its gates read (pipeline T326:
 * fact2Scan `killTargetInside`, scan5 `killFocusOverSpan`). */
export function killTeamDamageOver(
  friendlies: readonly Pick<ICombatUnit, "damageOut">[],
  enemyIds: ReadonlySet<string>,
  fromMs: number,
  toMs: number,
): IKillTeamDamageSums {
  const byEnemy = new Map<string, number>();
  const takenByEnemy = new Map<string, number>();
  let total = 0;
  for (const f of friendlies) {
    for (const d of f.damageOut) {
      const ts = d.logLine.timestamp;
      if (ts < fromMs || ts > toMs) continue;
      if (!enemyIds.has(d.destUnitId)) continue;
      // a deferral shield's row is sent damage (user ruling 2026-11-26,
      // T283) and none the enemy took yet: the floor reads `takenByEnemy`
      const sent = damageSentAmount(d);
      total += sent;
      byEnemy.set(d.destUnitId, (byEnemy.get(d.destUnitId) ?? 0) + sent);
      if (isDamageTakenRow(d))
        takenByEnemy.set(
          d.destUnitId,
          (takenByEnemy.get(d.destUnitId) ?? 0) + Math.abs(d.effectiveAmount),
        );
    }
  }
  return { byEnemy, takenByEnemy, total };
}

/** The enemies whose TAKEN clears `KW_BURST_MIN_DAMAGE` over the sums' span,
 * most SENT first (a tie keeps the order their rows were summed in). */
export function killClearingByMostSent(sums: IKillTeamDamageSums): string[] {
  return [...sums.byEnemy]
    .filter(([id]) => (sums.takenByEnemy.get(id) ?? 0) >= KW_BURST_MIN_DAMAGE)
    .sort((x, y) => y[1] - x[1])
    .map(([id]) => id);
}

/**
 * Whom a burst cluster's kill attempt is on, by enemy id — the one pick rule
 * (`extractKillAttempts` and, pipeline T326, the gates that check its line).
 * `inside` are the sums over the bracket, `whole` over bracket + kill-credit
 * slack. `primaryId`: the most-sent enemy of the list the pick is read from
 * (inside the bracket when anyone clears the floor there, else bracket +
 * slack), when what it TOOK clears the floor — it stands or falls alone.
 * `fallbackIds`: with no primary, the candidates tried in order — every
 * enemy that clears the floor, most sent first, inside the bracket and then
 * over bracket + slack. `insideClearing` is the first of those two lists.
 */
export function killPickOf(
  inside: IKillTeamDamageSums,
  whole: IKillTeamDamageSums,
): {
  primaryId: string | null;
  fallbackIds: string[];
  insideClearing: string[];
} {
  const insideClearing = killClearingByMostSent(inside);
  const wholeClearing = killClearingByMostSent(whole);
  // the sent leader of the list the pick is read from, when it clears
  const leaderOf = (sums: IKillTeamDamageSums): string | null => {
    let best: { id: string; dmg: number } | null = null;
    for (const [id, dmg] of sums.byEnemy)
      if (!best || dmg > best.dmg) best = { id, dmg };
    return best !== null &&
      (sums.takenByEnemy.get(best.id) ?? 0) >= KW_BURST_MIN_DAMAGE
      ? best.id
      : null;
  };
  return {
    primaryId: insideClearing.length ? leaderOf(inside) : leaderOf(whole),
    fallbackIds: [...insideClearing, ...wholeClearing],
    insideClearing,
  };
}

/** Where a bracket ending at `toSeconds` stops being read: the kill-credit
 * slack after it, never past the round's end (fact9 D16). The one end of
 * every sum, credit and attribution span. */
export function killCreditEndMs(
  combat: Parameters<typeof roundEndMs>[0],
  matchStartMs: number,
  toSeconds: number,
): number {
  return Math.min(
    matchStartMs + (toSeconds + KILL_CREDIT_SLACK_S) * 1000,
    roundEndMs(combat),
  );
}

/**
 * Extracts stun-anchored kill attempts. `friendlies` are the attackers,
 * `enemies` the potential targets — pass them exactly as the other
 * `analyzeOutgoingCCChains` product call sites do.
 */
export function extractKillAttempts(
  friendlies: ICombatUnit[],
  enemies: ICombatUnit[],
  combat: IArenaMatch | IShuffleRound,
  defensiveState = new DefensiveState(),
): IKillAttempt[] {
  const matchStartMs = combat.startTime;
  const chainGapS = drResetMsAt(matchStartMs) / 1000;
  const enemyByName = new Map(enemies.map((e) => [e.name, e]));
  const readingsOf = targetReadingsFactory(
    enemies,
    friendlies,
    combat,
    defensiveState,
  );
  // F-K6: the target's CC instances (`[CC ON ENEMY]`'s, our pets as sources)
  // read once per enemy through the same per-match readings
  const inOurBreakableCc = (e: ICombatUnit, atMs: number): boolean => {
    const t = (atMs - matchStartMs) / 1000;
    return readingsOf(e)
      .ccSummary()
      .ccInstances.some(
        (cc) =>
          BREAKABLE_DR_CATEGORIES.has(cc.drInfo?.category ?? "") &&
          cc.atSeconds <= t &&
          t < cc.atSeconds + cc.durationSeconds,
      );
  };
  // F17: when each target was in Spirit of Redemption form — the `[STATE]`
  // tick's `:ghost` source, read once per target
  const formsByTarget = new Map<string, ISpiritOfRedemptionInterval[]>();
  const formsOf = (target: ICombatUnit): ISpiritOfRedemptionInterval[] => {
    let v = formsByTarget.get(target.id);
    if (!v) {
      v = extractSpiritOfRedemptionIntervals(
        target,
        combat,
        PRESSED_SPIRIT_OF_REDEMPTION_AURA_IDS,
      );
      formsByTarget.set(target.id, v);
    }
    return v;
  };
  // One death, one KILL (T2 → G2): the death each `killed` attempt credits,
  // decided once every attempt exists; failures are attributed after that.
  const creditedDeathMs = new Map<IKillAttempt, number>();
  // F-K2: covered burst clusters kept only because they reach the death
  const keptForTheKill = new Set<IKillAttempt>();
  const toAttribute: Array<{
    attempt: IKillAttempt;
    target: ICombatUnit;
    span: { fromMs: number; toMs: number; creditToMs: number };
    anchor: AttemptAnchor;
  }> = [];
  const creditOf = (
    target: ICombatUnit,
    spanFromMs: number,
    spanToMs: number,
  ): number | undefined =>
    target.deathRecords.find(
      (rec) => rec.timestamp >= spanFromMs && rec.timestamp <= spanToMs,
    )?.timestamp;

  // 1) Stun landings per target (Full/50% only — an Immune landing has no
  //    duration and anchors nothing).
  const stunsByTarget = new Map<string, StunApp[]>();
  for (const chain of analyzeOutgoingCCChains(friendlies, enemies, combat)) {
    if (!enemyByName.has(chain.targetName)) continue;
    for (const app of chain.applications) {
      if (!isStunCcInstance(app)) continue;
      if (app.drInfo.level !== "Full" && app.drInfo.level !== "50%") continue;
      const arr = stunsByTarget.get(chain.targetName) ?? [];
      arr.push({
        atSeconds: app.atSeconds,
        durationSeconds: app.durationSeconds,
        spellId: app.spellId,
        spellName: app.spellName,
        casterName: app.casterName,
        drLevel: app.drInfo.level,
        drStun: app.drInfo.category === STUN_DR_CATEGORY,
      });
      stunsByTarget.set(chain.targetName, arr);
    }
  }

  // T12 ① d (user ruling 2026-10-10: a kill-attempt line does not run past
  // the round's end). `roundEndMs` is the one round end; both anchors end
  // there, and an anchor that starts at or after it is not in the round.
  // 101-3-555 (Duration 2:20): `[2:18–2:21] on … Storm Bolt opener` — the
  // last stun's nominal end.
  const roundEndS = (roundEndMs(combat) - matchStartMs) / 1000;
  // fact9 D16 (409d2e4e r0 [2:10–2:12]): the kill-credit slack after a
  // bracket does not run past the round's end either — a Solo Shuffle log
  // runs on after the round-ending death (2:14), and `team focus` read the
  // team's damage in that tail: 53 % / 0.40M printed, 62 % / 0.36M up to
  // the death. The one end of every sum, credit and attribution span.
  const creditEndMs = (toSeconds: number) =>
    killCreditEndMs(combat, matchStartMs, toSeconds);

  const attempts: IKillAttempt[] = [];
  for (const [targetName, stuns] of stunsByTarget) {
    const target = enemyByName.get(targetName)!;
    stuns.sort((a, b) => a.atSeconds - b.atSeconds);

    // 2) Group into DR chains: next stun joins the attempt iff it starts
    //    within the DR reset window of the previous stun's end — the exact
    //    walk getDRLevel does, so "one attempt" can never disagree with
    //    "one DR chain".
    //    F17 (user ruling 2026-10-11): …and the target did not go into
    //    Spirit of Redemption form in between. A priest in the form cannot
    //    be hit, so a stun that lands after it is another go, not the same
    //    one — 183-3-1104 printed `[1:18–1:37] … 2 stuns` across a form the
    //    priest was in from 1:25. The DR level each stun carries is untouched
    //    (the second go's opener reads the chain's 50 %).
    const forms = formsOf(target);
    const groups: StunApp[][] = [];
    for (const stun of stuns) {
      const cur = groups[groups.length - 1];
      const prev = cur?.[cur.length - 1];
      // the chain is the stun DR family's (getDRLevel's walk): a stun with no
      // DR family (Infernal Awakening, F15 C9) may join a go but does not
      // carry the chain on to the next DR stun (codex 20-F15-12: it bridged
      // two Kidney Shot chains 31 s apart into one attempt)
      // (a group with no DR stun yet chains on its last stun, as before)
      const lastDr = stun.drStun
        ? ([...(cur ?? [])].reverse().find((x) => x.drStun) ?? prev)
        : prev;
      const prevEnd = lastDr
        ? lastDr.atSeconds + lastDr.durationSeconds
        : -Infinity;
      const formBetween =
        prev !== undefined &&
        forms.some(
          (g) =>
            g.startSeconds > prev.atSeconds && g.startSeconds <= stun.atSeconds,
        );
      if (cur && stun.atSeconds - prevEnd < chainGapS && !formBetween)
        cur.push(stun);
      else groups.push([stun]);
    }

    for (const group of groups) {
      if (group[0].atSeconds >= roundEndS) continue;
      // the chain ends with its LATEST-ending stun, not its last-applied
      // one (F16 retest idx 5, 0457a45e 0:28: Leg Sweep to 0:32.156, a
      // Terror of the Skies applied after it ended 0:30.271 — the bracket
      // and its team focus were read over 0:28–0:30)
      const chainEndS = Math.max(
        ...group.map((g) => g.atSeconds + g.durationSeconds),
      );
      // F17: the bracket does not run into the form either (a stun still
      // counted as running when the form began)
      const span = attemptSpanOutsideForm(
        forms,
        group[0].atSeconds,
        Math.max(Math.min(chainEndS, roundEndS), group[0].atSeconds),
      );
      if (!span) continue;
      const { fromSeconds, toSeconds } = span;
      const spanFromMs = matchStartMs + fromSeconds * 1000;
      const spanToMs = creditEndMs(toSeconds);

      // 3) Team damage inside the span (target + all enemies, one pass).
      // `teamDamageToTarget` is what the target TOOK (`isDamageTakenRow`);
      // the focus share is of what the team SENT (`damageSentAmount`) — R87,
      // user ruling 2026-11-26 (T283): a deferral shield's row is sent
      // damage, and none the target took yet
      let teamDamageToTarget = 0;
      let teamSentToTarget = 0;
      let teamDamageTotal = 0;
      const enemyIds = new Set(enemies.map((e) => e.id));
      for (const f of friendlies) {
        for (const d of f.damageOut) {
          const ts = d.logLine.timestamp;
          if (ts < spanFromMs || ts > spanToMs) continue;
          if (!enemyIds.has(d.destUnitId)) continue;
          const sent = damageSentAmount(d);
          teamDamageTotal += sent;
          if (d.destUnitId !== target.id) continue;
          teamSentToTarget += sent;
          if (isDamageTakenRow(d))
            teamDamageToTarget += Math.abs(d.effectiveAmount);
        }
      }
      // CC without real damage behind it is peel/setup, not a kill attempt —
      // same floor offensiveWindows uses for its burst sub-windows.
      if (teamDamageToTarget < KW_BURST_MIN_DAMAGE) continue;

      const deathMs = creditOf(target, spanFromMs, spanToMs);
      const killed = deathMs !== undefined;

      const attempt: IKillAttempt = {
        targetUnitId: target.id,
        targetName,
        anchor: "stun",
        anchorSpellName: group[0].spellName,
        fromSeconds,
        toSeconds,
        stuns: group,
        opportunity: killOpportunityAt(target, fromSeconds, combat),
        ...softerField(
          target,
          enemies,
          fromSeconds,
          combat,
          inOurBreakableCc,
          defensiveState,
        ),
        openingDrLevel: group[0].drLevel,
        teamDamageToTarget,
        teamDamageToTargetInBracket: 0, // set below, once `toSeconds` is final
        teamDamageTotal,
        teamOnTargetPct: teamFocusPct(teamSentToTarget, teamDamageTotal),
        killed,
      };
      if (deathMs !== undefined) creditedDeathMs.set(attempt, deathMs);
      toAttribute.push({
        attempt,
        target,
        span: {
          fromMs: spanFromMs,
          toMs: matchStartMs + toSeconds * 1000,
          creditToMs: spanToMs,
        },
        anchor: { kind: "stun", stuns: group },
      });
      attempts.push(attempt);
    }
  }

  // 4) Burst-anchored attempts (v2, see the header comment): pool every
  //    friendly's offensive major casts, cluster by the SAME active-span
  //    overlap walk analyzeBurstLedger uses per player (burstCastSpan reach),
  //    then treat each cluster like a stun chain: dominant target, the same
  //    KW_BURST_MIN_DAMAGE floor, the same kill-credit slack. A cluster whose
  //    target is already covered by an overlapping stun-anchored attempt is
  //    skipped — the stun anchor carries richer DR/chain attribution.
  {
    type TeamCast = {
      cast: number;
      to: number;
      spellName: string;
      spellId: string;
      caster: ICombatUnit;
      /** the cast row's dest unit (fact2: the anchor names a press that
       * went into the target) */
      destId?: string;
      /** the cast row's own ms (else the timeline's), for the press's miss
       * rows (`pressRefusedImmuneOn`) */
      castMs: number;
    };
    /** a `damageOut` row a shield ate: `spellId` is the shield */
    type HitRow = { attackSpellId?: string; attackSpellName?: string };
    const teamCasts: TeamCast[] = [];
    for (const f of friendlies) {
      const cds =
        reconstructEnemyCDTimeline([f], combat).players[0]?.offensiveCDs ?? [];
      for (const cd of cds) {
        if (!anchorsKillAttempt(f, cd.spellId)) continue;
        // a press the game refused (`refusedAtPress`, T29) is still an
        // attempt — the team went for the kill (user ruling R15 (1): kill
        // attempts read the intent layer); its line already says "every X
        // press into the target logged IMMUNE". It keeps the window it had
        // before the refusal cut it (`refusedOfficialEndSeconds`).
        const span = burstCastSpan(
          cd.refusedAtPress && cd.refusedOfficialEndSeconds !== undefined
            ? { ...cd, buffEndSeconds: cd.refusedOfficialEndSeconds }
            : cd,
        );
        const castMs = matchStartMs + cd.castTimeSeconds * 1000;
        const row = (f.spellCastEvents ?? []).find(
          (e) =>
            e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            e.spellId === cd.spellId &&
            Math.abs(e.logLine.timestamp - castMs) <= 1,
        );
        teamCasts.push({
          cast: cd.castTimeSeconds,
          to: span.to,
          spellName: cd.spellName,
          spellId: cd.spellId,
          caster: f,
          ...(row?.destUnitId ? { destId: row.destUnitId } : {}),
          castMs: row?.logLine.timestamp ?? castMs,
        });
      }
    }
    teamCasts.sort((a, b) => a.cast - b.cast);
    const clusters: Array<{
      from: number;
      to: number;
      opener: string;
      casts: TeamCast[];
    }> = [];
    {
      let cur: (typeof clusters)[number] | null = null;
      for (const c of teamCasts) {
        if (cur && c.cast <= cur.to) {
          cur.to = Math.max(cur.to, c.to);
          cur.casts.push(c);
        } else {
          if (cur) clusters.push(cur);
          cur = { from: c.cast, to: c.to, opener: c.spellName, casts: [c] };
        }
      }
      if (cur) clusters.push(cur);
    }
    /** Is this `damageOut` row a hit of the press: an effect aura of the cast,
     * or its damage under another id (`isSameSpell`: Execute 281000 → 260798).
     * A hit a shield ate is such a row too, with the shield in `spellId` and
     * the hit in `attackSpellId` (`HitRow`; 1405c83e 0:48: Bestial Wrath's
     * 344572 into Onlyfansgeno, every hit on it absorbed). */
    const isHitOf = (c: TeamCast, d: ICombatUnit["damageOut"][number]) =>
      isPressHitRow(c.spellId, c.spellName, d as HitRow & typeof d);
    /** the caster's next press of the same spell (its own hits are its own) */
    const nextPressMsOf = (c: TeamCast): number => nextPressMsOfPress(c);
    /** Did the press put its own aura (its id, or an effect aura of the
     * cast) on its caster — within `SAVE_CAST_AURA_PAIR_S` of the cast row? */
    const pressAuraOn = (c: TeamCast, holder: ICombatUnit): boolean =>
      pressAuraOnHolder(c, holder);
    const pressAuraOnCaster = (c: TeamCast): boolean =>
      pressAuraOn(c, c.caster);
    /** fact7 D4 (96fb4d42 1:25): a press on nobody — its caster's own buff,
     * no dest but its caster — goes where its caster's damage went. Avenging
     * Wrath opened the bracket and was skipped for an Ultimate Penitence 5.6 s
     * later, the first press with a target of its own. A splash of the press
     * on another enemy aims it nowhere: the caster's own damage still decides
     * (90c01e7f 2:28: Ascendance's 344548 hit the healer and two pets, 83 % of
     * the shaman's bracket went into the target; 1ceeafbe 1:28: Malevolence's
     * splash on the other two, the target still the warlock's most-hit enemy).
     * A caster who hit another enemy more stays out of it. */
    /** T104: `pressIsSelfBuffNamingEnemy`, over this round's units */
    const selfBuffNamingEnemy = (c: TeamCast): boolean =>
      pressIsSelfBuffNamingEnemy(
        combat.units as Record<string, ICombatUnit> | undefined,
        c,
      );
    const selfBuffInto = (
      c: TeamCast,
      target: ICombatUnit,
      toMs: number,
      bracketToMs: number,
    ): boolean => {
      // T42 (5d145b70 2:57, 7edc099d-r0 1:40): a press whose cast row names
      // a teammate is a buff too — on that teammate (Power Infusion), and on
      // its caster when the press's own aura lands there as well (PvP
      // Bloodlust names one ally and buffs the shaman). It goes where the
      // damage of the players it buffed went. It opened the bracket and was
      // skipped for a self-buff pressed seconds into it.
      const ally =
        c.destId !== undefined && c.destId !== c.caster.id
          ? friendlies.find((f) => f.id === c.destId)
          : undefined;
      if (
        c.destId !== undefined &&
        c.destId !== "0000000000000000" &&
        c.destId !== c.caster.id &&
        !ally &&
        !selfBuffNamingEnemy(c)
      )
        return false;
      // …and only when the press's own aura went onto that teammate: a
      // press that names an ally and leaves no aura of its own on it buffs
      // nobody's damage (codex 85-tk-H-T42-1 #1: Ultimate Penitence cast at
      // a teammate was credited with that teammate's hits)
      if (ally && !pressAuraOn(c, ally)) return false;
      const fromMs = matchStartMs + c.cast * 1000;
      const buffed = !ally
        ? [c.caster]
        : pressAuraOnCaster(c)
          ? [ally, c.caster]
          : [ally];
      const inIt = buffed
        .flatMap((u) => u.damageOut ?? [])
        .filter(
          (d) => d.logLine.timestamp >= fromMs && d.logLine.timestamp <= toMs,
        );
      if (!inIt.some((d) => d.destUnitId === target.id)) return false;
      if (!inIt.some((d) => isHitOf(c, d))) return true;
      const onEnemy = new Map<string, number>();
      // the bracket the line prints: the slack is past the attempt
      for (const d of inIt)
        if (
          d.logLine.timestamp <= bracketToMs &&
          enemies.some((e) => e.id === d.destUnitId)
        )
          // where the buffed damage was SENT (`damageSentAmount`: a
          // deferral shield's row with its sign — T283 review 1b #6)
          onEnemy.set(
            d.destUnitId,
            (onEnemy.get(d.destUnitId) ?? 0) + damageSentAmount(d),
          );
      const onTarget = onEnemy.get(target.id) ?? 0;
      return [...onEnemy.values()].every((v) => v <= onTarget);
    };
    /** fact2 (2026-10-20, kill-attempt anchor): the press the line names —
     * the first of the cluster that went into the target (its cast row's
     * dest, else a hit of it — or of its effect — on the target inside the
     * bracket and the slack; a self-buff, `selfBuffInto`). 0d08dd90 1:26:
     * `Feral Frenzy burst` on Kalshi for a Feral Frenzy cast into Calculator.
     * With none, the opener, and where it went. */
    // fact6 D14 (2b3fba97-r0 2:27): a press the game refused as IMMUNE on
    // the target (Deathmark into Time Stop) did not go into it — it anchors
    // only by a hit of its own that landed anyway
    const refusedOn = (c: TeamCast, target: ICombatUnit) =>
      pressRefusedImmuneOn(
        c.caster.missesOut,
        c.spellId,
        (c.caster.spellCastEvents ?? [])
          .filter(
            (e) =>
              e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
              e.spellId === c.spellId,
          )
          .map((e) => e.logLine.timestamp),
        c.castMs,
        target.id,
        c.caster.spellCastEvents ?? [],
        [...(c.caster.damageOut ?? []), ...(c.caster.healOut ?? [])],
        // T216: the caster's own aura already up on the target — a later
        // IMMUNE there is not this press refused
        (target.auraEvents ?? []).filter((a) => a.srcUnitId === c.caster.id),
      );
    // …before the caster's next press of it: that press's own hits are its
    // own (GH #167, 1d9b0cbe 2:17: Fury of Elune refused tick by tick on
    // Blessing of Spellwarding, the 2:45 press's tick on the target fell
    // inside this bracket's credit and passed for this press landing)
    const landedAnywayOn = (c: TeamCast, target: ICombatUnit, toMs: number) => {
      const nextMs = nextPressMsOf(c);
      return (c.caster.damageOut ?? []).some(
        (d) =>
          d.destUnitId === target.id &&
          isHitOf(c, d) &&
          d.logLine.timestamp >= matchStartMs + c.cast * 1000 &&
          d.logLine.timestamp <= toMs &&
          d.logLine.timestamp < nextMs,
      );
    };
    const anchorNameOf = (
      cl: (typeof clusters)[number],
      target: ICombatUnit,
      toMs: number,
      bracketToMs: number,
    ): { name: string; pressName: string; cast: number } => {
      const hitTarget = (c: TeamCast) => {
        // a press on nobody is `selfBuffInto`'s, its caster's most-hit enemy
        // (codex 06-1): a splash on the target aims it no more than one
        // elsewhere does
        if (c.destId === undefined || c.destId === "0000000000000000")
          return false;
        if (c.destId !== target.id) return false;
        if (!refusedOn(c, target)) return true;
        return landedAnywayOn(c, target, toMs);
      };
      const into = cl.casts.find(
        (c) => hitTarget(c) || selfBuffInto(c, target, toMs, bracketToMs),
      );
      if (into)
        return {
          name: into.spellName,
          pressName: into.spellName,
          cast: into.cast,
        };
      return openerNameOf(cl);
    };
    /** the cluster named for the press that opened it, wherever that went */
    const openerNameOf = (
      cl: (typeof clusters)[number],
      /** where the bracket opens when a form cut its start (the target left
       * Spirit of Redemption mid-cluster): the first press from there on —
       * a press before the bracket opened does not name it (codex
       * 85-tk-L2-T166-1 #3) */
      fromSeconds = cl.from,
    ): { name: string; pressName: string; cast: number } => {
      const first = cl.casts.find((c) => c.cast >= fromSeconds) ?? cl.casts[0]!;
      // an enemy player or any unit of theirs (a pet: 691a7f31 1:13, a Ray
      // of Frost into the hunter's pet)
      const elsewhere =
        first.destId !== undefined &&
        !friendlies.some((f) => f.id === first.destId) &&
        !selfBuffNamingEnemy(first)
          ? (combat.units as Record<string, ICombatUnit> | undefined)?.[
              first.destId
            ]
          : undefined;
      let name = first.spellName;
      if (elsewhere && elsewhere.reaction !== first.caster.reaction) {
        const label = promptUnitName(
          elsewhere,
          combat.units as Record<string, ICombatUnit>,
          "another enemy unit",
        );
        name += ` (cast into ${label})`;
      }
      return {
        name,
        pressName: first.spellName,
        cast: first.cast,
      };
    };
    /** GH #167: every press of the anchor's spell in the cluster aimed at
     * the target was refused IMMUNE there, none landing anyway — the same
     * two readings the anchor's own choice reads */
    const anchorAllImmuneOf = (
      cl: (typeof clusters)[number],
      target: ICombatUnit,
      toMs: number,
      pressName: string,
    ): boolean => {
      const presses = cl.casts.filter(
        (c) => c.spellName === pressName && c.destId === target.id,
      );
      return (
        presses.length > 0 &&
        presses.every(
          (c) => refusedOn(c, target) && !landedAnywayOn(c, target, toMs),
        )
      );
    };
    const enemyIds = new Set(enemies.map((e) => e.id));
    /** Team damage per enemy inside [fromMs, toMs] (one pass). */
    const damageOver = (fromMs: number, toMs: number): IKillTeamDamageSums =>
      killTeamDamageOver(friendlies, enemyIds, fromMs, toMs);
    for (const cl of clusters) {
      if (cl.from >= roundEndS) continue;
      const clusterTo = Math.min(cl.to, roundEndS);
      const whole = damageOver(
        matchStartMs + cl.from * 1000,
        creditEndMs(clusterTo),
      );
      // fact2 (2026-10-20): the target is who the team hit INSIDE the
      // bracket — the slack after it is for crediting a late kill, not for
      // choosing whom the go was on (6292fa5b 1:15: Frosh took 98 % of a
      // 1 s Ray of Frost cluster, and the line named Wapowsx, who led only
      // over the 5 s after it). A bracket under the floor keeps the reading
      // over bracket + slack, as before.
      const inside = damageOver(
        matchStartMs + cl.from * 1000,
        matchStartMs + clusterTo * 1000,
      );
      // the ranking is of what was sent; the floor is of what the target
      // TOOK (`takenByEnemy`, as the attempt's own floor below reads it —
      // T283 review 1b #2: a pick held up by a deferral shield's rows alone
      // passed here and failed there, and the cluster lost its attempt).
      // The pick is the most-sent enemy whose taken clears the floor inside
      // the bracket; only when none does, over bracket + slack (fact2: the
      // target is who the team hit inside the bracket — B263 foreman ruling
      // 2026-11-27, 1215: 2 clusters whose bracket leader a deferral shield
      // held under the floor named the slack's leader over an enemy that
      // cleared it inside). A leader held up by a deferral shield's rows
      // does not take the cluster's attempt with it (B263 assembly review,
      // codex sol 80-WSL-BW57-1/-2: 40k sent into an enemy that took 20k,
      // the rest held by Time Dilation, and the 35k the other enemy took
      // lost its attempt and the Mass Dispel line on it). With one map for
      // both, as before T283, this is the old pick.
      // The rule itself is `killPickOf` (exported: the gates read it too).
      const unitOf = (id: string) => enemies.filter((e) => e.id === id);
      const pick = killPickOf(inside, whole);
      const primary =
        pick.primaryId !== null ? (unitOf(pick.primaryId)[0] ?? null) : null;
      const fallbackOrder = pick.fallbackIds.flatMap(unitOf);
      /** The attempt's span and sums on `target`, or null where it is no
       * attempt (a Spirit of Redemption form leaves no span, or the floor
       * fails over the span). `fallback`: a target that is not the team's
       * sent leader — its re-cut is compared only with the enemies that
       * clear the floor there (B263 assembly review 85-tk-L1-T283-b263 #1:
       * a leader held up by a deferral shield rejected the re-cut and the
       * attempt opened at a press that went elsewhere). */
      const planOn = (target: ICombatUnit, fallback: boolean) => {
        // F17 (user ruling 2026-10-11): the bracket on a priest ends where its
        // Spirit of Redemption form begins (and starts where a form it opened
        // in ends) — the cluster's own reach is the team's, the stretch its
        // target could be hit in is the target's. The sums, the floor, the
        // kill credit and the attribution all read the cut span, as they read
        // a span cut at the round's end; a cluster left under the floor is no
        // attempt. Untouched when no form meets the span.
        const formSpan = attemptSpanOutsideForm(
          formsOf(target),
          cl.from,
          clusterTo,
        );
        if (!formSpan) return null;
        const intoOf = anchorNameOf(
          cl,
          target,
          creditEndMs(formSpan.toSeconds),
          matchStartMs + formSpan.toSeconds * 1000,
        );
        // T104 (fact13 D12, 54251a4b-r0 1:57): the go on the target opens at
        // the press the line names. A cluster opened by presses that went
        // elsewhere (a Malevolence whose warlock hit another enemy) and named
        // for a later press into the target (Volley, 18 s on) printed
        // `[1:57–2:30] … Volley burst`: a Volley opener at 1:57 the log does
        // not have. The bracket starts at the anchor's press; the sums, floor
        // and kill credit read that span.
        // The re-cut span stands only while it is still a go on this target:
        // the target is the team's most-hit enemy inside it and the burst
        // floor holds there. A target nominated by damage the re-cut drops
        // keeps the cluster's span (codex 85-tk-L-T104-1 #1: 1M on e1 before
        // the Recklessness, then 300k of its go on e2 — the re-cut read 14 %
        // focus on e1, or fell under the floor and dropped the attempt).
        const recut =
          intoOf.cast > formSpan.fromSeconds
            ? attemptSpanOutsideForm(formsOf(target), intoOf.cast, clusterTo)
            : null;
        const recutHolds = (() => {
          if (!recut) return false;
          const fromMs = matchStartMs + recut.fromSeconds * 1000;
          // a target tied for the most stays the most-hit one, whatever the
          // order the team's rows were summed in (codex 85-tk-L-T104-1b)
          const inRecutSums = damageOver(
            fromMs,
            matchStartMs + recut.toSeconds * 1000,
          );
          const inRecut = inRecutSums.byEnemy;
          const credited = damageOver(fromMs, creditEndMs(recut.toSeconds));
          // A fallback pick holds the re-cut by the pick's own rule read on
          // it: the most sent among the enemies that clear the floor on what
          // they took inside the re-cut, and over re-cut + slack only when
          // none does — one interval for the target and its rivals (codex
          // sol 80-WSL-BW57-3: a 10k hit at 44 s on a bracket ending 42 s
          // made a rival of A and pulled the go on B back to a 20 s press on
          // A; codex 85-tk-L1-T283-b263d: B kept a re-cut where only C
          // cleared the floor inside it, B only through the slack)
          if (fallback) {
            const clearing = (sums: ReturnType<typeof damageOver>) =>
              [...sums.byEnemy].filter(
                ([id]) =>
                  (sums.takenByEnemy.get(id) ?? 0) >= KW_BURST_MIN_DAMAGE,
              );
            const inside = clearing(inRecutSums);
            const pool = inside.length ? inside : clearing(credited);
            const onPick = pool.find(([id]) => id === target.id)?.[1];
            // no "sent > 0" here: the pool already cleared the floor on what
            // it took, and a signed deferral correction can net its sent to
            // nothing (codex 85-tk-L1-T283-b263e: a Fel Armor +30k / −30k
            // pair across the re-cut's start)
            return onPick !== undefined && pool.every(([, v]) => v <= onPick);
          }
          const onTarget = inRecut.get(target.id) ?? 0;
          return (
            onTarget > 0 &&
            [...inRecut].every(([, v]) => v <= onTarget) &&
            (credited.takenByEnemy.get(target.id) ?? 0) >= KW_BURST_MIN_DAMAGE
          );
        })();
        // T166 (GH #221 group 1): where the re-cut does not hold the bracket
        // keeps the cluster's span, and a line named for the later press read
        // `[1:12–…] Avatar burst` over an Avatar pressed at 1:25. The bracket
        // that opens with the cluster is named for the press that opened it,
        // in the form a cluster with no press into the target already has
        // (`X burst` / `X (cast into Y) burst`).
        const anchorOf =
          recut && !recutHolds
            ? openerNameOf(cl, formSpan.fromSeconds)
            : intoOf;
        const span = recutHolds ? recut! : formSpan;
        const spanFromMs = matchStartMs + span.fromSeconds * 1000;
        const spanToMs = creditEndMs(span.toSeconds);
        const sums =
          span.fromSeconds === cl.from && span.toSeconds === clusterTo
            ? whole
            : damageOver(spanFromMs, spanToMs);
        const teamDamageToTarget = sums.takenByEnemy.get(target.id) ?? 0;
        if (teamDamageToTarget < KW_BURST_MIN_DAMAGE) return null;
        return {
          target,
          anchorOf,
          span,
          spanFromMs,
          spanToMs,
          sums,
          teamDamageToTarget,
        };
      };
      // A sent leader that clears the floor stands or falls alone, as before
      // T283. Without one, the fallback's candidates are tried in order, and
      // one that fails over its own span (a form cut, the floor) passes the
      // cluster to the next (85-tk-L1-T283-b263 #2: a priest's form cut its
      // hit out of the span, and the enemy that took 31k lost the attempt).
      let plan: ReturnType<typeof planOn> = null;
      if (primary) plan = planOn(primary, false);
      else
        for (const c of fallbackOrder) {
          plan = planOn(c, true);
          if (plan) break;
        }
      if (!plan) continue;
      const { target, anchorOf, span, spanFromMs, spanToMs, sums } = plan;
      const { fromSeconds, toSeconds } = span;
      const { teamDamageToTarget } = plan;
      const teamSentToTarget = sums.byEnemy.get(target.id) ?? 0;
      const teamDamageTotal = sums.total;
      const covered = attempts.some(
        (a) =>
          a.targetUnitId === target!.id &&
          a.fromSeconds <= toSeconds &&
          a.toSeconds >= fromSeconds,
      );
      const deathMs = creditOf(target, spanFromMs, spanToMs);
      // death-kill F-K2 (ruling A13 = R1 option A): "the stun anchor wins"
      // only when that stun attempt got the kill. A covered cluster that
      // alone reaches its target's death is kept (a0a48716 [2:33–3:01]:
      // the stun attempt's credit ended before the Bloodlust go killed).
      if (
        covered &&
        (deathMs === undefined ||
          attempts.some(
            (a) =>
              a.anchor === "stun" &&
              a.killed &&
              a.targetUnitId === target!.id &&
              a.fromSeconds <= toSeconds &&
              a.toSeconds >= fromSeconds,
          ))
      )
        continue;
      const killed = deathMs !== undefined;
      const attempt: IKillAttempt = {
        targetUnitId: target.id,
        targetName: target.name,
        anchor: "burst",
        anchorSpellName: anchorOf.name,
        ...(anchorAllImmuneOf(cl, target, spanToMs, anchorOf.pressName)
          ? {
              anchorAllImmune: true as const,
              anchorPressName: anchorOf.pressName,
            }
          : {}),
        fromSeconds,
        toSeconds,
        stuns: [],
        opportunity: killOpportunityAt(target, fromSeconds, combat),
        ...softerField(
          target,
          enemies,
          fromSeconds,
          combat,
          inOurBreakableCc,
          defensiveState,
        ),
        teamDamageToTarget,
        teamDamageToTargetInBracket: 0, // set below, once `toSeconds` is final
        teamDamageTotal,
        teamOnTargetPct: teamFocusPct(teamSentToTarget, teamDamageTotal),
        killed,
      };
      if (deathMs !== undefined) creditedDeathMs.set(attempt, deathMs);
      if (covered) keptForTheKill.add(attempt);
      toAttribute.push({
        attempt,
        target,
        span: {
          fromMs: spanFromMs,
          toMs: matchStartMs + toSeconds * 1000,
          creditToMs: spanToMs,
        },
        anchor: { kind: "burst" },
      });
      attempts.push(attempt);
    }
  }

  /** The sums an attempt prints, over its bracket + the kill-credit slack:
   * every friendly's non-deferral damage on the enemy players. */
  const teamDamageOverSpan = (a: IKillAttempt) => {
    const fromMs = matchStartMs + a.fromSeconds * 1000;
    const toMs = creditEndMs(a.toSeconds);
    const enemyIds = new Set(enemies.map((e) => e.id));
    // `onTarget` = what the target took (the M figure); the share is of
    // what the team sent (`sentOnTarget` / `total`) — R87
    let onTarget = 0;
    let sentOnTarget = 0;
    let total = 0;
    for (const f of friendlies)
      for (const d of f.damageOut) {
        const ts = d.logLine.timestamp;
        if (ts < fromMs || ts > toMs || !enemyIds.has(d.destUnitId)) continue;
        const sent = damageSentAmount(d);
        total += sent;
        if (d.destUnitId !== a.targetUnitId) continue;
        sentOnTarget += sent;
        if (isDamageTakenRow(d)) onTarget += Math.abs(d.effectiveAmount);
      }
    return { onTarget, sentOnTarget, total };
  };
  const onTargetPct = (s: { sentOnTarget: number; total: number }) =>
    teamFocusPct(s.sentOnTarget, s.total);

  // One death, one KILL (from the T2 session; 605 files: 44 (owner, target)
  // pairs with two or more KILL rows). Attempts credit a death anywhere in
  // [from, to + KILL_CREDIT_SLACK_S], so a burst cluster opened after a stun
  // attempt ended can credit the same death. It goes to the attempt the
  // death fell inside ([from, to]); among several, or none, the one that
  // started last before it. The others are attempts that did not convert.
  const byDeath = new Map<string, IKillAttempt[]>();
  for (const [a, ms] of creditedDeathMs) {
    const key = `${a.targetUnitId}:${ms}`;
    byDeath.set(key, [...(byDeath.get(key) ?? []), a]);
  }
  for (const [key, list] of byDeath) {
    const deathS = (Number(key.split(":").pop()) - matchStartMs) / 1000;
    if (list.length > 1) {
      const inside = list.filter(
        (a) => deathS >= a.fromSeconds && deathS <= a.toSeconds,
      );
      const keep = (inside.length > 0 ? inside : list).reduce((b, a) =>
        a.fromSeconds > b.fromSeconds ? a : b,
      );
      for (const a of list) if (a !== keep) a.killed = false;
    }
    for (const a of list) {
      if (a.killed) a.killedAtSeconds = deathS;
      // T12 ① d: an attempt's bracket does not run past its target's death
      // (100-2-534: `[2:02–2:16] … Zenith burst (no stun) | … | KILL`, the
      // target dead at 2:14 — the cooldown's own reach). A death in the
      // kill-credit slack after the bracket leaves it alone. Cut on the
      // attempt itself: `[FORCED TRINKET]` prints the same object's span,
      // and the summary's "outside every attempt window" tests the brackets
      // as printed.
      //
      // Every attempt on this list, not the KILL alone (post-hoc review
      // 45-FT-98): the row the death was NOT given to is cut here too, so
      // "no bracket holds its target's death and runs on" is this line and
      // not an argument about the builders. For that row the cut changes
      // nothing today — it is on the list because the death fell in the
      // 5 s after its bracket: every attempt whose bracket holds a death is
      // credited with one (`creditOf`), two brackets holding the SAME death
      // overlap, and the only overlapping pair built above is a burst
      // cluster under a stun attempt, built only when that stun attempt has
      // no kill (F-K2). It is a go of its own that ended before the target
      // died, and it prints as one: FAILED.
      const cut = Math.min(a.toSeconds, deathS);
      if (cut === a.toSeconds) continue;
      a.toSeconds = cut;
      // fact7 D67 (6ac699c9 2:05–2:12): the sums were read over the uncut
      // span, so `team focus` held 8 s of damage on other enemies after the
      // target was dead: 50 % printed, 71 % over the bracket + 5 s the legend
      // names. Re-read over the bracket as printed, the builders' span.
      const sums = teamDamageOverSpan(a);
      a.teamDamageToTarget = sums.onTarget;
      a.teamDamageTotal = sums.total;
      a.teamOnTargetPct = onTargetPct(sums);
    }
  }
  // T12 ④ (user ruling 2026-10-10: print both numbers): the line printed
  // `[a–b]` beside a sum taken over [a, b + 5 s], so 144 of 553 calibrated
  // lines on 60 raw rounds had under half of the printed figure inside the
  // bracket they printed (ae9d6fbc `[5:41–5:46] … (0.87M on target) | FAILED:
  // not enough damage`: 0.39M inside the Maim, the rest in the 5 s after it).
  // Same events, same amounts as `teamDamageToTarget` — only the end differs,
  // and it is the end the line prints (a KILL's is its death, set just above).
  for (const a of attempts) {
    if (a.opportunity.tier === "locked") {
      const unit = enemies.find((e) => e.id === a.targetUnitId);
      // One clause prints, and its legend follows the field it reads (codex
      // T368-1c #4): no pressable trinket first; else the lock that holds
      // the trinket longer — a racial's or an unseen press's (codex
      // T368-1c #2: a Will of the Forsaken at 45 s ends at 75 s, the
      // Medallion pressed unseen at 13.745 s holds to 132.645 s).
      if (unit && !hasPressablePvpTrinket(unit, combat))
        a.noPressableTrinket = true;
      else if (unit)
        Object.assign(
          a,
          lockedTierTrinketHold(readingsOf(unit).ccSummary(), a.fromSeconds),
        );
    }
    if (a.opportunity.tier === "prime") {
      const unit = enemies.find((e) => e.id === a.targetUnitId);
      const racial =
        unit &&
        readyTrinketRacialNameAt(
          unit,
          matchStartMs + a.fromSeconds * 1000,
          matchStartMs,
          roundEndMs(combat),
        );
      if (racial) a.readyTrinketRacial = racial;
    }
    const fromMs = matchStartMs + a.fromSeconds * 1000;
    const toMs = matchStartMs + a.toSeconds * 1000;
    let inBracket = 0;
    for (const f of friendlies) {
      for (const d of f.damageOut) {
        const ts = d.logLine.timestamp;
        if (ts < fromMs || ts > toMs) continue;
        // same events as `teamDamageToTarget`: no deferral row (codex
        // 20-F16-08 #1: `0.07M on target inside it, 0.04M incl. the 5 s
        // after`) — and what the target took (`isDamageTakenRow`)
        if (!isDamageTakenRow(d)) continue;
        if (d.destUnitId === a.targetUnitId)
          inBracket += Math.abs(d.effectiveAmount);
      }
    }
    a.teamDamageToTargetInBracket = inBracket;
    // I10: our own Cyclone on the target, against the bracket as printed.
    // The target's CC instances are read only when it ever carried such an
    // aura: the reading is the unit's whole CC analysis, which the other
    // paths of this function also reach only when they need it.
    const target = enemies.find((e) => e.id === a.targetUnitId);
    const controls = target?.auraEvents.some((ev) =>
      isDamageImmuneControl(ev.spellId),
    )
      ? ownImmuneControlsOverBracket(
          readingsOf(target).ccSummary().ccInstances,
          a.fromSeconds,
          a.toSeconds,
        )
      : [];
    if (controls.length > 0) a.ownImmuneControl = controls;
  }
  // …and a covered cluster whose death went to another row did not "alone
  // reach the kill": it stays skipped, as before F-K2
  for (let i = attempts.length - 1; i >= 0; i--) {
    const a = attempts[i]!;
    if (keptForTheKill.has(a) && !a.killed) attempts.splice(i, 1);
  }
  for (const { attempt, target, span, anchor } of toAttribute) {
    if (attempt.killed || keptForTheKill.has(attempt)) continue;
    attempt.attribution = attributeFailure(
      target,
      enemies,
      friendlies,
      combat,
      span,
      anchor,
      readingsOf(target),
      defensiveState,
    );
  }

  attempts.sort((a, b) => a.fromSeconds - b.fromSeconds);
  return attempts;
}

/**
 * Offensive cooldowns that do NOT anchor a kill attempt of the attacking
 * team, by the spec that pressed them — B-tier B15c-U10 (user ruling
 * 2026-10-06): "我方奶骑的复仇之怒不当击杀尝试的锚". A Holy Paladin's wings
 * are a healing cooldown as often as a go (06bb9860: two `Avenging Wrath
 * burst (no stun)` rows opened by the log owner healing through pressure).
 * The cast neither opens a burst cluster nor extends one. Keyed on the
 * canonical cooldown (`offensiveEffectCdId`), so an activation of it is
 * covered too. The ENEMY side — burst windows, crisis `enemyBurst` — does not
 * read this (ruling A27 stands). Registered in curatedIdRegistry.
 */
export const KILL_ATTEMPT_NON_ANCHOR_CDS: ReadonlyMap<
  CombatUnitSpec,
  ReadonlySet<string>
> = new Map([
  [CombatUnitSpec.Paladin_Holy, new Set(["31884"])], // Avenging Wrath
]);

/** May this friendly's offensive cast open or extend a burst-anchored kill
 * attempt (`KILL_ATTEMPT_NON_ANCHOR_CDS`)? */
export function anchorsKillAttempt(
  attacker: Pick<ICombatUnit, "spec">,
  spellId: string,
): boolean {
  const cdId = offensiveEffectCdId(spellId, attacker.spec) ?? spellId;
  return !KILL_ATTEMPT_NON_ANCHOR_CDS.get(attacker.spec)?.has(cdId);
}

/** Something that was already on the target when an attempt began — one
 * `[up since m:ss]` of the line's FAILED clause. */
export interface IKillAttemptAlreadyUp {
  name: string;
  /** round seconds it went up (the second its `[ENEMY DEF]` line sits at) */
  sinceSeconds: number;
}

/** What an immunity that was already up is called in the opportunity clause:
 * the generic name of an immunity already up (the FAILED clause names it
 * since R162, `immunityAuraNames`; the opportunity clause does not). */
/** Rule 2: a save aura already up when the attempt began (applied before
 * `fromMs`, still up at it) that may count as up then
 * (`saveAuraCountsWhenAlreadyUp`). */
export function killAttemptSaveUpAtFrom(
  iv: ISaveAuraInterval,
  matchStartMs: number,
  fromMs: number,
): boolean {
  return (
    matchStartMs + iv.fromS * 1000 < fromMs &&
    matchStartMs + iv.toS * 1000 > fromMs &&
    saveAuraCountsWhenAlreadyUp(iv)
  );
}

/** The immunity window of an attempt: an immunity applied inside its credit
 * window [`fromMs`, `creditToMs`], or one already up when it began whose
 * aura IS the immunity (`immunityCountsWhenAlreadyUp`). Whether it held
 * (GH #195, fact11 D47) and whether it covers (`killAttemptImmunityCovers`)
 * are separate questions. One reading for `attributeFailure` and scan5 t380. */
export function killAttemptImmunityInWindow(
  iv: ISaveAuraInterval,
  matchStartMs: number,
  fromMs: number,
  creditToMs: number,
): boolean {
  const startMs = matchStartMs + iv.fromS * 1000;
  return (
    (startMs >= fromMs && startMs <= creditToMs) ||
    (killAttemptSaveUpAtFrom(iv, matchStartMs, fromMs) &&
      immunityCountsWhenAlreadyUp(iv))
  );
}

/** What an attempt's school gates read (A30 / A7-补): the damage aimed at the
 * target over its credit window by school — `incomingPressureBySchool` over
 * the target's record, landed plus absorbed, every source, with the round's
 * roster sides and `documentRecordsAttackSpell` over the round's units. */
export function killAttemptDamageBySchool(
  target: ICombatUnit,
  fromMs: number,
  creditToMs: number,
  sides: RosterSides,
  recordsAttackSpell: boolean,
  /** an absorbed hit of no known school in the total, under school 0
   * (`incomingPressureBySchool`'s `unknownAbsorbAsNoSchool`) */
  unknownAbsorbAsNoSchool = false,
): Record<string, number> {
  return incomingPressureBySchool(
    target,
    fromMs,
    creditToMs,
    sides,
    recordsAttackSpell,
    false,
    unknownAbsorbAsNoSchool,
  );
}

/** `killAttemptDamageBySchool` with the round's sides and attack-spell
 * reading built from `combat.units` — what `attributeFailure`'s per-match
 * readings hold. */
export function killAttemptDamageBySchoolOf(
  target: ICombatUnit,
  fromMs: number,
  creditToMs: number,
  combat: IArenaMatch | IShuffleRound,
): Record<string, number> {
  const units = Object.values(combat.units ?? {}) as ICombatUnit[];
  return killAttemptDamageBySchool(
    target,
    fromMs,
    creditToMs,
    buildRosterSides(units),
    documentRecordsAttackSpell(units),
  );
}

/** A30 / A7-补: a school-limited save (`mask`) covers an attempt when its
 * schools are at least `SCHOOL_SAVE_MIN_SHARE` of the attempt's damage by
 * school; `whenNoDamage` answers a window with no damage at all. A save with
 * no school limit covers. */
export function killAttemptSchoolSaveCovers(
  mask: number | undefined,
  damageBySchool: () => Record<string, number>,
  whenNoDamage: boolean,
): boolean {
  if (mask === undefined) return true;
  const share = schoolShareCoveredBy({ dmg2sBySchool: damageBySchool() }, mask);
  return share === null ? whenNoDamage : share >= SCHOOL_SAVE_MIN_SHARE;
}

/** A30 (b711d4ac): a school-limited immunity (Blessing of Protection,
 * Spellwarding, Cloak of Shadows — `limitedImmunitySchoolMask`) is "a full
 * immunity" of an attempt only when it covers the attempt's damage; with no
 * damage at all it does (an immune hit is a MISS with no amount). A hit
 * counts as covered only when the immunity stops EVERY school of it
 * (`immunityMaskStopsSchool`, the refusal test's own reading — codex
 * 85-tk-L9-T505-1 #3: a physical+shadow hit lands through Cloak of Shadows,
 * so it is not in Cloak's share). One reading for `attributeFailure` and
 * scan5 t380's `killAttemptImmunityCoverage`. */
export function killAttemptImmunityCovers(
  spellId: string,
  damageBySchool: () => Record<string, number>,
  /** T623 (R175 = c): the estimated amount of the attacks it refused, in
   * its schools (`refusedHitEstimate`) — in the share and in the total */
  refusedInSchool = 0,
): boolean {
  if (limitedImmunitySchoolMask(spellId) === undefined) return true;
  const { covered, total } = killAttemptImmunityShare(
    spellId,
    damageBySchool(),
  );
  return killAttemptImmunityShareCovers(
    covered + refusedInSchool,
    total + refusedInSchool,
  );
}

/** `killAttemptImmunityCovers`' share: the damage of `bySchool` in the
 * immunity's schools (every school of a hit stopped) and the total. */
export function killAttemptImmunityShare(
  spellId: string,
  bySchool: Record<string, number>,
): { covered: number; total: number } {
  const mask = limitedImmunitySchoolMask(spellId) ?? 0;
  let total = 0;
  let covered = 0;
  for (const [school, amount] of Object.entries(bySchool)) {
    total += amount;
    // a hit of no known school (0x0) is in no immunity's share (codex
    // 85-tk-L9-T505-2: the empty mask passes the every-school test)
    const s = Number(school);
    if (s > 0 && immunityMaskStopsSchool(mask, s)) covered += amount;
  }
  return { covered, total };
}

/** The A30 bar on a share: covered at least `SCHOOL_SAVE_MIN_SHARE` of the
 * total (no damage: covers). scan5 t380 re-weighs with it. */
export function killAttemptImmunityShareCovers(
  covered: number,
  total: number,
): boolean {
  return total > 0 ? covered / total >= SCHOOL_SAVE_MIN_SHARE : true;
}

/** R133 (user ruling 2026-12-03, GH #258 D1): the span a school-limited
 * immunity's A30 share is read over — the immunity's own up-time inside the
 * attempt's credit window [`fromMs`, `creditToMs`] (an end its holder's own
 * action cut, `untargetableToS`, where the protection ended); undefined when
 * the two do not meet. */
export function killAttemptImmunityUpSpanMs(
  iv: Pick<ISaveAuraInterval, "fromS" | "toS" | "untargetableToS">,
  matchStartMs: number,
  fromMs: number,
  creditToMs: number,
): { fromMs: number; toMs: number } | undefined {
  const lo = Math.max(fromMs, matchStartMs + iv.fromS * 1000);
  const hi = Math.min(
    creditToMs,
    matchStartMs + (iv.untargetableToS ?? iv.toS) * 1000,
  );
  return hi < lo ? undefined : { fromMs: lo, toMs: hi };
}

/**
 * A30 as R133 reads it (user ruling 2026-12-03, GH #258 D1 "只算免疫开着的
 * 那几秒"): a school-limited immunity is "a full immunity" of an attempt when
 * the go WHILE IT WAS UP (`killAttemptImmunityUpSpanMs`) was in its schools —
 * not the attempt + 5 s, whose share counted magic that landed after the
 * immunity was gone (8c340abf 3:54: Cloak of Shadows up 230.819–235.818 s,
 * only a swing and Mighty Bash landed while it was up, Sunfire and runes
 * from 238 s; ~90 % magic over the old span). It covers when, over that
 * span its schools are at least `SCHOOL_SAVE_MIN_SHARE` of the damage
 * aimed at the target (`killAttemptDamageBySchool`, landed plus absorbed,
 * every source; a hit in its share only when it stops every school of it,
 * `killAttemptImmunityCovers`). Whenever damage landed, that share alone
 * decides: an attack it refused is no cover of its own (user ruling R162,
 * 2026-12-05: "去掉这条规则，照 R133 字面" — 37c9c76d r4 2:06, one refused
 * attack made Blessing of Protection "cover" a Soul Fire burst). With no
 * damage at all over the span, it covers only when it refused an attack of
 * the attackers there (`wallRefusedAttackOf` over its own mask; user ruling
 * R165, 2026-12-05: "没伤害时，挡掉过攻击才算覆盖" — 995a7bff r1 3:22, a
 * Blessing of Protection 22 ms into the attempt with nothing aimed at it;
 * 58778f62 r1 1:18, a Peaceweaver that refused a Flame Shock and let
 * nothing land, still covers).
 * Where the span starts on the immunity's application or ends on its logged
 * close, the rows of that millisecond on the far side of the aura's own row
 * are outside it (`killAttemptImmunityRowBounds`).
 * Cloak of Shadows (user ruling 2026-12-26, FIX-CLOAK-SHARE): from a second
 * after its press, magic of a melee- or ranged-class attack that landed is
 * in the total and out of the covered part (`cloakLandedThroughRows`).
 * An immunity with no school limit covers. One reading for
 * `attributeFailure` and scan5 t380's `killAttemptImmunityCoverage`.
 */
/** What `killAttemptImmunityCoversUpTime` read (R133 / R162 / R165): whether
 * the immunity covers, whether nothing landed over its up-span (the share
 * is empty), and — with an empty share — whether it refused an attack of
 * the attackers there. An immunity with no school limit, or one whose
 * up-time does not meet the attempt, covers with no reading. */
export interface IKillAttemptImmunityUpTimeReading {
  covers: boolean;
  emptyShare: boolean;
  refused?: boolean;
  /** T623 (R175 = c): with damage landed, the attacks it refused over its
   * up-span and the amount each was estimated at */
  refusedEstimates?: IRefusedHitEstimate[];
  /** …and the verdict R133's share alone gave (before the estimates) */
  coversWithoutRefusals?: boolean;
  /** …and R133's share over the up-span before the estimates: the damage
   * in the immunity's schools and the total (scan5 t380 re-weighs it) */
  share?: { covered: number; total: number };
  /** FIX-CLOAK-SHARE: the magic that landed through a Cloak of Shadows
   * after its first second (`cloakLandedThroughRows`) — in `share.total`,
   * already out of `share.covered` */
  landedThrough?: number;
}

/** T623: one refused hit and the amount it is estimated at. `round`: the
 * median whole hit (landed plus absorbed) of the same spell from the same
 * source in this round; `corpus`: the spell's corpus median
 * (`REFUSED_HIT_CORPUS_MEDIAN`); `none`: neither — it adds nothing. */
export interface IRefusedHitEstimate {
  spellId: string;
  srcUnitId: string;
  /** how the refused attack would have hit (`attackKindOf`) */
  kind: RefusedHitKind;
  atMs: number;
  amount: number;
  source: "round" | "corpus" | "none";
}

/** The median of `xs` (non-empty). */
export function wholeHitMedian(xs: readonly number[]): number {
  const v = [...xs].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

/**
 * Pipeline T623 (GH #268 A4, user ruling R175 = (c), 2026-12-09 「给被挡的
 * 攻击估一个伤害再算占比」): a hit an immunity refused carries no amount; it is
 * estimated at the median landed amount of that same attack — the same
 * spell (a swing: the same source's swings) from the same source, over the
 * round's landed hits of it on any unit, each the whole hit (`amount` plus
 * the row's own `absorbed`) — and, when the source landed none, at the
 * spell's corpus median (`corpusMedian`); a swing has no corpus median.
 * The rows are the attackers' (a pet's hits sit in its owner's
 * `damageOut` under the pet's id).
 */
/** How an attack row hit (or would have): the swing, a periodic tick, a
 * damage shield, else a direct hit (SPELL / RANGE) — from the row's event,
 * the miss row and the damage row alike (`SPELL_PERIODIC_MISSED` ↔
 * `SPELL_PERIODIC_DAMAGE`). */
export type RefusedHitKind = "swing" | "periodic" | "shield" | "direct";
export function attackKindOf(event: string): RefusedHitKind {
  if (event.startsWith("SWING")) return "swing";
  if (event.includes("PERIODIC")) return "periodic";
  if (event.startsWith("DAMAGE_SHIELD")) return "shield";
  return "direct";
}

/** The attack a refused (or landed) row is, for `refusedHitEstimate`: its
 * source, its kind and its spell ("" for a swing). One predicate for the
 * estimate, the corpus table (`genSpellHitMedian`) and the gate's
 * other-rounds reading (scan5 t380). */
export function refusedHitKey(row: {
  spellId?: string;
  srcUnitId?: string;
  logLine: { event: string };
}): { srcUnitId: string; kind: RefusedHitKind; spellKey: string } {
  const kind = attackKindOf(row.logLine.event as string);
  const spellKey =
    kind === "swing" || !row.spellId || row.spellId === "0" ? "" : row.spellId;
  return { srcUnitId: row.srcUnitId ?? "", kind, spellKey };
}

/** A landed damage row's whole hit (`amount` plus its own `absorbed`), or
 * undefined for any other row — a `SPELL_ABSORBED` row restates a hit under
 * the shield's id (codex 85-tk-L2-T623-1 #2). A damage shield's hit
 * (`DAMAGE_SHIELD`, the kind `attackKindOf` names `shield`) is a landed row
 * too (codex 85-tk-L2-T623-1b). */
export function landedWholeHit(d: {
  amount?: number;
  absorbed?: number;
  logLine?: { event?: string };
}): number | undefined {
  if (
    !/(_DAMAGE(_LANDED)?|^DAMAGE_SHIELD)$/.test(String(d.logLine?.event ?? ""))
  )
    return;
  const whole = Math.abs(d.amount ?? 0) + (d.absorbed ?? 0);
  return whole > 0 ? whole : undefined;
}

/**
 * Pipeline T623 (GH #268 A4, user ruling R175 = (c), 2026-12-09 「给被挡的
 * 攻击估一个伤害再算占比」): a hit an immunity refused carries no amount; it is
 * estimated at the median landed amount of that same attack — the same
 * spell (a swing: the same source's swings) from the same source, of the
 * same kind (a direct hit is not priced at its ticks: codex 85-tk-L2-T623-1
 * #2, 0284fcd9 r4 Flame Shock 5,953.5 direct vs 3,811.5 pooled), over the
 * round's landed hits of it on any unit, each the whole hit
 * (`landedWholeHit`) — and, when the source landed none, at the spell's
 * corpus median of that kind (`corpusMedian`); a swing has no corpus median.
 * The rows are the attackers' (a pet's hits sit in its owner's
 * `damageOut` under the pet's id).
 */
export function refusedHitEstimate(
  row: {
    spellId?: string;
    srcUnitId?: string;
    logLine: { timestamp: number; event: string };
  },
  attackers: ReadonlyArray<Pick<ICombatUnit, "damageOut">>,
  corpusMedian: (
    spellId: string,
    kind: RefusedHitKind,
  ) => number | undefined = refusedHitCorpusMedian,
): IRefusedHitEstimate {
  const k = refusedHitKey(row);
  const base = {
    spellId: k.spellKey,
    srcUnitId: k.srcUnitId,
    kind: k.kind,
    atMs: row.logLine.timestamp,
  };
  const hits: number[] = [];
  const mappedHits: number[] = [];
  const damageIds = damageSpellIdsForCast(k.spellKey);
  for (const u of attackers)
    for (const d of u.damageOut ?? []) {
      if (d.srcUnitId !== row.srcUnitId) continue;
      const whole = landedWholeHit(d);
      if (whole === undefined) continue;
      const dk = refusedHitKey(d);
      if (dk.kind !== k.kind) continue;
      if (dk.spellKey === k.spellKey) hits.push(whole);
      else if (damageIds.includes(dk.spellKey)) mappedHits.push(whole);
    }
  if (hits.length > 0)
    return { ...base, amount: wholeHitMedian(hits), source: "round" };
  if (mappedHits.length > 0)
    return { ...base, amount: wholeHitMedian(mappedHits), source: "round" };
  for (const id of [k.spellKey, ...damageIds]) {
    if (!id) continue;
    const amount = corpusMedian(id, k.kind);
    if (amount !== undefined && amount > 0)
      return { ...base, amount, source: "corpus" };
  }
  return { ...base, amount: 0, source: "none" };
}

export function killAttemptImmunityUpTimeReading(
  iv: Pick<
    ISaveAuraInterval,
    "spellId" | "fromS" | "toS" | "untargetableToS" | "toRow" | "srcUnitId"
  >,
  target: ICombatUnit,
  /** the attacking side's units and their pets (`killAttemptAttackersOf`) */
  attackers: readonly ICombatUnit[],
  matchStartMs: number,
  fromMs: number,
  creditToMs: number,
  sides: RosterSides,
  recordsAttackSpell: boolean,
): IKillAttemptImmunityUpTimeReading {
  const mask = limitedImmunitySchoolMask(iv.spellId);
  if (mask === undefined) return { covers: true, emptyShare: false };
  const span = killAttemptImmunityUpSpanMs(
    iv,
    matchStartMs,
    fromMs,
    creditToMs,
  );
  if (!span) return { covers: true, emptyShare: false };
  const { openRow, closeRow, up } = killAttemptImmunityRowBounds(
    iv,
    target,
    matchStartMs,
    span,
  );
  const inside = <R extends { logLine: { timestamp: number } }>(
    rows: readonly R[] | undefined,
  ): R[] =>
    (rows ?? []).filter((r) => !isLoggedOutsideAuraRows(r, openRow, closeRow));
  const bounded =
    openRow || closeRow
      ? {
          ...target,
          damageIn: inside(target.damageIn),
          absorbsIn: inside(target.absorbsIn),
        }
      : target;
  // an absorbed hit of no known school is in the total, stopped by no
  // school — the share is not empty with it (codex 85-tk-L9-T505-5)
  const bySchool = killAttemptDamageBySchool(
    bounded,
    up.fromMs,
    up.toMs,
    sides,
    recordsAttackSpell,
    true,
  );
  const total = Object.values(bySchool).reduce((a, b) => a + b, 0);
  if (total > 0) {
    // T623 (R175 = c; R162 / R165 stand): each attack it refused there joins
    // R133's in-school share at its estimated amount — a lone refused jab
    // beside a big out-of-school burst still does not cover (37c9c76d r4
    // 2:06), refusals that would have been most of the go do (eb13e321 r3)
    const refusedEstimates = wallRefusedAttackRows(
      immunityWallOfMask(iv.spellId, mask),
      attackers,
      target.id,
      up.fromMs,
      up.toMs,
      roundDamageEvidenceOf(attackers),
      closeRow,
      openRow,
    ).map((m) => refusedHitEstimate(m, attackers));
    const refusedInSchool = refusedEstimates.reduce((a, e) => a + e.amount, 0);
    // user ruling 2026-12-26 (FIX-CLOAK-SHARE): magic that landed through a
    // Cloak of Shadows was not covered by it
    const through =
      iv.spellId === CLOAK_OF_SHADOWS_ID
        ? cloakLandedThroughRows(
            bounded,
            matchStartMs + iv.fromS * 1000,
            target,
          )
        : undefined;
    const landedThrough = through
      ? killAttemptImmunityShare(
          iv.spellId,
          killAttemptDamageBySchool(
            { ...bounded, ...through },
            up.fromMs,
            up.toMs,
            sides,
            recordsAttackSpell,
            true,
          ),
        ).covered
      : 0;
    const inSchool = killAttemptImmunityShare(iv.spellId, bySchool);
    const share = {
      covered: inSchool.covered - landedThrough,
      total: inSchool.total,
    };
    return {
      covers: killAttemptImmunityShareCovers(
        share.covered + refusedInSchool,
        share.total + refusedInSchool,
      ),
      emptyShare: false,
      refusedEstimates,
      coversWithoutRefusals: killAttemptImmunityShareCovers(
        share.covered,
        share.total,
      ),
      share,
      ...(landedThrough > 0 ? { landedThrough } : {}),
    };
  }
  // R165: nothing landed while it was up — it covers only when it refused
  // an attack there
  const refused = wallRefusedAttackOf(
    immunityWallOfMask(iv.spellId, mask),
    attackers,
    target.id,
    up.fromMs,
    up.toMs,
    roundDamageEvidenceOf(attackers),
    closeRow,
    openRow,
  );
  return { covers: refused, emptyShare: true, refused };
}

/** A30 as R133 / R162 / R165 read it: `killAttemptImmunityUpTimeReading`'s
 * verdict. One reading for `attributeFailure` and scan5 t380's
 * `killAttemptImmunityCoverage`. */
export function killAttemptImmunityCoversUpTime(
  iv: Pick<
    ISaveAuraInterval,
    "spellId" | "fromS" | "toS" | "untargetableToS" | "toRow" | "srcUnitId"
  >,
  target: ICombatUnit,
  attackers: readonly ICombatUnit[],
  matchStartMs: number,
  fromMs: number,
  creditToMs: number,
  sides: RosterSides,
  recordsAttackSpell: boolean,
): boolean {
  return killAttemptImmunityUpTimeReading(
    iv,
    target,
    attackers,
    matchStartMs,
    fromMs,
    creditToMs,
    sides,
    recordsAttackSpell,
  ).covers;
}

/** Codex 85-tk-L9-T505-1 #1: the up-span's ends as log rows. Where the
 * span starts on the immunity's own application, a row of that millisecond
 * logged before its APPLIED / REFRESH row met no immunity (0d211b8b r1
 * 2:27.429: Bursting Growth refused seven rows before Blessing of
 * Protection's APPLIED); where it ends on the immunity's logged close
 * (`toRow`), a row of that millisecond logged after it met none either
 * (de880322 r6 1:50.408: an absorb one row after Cloak of Shadows'
 * REMOVED). The span's ends are then the rows' own milliseconds. */
export function killAttemptImmunityRowBounds(
  iv: Pick<
    ISaveAuraInterval,
    "spellId" | "fromS" | "toS" | "untargetableToS" | "toRow" | "srcUnitId"
  >,
  target: ICombatUnit,
  matchStartMs: number,
  span: { fromMs: number; toMs: number },
): {
  openRow?: IAuraCloseRow;
  closeRow?: IAuraCloseRow;
  up: { fromMs: number; toMs: number };
} {
  const up = { ...span };
  let openRow: IAuraCloseRow | undefined;
  let closeRow: IAuraCloseRow | undefined;
  const startMs = matchStartMs + iv.fromS * 1000;
  if (Math.abs(span.fromMs - startMs) < 1) {
    const opened = (target.auraEvents ?? []).find(
      (a) =>
        a.spellId === iv.spellId &&
        (iv.srcUnitId === undefined || a.srcUnitId === iv.srcUnitId) &&
        Math.abs(a.logLine.timestamp - startMs) < 1 &&
        (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          a.logLine.event === LogEvent.SPELL_AURA_REFRESH),
    );
    const li = opened?.logLine.lineIndex;
    if (opened && li !== undefined) {
      openRow = { ms: opened.logLine.timestamp, lineIndex: li };
      up.fromMs = openRow.ms;
    }
  }
  if (
    iv.untargetableToS === undefined &&
    iv.toRow !== undefined &&
    Math.abs(span.toMs - iv.toRow.ms) < 1
  ) {
    closeRow = iv.toRow;
    up.toMs = closeRow.ms;
  }
  return { openRow, closeRow, up };
}

/** The attempt's attackers as `killAttemptImmunityUpTimeReading` reads them:
 * the attacking side's units and their pets (`petsOf` — a pet's misses are
 * its own rows, not its owner's). */
export function killAttemptAttackersOf(
  friendlies: readonly ICombatUnit[],
  combat: IArenaMatch | IShuffleRound,
): ICombatUnit[] {
  return [...friendlies, ...friendlies.flatMap((f) => petsOf(f, combat))];
}

/** `killAttemptImmunityUpTimeReading` with the round's sides, attack-spell
 * reading and attackers built from `combat` — what the gate reads. */
export function killAttemptImmunityUpTimeReadingOf(
  iv: Pick<
    ISaveAuraInterval,
    "spellId" | "fromS" | "toS" | "untargetableToS" | "toRow" | "srcUnitId"
  >,
  target: ICombatUnit,
  friendlies: readonly ICombatUnit[],
  fromMs: number,
  creditToMs: number,
  combat: IArenaMatch | IShuffleRound,
): IKillAttemptImmunityUpTimeReading {
  const units = Object.values(combat.units ?? {}) as ICombatUnit[];
  return killAttemptImmunityUpTimeReading(
    iv,
    target,
    killAttemptAttackersOf(friendlies, combat),
    combat.startTime,
    fromMs,
    creditToMs,
    buildRosterSides(units),
    documentRecordsAttackSpell(units),
  );
}

export const KILL_ATTEMPT_IMMUNITY_ALREADY_UP_NAME = "a full immunity";

/**
 * R08 (c) (user ruling 2026-10-11): what was already UP on the target when
 * the attempt began is stated beside the tier, as a fact — `opportunity:
 * PRIME (no trinket, no 20-99% wall in hand; Barkskin already up since
 * 0:59)`. The tier is untouched: it counts what the target still HELD
 * (ruling 2026-08-18: a wall already running belongs to the after-the-fact
 * attribution, never to the tier), and before this the line read "no wall in
 * hand" and `popped Barkskin [up since 0:59]` with nothing between them
 * (121c7e15). One fact per `[up since m:ss]` the FAILED clause of the same
 * line prints — the same reading, collected where the mark is written
 * (`stampNames` / `failureText`) — so the two cannot name different things.
 * The gate `checkKillAttemptAlreadyUpStated` re-builds each fact with this
 * function from the FAILED clause it re-parses.
 */
export function killAttemptAlreadyUpFact(name: string, since: string): string {
  return `${name} already up since ${since}`;
}

/** The legend sentence for `killAttemptAlreadyUpFact`, printed only when a
 * line of the block carries one. */
export const KILL_ATTEMPTS_ALREADY_UP_LEGEND =
  '  `X already up since m:ss` inside `opportunity: …` = X was on the target when the attempt began — the `[up since m:ss]` of the same line\'s FAILED clause, said where the tier is. The tier beside it (PRIME / gated / trinket up) is about what the target still HELD: something already running is not "in hand", and it is not what made the target PRIME or not.';

/** The names of a FAILED clause's walls, each marked `[up since m:ss]` when
 * it was already up as the attempt began. */
function stampNames(
  names: string[],
  atS: number[],
  spanFromSeconds: number,
  /** collects every name this call marks `[up since m:ss]` (R08 c) */
  alreadyUp?: IKillAttemptAlreadyUp[],
): string {
  return names
    .map((n, i) => {
      // F-E22 rule 2: a save that was already up when the attempt began is
      // marked with the second it went up — the second its [ENEMY DEF] line
      // sits at, so the gate can find that line outside the span. One that
      // went up inside the span's own first second needs no mark.
      const at = atS[i];
      if (
        at === undefined ||
        toRenderSecond(at) >= toRenderSecond(spanFromSeconds)
      )
        return n;
      alreadyUp?.push({ name: n, sinceSeconds: at });
      return `${n} [up since ${fmtTime(at)}]`;
    })
    .join("/");
}

/**
 * The `saved by external (Y)` clause of a FAILED text: the externals the
 * target received in the attempt, less `exclude` (names another clause of
 * the same text already carries); "" when none is left. GH #146 item 2: the
 * already-up externals named only together with the other already-up
 * reductions close the list, `A + B together`. One wording for every
 * `primary` that names an external (user ruling R115).
 */
function externalClause(
  attr: IKillAttemptAttribution,
  spanFromSeconds: number,
  externalUp: IKillAttemptAlreadyUp[],
  exclude: readonly string[],
  /** beside a trinket or a break (R115: the target's own wall is not
   * added): the externals named only together with the target's other
   * reductions are listed as plain names — `A + own wall together` would
   * name the wall */
  plainNames = false,
): string {
  const extra = attr.externalReceived
    .map((_, i) => i)
    .filter((i) => !exclude.includes(attr.externalReceived[i]!));
  if (extra.length === 0) return "";
  const joint = new Set(plainNames ? [] : (attr.externalTogether?.names ?? []));
  const alone = extra.filter((i) => !joint.has(attr.externalReceived[i]!));
  const together = extra.filter((i) => joint.has(attr.externalReceived[i]!));
  const stampOf = (idx: number[], sep: string) =>
    stampNames(
      idx.map((i) => attr.externalReceived[i]!),
      idx.map((i) => attr.externalReceivedAtS[i]!),
      spanFromSeconds,
      externalUp,
    )
      .split("/")
      .join(sep);
  const externalNames = [
    alone.length ? stampOf(alone, "/") : "",
    together.length
      ? `${[stampOf(together, " + "), ...(attr.externalTogether?.with ?? [])].join(" + ")} together`
      : "",
  ]
    .filter(Boolean)
    .join("/");
  return `saved by external (${externalNames})`;
}

/** A stealth-kind immunity on the kill target that its own action ended
 * (`IKillAttemptAttribution.stealthSelfEnded`): the aura's rendered name,
 * the round second it went up and the round second of that action. */
export interface IStealthSelfEnded {
  name: string;
  fromS: number;
  endS: number;
}

/**
 * Pipeline T325 (user-approved wording 2026-11-28): `<Spell> (m:ss) ended by
 * the target's own action N.N s in` — m:ss the second the aura went up
 * (`fmtTime`, floored like its `[ENEMY DEF]` line), N.N the whole
 * milliseconds from it to the target's first own action, to 0.1 s. One
 * writer for the line and for scan5 fact11's `stealthSelfEndedClause` gate.
 */
export function stealthSelfEndedClause(
  name: string,
  fromS: number,
  endS: number,
): string {
  const ms = Math.round((endS - fromS) * 1000);
  return `${name} (${fmtTime(fromS)}) ended by the target's own action ${(Math.round(ms / 100) / 10).toFixed(1)} s in`;
}

/** The `FAILED:` words of `stealthSelfEndedClause`, as a line carries them. */
export const STEALTH_SELF_ENDED_WORDS = "ended by the target's own action";

/**
 * Pipeline T325: the instant (seconds since the match start) a stealth-kind
 * immunity's holder ended it with its own action (`untargetableEndS`), when
 * the log never showed its end and that action came before the interval's
 * end and before the round's (`roundEndMs`: one after a Solo Shuffle round's
 * ending death ended nothing in it, codex 85-tk-L1-T325-2 #1) — compared in
 * whole milliseconds, so an action at the aura's own expiry is not before it
 * (codex 85-tk-L1-T325-3 #3: 14.502 + 1.5 read 16.002000000000002 s).
 * Otherwise undefined. The one reading of KILL ATTEMPTS' attribution and of
 * scan5's `stealthSelfEndedClause` / `immunityBaitedSelfBroken`.
 */
export function stealthOwnActionEndS(
  target: ICombatUnit,
  iv: ISaveAuraInterval,
  matchStartMs: number,
  roundEndAtMs: number,
  units: readonly ICombatUnit[],
): number | undefined {
  if (
    !iv.inferredEnd ||
    !(
      KW_UNTARGETABLE_AURA_IDS.has(iv.spellId) ||
      ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS.has(iv.spellId)
    )
  )
    return undefined;
  const endS = untargetableEndS(target, iv, matchStartMs, units);
  const actMs = Math.round(matchStartMs + endS * 1000);
  return actMs < Math.round(matchStartMs + iv.toS * 1000) &&
    actMs < roundEndAtMs
    ? endS
    : undefined;
}

/** GH #195 inside the round: a stealth-kind immunity a single-target hit
 * ended past its first second (`endedByHit`, its `toS` the hit) before the
 * round's end — a hit after a Solo Shuffle round's ending death ended
 * nothing in it (codex 85-tk-L1-T325-3 #2). The one reading of KILL
 * ATTEMPTS and of scan5's stealth checks. */
export function stealthEndedByHitInRound(
  iv: ISaveAuraInterval,
  matchStartMs: number,
  roundEndAtMs: number,
): boolean {
  return (
    !!iv.endedByHit && Math.round(matchStartMs + iv.toS * 1000) < roundEndAtMs
  );
}

/** The legend sentence for `stealthSelfEndedClause` (user-approved wording
 * 2026-11-28), in the `FAILED: X` paragraph when a line carries it. */
export const KILL_ATTEMPTS_STEALTH_SELF_ENDED_LEGEND =
  "`S (m:ss) ended by the target's own action N.N s in` = a stealth-kind immunity on the target (Vanish, Mass Invisibility, Burrow) whose end the log never showed and that the target's own press, cast bar or hit ended N.N s after it went up at m:ss, before its official length ran out; it stands where a full immunity would, and is not counted as `forced a full immunity`.";

/** `primary`'s order below the immunity: the first of the target's own
 * defensive, an external, a self-save, healing, else `"pressure"`. One
 * function for `attributeFailure`'s `primary` and for the causes
 * `failureText` lists after a `stealthSelfEndedClause` (T325 option 2). */
function causeAfterImmunity(
  attr: Pick<
    IKillAttemptAttribution,
    "defensivePopped" | "externalReceived" | "selfSaved" | "outhealed"
  >,
): IKillAttemptAttribution["primary"] {
  return attr.defensivePopped.length > 0
    ? "defensive"
    : attr.externalReceived.length > 0
      ? "external"
      : attr.selfSaved.length > 0
        ? "self-saved"
        : attr.outhealed
          ? "outhealed"
          : "pressure";
}

/** Short English cause for prompt/facts rendering. immunity-baited is worded
 * as a win per the user ruling — never a reproach. */
function failureText(
  attr: IKillAttemptAttribution,
  spanFromSeconds: number,
  /** collects every `[up since m:ss]` this text carries, in order (R08 c):
   * what the line's `opportunity:` clause restates */
  alreadyUp?: IKillAttemptAlreadyUp[],
): string {
  // Rule 2, as for a wall (`stampNames`): an immunity that was already up
  // when the attempt began says since when — this attempt did not force it.
  const immunityWasUp =
    attr.immunityUpSinceS !== undefined &&
    toRenderSecond(attr.immunityUpSinceS) < toRenderSecond(spanFromSeconds);
  const upSince = immunityWasUp
    ? ` [up since ${fmtTime(attr.immunityUpSinceS!)}]`
    : "";
  // R162: the immunity is named (`immunityAuraNames`)
  const named = attr.immunityAuraNames?.length
    ? `${attr.immunityAuraNames.join("/")}, `
    : "";
  const immunityText = `forced a full immunity${upSince} (${named}a win — re-open after it drops)`;
  /** the immunity's clause, recorded as already up where it is written */
  const immunity = (): string => {
    if (immunityWasUp)
      alreadyUp?.push({
        name: KILL_ATTEMPT_IMMUNITY_ALREADY_UP_NAME,
        sinceSeconds: attr.immunityUpSinceS!,
      });
    return immunityText;
  };
  /** the immunity's place: the forced one, then each one the target's own
   * action ended (T325) */
  const immunitySlot = (): string =>
    [
      attr.immunityBaited ? immunity() : "",
      ...(attr.stealthSelfEnded ?? []).map((x) =>
        stealthSelfEndedClause(x.name, x.fromS, x.endS),
      ),
    ]
      .filter(Boolean)
      .join("; ");
  // User rulings R98 + R115 (2026-11-24, T235): an external the target
  // received beside its trinket or break is named after it — and after the
  // immunity, when there is one — in the clause every other line uses. The
  // target's own wall is not added (R115). Not named a second time: an
  // ally's break the line already names (`broke out (Blessing of
  // Sanctuary)`), and the cast the immunity clause already stands for (an
  // ally's Blessing of Protection against a physical go is the immunity,
  // codex 85-tk-L2-T235-2).
  const besideBreak = (): string => {
    const up: IKillAttemptAlreadyUp[] = [];
    const clause = externalClause(
      attr,
      spanFromSeconds,
      up,
      [
        ...(attr.primary === "broke-out" ? (attr.brokeOut ?? []) : []),
        ...(attr.immunityBaited ? (attr.immunityNames ?? []) : []),
        ...(attr.stealthSelfEnded ?? []).map((x) => x.name),
      ],
      true,
    );
    alreadyUp?.push(...up);
    return clause;
  };
  switch (attr.primary) {
    case "trinketed":
      // User ruling A29 (2026-09-30, "两个都写"): an attempt that met both a
      // trinket bound to one of its stuns and an immunity names both.
      return ["target trinketed out", immunitySlot(), besideBreak()]
        .filter(Boolean)
        .join("; ");
    case "broke-out":
      // Named like the trinket's cause; an immunity in the same attempt is
      // listed with it, as for the trinket (A29).
      return [
        `broke out (${(attr.brokeOut ?? []).join("/")})`,
        immunitySlot(),
        besideBreak(),
      ]
        .filter(Boolean)
        .join("; ");
    case "immunity-baited": {
      // A forced full immunity stands alone: what came after it did not
      // decide the attempt. A stealth-kind immunity the target's own action
      // ended (T325, user ruling 2026-11-28 option 2) takes the same slot,
      // and the causes below it are listed after it, as beside a trinket —
      // `not enough damage` is not: the clause already says why.
      if (attr.immunityBaited || !attr.stealthSelfEnded?.length)
        return immunitySlot();
      const after = causeAfterImmunity(attr);
      return [
        immunitySlot(),
        after === "pressure"
          ? ""
          : failureText(
              { ...attr, primary: after },
              spanFromSeconds,
              alreadyUp,
            ),
      ]
        .filter(Boolean)
        .join("; ");
    }
    case "defensive":
    case "external":
    case "self-saved": {
      // Each list is stamped into its own collector: which of the three
      // clauses print is decided below, and only a printed clause's
      // `[up since]` is restated in the opportunity clause (R08 c).
      const poppedUp: IKillAttemptAlreadyUp[] = [];
      const externalUp: IKillAttemptAlreadyUp[] = [];
      const ownUp: IKillAttemptAlreadyUp[] = [];
      const popped = attr.defensivePopped.length
        ? `popped ${stampNames(attr.defensivePopped, attr.defensivePoppedAtS, spanFromSeconds, poppedUp)}`
        : "";
      const external = externalClause(
        attr,
        spanFromSeconds,
        externalUp,
        // One spell the target also put on itself (two Barkskins are one
        // name) is not named a second time as the external beside it — nor
        // the stealth-kind immunity a line names before it (T325, as
        // `besideBreak`).
        [
          ...attr.defensivePopped,
          ...(attr.stealthSelfEnded ?? []).map((x) => x.name),
        ],
      );
      // The target's own defensive outside the wall table is worded
      // `popped X`, as a wall is (user ruling 2026-10-11): the log shows the
      // press, not that it was pressed to survive — `self-saved (X)` stated
      // a purpose (Dark Pact, Alter Time, Spirit Walk … are pressed at full
      // health as often as not). A proc (`ENEMY_PROC_SAVE_NAMES`: Nature's
      // Guardian, Cheat Death, Cauterize) keeps `self-saved (X)`: nobody
      // pressed it — and so does a talent's own cast of a save
      // (`selfSavedByProc`: Well-Honed Instincts' Frenzied Regeneration, B192
      // review 3). Which attempts name either, and when they are hidden
      // behind a wall, is `attributeFailure`'s and unchanged — these stay in
      // the self-save's place of the order, after the wall and the external.
      const own = attr.selfSaved.map((_, i) => i);
      const clauseOf = (verb: (names: string) => string, pressed: boolean) => {
        const idx = own.filter(
          (i) =>
            !(
              ENEMY_PROC_SAVE_NAMES.has(attr.selfSaved[i]!) ||
              attr.selfSavedByProc?.includes(attr.selfSaved[i]!)
            ) === pressed,
        );
        return idx.length
          ? verb(
              stampNames(
                idx.map((i) => attr.selfSaved[i]!),
                idx.map((i) => attr.selfSavedAtS[i]!),
                spanFromSeconds,
                ownUp,
              ),
            )
          : "";
      };
      const selfSaved = [
        clauseOf((n) => `popped ${n}`, true),
        clauseOf((n) => `self-saved (${n})`, false),
      ]
        .filter(Boolean)
        .join("; ");
      // B-tier B16b (user ruling 2026-10-06, "照 A29 两个都写"): an attempt
      // that met the target's own save AND an external names both — the wall
      // used to hide the external that did the saving (7f67e778 [5:07–5:22]:
      // Enraged Regeneration at 22 %, Lay on Hands at 12 %, "popped Enraged
      // Regeneration"). Without an external the line is unchanged: the first
      // of wall / self-save, as `primary` orders them.
      // …and when the damage account took an already-up external off the
      // attempt, so that taking it off cannot drop a save of the target's
      // own (user 2026-11-04)
      if ((external || attr.externalAccountDropped) && (popped || selfSaved)) {
        alreadyUp?.push(...poppedUp, ...externalUp, ...ownUp);
        return [popped, external, selfSaved].filter(Boolean).join("; ");
      }
      alreadyUp?.push(...(popped ? poppedUp : external ? externalUp : ownUp));
      return popped || external || selfSaved;
    }
    case "outhealed":
      return "healed through";
    case "pressure":
      // T511 (user ruling R147, 2026-12-04, R18's wording): the reason
      // stays, and the shield the target pressed on itself that ate the
      // team's hits is named with what it absorbed — `not enough damage
      // (Holy Bulwark absorbed 297k)`; two shields, largest first. Not
      // `popped X`: A7-补 and the GH #63 roster keep deciding the cause.
      return attr.ownShieldAbsorbed?.length
        ? `not enough damage (${attr.ownShieldAbsorbed.map(ownShieldAbsorbedText).join("; ")})`
        : "not enough damage";
  }
}

/**
 * The KILL ATTEMPTS legend line for rulings P-FU-b8 / D6
 * (`saveAuraCountsWhenAlreadyUp`): the auras that are never a cause "already
 * up" unless the log shows them end. The names are the predicate's own
 * (`SAVE_AURA_END_UNSEEN_NAMES`), so the legend cannot list another set than
 * the attribution applies. Worded without the `[ENEMY DEF]` line's `end not
 * logged`: this block also renders with that line off.
 */
export const KILL_ATTEMPTS_END_UNSEEN_LEGEND = `  ${[...SAVE_AURA_END_UNSEEN_NAMES].join(" / ")}: an enemy who goes unseen takes the aura's end out of the log, so one of these pressed BEFORE an attempt is its cause (\`[up since m:ss]\`) only when the log shows it end after the attempt began — otherwise how long it lasted is unknown and the attempt reads its next cause. Pressed inside the attempt it counts as any other save.`;

/** The opening of a `popped X` clause / of a `self-saved (X)` clause, as
 * `failureText` writes them. */
const KILL_ATTEMPT_POPPED_WORD = "popped ";
const KILL_ATTEMPT_PROC_WORD = "self-saved (";

/**
 * The KILL ATTEMPTS legend lines for the target's own defensive (user ruling
 * 2026-10-11: the word states the press, never a purpose). `popped X` covers
 * a wall and every other defensive the target pressed on itself; a proc
 * keeps `self-saved (X)`, its names read from the predicate's own set.
 */
export const KILL_ATTEMPTS_POPPED_LEGEND =
  "  `popped X` = X went up on the target from the target itself: a wall (a percentage damage reduction), or another defensive it pressed on itself — a shield, a heal, a dodge, a control immunity … (the timeline line of that press, where there is one, says which; a wall a talent or proc put up with no press of it reads `[no press logged]` on its [ENEMY DEF] line). The word states that it went up — not why, and not that it saved anyone.";
export const KILL_ATTEMPTS_PROC_LEGEND = `  \`self-saved (X)\` = a passive of the target fired (${[...ENEMY_PROC_SAVE_NAMES].join(" / ")}), or a talent cast X for it (Well-Honed Instincts' Frenzied Regeneration; its timeline line reads \`[no press logged]\`) — nobody pressed it.`;

/**
 * Renders the [KILL ATTEMPTS] prompt block. All attempts render (no silent
 * cap — median 5/round, p90 11); times on the fmtTime render grid. The span
 * deliberately carries NO "(Ns)" duration label and the gated note says
 * "in hand", not "available" — both phrasings are claimed by eval gate
 * regexes (checkWindowSpanConsistency / MISSED_OPTION) that re-parse rendered
 * text, and this block must not volunteer strings those gates re-derive.
 */
export function formatKillAttemptsForContext(
  attempts: IKillAttempt[],
  /** Enemy players who died this round — round 2 W2g (138e, 6174): the
   * summary said "0 kills" while the Feral died 10 s after a saved attempt
   * (a kill outside every attempt window). Stated so the block cannot read
   * as "nobody died". Absent ⇒ the old summary. Match-relative seconds of
   * each enemy player's death, so "outside every attempt window" is a time
   * test, not deaths minus kills (codex review of batch 8: an attempt on A at
   * 10–30 s with B dying at 20 s read "1 outside every attempt window"). */
  enemyDeathSeconds?: readonly number[],
): string[] {
  if (attempts.length === 0) return [];
  const lines: string[] = [];
  lines.push(
    "KILL ATTEMPTS — team kill attempts (a stun chain, or an offensive-cooldown burst, with real team damage behind it):",
  );
  // User ruling 2026-09-22: a trinket-up target is the default state
  // (cooldowns reset at the gates) and forcing the trinket with the opener is
  // the play — the block must never read as "should not have opened on a
  // trinket-up target". The tier is only a targeting question relative to the
  // alternatives, so each line names the softer alternative or says none.
  lines.push(
    "  Trinket up is the default state (cooldowns reset at the gates): a stun on a trinket-up target is how the trinket gets forced, not a targeting error. Only a line naming a softer target raises a targeting question.",
  );
  // FT-T02d: what the damage figure is. T12 ④: over which seconds — the
  // bracket as printed, and the bracket plus the kill-credit slack that the
  // outcome is read over (ruling A29 — the window itself is not changed).
  lines.push(
    `  \`(A M on target inside it, B M incl. the ${KILL_CREDIT_SLACK_S} s after)\` = the team's damage on the target — what landed plus what the target's shields absorbed: A inside the printed bracket, B over the bracket and the ${KILL_CREDIT_SLACK_S} s after it (never past the round's end). A death in those ${KILL_CREDIT_SLACK_S} s is still this attempt's KILL, and \`team focus P%\`, \`healed through\` and \`not enough damage\` are read over that longer span (B), not over the bracket alone.`,
  );
  // Each FAILED line's text, read before the legend: a sentence is there
  // when a line carries its words (a KILL line carries none of them).
  const failureOf = new Map<
    IKillAttempt,
    { text: string; alreadyUp: IKillAttemptAlreadyUp[] }
  >();
  for (const a of attempts) {
    if (a.killed) continue;
    const alreadyUp: IKillAttemptAlreadyUp[] = [];
    const text = failureText(a.attribution!, a.fromSeconds, alreadyUp);
    failureOf.set(a, { text, alreadyUp });
  }
  const failed = [...failureOf.values()].map((f) => f.text);
  // F-E22 / F-E22b (rulings A29, A′4): what may be named after FAILED.
  // FT-T15 ⑦ (user ruling 2026-10-10): the text after FAILED is the first
  // match of `attributeFailure`'s fixed `primary` order, not a measured
  // cause — the legend states that order and no longer says "cause" /
  // "reason". The selection itself is untouched (A29 / A′4 / B16b).
  lines.push(
    "  `FAILED: X` names what the attempt ran into — the first that applies, in this fixed order: the target's trinket, a break ability, a full immunity, a wall of its own, an external (an ally's wall on it counts here), another defensive of the target's own, `healed through` (over the attempt and the next 5 s the target received more healing than damage), `not enough damage` (none of the above). " +
      (failed.some((f) => f.includes(STEALTH_SELF_ENDED_WORDS))
        ? KILL_ATTEMPTS_STEALTH_SELF_ENDED_LEGEND + " "
        : "") +
      "It is what was pressed or up, picked in that order — not a measurement of what stopped the kill. A wall / external / own defensive is named when it went up inside the attempt, or was already up when it began (`[up since m:ss]`) — one pressed after the attempt was over is not named; an immunity, the trinket or a break in the next 5 s still is. An external already up when the attempt began is named only when the log's damage shows the target would have died without it (its percentage put back on the hits it reduced, or what its shield absorbed, inside the attempt and the next 5 s); `X [up since m:ss] + Y together` = no one of them would have, all of them together would. An already-up external that is neither a percentage nor a shield (Guardian Spirit, Blessing of Sacrifice, Time Dilation, Rallying Cry …) is named as up. An external under the " +
      MITIGATION_AURA_MIN_PCT +
      "% wall floor (an ally's 15% copy of Obsidian Scales) is not named. An immunity met along with the trinket or a break is named beside it, and so is an external, and so is an external beside the target's own defensive (`popped X; saved by external (Y)`): the attempt met both. A teammate's area save whose aura was on the target (Spirit Link Totem, Anti-Magic Zone, Darkness, Rallying Cry, Power Word: Barrier) is named as an external. `target trinketed out` / `broke out (X)` = the trinket / a racial or class ability removed a control of this attempt — the target's own, or an ally's Blessing of Sanctuary on it (`broke out (Blessing of Sanctuary)`).",
  );
  // User ruling 2026-10-11: the two words for the target's own defensive,
  // each explained only when a line of this block carries it.
  if (failed.some((f) => f.includes(KILL_ATTEMPT_POPPED_WORD)))
    lines.push(KILL_ATTEMPTS_POPPED_LEGEND);
  if (failed.some((f) => f.includes(KILL_ATTEMPT_PROC_WORD)))
    lines.push(KILL_ATTEMPTS_PROC_LEGEND);
  // R08 (c): the already-up fact of an opportunity clause.
  if ([...failureOf.values()].some((f) => f.alreadyUp.length > 0))
    lines.push(KILL_ATTEMPTS_ALREADY_UP_LEGEND);
  // P-FU-b8 / D6: which "already up" is never claimed.
  lines.push(KILL_ATTEMPTS_END_UNSEEN_LEGEND);
  // I10: the trailing clause, explained only when a line carries it.
  if (attempts.some((a) => a.ownImmuneControl?.length))
    lines.push(KILL_ATTEMPTS_OWN_CONTROL_LEGEND);
  if (attempts.some((a) => a.anchor === "burst"))
    lines.push(KILL_ATTEMPTS_BURST_ANCHOR_LEGEND);
  if (attempts.some((a) => a.anchorAllImmune))
    lines.push(KILL_ATTEMPTS_ALL_IMMUNE_LEGEND);
  if (attempts.some((a) => a.noPressableTrinket))
    lines.push(KILL_ATTEMPTS_NO_TRINKET_LEGEND);
  if (attempts.some((a) => a.trinketRacialLockUntilSeconds !== undefined))
    lines.push(KILL_ATTEMPTS_RACIAL_LOCK_LEGEND);
  if (
    attempts.some(
      (a) =>
        a.trinketHiddenPressBackSeconds !== undefined ||
        a.trinketHiddenPressUncertain,
    )
  )
    lines.push(KILL_ATTEMPTS_HIDDEN_PRESS_LEGEND);
  if (attempts.some((a) => a.readyTrinketRacial !== undefined))
    lines.push(KILL_ATTEMPTS_RACIAL_READY_LEGEND);
  let kills = 0;
  let withSofter = 0;
  let onPrime = 0;
  let burstAnchored = 0;
  // a count over the attempts needs every one of them told
  const tiersTold = attempts.every((a) => a.opportunity.tier);
  const softerTold = attempts.every((a) => a.softerUntold !== "whether");
  for (const a of attempts) {
    if (a.killed) kills++;
    if (a.softerTarget || a.softerUntold === "who") withSofter++;
    if (a.opportunity.tier === "prime") onPrime++;
    if (a.anchor === "burst") burstAnchored++;
    const softer = a.softerTarget
      ? `softer target then: ${a.softerTarget.name} — ${
          a.softerTarget.tier === "prime"
            ? "PRIME"
            : `gated, ${a.softerTarget.wallsInHand.join("/")} in hand`
        }`
      : a.softerUntold
        ? undefined
        : "no softer target";
    const failure = failureOf.get(a);
    // R08 (c): what the FAILED clause marks `[up since m:ss]`, restated where
    // the tier is — after the tier's own facts, before the softer target.
    // The tier itself does not read it.
    const up = (failure?.alreadyUp ?? []).map((u) =>
      killAttemptAlreadyUpFact(u.name, fmtTime(u.sinceSeconds)),
    );
    const clause = (...facts: (string | undefined)[]) => {
      const said = facts.filter((f) => f !== undefined);
      return said.length ? ` (${said.join("; ")})` : "";
    };
    const opp = !a.opportunity.tier
      ? up.join("; ")
      : a.opportunity.tier === "prime"
        ? `PRIME (${["no trinket, no 20-99% wall in hand", ...(a.readyTrinketRacial ? [killAttemptRacialReadyFact(a.readyTrinketRacial)] : []), ...up].join("; ")})`
        : a.opportunity.tier === "gated"
          ? `gated${clause(`${a.opportunity.wallsInHand.join("/")} in hand`, ...up, softer)}`
          : a.noPressableTrinket
            ? `${NO_PRESSABLE_TRINKET_WORDS}${clause(...up, softer)}`
            : a.trinketRacialLockUntilSeconds === undefined
              ? a.trinketHiddenPressBackSeconds === undefined
                ? a.trinketHiddenPressUncertain
                  ? `${TRINKET_HIDDEN_PRESS_WORDS}${clause(...up, softer)}`
                  : `trinket up${clause(...up, softer)}`
                : `${TRINKET_HIDDEN_PRESS_WORDS}${clause(`back ${fmtTime(cdWholeSecond(a.trinketHiddenPressBackSeconds))}`, ...up, softer)}`
              : `${TRINKET_RACIAL_LOCK_WORDS}${clause(`back ${fmtTime(cdWholeSecond(a.trinketRacialLockUntilSeconds))}`, ...up, softer)}`;
    const outcome = failure ? `FAILED: ${failure.text}` : "KILL";
    const opener =
      a.anchor === "stun"
        ? `${a.anchorSpellName} opener (${a.openingDrLevel} DR), ${a.stuns.length} stun${a.stuns.length > 1 ? "s" : ""}`
        : `${a.anchorSpellName} ${KILL_ATTEMPT_BURST_ANCHOR_WORDS}${a.anchorAllImmune && a.anchorPressName ? ` | ${killAttemptAllImmuneClause(a.anchorPressName)}` : ""}`;
    // I10: our own Cyclone on the target — after the outcome, never in it
    const ownControl = a.ownImmuneControl?.length
      ? ` | ${killAttemptOwnControlClause(a.ownImmuneControl)}`
      : "";
    lines.push(
      `  [${fmtTime(a.fromSeconds)}–${fmtTime(a.toSeconds)}] on ${a.targetName} — ${opener}${opp && ` | opportunity: ${opp}`} | team focus ${a.teamOnTargetPct}% (${(a.teamDamageToTargetInBracket / 1e6).toFixed(2)}M on target inside it, ${(a.teamDamageToTarget / 1e6).toFixed(2)}M incl. the ${KILL_CREDIT_SLACK_S} s after) | ${outcome}${ownControl}`,
    );
  }
  lines.push(
    `  Summary: ${attempts.length} attempts (${attempts.length - burstAnchored} stun-anchored, ${burstAnchored} burst-anchored${tiersTold ? `; ${onPrime} on PRIME targets` : ""}), ${kills} kill${kills === 1 ? "" : "s"} inside an attempt${softerTold ? `; ${withSofter} opened while a softer target existed` : ""}.` +
      (() => {
        if (!enemyDeathSeconds || enemyDeathSeconds.length <= kills) return "";
        // death-kill F-K1: a death some attempt credits as its kill (in that
        // attempt's kill-credit slack) is not "outside every attempt window"
        const outside = enemyDeathSeconds.filter(
          (d) =>
            !attempts.some(
              (a) =>
                (d >= a.fromSeconds && d <= a.toSeconds) ||
                (a.killed &&
                  a.killedAtSeconds !== undefined &&
                  Math.abs(a.killedAtSeconds - d) < 0.001),
            ),
        ).length;
        return ` Enemy deaths this round: ${enemyDeathSeconds.length}${outside > 0 ? ` (${outside} outside every attempt window)` : ""}.`;
      })(),
  );
  return lines;
}

/** What anchored the attempt, for the bound-trinket test (F-E22 rule 1). */
type AttemptAnchor =
  { kind: "stun"; stuns: readonly StunApp[] } | { kind: "burst" };

/** What `attributeFailure` reads about one target that does not depend on the
 * attempt: its save auras and its CC / break summary. Built once per target per
 * match, on first use — 28k attempts over the 605-file capture each rebuilt
 * the aura intervals (twice) and the CC analysis. */
interface ITargetReadings {
  saveIntervals: () => ISaveAuraInterval[];
  ccSummary: () => IPlayerCCTrinketSummary;
  /** The externals this target received, as the `[ENEMY DEF]` external
   * lines render them (`enemyDefensiveEvents` of its teammates) — a cast on
   * it, or an aura on it whose cast the log missed. */
  externalsReceived: () => IEnemyDefensiveEvent[];
  /** the area saves (Spirit Link Totem, Anti-Magic Zone, Darkness, Rallying
   * Cry, Power Word: Barrier) of the target's side and their spans on this
   * target — the kill windows' reading (`areaSaveSpansOnS`) */
  areaSavesOn: () => Array<{
    d: IEnemyDefensiveEvent;
    spans: Array<{ from: number; to: number }>;
  }>;
  /** the round's units by roster side (`buildRosterSides`) */
  sides: () => RosterSides;
  /** `documentRecordsAttackSpell` over the round's units */
  recordsAttackSpell: () => boolean;
}

function targetReadingsFactory(
  enemies: ICombatUnit[],
  friendlies: readonly ICombatUnit[],
  combat: IArenaMatch | IShuffleRound,
  defensiveState: DefensiveState,
): (target: ICombatUnit) => ITargetReadings {
  const intervals = new Map<string, ISaveAuraInterval[]>();
  const cc = new Map<string, IPlayerCCTrinketSummary>();
  let externals: IEnemyDefensiveEvent[] | undefined;
  let areas: IEnemyDefensiveEvent[] | undefined;
  let rosterSides: RosterSides | undefined;
  let attackSpellRecorded: boolean | undefined;
  const saveIntervals = (target: ICombatUnit) => {
    let v = intervals.get(target.id);
    if (!v) {
      v = readDefensiveAuraIntervals(target, enemies, combat, defensiveState);
      intervals.set(target.id, v);
    }
    return v;
  };
  return (target) => ({
    saveIntervals: () => saveIntervals(target),
    ccSummary: () => {
      let v = cc.get(target.id);
      if (!v) {
        v = targetCcSummary(target, friendlies, combat);
        cc.set(target.id, v);
      }
      return v;
    },
    externalsReceived: () => {
      externals ??= enemies.flatMap((mate) =>
        enemyDefensiveEvents(
          mate,
          enemies,
          combat,
          undefined,
          defensiveState,
        ).filter((d) => d.kind === "external"),
      );
      return externals.filter((d) => d.recipientId === target.id);
    },
    areaSavesOn: () => {
      // …and a wall that empowers an aura its caster's allies carry (fact11
      // D17: Aura Mastery through Devotion Aura — `empoweredAuraSpansOnS`)
      areas ??= enemies.flatMap((mate) =>
        enemyDefensiveEvents(
          mate,
          enemies,
          combat,
          undefined,
          defensiveState,
        ).filter(
          (d) =>
            d.kind === "area" ||
            (d.kind === "self" && AURA_EMPOWERING_WALLS.has(d.spellId)),
        ),
      );
      const units = Object.values(combat.units ?? {}) as ICombatUnit[];
      const ivs = saveIntervals(target);
      return areas
        .map((d) => {
          const caster = enemies.find((e) => e.id === d.casterId);
          const fromCaster = (src: string | undefined) =>
            src === d.casterId ||
            (!!src &&
              units.some((u) => u.id === src && u.ownerId === d.casterId));
          const lifetimeS =
            (caster &&
              buffFullDurationForCaster(d.spellId, caster, combat.startTime)) ??
            SAVE_CAST_AURA_PAIR_S;
          return {
            d,
            spans:
              d.kind === "area"
                ? areaSaveSpansOnS(d, ivs, fromCaster, lifetimeS)
                : empoweredAuraSpansOnS(
                    d,
                    ownWallSpanS(d, false),
                    target.id,
                    ivs,
                  ),
          };
        })
        .filter((x) => x.spans.length > 0);
    },
    sides: () =>
      (rosterSides ??= buildRosterSides(Object.values(combat.units ?? {}))),
    recordsAttackSpell: () =>
      (attackSpellRecorded ??= documentRecordsAttackSpell(
        Object.values(combat.units ?? {}),
      )),
  });
}

/**
 * Why a non-converted attempt failed, from what the log shows around its span.
 * Three windows, each a different question (triage 2026-09-29, enemy-def
 * F-E22 + crisis-external F-E22b; user rulings A29, A30, A′4, A7-补):
 *
 *  - **[from, to]** — the attempt itself (first stun → last stun's expiry, or
 *    the burst cluster). A wall, an external or a self-save is "the save" only
 *    when it was applied / cast INSIDE it, or was already up at `from`
 *    (rule 2: Guardian Spirit pressed 0.14 s before the first stun, 537209d8).
 *    Pressed after the attempt was over — in the kill-credit slack — it is not
 *    why the attempt failed (rule 3′ = A′4: fa5e6c66 named a Divine Protection
 *    popped 2.8 s after the span; 69546267 a Guardian Spirit 3.3 s after).
 *    Since ruling D8 (2026-10-10) the self-saves include Feign Death's shield
 *    and the Nature's Guardian / Cheat Death / Cauterize procs, which read
 *    "forced a full immunity" (with the immunity's window, below) before it.
 *  - **[from, to + KILL_CREDIT_SLACK_S]** — unchanged for the kill itself, for
 *    the healing / damage balance, for a bound trinket, and for an immunity
 *    (an immunity popped in the slack still ends the go; A29 lists it).
 *  - **the trinket's own CC** — a trinket counts only when the break binder
 *    (`bindBreakToWindow` over the target's CC instances, the ones
 *    `[ENEMY TRINKET]` names) ties it to a stun of THIS attempt; for a burst
 *    anchor, to a CC active inside [from, to] (rule 1: 95127ab4's trinket at
 *    18.66 broke a Paralysis, not the Rake chain that ended at 15.30).
 *
 * School gates, both on the share of the damage aimed at the target over
 * [from, to + slack] that falls in the save's schools, floor
 * `SCHOOL_SAVE_MIN_SHARE` (the 50 % cd-hoarded's `coversCrisisSchool` uses):
 *  - a school-limited IMMUNITY (Blessing of Protection, Spellwarding, Cloak —
 *    `limitedImmunitySchoolMask`) is "a full immunity" only above the floor
 *    (A30; b711d4ac: Blessing of Protection against a go that was 24 %
 *    physical). Below it, it is still an external if an ally cast it inside
 *    the span.
 *  - a school-limited ABSORB with no table row (Anti-Magic Shell —
 *    `limitedAbsorbSchoolMask`) is a self-save / external only above the
 *    floor (A7-补); below it the attempt falls through to the next cause.
 * The share is `incomingPressureBySchool` over the TARGET's record — what
 * landed plus what a shield ate, from every source (pets and guardians
 * included). A shield judged on landed damage alone deletes its own evidence:
 * the better Anti-Magic Shell works, the lower the magic share. A window with
 * no damage of any kind reads differently per save: an immunity still counts
 * (an immune hit is a MISS line with no amount, so "nothing landed" is what a
 * working immunity looks like), an absorb does not (a shield nothing hit
 * saved nobody — cd-hoarded's reading of the same null).
 *
 * `readings` are the target's per-match readings every attempt on it shares.
 */
function attributeFailure(
  target: ICombatUnit,
  enemies: ICombatUnit[],
  friendlies: readonly ICombatUnit[],
  combat: IArenaMatch | IShuffleRound,
  span: { fromMs: number; toMs: number; creditToMs: number },
  anchor: AttemptAnchor,
  readings: ITargetReadings,
  defensiveState: DefensiveState,
): IKillAttemptAttribution {
  const matchStartMs = combat.startTime;
  const { fromMs, toMs, creditToMs } = span;
  const inCredit = (ts: number): boolean => ts >= fromMs && ts <= creditToMs;
  // The save window as the attempt renders it, `[m:ss–m:ss]`: a save is
  // inside when its rendered second is (codex review, 2026-10-03: with the
  // span ending at 15.5 s, a Barkskin at 15.6 s also reads 0:15 and the
  // `checkEnemyDefRefConsistency` gate finds it there).
  const renderedS = (ms: number): number =>
    toRenderSecond((ms - matchStartMs) / 1000);
  const fromR = renderedS(fromMs);
  const toR = renderedS(toMs);
  // …and inside the round: a press at or after its end (`roundEndMs`: a
  // Solo Shuffle round's ending death) is in no round and has no [ENEMY
  // DEF] line (605 s2/149-6 3:19: a Dark Pact 0.3 s after the death,
  // rendered in the death's second, read as the attempt's save)
  const roundEndAt = roundEndMs(combat);
  const inSave = (ts: number): boolean => {
    if (ts >= roundEndAt) return false;
    const r = renderedS(ts);
    return r >= fromR && r <= toR;
  };

  // Rule 1: the trinket, bound to the CC it broke. The uses come from the
  // shared predicate (G7-P2: an Adaptation proc is a trinket use too).
  /** Is this CC — the one a break was bound to — a control of THIS attempt:
   * one of its stuns, or any CC active inside [from, to] — a Fear or a trap
   * the team layered inside a stun bracket too (F16 retest idx 37, 3f21c5db
   * 1:00: the Medallion took Fear + Freezing Trap 0.25 s after Intimidation
   * ended, and the attempt read "not enough damage"). */
  const ofThisAttempt = (
    cc: Pick<ICCInstance, "atSeconds" | "durationSeconds" | "spellId">,
  ): boolean =>
    (anchor.kind === "stun" &&
      anchor.stuns.some(
        (st) =>
          st.spellId === cc.spellId &&
          Math.abs(st.atSeconds - cc.atSeconds) < 0.01,
      )) ||
    (matchStartMs + cc.atSeconds * 1000 <= toMs &&
      matchStartMs + (cc.atSeconds + cc.durationSeconds) * 1000 >= fromMs);

  let trinketed = false;
  // fact10 D24 (733ef717 0:09–0:14): what the press removed beside a CC —
  // a disarm, a root, a silence — read as the `[ENEMY TRINKET]` line does
  // (`disarmsRemovedByPress`, `pressEndedSilence` over the
  // attackers' silences): the Medallion took off the Strangulate the DK
  // layered into the Hammer of Justice, and the attempt read "not enough
  // damage"
  const attackerIds = enemySourceIds(
    friendlies,
    Object.values(combat.units ?? {}) as ICombatUnit[],
  );
  const silences = silenceIntervals(target, attackerIds);
  for (const use of pvpTrinketUses(target)) {
    if (!inCredit(use.atMs)) continue;
    const summary = readings.ccSummary();
    // every CC the press removed, not only the one the binder names
    // (F15 R3, `ccsRemovedByPress`)
    const removed: Array<
      Pick<ICCInstance, "atSeconds" | "durationSeconds" | "spellId">
    > = [
      ...ccsRemovedByPress(summary.ccInstances, matchStartMs, use.atMs),
      // every disarm and root it took off, not only the one the binder
      // names (codex 20-F25-05 #2: a Medallion that took off two roots, the
      // binder's pick outside the attempt; 605: 5 presses took off two) —
      // the `[DISARM]` line's reading (`disarmsRemovedByPress`)
      ...disarmsRemovedByPress(
        summary.disarmInstances ?? [],
        matchStartMs,
        use.atMs,
        summary.ccInstances,
      ),
      ...disarmsRemovedByPress(
        summary.rootInstances ?? [],
        matchStartMs,
        use.atMs,
        summary.ccInstances,
      ),
      ...silences
        .filter((x) =>
          pressEndedSilence(
            x.from,
            x.removedMs ?? x.to,
            use.atMs,
            x.spellId,
            target,
          ),
        )
        .map((x) => ({
          spellId: x.spellId,
          atSeconds: (x.from - matchStartMs) / 1000,
          durationSeconds: (x.to - x.from) / 1000,
        })),
    ];
    if (removed.some(ofThisAttempt)) {
      trinketed = true;
      break;
    }
  }

  // F-E21 (ruling A′15): a racial or class ability that removed a control of
  // this attempt — the trinket's rule, the trinket's binder. 9e9f9565 3:11:
  // Will to Survive ended the Leg Sweep and the line read "healed through".
  const brokeOut: string[] = [];
  if (breakAbilityPresses(target).some((p) => inCredit(p.ts))) {
    for (const u of readings.ccSummary().breakAbilityUses ?? []) {
      if (!u.brokenCc || !inCredit(matchStartMs + u.atSeconds * 1000)) continue;
      // a break that is also a wall or a self-save (Icebound Fortitude,
      // Lichborne) is a break all the same: the legend's fixed order puts a
      // break ability before a wall of the target's own (user rulings A17,
      // 2026-11-17, and R85, 2026-11-19; round 14 D17 / D25 — until then it
      // was credited as the wall, `popped Icebound Fortitude`, for a stun it
      // took off)
      if (ofThisAttempt(u.brokenCc) && !brokeOut.includes(u.name))
        brokeOut.push(u.name);
    }
  }

  // fact4 D11 / D41 / D43 / D46 (2026-10-22): an ALLY's Blessing of
  // Sanctuary that removed a control of this attempt — the [CC REMOVED]
  // line's own pairing (`sanctuaryRemovalPairs`). Until then only the
  // target's own presses could break out, and five attempts of 2d25d01a
  // whose Hammer of Justice the ally's Sanctuary took off with ~3 s left read
  // `not enough damage`.
  for (const r of sanctuaryRemovalPairs([target, ...enemies, ...friendlies])) {
    if (r.target.id !== target.id || !inCredit(r.castMs)) continue;
    const id = r.removed.spellId!;
    const removedMs = r.removed.logLine.timestamp;
    let appliedMs: number | undefined;
    for (const a of target.auraEvents ?? [])
      if (
        a.spellId === id &&
        a.srcUnitId === r.removed.srcUnitId &&
        (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
        a.logLine.timestamp <= removedMs
      )
        appliedMs = a.logLine.timestamp;
    if (appliedMs === undefined) continue;
    const cc = {
      spellId: id,
      atSeconds: (appliedMs - matchStartMs) / 1000,
      durationSeconds: (removedMs - appliedMs) / 1000,
    };
    const name = getEnglishSpellName(
      BLESSING_OF_SANCTUARY_ID,
      "Blessing of Sanctuary",
    );
    if (ofThisAttempt(cc) && !brokeOut.includes(name)) brokeOut.push(name);
  }

  // A30 / A7-补: is a school-limited save's school what was aimed at the
  // target? `whenNoDamage` is the answer for a window with no damage at all.
  let damageBySchool: Record<string, number> | undefined;
  const damageBySchoolNow = (): Record<string, number> =>
    (damageBySchool ??= killAttemptDamageBySchool(
      target,
      fromMs,
      creditToMs,
      readings.sides(),
      readings.recordsAttackSpell(),
    ));
  const coversIncomingDamage = (
    mask: number | undefined,
    whenNoDamage: boolean,
  ): boolean =>
    killAttemptSchoolSaveCovers(mask, damageBySchoolNow, whenNoDamage);
  const immunityCovers = (spellId: string): boolean =>
    killAttemptImmunityCovers(spellId, damageBySchoolNow);
  // R133: an immunity whose aura the round shows is read over its own
  // up-time inside the attempt (`killAttemptImmunityCoversUpTime`)
  let attackers: ICombatUnit[] | undefined;
  const immunityCoversIv = (iv: ISaveAuraInterval): boolean =>
    killAttemptImmunityCoversUpTime(
      iv,
      target,
      (attackers ??= killAttemptAttackersOf(friendlies, combat)),
      matchStartMs,
      fromMs,
      creditToMs,
      readings.sides(),
      readings.recordsAttackSpell(),
    );
  const absorbCovers = (spellId: string): boolean =>
    coversIncomingDamage(limitedAbsorbSchoolMask(spellId), false);
  // Rule 2's "already up when the attempt began" — for EVERY cause below
  // (wall, immunity, external, self-save, Feign Death's shield), so none of
  // them can read it another way. An aura whose carrier goes unseen and whose
  // end the log never showed is "up" here only by the interval builder's
  // official-length cap, and does not count (`saveAuraCountsWhenAlreadyUp`:
  // ruling P-FU-b8 for Mass Invisibility / Vanish / Burrow, extended to
  // Greater Invisibility by D6 — `popped Greater Invisibility [up since
  // 5:49]` on an attempt at 6:04, the mage casting again 3 s after the press).
  const upAtFrom = (iv: ISaveAuraInterval): boolean =>
    killAttemptSaveUpAtFrom(iv, matchStartMs, fromMs);
  /** A save pressed BEFORE the attempt counts through its aura: one that went
   * up inside the span, or was up when it began. One rule for the external
   * and the self-save branch (codex review, 2026-10-06: an ally's
   * Anti-Magic Shell cast at 9.9 s, aura 10.1 s, attempt from 10 s). */
  const auraSavesSpan = (iv: ISaveAuraInterval): boolean =>
    inSave(matchStartMs + iv.fromS * 1000) || upAtFrom(iv);

  let immunityBaited = false;
  /** an immunity went up inside the credit window (or a proc heal fired) */
  let immunityInside = false;
  let immunityUpSinceS: number | undefined;
  const immunityNames = new Set<string>();
  const immunityAuraNames = new Set<string>();
  const immunityIvs = new Set<ISaveAuraInterval>();
  const stealthSelfEnded: IStealthSelfEnded[] = [];
  const defensivePopped: string[] = [];
  const defensivePoppedAtS: number[] = [];
  /** a wall aura another unit of the target's side put on it */
  const allyWalls: Array<{
    name: string;
    atS: number;
    /** up when the attempt began: its damage account (GH #146 item 2) */
    account?: IAccountedSave;
    alreadyUp: boolean;
  }> = [];
  /** the target's own accounted reductions up when the attempt began */
  const ownUpAccounts: IAccountedSave[] = [];
  const selfSaved: string[] = [];
  const selfSavedAtS: number[] = [];
  const selfSavedByProc: string[] = [];
  // One name per spell: a shapeshift-type defensive re-applies its aura
  // whenever the form refreshes (Ancient of Lore 473909 in S2 archive match
  // ad329f4a: 3 casts, 23 SPELL_AURA_APPLIED, same-millisecond REMOVED+APPLIED
  // pairs), and a wall whose cooldown exceeds the span cannot be popped twice
  // inside one attempt — without this guard the ledger rendered
  // "popped Ancient of Lore/Ancient of Lore/Ancient of Lore" (GH #44, 2026-09-01).
  const poppedIds = new Set<string>();
  // The target's auras, as the [ENEMY DEF] line sees them (`saveAuraIntervals`:
  // a re-announced aura is one press). An interval whose start was inferred
  // (up before the log saw it) is skipped — only a logged application counts.
  const targetIntervals = readings.saveIntervals();
  const roundUnits = Object.values(combat.units ?? {}) as ICombatUnit[];
  for (const iv of splitSmokeScreenMitigation(
    targetIntervals,
    target,
    matchStartMs,
  )) {
    if (iv.inferredStart) continue;
    const startMs = matchStartMs + iv.fromS * 1000;
    const upAtStart = upAtFrom(iv);
    const bySelf = isIntervalFrom(iv, target);
    // An immunity that went up inside the credit window, or (rule 2) one
    // that was already up when the attempt began — the second only when the
    // aura IS the immunity (`immunityCountsWhenAlreadyUp`; a Mass
    // Invisibility / Vanish / Burrow whose REMOVED the log lost is already
    // not `upAtStart`, ruling P-FU-b8 — a stun landing on the target shows
    // it). Feign Death, Cheat Death, Cauterize and Nature's
    // Guardian are not read here at all (ruling D8): see the self-saves.
    const immunityInSpan = inCredit(startMs);
    // fact11 D47 (user ruling 2026-11-06): an unseen-end invisibility the
    // holder ended with its own action (`untargetableEndS`: its first own
    // press or hit before the official length ran out) forced nothing —
    // fb01eed7 1:28, an ally's Mass Invisibility on a Rogue whose own Cheap
    // Shot came 0.22 s later. No seconds floor: it is the holder's action
    // that ends it, not how soon.
    // GH #195 (user ruling 2026-11-07): one a single-target hit ended past
    // its first second (`endedByHit`) did not hold either — the attackers
    // reached the unit; faede60a 0:35, a Mass Invisibility hit 2.06 s in.
    // User ruling 2026-11-27 (pipeline T325): every stealth-kind immunity
    // (`ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS`), not only the two D47 named — a
    // Vanish its holder broke with its own opener (45e12c2b r1: pressed at
    // 96 % HP after the window, broken 1.3 s later) was not forced
    // The one its own action ended is named as that, in the immunity's
    // place (user-approved wording 2026-11-28); one a hit ended (GH #195)
    // is not. A hit after that action (`overBeforeHit`, pipeline T113: the
    // interval is cut at it, the protection was over at the action) does
    // not change what ended it: its `[ENEMY DEF]` line reads `end not
    // logged`, not the hit, and the clause names the action.
    // …inside the round (`stealthOwnActionEndS`, `stealthEndedByHitInRound`)
    const ownEndS = stealthOwnActionEndS(
      target,
      iv,
      matchStartMs,
      roundEndAt,
      roundUnits,
    );
    const endedByOwnAction = ownEndS !== undefined;
    const endedByHit = stealthEndedByHitInRound(iv, matchStartMs, roundEndAt);
    const brokeItself = endedByHit || endedByOwnAction;
    const immunityWouldCount =
      isImmunitySaveAura(iv.spellId) &&
      killAttemptImmunityInWindow(iv, matchStartMs, fromMs, creditToMs) &&
      immunityCoversIv(iv);
    if (
      immunityWouldCount &&
      (!endedByHit || iv.overBeforeHit) &&
      endedByOwnAction
    )
      stealthSelfEnded.push({
        name: getEnglishSpellName(iv.spellId, iv.spellName),
        fromS: iv.fromS,
        endS: ownEndS,
      });
    if (!brokeItself && immunityWouldCount) {
      immunityBaited = true;
      immunityNames.add(getEnglishSpellName(iv.spellId, iv.spellName));
      immunityAuraNames.add(getEnglishSpellName(iv.spellId, iv.spellName));
      immunityIvs.add(iv);
      if (immunityInSpan) immunityInside = true;
      else immunityUpSinceS = Math.max(immunityUpSinceS ?? 0, iv.fromS);
    }
    if (!inSave(startMs) && !upAtStart) continue;
    // fact3 D19 (2cc2373a 0:49): a school-limited immunity the target put on
    // ITSELF inside the attempt and the school share does not reach the
    // floor is still a defensive it popped — the self-cast mirror of A30's
    // "still an external if an ally cast it inside the span" (Blessing of
    // Spellwarding at 0:49.9 against a go that was 38 % magic read "healed
    // through", its Holy hits coming back IMMUNE)
    if (
      isImmunitySaveAura(iv.spellId) &&
      bySelf &&
      inSave(startMs) &&
      !immunityCoversIv(iv) &&
      !poppedIds.has(iv.spellId)
    ) {
      poppedIds.add(iv.spellId);
      defensivePopped.push(getEnglishSpellName(iv.spellId, iv.spellName));
      defensivePoppedAtS.push(iv.fromS);
      continue;
    }
    // work order 2026-10-15 Part 2 (user 「好」): an aura the ATTACKING side put
    // on the target is not the target's defensive (an attacker's Touch of
    // Karma tether) — the mitigation audit's side rule, by unit
    if (friendlies.some((f) => isIntervalFrom(iv, f))) continue;
    // The wall-in-hand subset is called out by name — those are the cards the
    // gated tier told the coach to bait; seeing one here closes that loop.
    // F-E1a: a wall whose table row is keyed by its cast (Blur, Greater
    // Invisibility) is found here under its logged aura id.
    const wallId = wallTableIdOfAura(iv.spellId);
    if (
      (MITIGATION_AURA_IDS.has(wallId) || WALL_IN_HAND_MIT_IDS.has(wallId)) &&
      !poppedIds.has(iv.spellId) &&
      // A wall applied ON the target by somebody else (Flameshaper Obsidian
      // Scales on an ally, 15 %) is not the target popping a defensive.
      // GH #96 M3a: priced through the component resolver (lower bound).
      (strongestComponentPct(
        resolveMitigation(wallId, {
          carrierIsCaster: bySelf,
          // M3b: talents are attributable only to a self-cast here (no roster)
          caster: bySelf ? target : undefined,
          atMs: startMs,
          application: { sourceId: iv.srcUnitId, targetId: target.id },
        })!,
        { includeImmunity: true },
      )?.pctMin ?? 0) >= MITIGATION_AURA_MIN_PCT
    ) {
      poppedIds.add(iv.spellId);
      // The logged name is client-locale text ("树皮术" on a zh client); the
      // prompt is English everywhere else, so resolve it the way every other
      // renderer does. 2026-09-15 Opus baseline: 230/309 prompts carried a
      // CJK name, 328 of the runs came from this line and 93 from the
      // external one below.
      const wallName = getEnglishSpellName(iv.spellId, iv.spellName);
      // fact8 D2 / D20: the source GUID files it. A wall an ally put on the
      // target is that ally's external (0272f81c 0:26 Ironbark, 3d066aaf 1:05
      // Time Dilation, which is no percentage wall at all): `popped X` would
      // say the target pressed it, and hid the target's own Touch of Karma.
      const account = upAtStart
        ? accountedSave(
            {
              name: wallName,
              spellId: iv.spellId,
              castId: wallId,
              fromS: iv.fromS,
              toS: iv.toS,
              atMs: startMs,
              sourceId: iv.srcUnitId,
            },
            { unit: target, isCaster: bySelf },
          )
        : undefined;
      if (bySelf) {
        defensivePopped.push(wallName);
        defensivePoppedAtS.push(iv.fromS);
        if (account) ownUpAccounts.push(account);
      } else
        allyWalls.push({
          name: wallName,
          atS: iv.fromS,
          account,
          alreadyUp: upAtStart,
        });
    }
  }

  // fact2 (2026-10-20, Darkness): the target's own press of an AREA save
  // that is a wall (`ENEMY_AREA_SAVE_IDS` ∩ the wall rows) inside the span,
  // whose effect the log shows on the target — an aura of it, or a shield
  // row of its DB2 effect (`nominatedEffectAurasOfCast`, class-owned) eating
  // a hit. Darkness never APPLIES an aura (only SPELL_ABSORBED rows of
  // 209426), so the aura loop above never saw it: e49b7c3b 2:40, pressed
  // 41 ms into the attempt, 625k absorbed, `FAILED: healed through`.
  for (const c of target.spellCastEvents ?? []) {
    if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !c.spellId) continue;
    if (!ENEMY_AREA_SAVE_IDS.has(c.spellId)) continue;
    if (
      !MITIGATION_AURA_IDS.has(c.spellId) &&
      !WALL_IN_HAND_MIT_IDS.has(c.spellId)
    )
      continue;
    const castMs = c.logLine.timestamp;
    if (!inSave(castMs) || poppedIds.has(c.spellId)) continue;
    const effects = new Set([
      ...castAndEffectIds(c.spellId),
      ...nominatedEffectAurasOfCast(c.spellId, { classOwned: true }),
    ]);
    const endMs = creditToMs;
    const onTarget =
      targetIntervals.some(
        (iv) =>
          effects.has(iv.spellId) &&
          iv.fromS * 1000 + matchStartMs >= castMs - 500 &&
          iv.fromS * 1000 + matchStartMs <= endMs,
      ) ||
      (target.absorbsIn ?? []).some(
        (a) =>
          !!a.spellId &&
          effects.has(a.spellId) &&
          a.logLine.timestamp >= castMs &&
          a.logLine.timestamp <= endMs,
      );
    if (!onTarget) continue;
    poppedIds.add(c.spellId);
    defensivePopped.push(getEnglishSpellName(c.spellId, c.spellName));
    defensivePoppedAtS.push((castMs - matchStartMs) / 1000);
  }

  // Every external candidate in log-source order; the account of the
  // already-up ones decides which are named (GH #146 item 2), then one name
  // per spell, the first kept — as the three loops below always did.
  const extCands: Array<{
    name: string;
    atS: number;
    alreadyUp: boolean;
    account?: IAccountedSave;
  }> = [];
  // The externals the `[ENEMY DEF]` lines show on this target — one source,
  // so an external seen only as its aura (the cast missing from the log)
  // counts here exactly where it renders (codex review, 2026-10-03).
  for (const d of readings.externalsReceived()) {
    // F15 C1: an ally copy below the wall floor (15 % Obsidian Scales) is no
    // wall here either — as the same aura is not one in the loop above
    if (isBelowWallFloorExternal(d)) continue;
    const castMs = matchStartMs + d.atSeconds * 1000;
    let upAura: ISaveAuraInterval | undefined;
    // T235: the cast whose aura the immunity clause stands for carries
    // its own name here (Guardian of the Forgotten Queen 228049 → aura
    // 228050 "Divine Shield", codex 85-tk-L2-T235-2b #2)
    const paired = externalAuraOfEvent(d, targetIntervals);
    if (paired && immunityIvs.has(paired)) immunityNames.add(d.spellName);
    if (!inSave(castMs)) {
      // Rule 2, as for a wall and a self-save: thrown before the attempt
      // and its aura still on the target when the attempt began (an
      // Anti-Magic Shell put on the ally half a second before the first
      // stun). The aura is the one the `[ENEMY DEF]` external line pairs
      // (`externalAuraOf`); a grip / redirect or an instant heal has none —
      // it is a moment, and a moment before the attempt is not its cause.
      if (castMs >= fromMs) continue; // after the span
      const aura = paired;
      if (!aura || !auraSavesSpan(aura)) continue;
      // already up = its AURA began before the attempt; one thrown just
      // before whose aura went up inside it is an external of the attempt
      // (codex review 2026-11-04: Life Cocoon cast 9.9 s, aura 10.1 s)
      if (matchStartMs + aura.fromS * 1000 < fromMs) upAura = aura;
    }
    // A school-limited immunity thrown BEFORE the attempt began — merely
    // still up, against a go in the other school — did nothing in this
    // attempt (c2058ed4: Blessing of Spellwarding at 117.04 s, span 117.18–
    // 119.87 s, 89 % physical → stays `healed through`). Decided on the raw
    // instant: the two floor to the same rendered second, which must not
    // turn the press into one "inside" the attempt (codex review,
    // 2026-10-04). Thrown INSIDE the span it is still the external the target
    // received (b711d4ac, below).
    if (castMs < fromMs) {
      const aura = paired;
      // R133: over the aura's up-time inside the attempt; with no aura on
      // the target, over the credit window as before
      if (aura ? !immunityCoversIv(aura) : !immunityCovers(d.spellId)) continue;
    }
    // Only a table-less absorb is gated here (Anti-Magic Shell on an ally).
    // A school-limited immunity that failed the test above is still an
    // external the target received when it was thrown inside the span
    // (b711d4ac: Blessing of Protection).
    if (!absorbCovers(d.spellId)) continue;
    // One name per spell, as for walls and self-saves: two Intervenes or
    // two Leaps of Faith in one span read "Leap of Faith/Leap of Faith".
    extCands.push({
      name: d.spellName,
      atS: d.atSeconds,
      alreadyUp: !!upAura,
      account: upAura
        ? accountedSave(
            {
              name: d.spellName,
              spellId: upAura.spellId,
              castId: d.spellId,
              fromS: upAura.fromS,
              toS: upAura.toS,
            },
            { unit: target, isCaster: false },
          )
        : undefined,
    });
  }
  // …and a teammate's area save whose aura was on the target inside the span,
  // or up on it when the span began (user ruling 2026-10-26, fact5 retest r4
  // 4accb068 2:08: a Spirit Link Totem took the druid from 3.9 % to 49 % and
  // the attempt read `popped Frenzied Regeneration` alone)
  // the span on the target that met the attempt — its own start is the save's
  // time here, not the caster's press (codex 20-F18-09 #2: a target entering
  // the totem's link after the attempt opened read "[up since]" the press)
  const areaSpanMeeting = (spans: Array<{ from: number; to: number }>) =>
    spans.find(
      (sp) =>
        inSave(matchStartMs + sp.from * 1000) ||
        (matchStartMs + sp.from * 1000 < fromMs &&
          matchStartMs + sp.to * 1000 > fromMs),
    );
  for (const { d, spans } of readings.areaSavesOn()) {
    if (d.casterId === target.id) continue; // its own, below
    const met = areaSpanMeeting(spans);
    if (!met) continue;
    const alreadyUp = matchStartMs + met.from * 1000 < fromMs;
    extCands.push({
      name: d.spellName,
      atS: met.from,
      alreadyUp,
      account: alreadyUp
        ? accountedSave(
            {
              name: d.spellName,
              spellId: d.spellId,
              fromS: met.from,
              toS: met.to,
            },
            { unit: target, isCaster: false },
          )
        : undefined,
    });
  }
  // …and an ally's wall the `[ENEMY DEF]` readings above did not carry: the
  // aura stands, as it did in the wall loop
  for (const w of allyWalls)
    extCands.push({
      name: w.name,
      atS: w.atS,
      alreadyUp: w.alreadyUp,
      account: w.account,
    });
  // GH #146 item 2 (user rulings 2026-11-03 / 2026-11-04): an external that
  // was already up when the attempt began is its cause only when the damage
  // account says the target would have died without it — alone, or (none
  // deciding it alone) together with the other already-up reductions. One
  // that is no percentage and no shield is named as before.
  // one candidate per spell and standing before the account: the cast
  // reader and the ally-wall fallback both see the same Ironbark, and two
  // copies of it on trial would multiply it twice (codex review 2026-11-04)
  const upCands = extCands.filter(
    (c, i) =>
      c.alreadyUp &&
      extCands.findIndex((o) => o.alreadyUp && o.name === c.name) === i,
  );
  const upVerdicts = upCands.length
    ? judgeAlreadyUpExternals(
        target,
        matchStartMs,
        fromMs,
        creditToMs,
        upCands.map((c) => c.account),
        ownUpAccounts,
        readings.sides(),
      )
    : [];
  const verdictOf = new Map(
    upCands.map((c, i) => [c.name, upVerdicts[i]!] as const),
  );
  const externalReceived: string[] = [];
  const externalReceivedAtS: number[] = [];
  const togetherNames: string[] = [];
  let togetherWith: string[] = [];
  let externalAccountDropped = false;
  for (const c of extCands) {
    const v = c.alreadyUp ? verdictOf.get(c.name) : undefined;
    if (v?.kind === "dropped") {
      externalAccountDropped = true;
      continue;
    }
    if (externalReceived.includes(c.name)) continue;
    externalReceived.push(c.name);
    externalReceivedAtS.push(c.atS);
    if (v?.kind === "together") {
      togetherNames.push(c.name);
      togetherWith = v.with;
    }
  }
  if (externalReceived.length) externalAccountDropped = false;
  const externalTogether = togetherNames.length
    ? {
        names: togetherNames,
        with: togetherWith.filter((n) => !togetherNames.includes(n)),
      }
    : undefined;

  // The target's own no-%-mitigation saves: pressed inside the span, or
  // (rule 2) pressed before it with the save's aura still up when it began.
  // Read from the CASTS, so "on itself" is the cast's own target — Blessing
  // of Sacrifice leaves an aura on the paladin who threw it at an ally, and
  // that is not the paladin saving himself.
  for (const c of selfSaveCasts(
    target,
    matchStartMs,
    Object.values(combat.units ?? {}) as ICombatUnit[],
    roundEndMs(combat),
  )) {
    // T182 (ruling A6): a redirect the target cast on itself that takes no
    // damage off it (Master's Call) is not why an attempt failed; its
    // [ENEMY DEF] line stays (`selfSaveCasts` returns only casts on oneself)
    if (selfCastRedirectIsNoSave(c.spellId, target.id, target.id)) continue;
    const castMs = matchStartMs + c.atSeconds * 1000;
    if (!inSave(castMs)) {
      if (castMs >= fromMs) continue; // after the span: not its cause
      // the save's aura by the one cast→effect resolution (fact2 C10: Alter
      // Time is pressed as 342245 and runs as 342246 — `healed through` on a
      // mage whose rewind landed inside the attempt, 83219f2b)
      const stillUp = targetIntervals.some(
        (iv) =>
          castKeyOfAura(iv.spellId, (id) => id === c.spellId) !== undefined &&
          isIntervalFrom(iv, target) &&
          Math.abs(iv.fromS - c.atSeconds) <= SAVE_CAST_AURA_PAIR_S &&
          // an aura that only starts after the span is no save of it (codex
          // review, 2026-10-06: cast 9.8 s, aura 11.1 s, attempt 10–10.2 s)
          auraSavesSpan(iv),
      );
      if (!stillUp) continue;
    }
    if (selfSaved.includes(c.spellName)) {
      // a press of the save that counts for the span too is stated: a proc's
      // own activation reads `self-saved (X)` only when no press of X counts
      // (B192 review 4 — 36-3 0:30 / 130-1 0:52: Well-Honed Instincts'
      // Frenzied Regeneration, the druid's own press of it 1–2 s on) — at
      // the press's own second (review 4, d59fd620 r1: the proc 1:03 ended
      // before the 1:05 attempt, the press 1:04 covered it: `[up since 1:04]`)
      const k = c.procOwned ? -1 : selfSavedByProc.indexOf(c.spellName);
      if (k >= 0) {
        selfSavedByProc.splice(k, 1);
        selfSavedAtS[selfSaved.indexOf(c.spellName)] = c.atSeconds;
      }
      continue;
    }
    if (!absorbCovers(c.spellId)) continue;
    selfSaved.push(c.spellName);
    selfSavedAtS.push(c.atSeconds);
    if (c.procOwned) selfSavedByProc.push(c.spellName);
  }

  // User ruling D8 (2026-10-10, re-opening A25): "KILL ATTEMPTS 不再对这四个
  // 写 forced a full immunity". Feign Death's shield and a Nature's Guardian /
  // Cheat Death / Cauterize proc are the target's own saves without damage
  // reduction — `effectSaves`, the reader of their `[ENEMY DEF]` lines — so
  // they take the self-save's place in the order and the self-save's window:
  // inside the span, not the 5 s after it an immunity is given. Rule 2
  // ("already up when the attempt began") holds for the shield alone, whose
  // aura IS the save; a proc is a moment — one that fired before the attempt
  // is not why it failed, however long the aura it leaves lingers (Cauterize
  // 6 s, Cheating Death 3 s). An aura whose start the log did not see is
  // skipped, as for every other cause.
  let effectSaved = false;
  for (const s of effectSaves(target, targetIntervals, matchStartMs)) {
    if (s.interval?.inferredStart) continue;
    const atMs = matchStartMs + s.atSeconds * 1000;
    // a Chi Cocoon the target pressed itself (Invoke Chi-Ji, an Enveloping
    // Mist on itself: `isOwnPressedShieldRun`, the own-shield reader's
    // press) is its own pressed shield, which ruling R147 words `not enough
    // damage (Chi Cocoon absorbed N)`; the self-save reading (T622, R174) is
    // for a copy no press of its own put up (B291c: the R147 test read
    // `popped Chi Cocoon`)
    if (
      isFoldedRiderShieldId(s.spellId) &&
      isOwnPressedShieldRun(target, s.spellId, atMs)
    )
      continue;
    if (!inSave(atMs)) {
      if (atMs >= fromMs) continue; // after the span: not its cause
      // …or a cheat-death proc whose aura keeps its holder alive (user
      // ruling 2026-11-28, pipeline T328: Kill or Be Killed, Purgatory)
      if (
        (s.effect !== "absorb" && !procSaveLastsItsAura(s.spellId)) ||
        !s.interval ||
        !upAtFrom(s.interval)
      )
        continue;
    }
    if (selfSaved.includes(s.spellName)) continue;
    if (!absorbCovers(s.spellId)) continue;
    selfSaved.push(s.spellName);
    selfSavedAtS.push(s.atSeconds);
    effectSaved = true;
  }
  // fact7 D10 (07367f6e 1:13, 96fb4d42 2:27): the target's own area save, its
  // aura on it. `selfSaveCasts` leaves the area family out (the `(area)`
  // [ENEMY DEF] line is that family's) and a teammate's went through the loop
  // above alone, so a warrior's Rallying Cry inside the attempt read `not
  // enough damage`. An own area save that is a wall is already `popped`.
  for (const { d, spans } of readings.areaSavesOn()) {
    if (d.casterId !== target.id) continue;
    const met = areaSpanMeeting(spans);
    if (!met || poppedIds.has(d.spellId)) continue;
    if (
      defensivePopped.includes(d.spellName) ||
      selfSaved.includes(d.spellName) ||
      !absorbCovers(d.spellId)
    )
      continue;
    selfSaved.push(d.spellName);
    selfSavedAtS.push(met.from);
    effectSaved = true;
  }
  // one list in log order (the casts above already are)
  if (effectSaved) {
    const order = selfSaved
      .map((_, i) => i)
      .sort((a, b) => selfSavedAtS[a]! - selfSavedAtS[b]!);
    const names = order.map((i) => selfSaved[i]!);
    const ats = order.map((i) => selfSavedAtS[i]!);
    selfSaved.splice(0, selfSaved.length, ...names);
    selfSavedAtS.splice(0, selfSavedAtS.length, ...ats);
  }

  let healedIn = 0;
  for (const h of target.healIn) {
    if (inCredit(h.logLine.timestamp)) healedIn += Math.abs(h.effectiveAmount);
  }
  let damageIn = 0;
  for (const d of target.damageIn) {
    if (inCredit(d.logLine.timestamp)) damageIn += Math.abs(d.effectiveAmount);
  }
  const outhealed = healedIn > damageIn;
  // T511 (ruling R147): the target's own pressed shields that ate the
  // team's hits inside the bracket as it renders — from the attempt's own
  // ms to the end of its last rendered second, the gate's reading
  const ownShieldAbsorbed = ownShieldAbsorbedIn(
    target,
    enemies,
    combat,
    friendlies,
    fromMs,
    matchStartMs + (toR + 1) * 1000,
    defensiveState,
  );

  const primary: IKillAttemptAttribution["primary"] = trinketed
    ? "trinketed"
    : brokeOut.length > 0
      ? "broke-out"
      : immunityBaited || stealthSelfEnded.length > 0
        ? "immunity-baited"
        : causeAfterImmunity({
            defensivePopped,
            externalReceived,
            selfSaved,
            outhealed,
          });

  return {
    trinketed,
    brokeOut,
    immunityBaited,
    ...(immunityNames.size ? { immunityNames: [...immunityNames] } : {}),
    ...(immunityAuraNames.size
      ? { immunityAuraNames: [...immunityAuraNames] }
      : {}),
    ...(stealthSelfEnded.length ? { stealthSelfEnded } : {}),
    ...(immunityBaited && !immunityInside && immunityUpSinceS !== undefined
      ? { immunityUpSinceS }
      : {}),
    defensivePopped,
    defensivePoppedAtS,
    externalReceived,
    externalReceivedAtS,
    ...(externalTogether ? { externalTogether } : {}),
    ...(externalAccountDropped
      ? { externalAccountDropped: true as const }
      : {}),
    selfSaved,
    selfSavedAtS,
    ...(selfSavedByProc.length ? { selfSavedByProc } : {}),
    ...(ownShieldAbsorbed.length ? { ownShieldAbsorbed } : {}),
    outhealed,
    primary,
  };
}

/** The target's CC / break summary — the one `analyzePlayerCCAndTrinket`
 * builds for `[ENEMY TRINKET]` / `[CC ON ENEMY]`, with the attackers' pets as
 * sources — so a trinket or break is bound here to the same CC the timeline
 * names. */
function targetCcSummary(
  target: ICombatUnit,
  friendlies: readonly ICombatUnit[],
  combat: IArenaMatch | IShuffleRound,
): IPlayerCCTrinketSummary {
  const friendlyPets = Object.values(combat.units ?? {}).filter(
    (u) => u.ownerId && friendlies.some((f) => f.id === u.ownerId),
  );
  return analyzePlayerCCAndTrinket(
    target,
    friendlies as ICombatUnit[],
    combat,
    friendlyPets,
  );
}
