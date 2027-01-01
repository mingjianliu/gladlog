/**
 * `[BURST ANSWERED]` — the POSITIVE side of the burst-window work
 * (GH #60 follow-up, user-approved 2026-09-01).
 *
 * This is **not** a candidate and **not** an accusation. It is a descriptive
 * timeline context fact that credits a correct reaction: the enemy opened a
 * burst window, somebody answered it inside the response horizon, and the
 * person under it bottomed out at a stated HP. Nothing here reaches the
 * candidate menu, `mistakes.ts`, or any verdict surface.
 *
 * **One engine, both signs.** Every window this module renders came out of
 * `burstWindowDecisionPoints` with the same `feasible` gate the
 * `slow-defensive-response` candidate uses, and is disqualified from that
 * candidate by exactly the field this one requires (`responded`). So the
 * population that can be credited and the population that can be blamed are
 * complementary halves of one predicate rather than two independent
 * derivations of "was this answered" (CLAUDE.md shared-predicate rule). That
 * holds for WHICH control is an answer too (FT-T12 D3, user ruling
 * 2026-10-10): the engine keeps a control in `responseCasts` only when it
 * went on a unit that was hitting the pressured friendly
 * (`controlTargetHitPressured`), so this module has no control-target rule of
 * its own to drift from `responded`'s. Which
 * windows earn a line, which answer is credited and in what order they rank
 * are decided on the engine's `gridHpPct` readings (`minHpPct` / `minHpSec`,
 * the `[STATE]` tick's sampler). The bottom the line PRINTS is the engine's
 * trough (`troughHpPct` / `troughHpSec`, `hpTroughInWindow`): the true
 * minimum inside the window, at the second it happened — FT-T03, user ruling
 * 2026-10-10 (D7). `tSec` and both seconds are the ones `fmtTime` displays.
 *
 * **No corpus reference numbers on these lines, deliberately.** The
 * kick-eaten A/B (GH #34) showed per-line corpus references inflate whatever
 * they touch; a credit line quoting `n=` would be arguing a case. One clause,
 * descriptive, no numbers beyond the facts of the moment itself.
 */
import {
  BURST_RESPONSE_WINDOW_SEC,
  BURST_TROUGH_PAST_CUT_MAX_S,
  burstExtrasLabel,
  type BurstResponseCast,
  type BurstWindowDecisionPoint,
  type ControlLandingAura,
  type LandedControlMemberInputs,
  pressDidNotReachPressured,
  REFLECT_ANSWER_IDS,
  SELF_SAVE_ANSWER_IDS,
  TEAM_HEAL_WALL_ANSWER_IDS,
} from "../analysis/burstWindowDecisionPoints";
import { ccSpellIds, disarmSpellIds } from "../data/spellTags";
import {
  type IPlayerCCTrinketSummary,
  renderedCcSpan,
} from "../utils/ccTrinketAnalysis";
import { fmtTime } from "../utils/renderGrid";
import { dropsUnknown } from "../utils/stackReadiness";
import { roomFor } from "../utils/wholeLists";

export const BURST_ANSWERED_TAG = "[BURST ANSWERED]";

/**
 * At most this many `[BURST ANSWERED]` lines per round.
 *
 * **Volume control is the whole reason this constant exists.** 71.4% of
 * bounded burst windows are answered (GH #60 phase-2 archive scan, 36,649
 * rounds / 68,756 windows), so rendering every one of them would bury the
 * timeline in praise and dilute everything around it. Two is also the cap
 * every sibling producer in this repo uses (`BURST_WINDOW_RESPONSE_CAP`,
 * `crisisNoResponse`) — the number a coach can act on.
 *
 * Selection is by DANGER, not by time: a window somebody died in first, then
 * the lowest grid min HP reached. Emission order is time, the same
 * select-by-danger / emit-by-time split every sibling producer makes.
 */
export const BURST_ANSWERED_CAP = 2;

/**
 * The pressured friendly's grid min HP must have reached at least this low
 * for the window to be worth a credit line.
 *
 * A "you answered that" line about a window where nobody dropped below 60% is
 * noise: nothing was at stake, so nothing was saved, and the sentence teaches
 * the reader that the bar for praise is meaninglessly low. This is
 * deliberately LOOSER than the candidate's own severity door
 * (`CRISIS_HP_PCT_RENDERED` = 40, plus a 15-point drop): a window answered
 * WELL never reaches the crisis line precisely because it was answered, so
 * reusing the accusation's triage would select for the answers that barely
 * worked and hide the ones that worked.
 */
