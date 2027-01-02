/**
 * Sort and format — the time-stable sort of every entry, the MATCH TIMELINE
 * legends (each conditional on what actually
 * rendered), the per-second lines, and the [RES] zero-loss pruning shared with
 * the eval gate. The last step of buildMatchTimeline; its return value is the
 * timeline text.
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`. Output is pinned by the 605-file
 * acceptanceCapture context hash.
 */
import { backlashCcTag } from "../../data/backlashCc";
import { DEATH_WINDOW_S } from "../../data/timelineLineFlags";
import { arenaLeaveOfRound, cutOfRound } from "../../utils/arenaLeave";
import {
  auraEndCooldownLegend,
  auraEndCooldownNames,
  auraEndCooldownNamesIn,
} from "../../utils/auraEndCooldown";
import {
  cloakOfShadowsLegends,
  cloakRecapLabelOf,
  schoolImmunityLegend,
} from "../../utils/cloakOfShadows";
import {
  DEFERRAL_ROLE_TAG,
  HP_SAMPLE_RADIUS_MS,
  HP_TROUGH_MIN_DROP_PTS,
} from "../../utils/cooldowns";
import { PURGE_PRESS_REMOVALS_TEXT } from "../../utils/dispelAnalysis";
import {
  CHEAT_DEATH_PROC_NAMES,
  ENEMY_DEF_DEFLECTS_WORDS,
  ENEMY_DEF_END_NOT_LOGGED,
  ENEMY_DEF_ENDED_BY_HIT,
  ENEMY_DEF_NO_AURA_LOGGED,
  ENEMY_DEF_NO_PRESS_TAG,
  ENEMY_DEF_UNSEEN_PRESS_TAG,
  FEIGN_NO_TACTICS_NOTE,
  isShieldOnEnemyCdLine,
  selfSaveReductionNames,
} from "../../utils/enemyDefensives";
import {
  RANGED_INTO_EVASION_LEGEND,
  RANGED_INTO_EVASION_WORDS,
} from "../../utils/evasionRangedShots";
import {
  HEALER_EXPOSURE_DANGER_LEGEND,
  HEALER_EXPOSURE_SIGHT_LEGEND,
} from "../../utils/healerExposureAnalysis";
import { deferralShieldNames } from "../../utils/incomingPressure";
import {
  JUKED_BY_FAKE_HEAD,
  jukedByFakeLegend,
  KICK_HIT_NOTHING,
  KICK_HIT_NOTHING_LEGEND,
} from "../../utils/kickAudit";
import { ROOT_SAMPLED_SECONDS_LEGEND } from "../../utils/rootReachability";
import {
  ROUND_ENDED_WORDS,
  roundEndLegend,
  SOLO_SHUFFLE_BRACKET,
  statesRoundEnd,
} from "../../utils/roundEnd";
import { selfDefensiveLabelLegends } from "../../utils/selfDefensiveMechanism";
import {
  BURST_ANSWERED_CONTROL_LEGEND,
  BURST_ANSWERED_LEGEND,
  BURST_ANSWERED_READ_TO_LEGEND,
} from "../burstAnswered";
import { CD_PRIOR_LEGEND } from "../cdPrior";
import { PRESSED_DURING_NOTE_HEAD } from "../controlRejectedPresses";
import {
  dmgSpikeListLegend,
  ENEMY_CC_IN_WINDOW_LEGEND,
  ENEMY_CC_IN_WINDOW_WORDS,
  formatDmgSpikesNotListed,
  ROT_PRESSURE_LEGEND,
} from "../matchTimelineSections";
import { NO_CREDITED_SPIKE_CLAUSE } from "../peakSpikePlacement";
import {
  isResRow,
  pruneZeroLossResRows,
  RES_CC_ROUND_END_TEXT,
} from "../resLedgerPrune";
import {
  RES_FORBEARANCE_RE_SRC,
  RES_HYPOTHERMIA_RE_SRC,
  RES_MAYBE_LOCKED_RE_SRC,
} from "../resourceSnapshot";
import { STACKED_DEFENSIVES_LEGEND } from "../stackedDefensives";
import {
  buildKillSequenceBlock,
  buildMatchEndBlock,
  HEALING_BLOCK_LEGEND,
  HEALING_ROUND_OVER_LEGEND,
  HEALING_ROUND_OVER_MARK,
  OWN_AURA_CLAUSE_LEGEND,
  OWN_AURA_CLAUSE_PREFIX,
  TOP_SOURCE_MIXED_SCHOOL_LEGEND,
  TOP_SOURCE_MIXED_SCHOOL_RE,
} from "../timelineHelpers";
import { CAST_STOPPED_LEGEND, CAST_STOPPED_TAG } from "./castStopped";
import { CC_BROKEN_WASTED_LEGEND, CC_WASTED_WORDS } from "./ccBroken";
import { DR_CLASH_LEGEND } from "./contextFacts";
import type { TimelineCtx } from "./ctx";
import { demonFormNoteLegend } from "./demonFormStartNote";
import { PROC_TRIGGER_LEAD_MS } from "./enemyCd";
import { HEAL_PROC_LABEL, HEAL_PROC_LEGEND } from "./friendlyCheatDeath";
import {
  OFF_LIST_PRESS_LEGEND,
  OFF_LIST_PRESS_TAG,
  OFF_LIST_PRESS_UNSEEN_LEGEND,
} from "./offListPress";
import {
  CC_AVOIDED_DR_LEGEND,
  CC_AVOIDED_DR_LINE_RE,
  CC_AVOIDED_SEVERAL_LEGEND,
  CC_NOT_LANDED_LEGEND,
  CC_NOT_LANDED_TAG,
  ccAvoidedListedLegend,
  NO_CC_AURA_LOGGED_LEGEND,
  NO_CC_AURA_LOGGED_TAG,
  POSSIBLE_EXPLANATIONS_LEAD,
} from "./setup";
import { SHIELD_ON_ENEMY_LEGEND } from "./shieldOnEnemy";

/** A [STATE] tick carrying a `unit:ghost` token (`state.ts`). */
const STATE_GHOST_TOKEN_RE = /\[STATE\].*:ghost\b/;
/** A [STATE] tick line as `state.ts` emits it: `0:21  [STATE]   friends …`. */
const STATE_TICK_LINE_RE = /^\d+:\d{2}\s+\[STATE\]\s/;

/**
 * The `[STATE]` legend (FT-T03, user ruling 2026-10-10, decision D7 — the
 * "say it plainly" half). No line of the prompt defined `[STATE]` before:
 * other legends only pointed at it. Three things the tick does not say by
 * itself, each measured on the 605-file capture (T03-notes):
 *  - WHEN the number was read: it is the sample nearest `m:ss.000`
 *    (`gridHpPct`), while every event line under the same `m:ss` is floored
 *    there from somewhere in `[m:ss.000, +1 s)` — so the events of a second
 *    come AFTER its tick. 7.9 % of printed readings sat 10+ points above the
 *    lowest reading inside their own second, mostly this one-second offset;
 *  - that a missing unit is not a statement of full health: a unit at 100 %
 *    and a unit with no sample within `HP_SAMPLE_RADIUS_MS` are both left
 *    out (27 % of the left-out living units were the second kind);
 *  - that the `enemies` half is printed only inside a pressure window.
 * The readings themselves do not move — this is wording only. The notes'
 * optional `unit:?` token is deliberately NOT implemented.
 */
/** What an ability on neither list of a `[RES]` row is — with none left off
 * for its state (`untold`), and with one. */
export const RES_ABSENT_LEGEND = {
  told: "    is one this ledger does not track, NOT one that was unavailable. Other sections may still cite it.",
  untold:
    "    is one this ledger does not track, or one whose state at that moment is not known — NOT one that was unavailable. Other sections may still cite it.",
} as const;

/**
 * What `rdy:` does not say (advice repair 02, C9). The ledger answers one
 * question — is the cooldown back — and the legend called that "READY", so a
 * spender listed at 23 of its 25 rage, a button whose holder sat in a
 * Polymorph and a finisher with no combo points left were each read as
 * pressable. The only cost the row knows is the owner's mana (`(no mana a/b)`,
 * res R2 = A); controls and school lockouts are the row's `cc:` field; casts
 * and the global cooldown are not on the row at all. Which abilities are
 * listed is unchanged.
 */
export const RES_READY_SCOPE_LEGEND =
  "    READY is a cooldown reading, not a check that the button could be pressed: the ledger does not look at what an ability costs (energy, rage, combo points — only your own mana, on the rows that carry its no-mana tag), nor at whether its holder could act at that second. A control or a school lockout on them is the row's `cc:`; a cast or a global cooldown in progress is not on the row.";

/**
 * What a death line's `(Unused: X)` says (advice repair 02, C9). It had no
 * legend and read like the kit's `[UNUSED]` — 925a6afd r4 printed
 * `(Unused: Alter Time)` for a button pressed twice in the round and back
 * 1.1 s before the death. Legended only when a death line carries the list
 * (the F-C16 convention); the list itself is unchanged. The legend makes no
 * claim about presses: a button with charges is listed while a charge is
 * left, pressed just before the death or not (codex review 11 of 16d603258,
 * #2: Obsidian Scales pressed 0.2 s before the death, the second charge
 * listed).
 */
export const DEATH_UNUSED_LEGEND =
  "  `(Unused: X)` on a [DEATH] line = X read available on the ledger at that death: off cooldown, or with a charge left. It is not the kit's `[UNUSED]` tag and says nothing about earlier presses: X may have been pressed earlier in the round and come back, or pressed shortly before the death with another charge left — its presses are on the timeline.";

/** `[DMG SPIKE]`'s `X M in Ns (k DPS)`: `N` is the printed span
 * (`renderedWindowSeconds`), and the rate divides by it — by 1 where the
 * span prints as 0 (`emitDmgSpikeEntries`' `Math.max(1, windowSec)`; a lone
 * killing blow: `0:39–0:39 … in 0s`). */
export const DMG_SPIKE_RATE_LEGEND =
  "    `in Ns` = END minus START as printed, and `k DPS` = the total over that N (over 1 s when N is 0) — not over the unrounded window, which can be up to a second shorter or longer.";

export const STATE_LEGEND = [
  `  [STATE] \`m:ss … unit:N\` = that unit's HP % at the START of second m:ss (the last log reading at or before m:ss.0; with none in the ${HP_SAMPLE_RADIUS_MS / 1000} s before it, the first one after). The other lines`,
  "    printed under the same `m:ss` happen during that second, AFTER the tick: a hit or a heal inside it is not in the tick's",
  "    number. A later tick shows where the unit ended up; a `low N%` on a window line is the lowest point in between.",
  `    A unit missing from a printed half is at full health or has no HP reading within ${HP_SAMPLE_RADIUS_MS / 1000} s of that second — not necessarily at`,
  "    100%. `unit:dead` = the unit died during second m:ss or before it: the second a unit dies in reads dead from its start, so",
  "    a line under that same second from before the death (a press, a hit) can still show the unit alive with HP left.",
  "    A tick with no `enemies` half says nothing about the enemies.",
];

/**
 * The perspective note under the timeline's legend (advice repair 03, C16).
 * It said "Your actions and effects on you are marked with [YOU]", and only
 * the owner's own cast / press / proc lines carry the tag: a control,
 * silence or kick on the owner or by them, and damage on them, name the
 * owner by the numbered label or say "you" / "your" (ae6e14d4 r0: a Hex on
 * `1(BMHunter)`, a silence `by 1(BMHunter)`; on the 37 deep-review rounds
 * 1,148 of 11,846 timeline lines carry the tag). The note now gives the
 * label and says only that the tag marks the owner. It makes no claim about
 * which lines carry it or what they report (codex 03d-r1): the tag is also
 * on `[NO HEAL CAST]` and Stasis lines and beside the victim of a `[ROOT]`
 * line, and a line about the owner can carry neither tag, label nor pronoun
 * (`[CAST STOPPED] Cyclone — …`).
 */
export function ownerPerspectiveNote(
  ownerSpec: string,
  ownerLabel: string,
): string {
  return `(You are the ${ownerSpec} in this match — ${ownerLabel} where a line names players by label. [YOU] marks you in a line; what the line reports is in its other tags and words. Not every line about you carries [YOU]: such a line may name you by that label, say "you" / "your", or give only the spell.)`;
}