export const BURST_ANSWERED_MAX_HP_PCT = 60;

/**
 * What makes a control an answer, as the legend states it (FT-T12 D3, user
 * ruling 2026-10-10) — the reader's side of `controlTargetHitPressured`. It
 * is part of `BURST_ANSWERED_LEGEND`, not of the control-target line below:
 * the rule decides which lines exist and which answer a line credits, so it
 * matters on a line that credits a wall as much as on one that names a
 * control's target. The last clause is the rule's known limit, said out loud
 * so a control that stopped an attacker cold is not read as "no control was
 * used".
 */
/** The cross-reference to the POSITIONING burst target, printed only when
 * the prompt has a POSITIONING line naming one (work order 2026-10-15 #1 —
 * `buildMatchContext` strips it otherwise). */
export const BURST_ANSWERED_POSITIONING_XREF =
  " — not necessarily a POSITIONING line's burst target, which is the one under the most damage over its own span";

export const BURST_ANSWERED_CONTROL_RULE_LEGEND =
  "    The pressured player (named before `bottomed at`) = of the friendlies the burst's casters hit inside the window (a hit stopped by an immunity counts) and the log has an HP reading for there, the one who died inside it (the first to die, if several did), else the one with the lowest [STATE] tick in it (equal ticks: the one who took more damage)" +
  BURST_ANSWERED_POSITIONING_XREF +
  ". A control counts as an answer only when it went on an enemy who pressed one of the burst's cooldowns and dealt damage to the pressured player inside the burst window, or whose hit on them an immunity stopped (that enemy's pets count as that enemy); a root counts only on a melee-spec enemy — a root on a ranged or healer enemy is not listed as the answer; a disarm counts only on an enemy whose damage needs the weapon (a melee spec other than an Unholy Death Knight, or a Beast Mastery / Marksmanship Hunter) and is never named over a stun, fear or other hard control that also answered; a control on any other enemy — an enemy healer who only pressed a cooldown — is not listed as the answer, and neither is one whose target neither damaged that player nor had a hit on them stopped by an immunity in the window, even if the control is why.";

/** Legend lines, emitted only when at least one `[BURST ANSWERED]` line is.
 * The second one is load-bearing: with `BURST_ANSWERED_CAP` = 2 the list is
 * not exhaustive, and an unqualified list reads as one (the same
 * "only such roots are listed" clause GH #24 had to add to `[ROOT]`). */
export const BURST_ANSWERED_LEGEND = [
  `  ${BURST_ANSWERED_TAG} = an enemy burst window the team DID answer inside ${BURST_RESPONSE_WINDOW_SEC}s — context, not a mistake.`,
  `    At most ${BURST_ANSWERED_CAP} of them are listed per round (the most dangerous first; a window whose only answer is another teammate's team-wide healing cooldown, or only a disarm, takes a place the others leave), so this is NOT a full list of answered bursts.`,
  BURST_ANSWERED_CONTROL_RULE_LEGEND,
  // WO6 #2 (n48): an extra names its own caster when another enemy pressed it
  "    `enemy opened X (+Y; Z by <enemy> Ns later) (<opener>)` = the other cooldowns inside the window: Y is the opener's own, Z was",
  "    pressed by that other enemy, N s after X when marked so.",
  // FT-T03 (ruling D7): the bottom is off the grid
  "    `bottomed at N% at m:ss` = the lowest HP the log shows for that player inside the window, at the second it happened (the true",
  "    minimum between the ticks: it can sit below the [STATE] number of that second).",
];

/** T183 (ruling R73): printed only when a line carries the suffix. */
export const BURST_ANSWERED_READ_TO_LEGEND =
  "    `(read to m:ss)` after it = the window's damage paused before that second while a cooldown of the window was still running: the low was read on to m:ss (at most " +
  `${BURST_TROUGH_PAST_CUT_MAX_S} s past the window's own end, never into the next window; \`the end of X\` = X ran out there).`;

/**
 * T183 (user ruling R73, 2026-11-19): what follows `bottomed at N% at m:ss`
 * when the trough was read past the window's own end (the engine's
 * `burstTroughReadEnd`, left on the pressured unit as `troughReadToSec` /
 * `troughReadStop`): ` (read to m:ss, the end of <buff>)` when the buff's
 * end stopped the reading, ` (read to m:ss)` for every other stop. Printed
 * only when the low the line prints lies past that end (the ruling as the
 * user narrowed it: 472 of 1,559 windows read past it, the low moved in
 * 25); the gate then checks every `[STATE]` tick up to the read-to second.
 * The writer and its pattern (`BURST_TROUGH_READ_SUFFIX_RE_SRC`) live
 * together; `parseBurstAnsweredLine` and the gate read the pattern.
 */