export function formatTimeline(
  ctx: Pick<
    TimelineCtx,
    | "entries"
    | "owner"
    | "pid"
    | "silenceLineCount"
    | "disarmLineCount"
    | "trinketLastUsedCount"
    | "gripLineCount"
    | "shieldOnEnemyLineCount"
    | "resOutOfReachRows"
    | "resUntoldRows"
    | "enemyTrinketCount"
    | "enemyCdRender"
    | "isHealer"
    | "burstAnsweredEntries"
    | "cdPriorEntries"
    | "stackedDefensiveEntries"
    | "drClashEntries"
    | "procLinesEmitted"
    | "ownerSpec"
    | "matchStartMs"
    | "matchEndSeconds"
    | "friends"
    | "enemies"
    | "ownerCDs"
    | "teammateCDs"
    | "enemyCDTimeline"
    | "ccTrinketSummaries"
    | "friendlyDeaths"
    | "enemyDeaths"
    | "actorLabel"
    | "playerIdMap"
    | "enemyIdMap"
    | "summonOwners"
    | "unitNames"
    | "rosterSides"
    | "allUnits"
    | "matchEndMs"
    | "bracket"
    | "enemyPid"
    | "pressureWindowsNotListed"
    | "params"
  > & {
    /** the `[REJECTED]` runs that printed (`emitSpellOutcomeEntries`) — the
     * kill sequence's `[DEFENSIVE AVAILABLE]` points at them (N3) */
    rejectRunsPrinted?: Parameters<
      typeof buildKillSequenceBlock
    >[0]["rejectRunsPrinted"];
    /** the `[PRESS]` lines that state a `back` time of a button whose cooldown
     * starts at its buff's end (`emitOffListPressEntries`) */
    auraEndPressLines?: ReadonlyMap<string, string>;
  },
): string {
  const {
    entries,
    owner,
    pid,
    silenceLineCount,
    disarmLineCount,
    trinketLastUsedCount,
    gripLineCount,
    shieldOnEnemyLineCount,
    resOutOfReachRows,
    resUntoldRows,
    enemyTrinketCount,
    enemyCdRender,
    isHealer,
    burstAnsweredEntries,
    cdPriorEntries,
    stackedDefensiveEntries,
    drClashEntries,
    procLinesEmitted,
    ownerSpec,
    matchStartMs,
    matchEndSeconds,
    friends,
    enemies,
    ownerCDs,
    teammateCDs,
    enemyCDTimeline,
    ccTrinketSummaries,
    friendlyDeaths,
    enemyDeaths,
    actorLabel,
    playerIdMap,
    enemyIdMap,
    summonOwners,
    unitNames,
    rosterSides,
    allUnits,
    matchEndMs,
    bracket,
    enemyPid,
    pressureWindowsNotListed,
  } = ctx;

  entries.sort((a, b) => a.timeSeconds - b.timeSeconds);

  // D4 (user ruling 2026-10-10): the windows the [DMG SPIKE] cap dropped,
  // counted in one line under the legend sentence that states the cap.
  const dmgSpikesNotListedLine = formatDmgSpikesNotListed({
    notListed: pressureWindowsNotListed ?? [],
    matchEndSeconds,
    pid,
  });

  // F-C3 (triage res-readiness): the `(no mana a/b)` tag on a [RES] `rdy:`
  // entry is legended only when a row carries it (snapshots are resolved to
  // strings above).
  const jukedByFakeRendered =
    ctx.params.jukedByFakeInLedger === true ||
    entries.some((e) =>
      e.lines.some(
        (l) => typeof l === "string" && l.includes(JUKED_BY_FAKE_HEAD),
      ),
    );
  // `[KICK] your …` rows only: other lines can carry the two words
  const kickHitNothingRendered =
    ctx.params.kickHitNothingInLedger === true ||
    entries.some((e) =>
      e.lines.some(
        (l) =>
          typeof l === "string" &&
          l.includes("[KICK]") &&
          l.includes(KICK_HIT_NOTHING),
      ),
    );
  const ccInWindowRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && l.includes(ENEMY_CC_IN_WINDOW_WORDS),
    ),
  );
  const ccWastedRendered = entries.some((e) =>
    e.lines.some(
      (l) =>
        typeof l === "string" &&
        l.includes("[CC BROKEN]") &&
        l.includes(CC_WASTED_WORDS),
    ),
  );
  const deathUnusedRendered = entries.some((e) =>
    e.lines.some(
      (l) =>
        typeof l === "string" &&
        l.includes("[DEATH]") &&
        l.includes("(Unused: "),
    ),
  );
  const noManaRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && l.includes("(no mana ")),
  );
  const shortfallOnly = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && l.includes("(no mana)")),
  );
  const RES_FORBEARANCE_RE = new RegExp(RES_FORBEARANCE_RE_SRC);
  const resCcRoundEndRendered = entries.some((e) =>
    e.lines.some(
      (l) =>
        typeof l === "string" &&
        isResRow(l) &&
        l.includes(`-${RES_CC_ROUND_END_TEXT}`),
    ),
  );
  // FT-T04: `cd:Divine Shield(Forbearance Ns)` is legended only when a row
  // carries it (the same convention).
  const matchEndLines = buildMatchEndBlock({
    matchStartMs,
    matchEndMs,
    matchEndSeconds,
    bracket,
    owner,
    friends,
    enemies: enemies ?? [],
    friendlyDeaths,
    enemyDeaths,
    pid,
    enemyPid,
    leftArena: ((leave) => {
      if (!leave) return undefined;
      const u = [...friends, ...(enemies ?? [])].find(
        (x) => x.id === leave.unitId,
      );
      if (!u) return undefined;
      return friends.some((f) => f.id === u.id)
        ? pid(u.name)
        : enemyPid(u.name);
    })(ctx.params.combat ? arenaLeaveOfRound(ctx.params.combat) : undefined),
    logRanOnToSeconds: ((cut) =>
      cut?.why === "death"
        ? (cut.loggedEndMs - matchStartMs) / 1000
        : undefined)(
      ctx.params.combat ? cutOfRound(ctx.params.combat) : undefined,
    ),
  });
  // FT-T10: `unit:ghost` is legended only when a [STATE] tick carries it —
  // or the [MATCH END] row does (T514).
  const matchEndGhostRendered = matchEndLines.some((l) =>
    /^ {2}(?:friends|enemies) .*:ghost\b/.test(l),
  );
  const ghostRendered =
    matchEndGhostRendered ||
    entries.some((e) =>
      e.lines.some(
        (l) => typeof l === "string" && STATE_GHOST_TOKEN_RE.test(l),
      ),
    );
  // codex B9 #2: a [DMG SPIKE] whose last second is a ghost second
  const spikeGhostEndRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && /\[DMG SPIKE\].*% -> ghost\b/.test(l),
    ),
  );
  // FT-T03 (ruling D7): the tick's own legend, whenever a tick is printed
  const stateRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && STATE_TICK_LINE_RE.test(l)),
  );
  const forbearanceRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && RES_FORBEARANCE_RE.test(l)),
  );
  // FT F22: `cd:Ice Block(Hypothermia Ns)`, the same convention
  const RES_HYPOTHERMIA_RE = new RegExp(RES_HYPOTHERMIA_RE_SRC);
  const hypothermiaRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && RES_HYPOTHERMIA_RE.test(l)),
  );
  // a cooldown that starts at its buff's end (`COOLDOWN_FROM_AURA_END`)
  const printedLines = entries.flatMap((e) =>
    e.lines.filter((l) => typeof l === "string"),
  );
  const auraEndCdNames = auraEndCooldownNamesIn(printedLines, [
    ...ownerCDs,
    ...teammateCDs.flatMap((t) => t.cds),
  ]);
  const auraEndPressNames = printedLines.flatMap(
    (l) => ctx.auraEndPressLines?.get(l) ?? [],
  );
  // fact4 D18: `cd:Ice Block(≤Ns; Hypothermia Ms)`, the same convention
  const RES_MAYBE_LOCKED_RE = new RegExp(RES_MAYBE_LOCKED_RE_SRC);
  const maybeLockedRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && RES_MAYBE_LOCKED_RE.test(l)),
  );
  // FT F22: a `Top sources` entry summed over an ability's spell ids names
  // every school its damage came in — legended when one is printed.
  const mixedSchoolSourceRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && TOP_SOURCE_MIXED_SCHOOL_RE.test(l),
    ),
  );
  // FT F22: an enemy's dispel-backlash silence renders as [SILENCE] with
  // the backlash tag (`ccOnEnemy.ts`); the tag is legended when one does.
  const backlashSilenceLineRendered = entries.some((e) =>
    e.lines.some(
      (l) =>
        typeof l === "string" &&
        l.includes("  [SILENCE]   ") &&
        l.includes(backlashCcTag("silence")),
    ),
  );
  // FT F01: the deferral role tag on a press line (Time Dilation) is
  // legended only when a line carries it.
  const deferralTagRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && l.includes(`[${DEFERRAL_ROLE_TAG}]`),
    ),
  );
  // F-C16 (triage res-readiness): the `next spike in Ns on X` suffix on
  // [YOU] [CD] lines is hindsight — legend it whenever one is rendered. It
  // follows the dampening note (`, next spike in`) or, where no dampening is
  // stated (a 2v2 round that logged no stack), opens the clause itself
  // (` | next spike in`).
  const nextSpikeRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && /(?:,| \|) next spike in /.test(l),
    ),
  );
  // …and its `in <1s` form (`fmtWholeSeconds`: the spike's first hit under
  // half a second after the press — it printed `in 0s`) is explained only
  // where a line carries it.
  const nextSpikeSubSecondRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && /(?:,| \|) next spike in <1s /.test(l),
    ),
  );
  // B18 (user ruling 2026-10-06): the Guardian Spirit save clause is
  // legended only when a press line carries it.
  const guardianSaveRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && l.includes(" | save triggered "),
    ),
  );
  // B20a (user ruling 2026-10-06/07): the Touch of Karma feed clause is
  // legended only when a line carries it.
  const karmaFeedRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && l.includes(" | fed by")),
  );
  // FT-T16 (D13): the owner's refused presses on a control line are legended
  // only when a line carries the clause.
  const pressedDuringRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && l.includes(PRESSED_DURING_NOTE_HEAD),
    ),
  );
  // FT-T16 D15 "2b" / "3b": the two tags are legended only when a line of
  // the family rendered.
  const offListPressRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && l.includes(OFF_LIST_PRESS_TAG),
    ),
  );
  const offListPressUnseenRendered = entries.some((e) =>
    e.lines.some(
      (l) =>
        typeof l === "string" &&
        l.includes(OFF_LIST_PRESS_TAG) &&
        l.includes(ENEMY_DEF_UNSEEN_PRESS_TAG),
    ),
  );
  const castStoppedRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && l.includes(CAST_STOPPED_TAG)),
  );
  const noCcAuraRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && l.includes(NO_CC_AURA_LOGGED_TAG),
    ),
  );
  const ccAvoidedDrLines = entries.flatMap((e) =>
    e.lines.flatMap((l) => {
      const m = typeof l === "string" ? CC_AVOIDED_DR_LINE_RE.exec(l) : null;
      return m ? [m] : [];
    }),
  );
  const ccAvoidedListed = entries.flatMap((e) =>
    e.lines.filter(
      (l) =>
        typeof l === "string" &&
        l.includes("[CC AVOIDED?]") &&
        l.includes(`. ${POSSIBLE_EXPLANATIONS_LEAD} `),
    ),
  );
  // the list opens with the aura, the DR reading right behind it
  const ccAvoidedAuraListed = ccAvoidedDrLines.some(
    (m) => m[1] && !m[1].endsWith(`${POSSIBLE_EXPLANATIONS_LEAD} `),
  );
  const ccNotLandedRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && l.includes(CC_NOT_LANDED_TAG)),
  );
  // 2026-10-11: which instant "the round ended" is, said once — when a line
  // of the timeline, or a [CONSEQ] line after it, says the round ended
  // (`statesRoundEnd`, the gate's test).
  const roundEndStatedRendered =
    ctx.params.roundEndStatedOutsideTimeline === true ||
    entries.some((e) =>
      e.lines.some((l) => typeof l === "string" && statesRoundEnd(l)),
    );
  // B13e (user ruling 2026-10-07): the purgeable-buff count is legended only
  // when a line carries it.
  const purgeableCountRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && l.includes(" purgeable buff")),
  );
  // FT-T15 M5: two line families that had no definition at all — legended
  // only when a line of the family rendered (the convention above).
  const healingBlockRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && l.includes("[HEALING]")),
  );
  // R164: `(round over)` is legended only when a [HEALING] line carries it.
  const healingRoundOverRendered = entries.some((e) =>
    e.lines.some(
      (l) =>
        typeof l === "string" &&
        l.includes("[HEALING]") &&
        l.includes(HEALING_ROUND_OVER_MARK),
    ),
  );
  // FT-T15 ④: the "also on you" clause is legended only when a line carries it.
  const ownAuraClauseRendered = entries.some((e) =>
    e.lines.some(
      (l) => typeof l === "string" && l.includes(OWN_AURA_CLAUSE_PREFIX),
    ),
  );
  const rotPressureRendered = entries.some((e) =>
    e.lines.some((l) => typeof l === "string" && l.includes("[ROT PRESSURE]")),
  );
  // F-C5b (triage res-readiness, ruling A′16): "UP" means usable at that
  // instant, which the bare word does not say — legend it when rendered.
  const interruptNoteRendered = entries.some((e) =>
    e.lines.some(
      (l) =>
        typeof l === "string" &&
        (l.includes(" | enemy interrupts UP: ") ||
          l.includes(" | no enemy interrupt usable (")),
    ),
  );
  // The `[ENEMY DEF]` lines as rendered — which mechanism labels the legend
  // has to explain (user ruling 2026-10-11) — and the one `[ENEMY CD]` line
  // that carries a shield's reading (GH #173).
  const enemyDefLines = entries.flatMap((e) =>
    e.lines.filter(
      (l): l is string =>
        typeof l === "string" &&
        (l.includes("[ENEMY DEF]") || isShieldOnEnemyCdLine(l)),
    ),
  );
  const cloakRecaps = entries.flatMap((e) =>
    e.lines.flatMap((line) => {
      if (typeof line !== "string" || !cloakRecapLabelOf(line)) return [];
      const rogue = friends.find((u) =>
        e.lines.some(
          (l) =>
            typeof l === "string" && l.includes(`[DEATH]  ${pid(u.name)} (`),
        ),
      );
      return [{ line, rogue }];
    }),
  );
  const cloakLegends = cloakOfShadowsLegends(
    enemyDefLines,
    enemies ?? [],
    enemyPid,
    cloakRecaps,
  );
  const outputLines: string[] = [
    ...timelineLegendLines(false, {
      noAura: enemyDefLines.some((l) =>
        l.includes(`immune, ${ENEMY_DEF_NO_AURA_LOGGED}`),
      ),
      alsoOn: enemyDefLines.some((l) => l.includes("; also on ")),
      shield: enemyDefLines.some(isShieldOnEnemyCdLine),
      feign: enemyDefLines.some((l) => l.includes(FEIGN_NO_TACTICS_NOTE)),
      rangedIntoEvasion: enemyDefLines.some((l) => l.includes(RANGED_INTO_EVASION_WORDS)),
      endedByHit: enemyDefLines.some((l) =>
        l.includes(`— ${ENEMY_DEF_ENDED_BY_HIT}`),
      ),
      readTo: burstAnsweredEntries.some((e) =>
        /; \S+ bottomed at .* \(read to /.test(e.line),
      ),
      controlTarget: burstAnsweredEntries.some((e) => e.namesControlTarget),
      shieldOnEnemy: shieldOnEnemyLineCount > 0,
      healProc: entries.some((e) =>
        (e.lines as string[]).some(
          (l) => l.includes("] [PROC] ") && l.includes(` ${HEAL_PROC_LABEL}`),
        ),
      ),
      defensiveLegends: selfDefensiveLabelLegends(
        enemyDefLines,
        selfSaveReductionNames(),
      ),
      formLegends: demonFormNoteLegend(entries.flatMap((e) => e.lines)),
      cloakLegends,
      bracket,
      dmgSpikesNotListedLine,
      deathUnusedRendered,
      ccWastedRendered,
      ccInWindowRendered,
      jukedByFakeRendered,
      kickHitNothingRendered,
      resOutOfReachRows: resOutOfReachRows > 0,
      resUntoldRows: resUntoldRows > 0,
      resCcRoundEndRendered,
      noManaRendered,
      shortfallOnly,
      forbearanceRendered,
      hypothermiaRendered,
      auraEndCdNames,
      auraEndPressNames,
      maybeLockedRendered,
      stateRendered,
      mixedSchoolSourceRendered,
      deferralTagRendered,
      rootLinesRendered: ctx.params.rootLinesRendered,
      healerExposureLinesRendered: ctx.params.healerExposureLinesRendered,
      ghostRendered,
      spikeGhostEndRendered,
      silenceLineCount: silenceLineCount > 0,
      backlashSilenceLineRendered,
      disarmLineCount: disarmLineCount > 0,
      gripLineCount: gripLineCount > 0,
      trinketLastUsedCount: trinketLastUsedCount > 0,
      pressedDuringRendered,
      roundEndStatedRendered,
      castStoppedRendered,
      offListPressRendered,
      offListPressUnseenRendered,
      ccAvoidedDrLinesRendered: ccAvoidedDrLines.length > 0,
      ccAvoidedAuraListed,
      ccAvoidedListedRendered: ccAvoidedListed.length > 0,
      ccNotLandedRendered,
      noCcAuraRendered,
      guardianSaveRendered,
      purgeableCountRendered,
      karmaFeedRendered,
      enemyTrinketCount: enemyTrinketCount > 0,
      ordinalRendered: enemyCdRender.ordinalRendered,
      procRendered: enemyCdRender.procRendered,
      unseenRendered: enemyCdRender.unseenRendered,
      utilityRendered: enemyCdRender.utilityRendered,
      healCdRendered: enemyCdRender.healCdRendered,
      healCdNoPressRendered: enemyCdRender.healCdNoPressRendered,
      nextSpikeRendered,
      interruptNoteRendered,
      healingBlockRendered,
      healingRoundOverRendered,
      ownAuraClauseRendered,
      rotPressureRendered,
      isHealer,
      burstAnsweredEntriesRendered: burstAnsweredEntries.length > 0,
      cdPriorEntriesRendered: cdPriorEntries.length > 0,
      stackedDefensiveEntriesRendered: stackedDefensiveEntries.length > 0,
      drClashEntriesRendered: drClashEntries.length > 0,
      procLinesEmitted,
      nextSpikeSubSecondRendered,
      matchEndGhostRendered,
    }),
    "",
    `[PERSPECTIVE: Log Owner - ${ownerSpec}]`,
    ownerPerspectiveNote(ownerSpec, pid(owner.name)),
    "",
  ];
  for (const entry of entries) {
    outputLines.push(...(entry.lines as string[]));
  }

  outputLines.push(
    ...buildKillSequenceBlock({
      matchStartMs,
      matchEndSeconds,
      owner,
      friends,
      enemies: enemies ?? [],
      ownerCDs,
      teammateCDs,
      enemyCDTimeline,
      ccTrinketSummaries,
      friendlyDeaths,
      enemyDeaths,
      isHealer,
      pid,
      actorLabel,
      playerIdMap,
      enemyIdMap,
      summonOwners,
      unitNames,
      rosterSides,
      allUnits,
      rejectRunsPrinted: ctx.rejectRunsPrinted,
      zoneId: ctx.params.zoneId,
      combat: ctx.params.combat,
    }),
  );

  outputLines.push(...matchEndLines);

  // GH #99 item 5 (user ruling 2026-09-22): drop the no-change [RES] rows
  // whose every fact the surviving text already states — same predicate the
  // eval gate `checkResNoChangeRowsPruned` re-applies to the rendered prompt.
  return pruneZeroLossResRows(outputLines).join("\n");
}