export function burstTroughReadSuffix(
  p: Pick<BurstWindowDecisionPoint, "buffRunEndSpellName">,
  pressured: Pick<
    NonNullable<BurstWindowDecisionPoint["pressured"]>,
    "troughReadToSec" | "troughReadStop"
  >,
): string {
  if (pressured.troughReadToSec === undefined) return "";
  return pressured.troughReadStop === "buff end"
    ? ` (read to ${fmtTime(pressured.troughReadToSec)}, the end of ${p.buffRunEndSpellName})`
    : ` (read to ${fmtTime(pressured.troughReadToSec)})`;
}
/** groups: minutes, seconds of the read-to second */
export const BURST_TROUGH_READ_SUFFIX_RE_SRC = String.raw` \(read to (\d+):(\d{2})(?:, the end of [^)]+)?\)`;

/** The clause a line ends on when the pressured unit died in the window. */
export const BURST_ANSWERED_STILL_DIED = "still died";

/** One control target as the line prints it: `5(RPaladin)` or
 * `5(RPaladin) (2s)`. Anchored to the unit label (`<pid>(<spec>)`), the
 * only form `controlTargetClause` prints: with a bare `\S+` the lazy spell
 * name split a name that holds " on " — `answered with Lay on Hands in
 * 3.2s` read as spell "Lay" on target "Hands" (pipeline T232; 605: 63 of
 * 4,367 lines, all Lay on Hands). */
const CONTROL_TARGET_RE_SRC = String.raw`\d+\([^)]*\)(?: \([^)]*\))?`;
const BURST_ANSWERED_LINE_RE = new RegExp(
  String.raw`^\s*(\d+):(\d{2})\s+\[BURST ANSWERED\].*: (\S+) answered with (.+?)` +
    String.raw`(?: on (${CONTROL_TARGET_RE_SRC}(?: and ${CONTROL_TARGET_RE_SRC})*))? ` +
    String.raw`(?:in (\d+\.\d)s|(\d+\.\d)s before it opened); ` +
    String.raw`(\S+) bottomed at (\d+)%(?: at (\d+):(\d{2}))?` +
    `(?:${BURST_TROUGH_READ_SUFFIX_RE_SRC})?` +
    // `a friendly died inside it` when the dead unit has no name
    String.raw`(?: — (.+?) (${BURST_ANSWERED_STILL_DIED}|died inside it))?` +
    // WO6 #9: another friendly who died in it besides a pressured one who did
    String.raw`(?:; (\S+|a friendly) died inside it as well)?$`,
);
export interface ParsedBurstAnsweredLine {
  /** the line's own second (the window's opening) */
  atSec: number;
  answerer: string;
  spellName: string;
  /** a control answer's ` on <target>[ (<span>)][ and …]`; empty otherwise */
  controlOn: Array<{
    target: string;
    span?: string;
    summonLandingSec?: number;
  }>;
  /** seconds from the lead cast to the answer, one decimal; negative = before */
  latencySec: number;
  /** the line says `Ns before it opened` — also for `0.0s before it opened`,
   * whose `latencySec` is -0 (T563, B297-1 #1) */
  beforeOpener: boolean;
  pressured: string;
  /** the line ends on `— <pressured> still died` */
  pressuredDied: boolean;
  /** T183: the second the trough was read to, when the line says so
   * (`burstTroughReadSuffix`) */
  readToSec?: number;
}
/**
 * A rendered `[BURST ANSWERED]` line (with its `m:ss` prefix) read back — the
 * producer's own reader, for the gates (`promptQualityCheck`), so the wording
 * and its parse cannot drift apart. `latencySec` is negative for
 * `Ns before it opened`. Null for any other line.
 */
export function parseBurstAnsweredLine(
  line: string,
): ParsedBurstAnsweredLine | null {
  const m = line.match(BURST_ANSWERED_LINE_RE);
  if (!m) return null;
  return {
    atSec: Number(m[1]) * 60 + Number(m[2]),
    answerer: m[3]!,
    spellName: m[4]!,
    controlOn: (m[5]?.split(" and ") ?? []).map((t) => {
      const [, target, span] = t.match(/^(\S+)(?: \(([^)]*)\))?$/)!;
      const landing = span?.match(/^summon landed at (\d+):(\d{2}), (.+)$/);
      if (landing)
        return {
          target: target!,
          span: landing[3]!,
          summonLandingSec: Number(landing[1]) * 60 + Number(landing[2]),
        };
      return { target: target!, ...(span !== undefined ? { span } : {}) };
    }),
    latencySec: m[6] !== undefined ? Number(m[6]) : -Number(m[7]),
    beforeOpener: m[7] !== undefined,
    pressured: m[8]!,
    pressuredDied: m[15] === BURST_ANSWERED_STILL_DIED && m[14] === m[8],
    ...(m[12] !== undefined
      ? { readToSec: Number(m[12]) * 60 + Number(m[13]) }
      : {}),
  };
}

/** One more legend line, emitted only when a rendered line names a control's
 * target (T12 ⑧ i). It states what the clause is and — the point of that
 * ruling — that it is not a judgment of the target. Since FT-T12 D3 every
 * named target is an enemy that was hitting the pressured player
 * (`BURST_ANSWERED_CONTROL_RULE_LEGEND` states the rule); the sentence says
 * so, and keeps "not a judgment" for everything beyond that. */
export const BURST_ANSWERED_CONTROL_LEGEND =
  "    A control answer names the enemy it landed on and, in brackets, how long it stayed on them (the [CC ON ENEMY] reading; no brackets when the log gives none — a root, an interrupt, a disarm). Every enemy named there was dealing damage to the pressured player in the window (the rule above); beyond that it says what happened, not whether that was the right target.";

export interface BurstAnsweredEntry {
  /** whole second the window opened — already on `fmtTime`'s grid */
  atSeconds: number;
  /** the line WITHOUT its timestamp prefix (the caller adds `fmtTime`) */
  line: string;
  /** the line carries a control's ` on <target>` clause — decides
   * `BURST_ANSWERED_CONTROL_LEGEND` */
  namesControlTarget?: true;
}

/** a disarm among the responses (T391) */
function isDisarmControl(r: BurstResponseCast): boolean {
  return r.category === "control" && disarmSpellIds.has(r.spellId);
}

/**
 * Which windows earn a line. Exported so a test can pin the gate rather than
 * re-deriving it, and so it reads as one predicate at the call site.
 *
 * `responseCasts.length > 0` is required on top of `responded`: a kite-only
 * answer has no spell and no cast instant, and the sentence's shape ("answered
 * with X in Ns") cannot be written for it. Those windows are silently skipped
 * in v1 rather than rendered in a second wording.
 */
/**
 * The response the line credits: the first one that reached the pressured
 * unit and was still up at its trough (reliability round 3: 4446 credited a
 * Guardian Spirit that went on another unit; 6954 one that expired before the
 * trough). An external must target the pressured unit; a personal wall must
 * be the pressured unit's own; control answers the window as a whole. A
 * wall, external or healing CD pressed at no unit or at its caster counts
 * only when its effect reached the pressured unit (pipeline T123): its
 * per-recipient aura is on it (`effectOnUnitIds`), and an official self-only
 * heal is its own (`selfOnlyEffect`); without either reading the old rules
 * alone decide. An effect with a known end must reach the
 * trough second.
 *
 * T12 ⑧ (i) (user ruling 2026-10-10): a response pressed at or after the
 * pressured unit's death — the engine's `afterPressuredDeath`, `isDeadAt` on
 * the raw instants, the UNIT_DIED's own millisecond included — answered
 * nothing for that unit and is never the credited one (483f7433: the warrior
 * died at 1:50.385, Emerald Communion went out at 1:50.636, the line read
 * "answered with Emerald Communion in 5.1s … still died"). With no other
 * creditable response the window gets no line. `responded` — the
 * slow-defensive-response candidate's half — does not read the mark.
 *
 * FT-T12 D3 (user ruling 2026-10-10): WHICH enemy a control must have gone
 * on is not decided here. A control that went on a unit that dealt the
 * pressured friendly no damage inside the window is not in `responseCasts`
 * at all (`controlTargetHitPressured`, applied by the engine), so it can be
 * neither the credited answer nor one of the targets `controlTargetClause`
 * names — and `responded` reads that same list.
 */