// The renderer supplies its eligibility decisions. A text-only verifier can
// enumerate the same wording without fabricating a round or reading a log.
function timelineLegendLines(
  includeAll: boolean,
  {
    noAura = includeAll,
    alsoOn = includeAll,
    shield = includeAll,
    feign = includeAll,
    rangedIntoEvasion = includeAll,
    endedByHit = includeAll,
    readTo = includeAll,
    controlTarget = includeAll,
    shieldOnEnemy = includeAll,
    healProc = includeAll,
    defensiveLegends = [],
    formLegends = [],
    cloakLegends = [],
    bracket = undefined,
    dmgSpikesNotListedLine = undefined,
    deathUnusedRendered = includeAll,
    ccWastedRendered = includeAll,
    ccInWindowRendered = includeAll,
    jukedByFakeRendered = includeAll,
    kickHitNothingRendered = includeAll,
    resOutOfReachRows = includeAll,
    resUntoldRows = false,
    resCcRoundEndRendered = includeAll,
    noManaRendered = includeAll,
    shortfallOnly = includeAll,
    forbearanceRendered = includeAll,
    hypothermiaRendered = includeAll,
    auraEndCdNames = includeAll ? auraEndCooldownNames() : [],
    auraEndPressNames = includeAll ? auraEndCooldownNames() : [],
    maybeLockedRendered = includeAll,
    stateRendered = includeAll,
    mixedSchoolSourceRendered = includeAll,
    deferralTagRendered = includeAll,
    rootLinesRendered = includeAll,
    healerExposureLinesRendered = includeAll,
    ghostRendered = includeAll,
    spikeGhostEndRendered = includeAll,
    silenceLineCount = includeAll,
    backlashSilenceLineRendered = includeAll,
    disarmLineCount = includeAll,
    gripLineCount = includeAll,
    trinketLastUsedCount = includeAll,
    pressedDuringRendered = includeAll,
    roundEndStatedRendered = includeAll,
    castStoppedRendered = includeAll,
    offListPressRendered = includeAll,
    offListPressUnseenRendered = includeAll,
    ccAvoidedDrLinesRendered = includeAll,
    ccAvoidedAuraListed = includeAll,
    ccAvoidedListedRendered = includeAll,
    ccNotLandedRendered = includeAll,
    noCcAuraRendered = includeAll,
    guardianSaveRendered = includeAll,
    purgeableCountRendered = includeAll,
    karmaFeedRendered = includeAll,
    enemyTrinketCount = includeAll,
    ordinalRendered = includeAll,
    procRendered = includeAll,
    unseenRendered = includeAll,
    utilityRendered = includeAll,
    healCdRendered = includeAll,
    healCdNoPressRendered = includeAll,
    nextSpikeRendered = includeAll,
    interruptNoteRendered = includeAll,
    healingBlockRendered = includeAll,
    healingRoundOverRendered = includeAll,
    ownAuraClauseRendered = includeAll,
    rotPressureRendered = includeAll,
    isHealer = includeAll,
    burstAnsweredEntriesRendered = includeAll,
    cdPriorEntriesRendered = includeAll,
    stackedDefensiveEntriesRendered = includeAll,
    drClashEntriesRendered = includeAll,
    procLinesEmitted = includeAll,
    nextSpikeSubSecondRendered = includeAll,
    matchEndGhostRendered = includeAll,
  }: {
    noAura?: boolean;
    alsoOn?: boolean;
    shield?: boolean;
    feign?: boolean;
    rangedIntoEvasion?: boolean;
    endedByHit?: boolean;
    readTo?: boolean;
    controlTarget?: boolean;
    shieldOnEnemy?: boolean;
    healProc?: boolean;
    defensiveLegends?: readonly string[];
    formLegends?: readonly string[];
    cloakLegends?: readonly string[];
    bracket?: string | undefined;
    dmgSpikesNotListedLine?: string | undefined | null;
    deathUnusedRendered?: boolean;
    ccWastedRendered?: boolean;
    ccInWindowRendered?: boolean;
    jukedByFakeRendered?: boolean;
    kickHitNothingRendered?: boolean;
    resOutOfReachRows?: boolean;
    resUntoldRows?: boolean;
    resCcRoundEndRendered?: boolean;
    noManaRendered?: boolean;
    shortfallOnly?: boolean;
    forbearanceRendered?: boolean;
    hypothermiaRendered?: boolean;
    auraEndCdNames?: readonly string[];
    auraEndPressNames?: readonly string[];
    maybeLockedRendered?: boolean;
    stateRendered?: boolean;
    mixedSchoolSourceRendered?: boolean;
    deferralTagRendered?: boolean;
    rootLinesRendered?: boolean;
    healerExposureLinesRendered?: boolean;
    ghostRendered?: boolean;
    spikeGhostEndRendered?: boolean;
    silenceLineCount?: boolean;
    backlashSilenceLineRendered?: boolean;
    disarmLineCount?: boolean;
    gripLineCount?: boolean;
    trinketLastUsedCount?: boolean;
    pressedDuringRendered?: boolean;
    roundEndStatedRendered?: boolean;
    castStoppedRendered?: boolean;
    offListPressRendered?: boolean;
    offListPressUnseenRendered?: boolean;
    ccAvoidedDrLinesRendered?: boolean;
    ccAvoidedAuraListed?: boolean;
    ccAvoidedListedRendered?: boolean;
    ccNotLandedRendered?: boolean;
    noCcAuraRendered?: boolean;
    guardianSaveRendered?: boolean;
    purgeableCountRendered?: boolean;
    karmaFeedRendered?: boolean;
    enemyTrinketCount?: boolean;
    ordinalRendered?: boolean;
    procRendered?: boolean;
    unseenRendered?: boolean;
    utilityRendered?: boolean;
    healCdRendered?: boolean;
    healCdNoPressRendered?: boolean;
    nextSpikeRendered?: boolean;
    interruptNoteRendered?: boolean;
    healingBlockRendered?: boolean;
    healingRoundOverRendered?: boolean;
    ownAuraClauseRendered?: boolean;
    rotPressureRendered?: boolean;
    isHealer?: boolean;
    burstAnsweredEntriesRendered?: boolean;
    cdPriorEntriesRendered?: boolean;
    stackedDefensiveEntriesRendered?: boolean;
    drClashEntriesRendered?: boolean;
    procLinesEmitted?: boolean;
    nextSpikeSubSecondRendered?: boolean;
    matchEndGhostRendered?: boolean;
  } = {},
): string[] {
  return [
    "MATCH TIMELINE",
    "  Units: M = Million damage (1,000,000), k = Thousand damage (1,000)",
    // 2026-07-18 baseline: two independent responders read [DR: Full] backwards
    // as "fully diminished / CC useless" — one legend line disambiguates it
    // (Full = no DR = full duration = the best moment to land CC).
    "  [DR: <category> <level>] on CC lines = diminishing returns state when it LANDED:",
    "    Full = NO diminishing returns yet (full duration — the best time to land CC);",
    "    50% = duration reduced to half; Immune = DR'd to zero.",
    // 2026-07-20 eval: 9/50 matches were judged "notation without a legend" —
    // the same notation could be read with the opposite meaning. The four lines
    // below each address one ambiguity the judge cited.
    "  [n/m] after a spell = CHARGES REMAINING / total (so [1/2] = one charge left, one on cooldown); `[a–b/m]` =",
    "    a to b charges left on a cooldown combat shortens.",
    // Class D (2026-07-20 eval): the ledger did not list Lay on Hands while
    // DEATHS WITH MISSED OPTIONS said it was available — the judge read this as
    // two judgements contradicting each other. In fact the ledger simply does
    // **not track** that ability (1 cast across a thousand-match corpus, no
    // empirical basis for tracking it), and "not listed" was indistinguishable
    // from "not available".
    "  [RES] lists TRACKED major cooldowns (plus your own interrupt and Death Grip) — an ability absent from both `rdy:` and `cd:`",
    RES_ABSENT_LEGEND[resUntoldRows ? "untold" : "told"],
    ...(deathUnusedRendered ? [DEATH_UNUSED_LEGEND] : []),
    ...(ccWastedRendered ? [CC_BROKEN_WASTED_LEGEND] : []),
    ...(ccInWindowRendered ? [ENEMY_CC_IN_WINDOW_LEGEND] : []),
    ...(jukedByFakeRendered ? [jukedByFakeLegend()] : []),
    ...(kickHitNothingRendered ? [KICK_HIT_NOTHING_LEGEND] : []),
    ...(resOutOfReachRows
      ? [
          "  On the [RES] row under a friendly [DEATH], a positional cooldown (Darkness: it covers only a small area around its",
          "    caster) whose holder stood out of its reach of the dying player is left out of `rdy:` — it was off cooldown, but",
          "    could not have covered them from there; never count it as an unused save for that death.",
        ]
      : []),
    // WO6 #6 (n34, 9e9f9565): the row is read at its floored second (GH #63)
    // — "at that instant" let a press 0.33 s later read as made inside it
    "  [RES] = the ledger at its second m:ss: a press anywhere in that second is already spent on it (the row printed under a press shows that press on cooldown), while a cooldown is ready on it when it is back by half a second into that second — one coming back later in that second is not yet ready on it.",
    RES_READY_SCOPE_LEGEND,
    "    `cc:N/<spell>-Rs` = friendly N was under that control then, about R s of it left (`[stun]` a stun, `[trinketed]` a stun",
    "    they pressed a PvP trinket within 1 s of, `[root]` a root — they could still cast, `[disarm]` a disarm, `[kick]` a school",
    "    lockout); several are comma-separated.",
    // T555 (GH #268 G3): legended only when a row carries it (the F-C16
    // convention)
    ...(resCcRoundEndRendered
      ? [
          `    \`cc:N/<spell>-${RES_CC_ROUND_END_TEXT}\` = that control was still on them when ${ROUND_ENDED_WORDS}; what it had left past that is not read.`,
        ]
      : []),
    "  [RES] rdy: = abilities READY then. `rdy:Δ` = unchanged since the previous [RES], but for its tokens (`~X[k/N]` = X is still ready, now k of N charges);",
    // res-readiness F-C3 (ruling res R2 = A): off cooldown, but not payable —
    // legended only when a row carries the tag (the F-C16 convention)
    ...(noManaRendered || shortfallOnly
      ? [
          ...(noManaRendered ? ["    `X(no mana a/b)` = X is off cooldown but your mana (a) was below its cost (b) at that second — not pressable as it stood."] : []),
          ...(shortfallOnly ? ["    `X(no mana)` = X is off cooldown. Even the highest possible mana balance was below its cost. The exact balance is unknown."] : []),
          "    The tag is printed where X is listed: a full `rdy:` row or the `Δ` row where X came back. A later `Δ` row that",
          "    does not list X says nothing about its mana.",
        ]
      : []),
    "    a leading `-<spell>` marks one that just LEFT the ready set. `cd:<spell>(Ns)` = seconds until it returns.",
    ...(auraEndCdNames.length || auraEndPressNames.length
      ? [auraEndCooldownLegend(auraEndCdNames, auraEndPressNames)]
      : []),
    // GH #106 step 3: cooldowns combat shortens (rage spent, resets, procs)
    // print a range — the static number is only the latest they can return.
    "    `cd:<spell>(a–Ns)` = a cooldown that combat shortens: back in a to N s. `cd:<spell>(≤Ns)` = back in at",
    "    most N s and it MAY ALREADY BE BACK — never state that such a spell was certainly unavailable.",
    ...(forbearanceRendered
      ? [
          "    `cd:<spell>(Forbearance Ns)` = <spell> is off cooldown, but its holder is under Forbearance for N more seconds and",
          "    cannot press it until then.",
        ]
      : []),
    ...(hypothermiaRendered
      ? [
          "    `cd:<spell>(Hypothermia Ns)` = <spell> is off cooldown, but its holder is under Hypothermia for N more seconds and",
          "    cannot press it until then.",
        ]
      : []),
    ...(maybeLockedRendered
      ? [
          "    `cd:<spell>(≤Ns; Hypothermia Ms)` / `(≤Ns; Forbearance Ms)` = <spell> may already be off cooldown, but its holder",
          "    is under that debuff for M more seconds and cannot press it until then.",
        ]
      : []),
    // GH #99 item 5: a bare `rdy:Δ  cd:—` row survives only when it states a
    // fact no other line does (resLedgerPrune.ts); tell the reader so an
    // absent ledger row is not misread as "nothing was tracked here".
    "  A `rdy:Δ  cd:—` row is printed only when it carries a fact no other line states (a focus target no",
    "    surviving [RES] shows, a CC no [CC ON …] line covers at that second, an enemy CD with no [ENEMY CD] line);",
    "    a `rdy:Δ  cd:—` row whose facts are all stated elsewhere is omitted, so its absence means nothing changed.",
    ...(stateRendered ? STATE_LEGEND : []),
    // FT-T15 ②: the bounds are toRenderSecond (floor) of a window that starts
    // on a damage event, and A / B are sampled on those whole seconds — the
    // reading the [STATE] tick prints (the gate re-checks exactly that).
    "  [DMG SPIKE] `START–END` = the window's bounds in whole seconds (each rounded down; the damage is summed over the",
    "    unrounded window); its `A% -> B% HP` = the [STATE] readings of those two seconds.",
    // advice repair 02 / 03 (C3, C10, C16; 3 observations): the rate's
    // divisor is the printed span (`renderedWindowSeconds`), not the
    // unrounded window the damage was summed over.
    DMG_SPIKE_RATE_LEGEND,
    // FT-T03 (user ruling 2026-10-10, D7): the low is a trough — the true
    // minimum, off the grid.
    `    \`low N% @m:ss\` = the lowest HP the log shows for that unit anywhere inside the window, at the second it happened — printed when it is ${HP_TROUGH_MIN_DROP_PTS}+ points`,
    "    under both A and B. It is the true minimum between the ticks, so it can sit below every [STATE] number of that window.",
    // T12 ① c (user ruling 2026-10-10): a bucket closes at its victim's
    // death / the round's end — the line no longer always reads `in 10s`.
    "    A window is 10 s, cut short where that unit died (`B` then reads 0%) or the round ended.",
    // D4 (user ruling 2026-10-10): the list is capped (signed 2026-08-23,
    // unchanged) — say so, by the ranking the selection uses, and count what
    // the cap dropped this round.
    dmgSpikeListLegend(),
    ...(dmgSpikesNotListedLine ? [dmgSpikesNotListedLine] : []),
    // FT-T02d / T02b: one stated definition of the spike's total.
    "    Its `N in Ks` = the health that unit lost to hits in the window plus what its shields absorbed (`(X absorbed)` is",
    `    that part). Damage a ${deferralShieldNames()} held back counts when it lands (a \`deferred …\` source), not as absorbed.`,
    ...(mixedSchoolSourceRendered ? [TOP_SOURCE_MIXED_SCHOOL_LEGEND] : []),
    // A21 (user ruling 2026-09-30): HP on press lines is read at the press
    // (worded without the literal line tags: tests and scans find press
    // lines by their tag)
    "  HP printed on your own press lines (the lines tagged [YOU]) — `(self: N% HP …)`, `→ X (N% HP …)`, `lowest ally N% HP`,",
    "    `(N% HP)` — is that unit's HP at the moment of the press (just before the press's own heal), not the [STATE]",
    "    reading of that second; the two can differ, and inside one second the press value is the one to quote about the press.",
    "    The `at N% HP` inside a cooldown line's unnecessary-press note is the same press reading — on your own lines",
    "    and on a teammate's cooldown line alike.",
    ...(deferralTagRendered
      ? [
          `  \`[${DEFERRAL_ROLE_TAG}]\` after a cooldown's name = it does not heal: while it is up, part of each hit on that unit is`,
          "    held back and lands later as that unit's own periodic damage (the `deferred …` sources, `+Dk deferred`).",
        ]
      : []),
    "  Window durations `(Ns)` are computed from the displayed start/end timestamps, so they always match what you see.",
    // GH #24 (2026-08-30): roots carry no DR and are not hard CC; a [ROOT]
    // line appears only when the rooted player could not reach anyone.
    "  [ROOT] = a root that left its target unable to reach anyone (melee: no enemy in melee range; healer: a damaged",
    "    ally out of range/LoS; ranged: no enemy in range/LoS) in the stated sampled seconds — only such roots are listed; roots",
    "    that changed nothing are omitted. Roots have no DR tier and are not hard CC (the rooted player can still cast).",
    // question 20, option B (user ruling 2026-12-27): what the count is —
    // legended when a [ROOT] line is merged in (the F-C16 convention; the
    // lines are `buildMatchContext`'s inserts, not entries of this timeline)
    ...(rootLinesRendered ? [ROOT_SAMPLED_SECONDS_LEGEND] : []),
    // GH #225 R4 (user ruling 2026-12-02): what the burst label is relative to
    ...(healerExposureLinesRendered
      ? [...HEALER_EXPOSURE_DANGER_LEGEND, ...HEALER_EXPOSURE_SIGHT_LEGEND]
      : []),
    "  [OFFENSIVE WINDOW] `X on <unit>` = damage DEALT TO that unit (it is the victim, not the dealer);",
    "    its `peak spike` figure covers the spike's own sub-window, printed after it — not the whole offensive window.",
    // T12 ③ (user ruling 2026-10-10): which spike a header names —
    // `creditSpikesToWindows`, re-run by checkOffensiveWindowSpikeCredit.
    "    Each listed [DMG SPIKE] is credited to ONE offensive window — the one its sub-window overlaps longest on the displayed",
    "    seconds (the earlier window on a tie) — and never to a window it does not overlap; `peak spike` = the largest one credited",
    "    to this window. `(runs past window)` = that sub-window ends after the offensive window; it can also begin before it — read",
    `    the printed bounds. \`${NO_CREDITED_SPIKE_CLAUSE}\` = none of this timeline's [DMG SPIKE] lines overlaps the window, or the`,
    "    one that does overlaps another window longer — a statement about the listed lines, not that no damage landed.",
    "    The full [RES] row under an [OFFENSIVE WINDOW] header = what your team had ready at the whole second the window opened (a press of your team's inside that second is already spent on it).",
    "  [ENEMY DEF] = an enemy pressed a defensive at that second: `(N%, Ts)` = official damage reduction (with the",
    "    caster's own talents where the log shows them) and the OBSERVED duration in this round;",
    // Ruling D6 (2026-10-10): what stands there when the log has no end.
    `    \`${ENEMY_DEF_END_NOT_LOGGED}\` in place of Ts = the log never shows that aura end (an enemy who goes invisible takes the`,
    "    line with them) — how long it lasted is unknown: it is NOT the full duration, and the unit may have been hit seconds later.",
    "    `immune` = full immunity, or the unit could not be hit while it lasted (Burrow, Time Stop, Mass Invisibility, Vanish);",
    // fact11 D34 / D45: shown only when a line carries them
    ...(noAura
      ? [
          `    \`(immune, ${ENEMY_DEF_NO_AURA_LOGGED})\` = the press is logged, its aura never is — when it took effect and for how long is unknown;`,
        ]
      : []),
    ...(alsoOn
      ? [
          "    `; also on N(X), …` inside an immunity's parens = the same press put that immunity on those teammates of the caster at the same instant;",
        ]
      : []),
    `    \`${ENEMY_DEF_DEFLECTS_WORDS}\` = Aspect of the Turtle: no immunity — attacks and spells aimed at the unit are deflected, damage already ticking on it lands;`,
    "    `defers Nk` = Time Dilation: it held back Nk of the damage while it was up (half of each hit) — no reduction: that damage lands on the unit later as its own `deferred Time Dilation` ticks, from about 1 s after the first hit it held, and counts when it lands;",
    schoolImmunityLegend(cloakLegends.length > 0),
    ...cloakLegends,
    ...(rangedIntoEvasion
      ? RANGED_INTO_EVASION_LEGEND
      : []),
    ...(shield
      ? [
          "    Ultimate Penitence is one [ENEMY CD] line carrying these same readings: it is an offensive cooldown that also shields the caster;",
        ]
      : []),
    ...(feign
      ? [
          `    \`(${FEIGN_NO_TACTICS_NOTE})\` = a Feign Death of a hunter without the Survival Tactics PvP talent: it drops the hunter as a target and stops casts aimed at it, shields nothing, and the log writes no end for it — a fact only: KILL ATTEMPTS never names it;`,
        ]
      : []),
    "    `(absorb Nk, Ts)` = a shield, not an immunity — the unit can still be hit; Nk = what it absorbed while up (no",
    "    figure = the log shows none; a bare `(absorb)` states the mechanism only). `(heal proc)` = Nature's Guardian",
    `    healed its owner; \`(cheat-death proc)\` = a talent (${CHEAT_DEATH_PROC_NAMES.join(" / ")}) refused a killing blow — passives nobody pressed,`,
    "    and the unit can still be hit. KILL ATTEMPTS counts an `immune` line as a forced immunity (an `immune to …` one only against a go in its schools), names the procs",
    "    `self-saved (X)` and words a unit's own press of anything else here `popped X`.",
    "    An aura that ended before its full duration says why when the log does: `— dispelled by X's Spell` /",
    "    `— stolen by …`, `— ended at death` / `— its target died`, `— used up, absorbed Nk` / `— used up` (an absorb eaten through);",
    "    `— removed early` = it ended early and the log gives no cause (cancelled, broken or replaced);",
    ...(endedByHit
      ? [
          `    \`— ${ENEMY_DEF_ENDED_BY_HIT}\` = Vanish, Burrow or Mass Invisibility took an attack aimed at its holder more than 1 s in: the immunity ends at that hit (its aura can stay up);`,
        ]
      : []),
    `    \`${ENEMY_DEF_NO_PRESS_TAG}\` = the aura went up with no press of it in the log — a copy a talent or proc put up (Exhilaration's 3 s`,
    "    Survival of the Fittest, Ancient of Lore), a shield that rides another press (Shield of Vengeance with Divine Protection),",
    "    or a passive shield that went up by itself (Angelic Bulwark at low HP — a fact only: KILL ATTEMPTS never names it);",
    "    a copy's length is its own, so it never reads `— removed early` on length alone.",
    `    \`${ENEMY_DEF_UNSEEN_PRESS_TAG}\` = pressed while the unit was out of the log's sight (the press row is lost); the line stands where`,
    "    the log showed the aura again, the latest the press can have been.",
    "    `— still up when the round ended` = the round ended before it did;",
    "    `— its bolts hit X: Nk of the Mk damage they took over it` = a save that is a channel whose damage landed on our",
    "    player X (Ultimate Penitence; several units, largest first): Nk = what the channel dealt X, landed plus absorbed;",
    "    Mk = everything X took while it ran; `(its cast row names Y)` = the cast row's target was someone else — the log",
    "    shows where the damage went, not whether the channel was re-aimed;",
    "    `X + N% copy → unit` = X stayed on its caster at full strength; a talent put an N% copy on that ally.",
    "    `X → unit` = an external put on that unit; one with no duration is an instant heal (Lay on Hands) or a grip /",
    "    redirect (Leap of Faith, Intervene, Roar of Sacrifice); `(area)` = an area save pressed at that",
    "    second (Anti-Magic Zone, Darkness, Rallying Cry, Spirit Link Totem, Power Word: Barrier) — who was inside it is not stated. Absent = no successful cast logged.",
    // User ruling 2026-10-11: a label says what the ability DOES, never
    // why it was pressed (it read `(self-save)`); each label form is
    // explained only when a line carries it (`selfDefensiveLabelLegends`).
    // A pressed self defensive that prints a percentage (Roar of
    // Sacrifice, 2026-10-11) has the wall's form and is no wall: its
    // own entry says so, by name (`selfReductionLegend`).
    "    Any other word in that parenthesis = what the ability does, from the game's data — not why it was pressed, and not",
    "    that it saved anyone.",
    ...defensiveLegends.map((l) => `    ${l}`),
    "    `[friendly offensive CD active]` indicates at least one friendly offensive cooldown was active at the instant of the press.",
    "    `(at N% HP)` / `(target at N% HP)` reflects the target's HP at the press (just before the press's own",
    "    heal), not the [STATE] reading of that second.",
    "    `| during it: A Nk on target · X% of their enemy-player damage · direct/periodic · attack activity in K of M s` = what each",
    "    friendly who had hit that unit in the 3 s before the external kept doing while it was up — from the aura going up to its removal (damage on it, share of",
    "    their damage on enemy players — what landed, what shields absorbed and what was held back, on both sides of the share; `(+Ak absorbed)` = eaten by the target's shields;",
    `    \`+Dk deferred\` = held back by a ${deferralShieldNames()} on the target — it counts when it lands, as that unit's`,
    "    own damage; for a school-limited wall, how much of it was in the wall's school; `N hits immune` = hits the",
    "    target was immune to). Attack activity counts seconds with damage landed, absorbed, or deferred on that target,",
    "    or a damaging attack refused by immunity. Longest attack gap counts consecutive seconds with none of these.",
    "    A measurement, not a verdict — the team's CC lines say whether they could act.",
    ...(ghostRendered
      ? [
          `  \`unit:ghost\` on a [STATE] line${matchEndGhostRendered ? " or the [MATCH END] row" : ""} = that priest is in Spirit of Redemption form at that second (pressed, or the`,
          "    on-death proc): the form has no HP reading, so none is printed.",
        ]
      : []),
    ...(spikeGhostEndRendered
      ? [
          "  `A% -> ghost` on a [DMG SPIKE] line = its last second is a Spirit of Redemption second (no HP reading); a `low` before it is still printed.",
        ]
      : []),
    ...(silenceLineCount
      ? [
          "  [SILENCE] = that player was silenced from that second for the stated time: no spell a silence stops — most spells;",
          "    the abilities the game data marks as not stopped by a silence (many melee strikes, forms, some defensives and",
          "    racials) still go out (the [CC ON TEAM] / [CC ON ENEMY] lines do not include silences). `trinket broke this silence` =",
          "    a PvP trinket ended it early.",
          ...(backlashSilenceLineRendered
            ? [
                `    \`${backlashCcTag("silence").trim()}\` on it = the silence a dispel of that debuff puts on the player who dispelled it.`,
              ]
            : []),
        ]
      : []),
    ...(disarmLineCount
      ? [
          "  [DISARM] = a disarm on that player (your team's or an enemy): weapon abilities are locked, spells are not. `trinket broke this disarm` = a PvP trinket ended it early.",
        ]
      : []),
    ...(gripLineCount
      ? [
          "  [GRIP] = an enemy Death Knight's Death Grip on that player: it is pulled to the Death Knight at that second. A",
          "    displacement with no control aura, so it is on no [CC ON TEAM] line; `did not land (…)` = the pull failed.",
        ]
      : []),
    // B4a (user ruling 2026-10-06): the clause states where the cooldown
    // went; the guard is part of the ruling ("不得据此说饰品交早了")
    ...(trinketLastUsedCount
      ? [
          "  `trinket: ON CD (Ns left; last used m:ss on X)` = when that player's PvP trinket was last pressed and the control or",
          "    disarm it broke (no `on X` = the log ties no control to that press). It says where the cooldown went, nothing",
          "    more: never write from it that the trinket was used too early, wasted or should have been saved — breaking a",
          "    control to keep a burst or a heal going is a normal use.",
        ]
      : []),
    ...(pressedDuringRendered
      ? [
          "  `| pressed during it: X ×N` on a [CC ON TEAM] / [SILENCE] line of yours = you pressed X (one of your `<cooldowns>`) N",
          "    times while that control was on you, and the game refused every one of those presses because of the control —",
          "    nothing was cast. A press refused only because X was still on cooldown is not counted. The log records refused",
          "    presses for you alone: a teammate's line never carries the clause, whatever they pressed.",
        ]
      : []),
    // one definition of "the round ended" for every line that says it
    ...(roundEndStatedRendered ? roundEndLegend(bracket) : []),
    ...(castStoppedRendered ? CAST_STOPPED_LEGEND : []),
    ...(offListPressRendered ? OFF_LIST_PRESS_LEGEND : []),
    ...(offListPressUnseenRendered ? OFF_LIST_PRESS_UNSEEN_LEGEND : []),
    ...(ccAvoidedDrLinesRendered ? CC_AVOIDED_DR_LEGEND : []),
    ...(ccAvoidedAuraListed
      ? CC_AVOIDED_SEVERAL_LEGEND
      : ccAvoidedListedRendered
        ? ccAvoidedListedLegend(ccAvoidedDrLinesRendered)
        : []),
    ...(ccNotLandedRendered ? CC_NOT_LANDED_LEGEND : []),
    ...(noCcAuraRendered ? NO_CC_AURA_LOGGED_LEGEND : []),
    ...formLegends,
    ...(guardianSaveRendered
      ? [
          "  `| save triggered Ns later (m:ss)` on a Guardian Spirit line = at m:ss the buff absorbed a hit that would have",
          "    killed its target and healed it (`healed Nk` = what reached that target; absent when the log shows none). A",
          "    Guardian Spirit line without the clause logged no such save.",
        ]
      : []),
    ...(purgeableCountRendered
      ? [
          "  `N purgeable buffs on it then` / `k of N purgeable buffs on it` (purge and missed-purge lines) = how many Magic buffs a",
          "    purge could remove were on that enemy at that moment, the named one included (raid buffs count); k = how many of them",
          `    that press removed. One press removes a fixed number of them (${PURGE_PRESS_REMOVALS_TEXT}) and the player does`,
          "    not pick which: with N on the target, a press that removes r takes a given buff about r times in N. Read a missed",
          "    purge, and a purge that took the buff you wanted, with that in mind.",
        ]
      : []),
    ...(karmaFeedRendered
      ? [
          "  `| fed by …` on a Touch of Karma line = your team's damage that Touch of Karma absorbed (it sends damage back onto",
          "    the player the monk cast it on). Per player: only damage from spells PRESSED 1 s or more after it went up — a",
          "    lower bound, the log ties a hit to a press only by spell; `DoTs already ticking` = ticks of effects applied",
          "    before that; `pressed before that` = hits of spells pressed before then (a cast under way, a ground effect or",
          "    missile already out — nothing left to hold back); `procs / auto-attacks / pets` = what has no press at all. The",
          "    four add up to `absorbed Nk in all`. `sent back` = Karma damage that landed, and on whom. A fact about where",
          "    the damage went — not a verdict on anyone.",
        ]
      : []),
    ...(enemyTrinketCount
      ? [
          "  [ENEMY TRINKET] = an enemy used PvP trinket; `out of <spell> (by <source>)` indicates breaking out of that CC.",
          "    `used <ability>` in place of `PvP trinket` = a racial press (Will to Survive, Will of the Forsaken, Stoneform and",
          "    Fireblood also lock the trinket for 30–90 s; Escape Artist locks nothing) or a class ability (Blink, Berserker",
          "    Shout, Icebound Fortitude …) that removed that CC.",
          "    `[friendly offensive CD active]` indicates at least one friendly offensive cooldown was active at the instant of the press.",
          "    `(target at N% HP)` reflects the target's HP at the press, not the [STATE] reading of that second.",
        ]
      : []),
    // F-C2 (triage res-readiness): the cast ordinal has its own notation
    ...(ordinalRendered
      ? [
          "  `(cast k of N)` on [ENEMY CD] / [ENEMY HEAL CD] / [ENEMY UTILITY] = the k-th of N casts of that spell this round (not charges); a variant sharing its cooldown counts with it under its own name (The Hunt / Predator's Wake).",
        ]
      : []),
    // FT-T06: an effect a talent triggers is not a cast
    ...(procRendered
      ? [
          "  `(proc k of N[, with X])` on [ENEMY CD] = an effect a talent triggers: it has no button and no cooldown of its",
          "    own; `with X` = the cast it came with. It is still a burst effect on that unit.",
        ]
      : []),
    // corpusFactScan hiddenPressUnused: a press made while the enemy was unseen
    ...(unseenRendered
      ? [
          `  \`${ENEMY_DEF_UNSEEN_PRESS_TAG}\` on [ENEMY CD] / [ENEMY HEAL CD] = pressed while the enemy was out of the log's sight (the press row is lost); the line stands where the log showed its aura again, the latest the press can have been.`,
        ]
      : []),
    // fact1215 C7: an enemy's utility press, a fact line only
    ...(utilityRendered
      ? [
          "  [ENEMY UTILITY] = an enemy pressed a utility cooldown (Smoke Bomb, Tremor Totem, …): when it",
          "    was pressed, nothing more. It is not an offensive burst or a defensive and opens no [OFFENSIVE WINDOW].",
        ]
      : []),
    // F-E8 (A26 = A): the healer throughput tag, outside the burst windows
    ...(healCdRendered
      ? [
          "  [ENEMY HEAL CD] = an enemy pressed a major healing / throughput cooldown (Divine Hymn, Apotheosis,",
          "    Avenging Crusader, …); it is not an offensive burst and opens no [OFFENSIVE WINDOW].",
          ...(healCdNoPressRendered
            ? [
                "    `(no press)` = its aura went up with no press of it (a talent's proc): the button was not spent.",
              ]
            : []),
        ]
      : []),
    ...(nextSpikeRendered
      ? [
          "  `next spike in Ns on X` on a [YOU] [CD] line = the next damage spike after that press, known only in hindsight —",
          `    the player could not see it coming.${
            nextSpikeSubSecondRendered
              ? " `in <1s` = its first hit landed within half a second of the press."
              : ""
          }`,
        ]
      : []),
    ...(interruptNoteRendered
      ? [
          "  `enemy interrupts UP: X` on a channeled [YOU] [CD] line = enemy kicks that were off cooldown AND usable at that",
          "    instant (the kicker alive and not in a cast-blocking CC); `no enemy interrupt usable (CC'd: X)` = off cooldown,",
          "    but the kicker was crowd-controlled or silenced right then.",
        ]
      : []),
    ...(healingBlockRendered ? HEALING_BLOCK_LEGEND : []),
    ...(healingRoundOverRendered ? HEALING_ROUND_OVER_LEGEND : []),
    ...(ownAuraClauseRendered ? OWN_AURA_CLAUSE_LEGEND : []),
    ...(rotPressureRendered ? ROT_PRESSURE_LEGEND : []),
    // F-C17 (triage res-readiness): the per-cast lines come from the healer
    // gap filler only, so only a healer owner gets their legend.
    ...(isHealer
      ? [
          `  [YOU] [CAST] lines inside the ${DEATH_WINDOW_S}s before a friendly death are printed per cast with the target's HP`,
          "    at the press, even for spells that are folded `(xN over Ns)` elsewhere; the fold still counts them.",
        ]
      : []),
    // Conditional: a round with no such line pays no tokens for its legend.
    ...(burstAnsweredEntriesRendered ? BURST_ANSWERED_LEGEND : []),
    ...(readTo ? [BURST_ANSWERED_READ_TO_LEGEND] : []),
    ...(controlTarget ? [BURST_ANSWERED_CONTROL_LEGEND] : []),
    ...(cdPriorEntriesRendered ? CD_PRIOR_LEGEND : []),
    ...(stackedDefensiveEntriesRendered ? STACKED_DEFENSIVES_LEGEND : []),
    ...(drClashEntriesRendered ? DR_CLASH_LEGEND : []),
    ...(procLinesEmitted
      ? [
          `[PROC] = an effect with no press of that button paired to it in the round's log (a passive or a talent-replaced button; \`(no press)\` = a cooldown's aura that no press inside the round put up — a talent or another spell put it up, or the press fell outside the round's start or end); the [PROC] line itself is not a press. \`(with X)\` = it went out together with that player's press of X (within ${PROC_TRIGGER_LEAD_MS} ms), as it did again and again this round (Radiant Glory's Avenging Wrath with Wake of Ashes) — its timing is X's press; without it, it is never a timing or choice to judge. \`(cheat-death proc)\` = a talent (${CHEAT_DEATH_PROC_NAMES.join(" / ")}) refused a killing blow on that player — a passive, not a press, and they could still be hit.`,
        ]
      : []),
    ...(healProc ? [HEAL_PROC_LEGEND] : []),
    // last: its gate holds what may follow it
    ...(shieldOnEnemy ? SHIELD_ON_ENEMY_LEGEND : []),
  ];
}

// Exact lines only. Include both sides of wording switches. Per-round
// notes (cloak recaps, defensive names and form notes) are supplied by
// the producer and contain no carrier tags.
export function allTimelineLegendLines(): ReadonlySet<string> {
  return new Set([
    ...timelineLegendLines(true),
    ...timelineLegendLines(true, {
      ccAvoidedAuraListed: false,
      resUntoldRows: true,
      matchEndGhostRendered: false,
      nextSpikeSubSecondRendered: false,
      bracket: SOLO_SHUFFLE_BRACKET,
    }),
    ...ccAvoidedListedLegend(false),
    schoolImmunityLegend(true),
    // Earlier short form present in stored captures and gate fixtures.
    "  [ROOT] = a root that left its target unable to reach anyone",
  ]);
}