export function creditedAnswer(p: BurstWindowDecisionPoint) {
  const pr = p.pressured;
  if (!pr) return undefined;
  const first = p.responseCasts.find((r) => answersPressured(pr, r));
  // T391 (user ruling 2026-11-30): a disarm is never named over a hard CC
  // that answered the same window (6d81ccb0 r3 0:12: a Disarm 0.5 s before
  // a Cheap Shot on the same warrior). With one, the line names what it
  // would have named without the disarm — the first creditable answer that
  // is no disarm (131-4-879 0:18: an Astral Shift before a later Kidney
  // Shot stays the credit)
  const isDisarm = isDisarmControl;
  if (!first || !isDisarm(first)) return first;
  const creditable = p.responseCasts.filter((r) => answersPressured(pr, r));
  return creditable.some(
    (r) => r.category === "control" && ccSpellIds.has(r.spellId),
  )
    ? creditable.find((r) => !isDisarm(r))
    : first;
}

/** `creditedAnswer`'s rule for one response — also asked of the other burst
 * casters the credited control's own press landed on. Exported for
 * `scan5/t180.ts` (the count of windows `responded` holds on a press this
 * rule refuses). */
export function answersPressured(
  pr: NonNullable<BurstWindowDecisionPoint["pressured"]>,
  r: BurstResponseCast,
  /** R110: read another teammate's team-heal wall as an answer too — the
   * fallback credit `teamHealWallCredit` asks; every other rule holds */
  opts?: { teamHealWall?: boolean },
): boolean {
  if (r.afterPressuredDeath) return false;
  // user ruling R80 (2026-11-19): a self-save (Alter Time, Mass
  // Invisibility) answers the window — `responded`, the candidate tables —
  // and the credit line never names it: the line names the next answer, or
  // does not print
  if (SELF_SAVE_ANSWER_IDS.has(r.spellId)) return false;
  // 01b-C: a reflect that turned a spell back answers the window the same
  // way and is no more named here
  if (REFLECT_ANSWER_IDS.has(r.spellId)) return false;
  // user ruling R80 (2026-11-19): a self-only save the engine reads from
  // its aura (Feign Death) answers the window and is never named here —
  // the line names the next answer, or does not print
  if (r.castless) return false;
  // the three "went elsewhere" readings slow-defensive-response's
  // `responded` asks too (T180, one predicate): an external aimed at
  // another unit — an untargeted / ground destination (Spirit Link, Barrier:
  // the empty GUID) is a group effect and may cover the pressured unit
  // (codex review of batch 8), whether it did is `effectOnUnitIds`' (T123);
  // a self-only heal CD of another unit (F-B7 — 06bb9860: Qqii's Dark Pact
  // credited for Bumbiing's dip; 3df6ccf8: Shawts' Exhilaration for
  // Invios's); a healing CD whose aura went on others; a control that did
  // not land (F-B1 — 9c6ab747: an Imprison with no aura; 8c5b6ec5: a Hammer
  // of Justice into an immunity; 9d899d10: a reflected Counterspell)
  // …and the two R75 took out of that reading for `responded`, which the
  // credit line still refuses (`pressDidNotReachPressured`)
  if (pressDidNotReachPressured(pr, r)) return false;
  if (
    r.category === "wall" &&
    r.casterId !== undefined &&
    r.casterId !== pr.unitId &&
    !(opts?.teamHealWall && TEAM_HEAL_WALL_ANSWER_IDS.has(r.spellId))
  )
    return false;
  // T123: an answer counts for a unit only when its effect is on that unit
  // — an untargeted / self-cast press whose per-recipient aura went on
  // others but not on it (77310154: a Rallying Cry on two of three
  // teammates), or an official self-only heal on its caster alone
  // (ec49887a: a Frenzied Regeneration on the druid)
  if (
    r.category !== "control" &&
    r.effectOnUnitIds !== undefined &&
    !r.effectOnUnitIds.includes(pr.unitId)
  )
    return false;
  if (
    r.category !== "control" &&
    r.selfOnlyEffect === true &&
    r.casterId !== undefined &&
    r.casterId !== pr.unitId
  )
    return false;
  // F-B4: an aimed control pressed before the opener answers it only if it
  // was still on the target when the lead cast went out (95127ab4: the
  // Paralysis was trinketed 0.5 s before the Zenith).
  if (r.category === "control" && r.preOpenerStillUp === false) return false;
  if (
    (r.category === "external" || r.category === "wall") &&
    r.effectEndSec !== undefined &&
    pr.minHpSec !== null &&
    r.effectEndSec < pr.minHpSec
  )
    return false;
  return true;
}

/**
 * User ruling R110 (2026-11-22, T257; GH #226-40): another teammate's
 * team-heal wall — Tree of Life, Ancient of Lore, Ultimate Penitence, the
 * pressed Spirit of Redemption (`TEAM_HEAL_WALL_ANSWER_IDS`, R93) — stops
 * the accusation and was never named. It is named ONLY in a window that
 * has no other credited answer (`creditedAnswer` is undefined): the first
 * such wall that passes every other rule of `answersPressured`. A window
 * with another answer keeps naming that one, and `formatBurstAnsweredLines`
 * gives these windows only the cap slots the others leave. Mass
 * Invisibility stays unnamed (R80). Exported for scan5/t257.ts.
 */
export function teamHealWallCredit(
  p: BurstWindowDecisionPoint,
): BurstResponseCast | undefined {
  if (creditedAnswer(p) !== undefined) return undefined;
  return teamHealWallAnswer(p);
}

/** the first teammate's team-heal wall that answers the window (R110's
 * rules), whatever else answered it */
function teamHealWallAnswer(
  p: BurstWindowDecisionPoint,
): BurstResponseCast | undefined {
  const pr = p.pressured;
  if (!pr) return undefined;
  return p.responseCasts.find(
    (r) =>
      r.category === "wall" &&
      TEAM_HEAL_WALL_ANSWER_IDS.has(r.spellId) &&
      r.casterId !== undefined &&
      r.casterId !== pr.unitId &&
      answersPressured(pr, r, { teamHealWall: true }),
  );
}

/**
 * How long one control application stayed on its target, as the text the
 * `[CC ON ENEMY]` line of that application prints — or undefined when no CC
 * instance carries it (a root, an interrupt, a re-application the CC walk
 * kept inside one window).
 */
export type ControlSpanLookup = (
  unitName: string,
  aura: ControlLandingAura,
  member?: LandedControlMemberInputs,
) => string | undefined;

/**
 * `ControlSpanLookup` over the summaries the `[CC ON ENEMY]` lines render
 * (`analyzePlayerCCAndTrinket` per enemy). The join is the application
 * itself — same holder, same aura id, same SPELL_AURA_APPLIED instant
 * (`ICCInstance.atSeconds` is that instant) — and the text is the one CC
 * formatter's (`renderedCcSpan` → `renderedCcDuration`), so the credit line
 * and the `[CC ON ENEMY]` line cannot print two lengths for one control.
 */
export function ccSpanLookup(
  enemyCCSummaries:
    | ReadonlyArray<Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances">>
    | undefined,
  matchStartMs: number,
): ControlSpanLookup {
  return (unitName, aura, member) => {
    for (const s of enemyCCSummaries ?? []) {
      if (s.playerName !== unitName) continue;
      const cc = s.ccInstances.find(
        (c) =>
          c.spellId === aura.spellId &&
          Math.abs(matchStartMs + c.atSeconds * 1000 - aura.atMs) < 1,
      );
      if (!cc) continue;
      const span = renderedCcSpan(cc);
      // R90 keeps the summon/relocation as the press time. The same spell
      // can also land directly from the player at that instant (Incessant
      // Screams). Attach the later application to its own target and clock.
      if (
        member?.fromSummon &&
        member.summonedMs !== null &&
        member.auraMs === aura.atMs &&
        member.printedMs < aura.atMs
      )
        return `summon landed at ${fmtTime(cc.atSeconds)}, ${span}`;
      return span;
    }
    return undefined;
  };
}

/**
 * T12 ⑧ (i), second half (user ruling 2026-10-10): ` on <target>[ (<span>)]`
 * for a credited CONTROL — who it landed on and for how long; a fact, with no
 * word on whether that was the right target (the notes' second example: an
 * Avatar answered with a Hex on the enemy paladin, broken after 2 s, read
 * "answered with Hex in 1.2s"). Every burst caster the same press landed on
 * is named (an AoE stun on two of them is one answer), each with the span of
 * its own application when the CC walk has one. Empty for any other answer.
 */
function controlTargetClause(
  p: BurstWindowDecisionPoint,
  first: BurstResponseCast,
  enemyLabel: (name: string) => string,
  spanOf: ControlSpanLookup | undefined,
): string {
  if (first.category !== "control" || !first.controlOn) return "";
  const pr = p.pressured!;
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const r of p.responseCasts) {
    if (
      r.category !== "control" ||
      !r.controlOn ||
      r.casterName !== first.casterName ||
      r.spellName !== first.spellName ||
      r.latencySec !== first.latencySec ||
      !answersPressured(pr, r) ||
      seen.has(r.controlOn.unitId)
    )
      continue;
    seen.add(r.controlOn.unitId);
    const on = r.controlOn;
    let span: string | undefined;
    for (const a of on.auras) {
      span = spanOf?.(on.unitName, a, on.member);
      if (span !== undefined) break;
    }
    parts.push(
      `${enemyLabel(on.unitName)}${span !== undefined ? ` (${span})` : ""}`,
    );
  }
  return ` on ${parts.join(" and ")}`;
}

/** Somebody could have answered, whichever way the buttons nothing is said of
 * were (`untold`). */
const feasibleTold = (p: BurstWindowDecisionPoint): boolean =>
  dropsUnknown() && p.heldBy ? p.heldBy.some((h) => h.proven) : p.feasible;

/** The door of a credit line apart from who is credited. */
function isCreditableWindow(p: BurstWindowDecisionPoint): boolean {
  return (
    feasibleTold(p) &&
    p.responded &&
    p.pressured !== null &&
    p.pressured.minHpPct !== null &&
    p.pressured.minHpPct <= BURST_ANSWERED_MAX_HP_PCT
  );
}
function isCreditable(p: BurstWindowDecisionPoint): boolean {
  return isCreditableWindow(p) && creditedAnswer(p) !== undefined;
}

/** How a context-fact line names a player: the timeline's roster label
 * (`3(AWarrior)`), resolved by the caller. FT board item (user ruling
 * 2026-10-09): these lines printed raw character names
 * (`Lawrelin-Stormrage-US answered with Dragon's Breath`) while every other
 * line of the timeline used the label — 201 lines in the 60 re-eval prompts.
 * Absent (tests, other callers) = the name as it is. */
/** Pipeline T391, user ruling 2026-11-30: is this window answered ONLY by
 * a disarm — its credited answer a disarm and no other response creditable?
 * Such a window takes only the cap slots the others leave
 * (`formatBurstAnsweredLines`), so a disarm never pushes out a line the
 * window list printed without it; one a teammate's team-heal wall also
 * answers keeps that wall's R110 place instead (605 capture of 370f481be: 10 windows'
 * lines pushed out, 181-5 0:49 a Gouge answer by a 1:45 Dismantle). */
export function disarmOnlyAnswer(p: BurstWindowDecisionPoint): boolean {
  return disarmCreditOnly(p) && teamHealWallAnswer(p) === undefined;
}

/** credited a disarm, and no other response creditable by the default
 * rules — a teammate's team-heal wall (R110) may still answer it */
function disarmCreditOnly(p: BurstWindowDecisionPoint): boolean {
  const pr = p.pressured;
  const credit = creditedAnswer(p);
  if (!pr || !credit || !isDisarmControl(credit)) return false;
  return !p.responseCasts.some(
    (r) => !isDisarmControl(r) && answersPressured(pr, r),
  );
}

export interface ContextFactLabels {
  friendly: (name: string) => string;
  enemy: (name: string) => string;
}

export function formatBurstAnsweredLines(
  points: BurstWindowDecisionPoint[],
  overrides?: { cap?: number },
  labels?: ContextFactLabels,
  /** the length of a control application, read off the `[CC ON ENEMY]`
   * instances (`ccSpanLookup`); absent = targets are named without one */
  controlSpan?: ControlSpanLookup,
): BurstAnsweredEntry[] {
  const friendly = labels?.friendly ?? ((n: string) => n);
  const enemy = labels?.enemy ?? ((n: string) => n);
  const cap = overrides?.cap ?? BURST_ANSWERED_CAP;
  const eligible = points.filter(isCreditable);
  // Danger order — a window somebody died in first, then the deepest HP dip.
  // `anyFriendlyDeath` is the engine's own field (the same predicate the
  // candidate's cap ordering and the corpus reference's death outcome use),
  // not a second death derivation.
  const byDanger = (
    a: BurstWindowDecisionPoint,
    b: BurstWindowDecisionPoint,
  ): number =>
    Number(b.anyFriendlyDeath) - Number(a.anyFriendlyDeath) ||
    (a.pressured!.minHpPct ?? 101) - (b.pressured!.minHpPct ?? 101);
  const ranked = eligible.filter((p) => !disarmCreditOnly(p)).sort(byDanger);
  // R110: the windows only a teammate's team-heal wall answers come after
  // every other window, so they take the cap slots left over and push no
  // line out. A window a disarm answers ahead of such a wall keeps the
  // wall's place (it still names the disarm, the first answer; codex
  // 85-tk-L6-T391-1 #2: ranked last, it dropped below another R110 window)
  // One pass over `points`, so a tie keeps the windows' own order whether
  // or not a disarm is in one (codex 85-tk-L6-T391-2)
  const teamWallOnly = points
    .filter(
      (p) =>
        (isCreditableWindow(p) && teamHealWallCredit(p) !== undefined) ||
        (isCreditable(p) &&
          disarmCreditOnly(p) &&
          teamHealWallAnswer(p) !== undefined),
    )
    .sort(byDanger);
  // T391 (user ruling 2026-11-30): a window only a disarm answers comes
  // last of all — it pushes out no line printed without disarms
  const disarmOnly = eligible.filter(disarmOnlyAnswer).sort(byDanger);
  return [...ranked, ...teamWallOnly, ...disarmOnly]
    .slice(0, roomFor(cap))
    .map((p) => {
      // Only the CDs inside the response horizon this line talks about, each
      // offset from the opener — the same helper as `burstWindowResponseEvents`.
      const extras = burstExtrasLabel(
        p,
        labels ? (c) => labels.enemy(c.casterName) : undefined,
      );
      const extrasPart = extras ? ` (+${extras})` : "";
      const first = (creditedAnswer(p) ?? teamHealWallCredit(p))!;
      // Latency is an INTERVAL between two instants, not a grid-anchored
      // instant, so one decimal is legitimate here where a rendered timestamp
      // would have to be floored (the engine already rounds it to 0.1s).
      // It can be negative down to `-BURST_RESPONSE_PRE_MS`: a wall pressed
      // just before the opener is a pre-wall, and "in -0.8s" is not English.
      // …and an answer from before the lead cast keeps that direction when
      // its interval rounds to 0.0 (`beforeOpener`, T563 / B297-1 #1)
      const when =
        first.latencySec < 0 || first.beforeOpener
          ? `${Math.abs(first.latencySec).toFixed(1)}s before it opened`
          : `in ${first.latencySec.toFixed(1)}s`;
      const pressured = p.pressured!;
      // FT-T03: the printed bottom is the trough — the true minimum, not the
      // lowest whole-second tick. The door, the ranking and `creditedAnswer`
      // above keep the grid pair (a line neither appears nor disappears).
      const bottomPct = pressured.troughHpPct ?? pressured.minHpPct;
      const bottomSec = pressured.troughHpSec ?? pressured.minHpSec;
      // Reliability round 3 N4 (483f): a friendly OTHER than the pressured
      // unit died inside the window and the line said nothing — the window
      // read as a clean answer. Same observable-consequence shape as the
      // pressured suffix (GH #70), never a verdict on the answer.
      const otherDeathName =
        !pressured.died && p.anyFriendlyDeath
          ? p.friendlyOutcomes.find((f) => f.died)?.name
          : undefined;
      const otherDeath =
        !pressured.died && p.anyFriendlyDeath
          ? otherDeathName !== undefined
            ? friendly(otherDeathName)
            : "a friendly"
          : null;
      // WO6 #9 (n37, b711d4ac): the burst killed the mage at 4:33 and the
      // pressured rogue at 4:39 — the line named only the rogue's death
      const otherDiedToo = pressured.died
        ? p.friendlyOutcomes.find((f) => f.died && f.name !== pressured.name)
        : undefined;
      const diedPart = pressured.died
        ? ` — ${friendly(pressured.name)} ${BURST_ANSWERED_STILL_DIED}` +
          (otherDiedToo
            ? `; ${friendly(otherDiedToo.name)} died inside it as well`
            : "")
        : otherDeath
          ? ` — ${otherDeath} died inside it`
          : "";
      const onPart = controlTargetClause(p, first, enemy, controlSpan);
      return {
        atSeconds: p.tSec,
        ...(onPart ? { namesControlTarget: true as const } : {}),
        line:
          `${BURST_ANSWERED_TAG}   enemy opened ${p.leadCd.spellName}${extrasPart} ` +
          // the label carries the spec (`4(AWarrior)`); the long form stays
          // only where the caller gave no labels
          `(${labels ? labels.enemy(p.leadCd.casterName) : `${p.leadCd.casterSpec} ${p.leadCd.casterName}`}): ` +
          `${friendly(first.casterName)} answered with ${first.spellName}${onPart} ${when}; ` +
          `${friendly(pressured.name)} bottomed at ${bottomPct}%` +
          // F-B3: the bottom is the minimum over the whole bounded window (up
          // to 55 s) — its second says whether it belongs to this go. The
          // render second of the instant it happened.
          `${bottomSec !== null ? ` at ${fmtTime(bottomSec)}${burstTroughReadSuffix(p, pressured)}` : ""}${diedPart}`,
      };
    })
    .sort((a, b) => a.atSeconds - b.atSeconds);
}
