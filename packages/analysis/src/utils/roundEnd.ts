/**
 * roundEnd.ts — when a round ends, for everything that pairs an event with a
 * removal or a later event (triage 2026-09-29: CROSS-THEME §3 "Round end").
 *
 * A Solo Shuffle round is over at its first player death; the log keeps going
 * until `ARENA_MATCH_END` (the next round's prep, the scoreboard). A CC that
 * was still up then paired with a removal logged after it and printed its
 * full length (ba8c0510: a Polymorph that ran 0.6 s in the round read "6s" and
 * an uncleansed window), and healer activity logged after it closed a healing
 * gap that never was. Leaf module: `ccTrinketAnalysis`, `dispelAnalysis`,
 * `healingGaps` and the candidate layer all read it.
 */

import { CombatUnitReaction } from "@gladlog/parser-compat";

import { roundOver } from "./arenaLeave";
import { bracketKey } from "./bracketKey";

/** The bracket whose rounds end at their first player death, as
 * `startInfo.bracket` spells it — and as the prompt's header prints it
 * (`Bracket: Rated Solo Shuffle`), which is how the gate that re-reads a
 * round's end off the prompt (`checkKillWindowWithinRound`) knows the rule
 * applies. */
export const SOLO_SHUFFLE_BRACKET = "Rated Solo Shuffle";

/** What an `[ENEMY DEF]` line's duration note says of an aura the round's
 * end cut (its REMOVED is logged at or after `roundEndMs`, or the log has
 * none and the round ended inside its official length) — a label on a press
 * line that exists anyway. A control line says `CC_STILL_ON_AT_ROUND_END`.
 * `[BUFF FADED]` and `[ENEMY BUFF END]` do NOT carry it (user ruling
 * 2026-10-11): a buff the round ended on did not end in the round and gets
 * no end line at all — PV373 (F02b) had printed one with this label in place
 * of the `expired` / `ended early` / bare end the strip after a round used to
 * read. Read back by `checkAuraEndWithinRound`, which fails the label on
 * either of those two families. */
export const AURA_STILL_UP_AT_ROUND_END = "still up when the round ended";

/**
 * The words every timeline line that states the round's end carries — one
 * instant, `roundEndMs`, whatever the line: `still up when the round ended`
 * (`AURA_STILL_UP_AT_ROUND_END`: `[ENEMY DEF]`), `still on them when the
 * round ended, Ns in` (the control lines, `CC_STILL_ON_AT_ROUND_END`), `still
 * channeling when the round ended`, `no end logged; the round ended …`
 * (`[CAST STOPPED]`), `not released before the round ended` (Stasis). What
 * the legend's presence test (`statesRoundEnd`) keys on; a unit test holds
 * each phrase to it.
 */
export const ROUND_ENDED_WORDS = "the round ended";

/** An event line (`1:19  [CONSEQ] …`) or a `[RES]` ledger row under one. A
 * legend line is neither, and several of them carry the words. */
const ROUND_END_STATING_LINE_RE = /^(?:\d+:\d{2}\s|\s*\[RES\]\s+rdy:)/;

/**
 * Does this rendered line state the round's end (`ROUND_ENDED_WORDS`), so
 * that the prompt owes `roundEndLegend`? One test for the timeline's own
 * lines (`formatTimeline`), the lines `buildMatchContext` adds after the
 * timeline (`[CONSEQ]`) and the gate (`checkAuraEndWithinRound`). The
 * timeline used to look at its own entries only, so a `[CONSEQ]` line that
 * was the one place to say it left the words undefined (CI run 52857832635).
 */
export function statesRoundEnd(line: string): boolean {
  return (
    ROUND_END_STATING_LINE_RE.test(line) && line.includes(ROUND_ENDED_WORDS)
  );
}

/**
 * The legend sentence that says — once — which instant "the round ended" is
 * on every line that says it, printed when a line of the prompt states it
 * (`statesRoundEnd`, 2026-10-11). `roundEndMs`'s rule in words: a Solo
 * Shuffle round is over at its first player death (the log runs on: a
 * round's `endTime` is at most that death + 2 s — the `[MATCH END]` line is
 * 2 s after the first `[DEATH]` line in 1,993 of the 605 capture's 2,395
 * Solo Shuffle prompts, 0–1 s in 399 — and its units keep the lines that
 * follow); any other bracket ends where the analysis stops — `roundOver`'s
 * rule in words (pipeline T490, rulings R125 / R131; branch review
 * 85-tk-L3-T490-1 #18: it said "the end of the log" beside a `[MATCH END]`
 * that says the log runs on), wording settled 2026-12-03.
 *
 * Before it the prompt showed two: `[ENEMY DEF] … (Ns — still up when the
 * round ended)` counted to the LOG's end while the control lines (and the
 * `[BUFF FADED]` / `[ENEMY BUFF END]` lines that then carried the label)
 * stopped at the death — 360 of the 432 such `[ENEMY DEF]` lines of the
 * 605-file capture's Solo Shuffle rounds end outside the death's second.
 */
export function roundEndLegend(bracket: string | undefined): string[] {
  return bracket === SOLO_SHUFFLE_BRACKET
    ? [
        "  `the round ended` on any line (`still up …`, `still on them …`, `still channeling …`, `no end logged; …`) = one instant:",
        "    this Solo Shuffle round's first player death — the round is over there, though the log can run a couple of seconds",
        "    on (a round with no death: the end of the log).",
      ]
    : [
        // not the bracketed tag: readers find the MATCH END line by it
        "  `the round ended` on any line (`still up …`, `still on them …`, `still channeling …`, `no end logged; …`) = one instant:",
        "    where the analysis stops, the second the timeline's last line (MATCH END) prints — the first death not traded within 5 s",
        // user ruling R145 (2026-12-03): the parenthesis says what a trade
        // is and no more — a clause on where a trade's round reads to was
        // added in review round 3 and taken out again
        "    (a death on each side within 5 s is a trade), or a player leaving the arena; with neither,",
        "    the end of the log.",
      ];
}

/** Solo Shuffle only: the round-ending (first) player death, epoch ms, or
 * undefined for other brackets / a round with no player death. The one
 * definition behind `afterShuffleRoundEnd` and the owner gate's round-end
 * clip (moved here from candidateFindings.ts, which re-exports it). */
export function shuffleRoundEndMs(
  combat: { startInfo?: { bracket?: string } } | undefined,
  units: ReadonlyArray<{
    info?: unknown;
    deathRecords?: ReadonlyArray<{ timestamp?: number }>;
  }>,
): number | undefined {
  if (combat?.startInfo?.bracket !== SOLO_SHUFFLE_BRACKET) return undefined;
  let firstDeathMs = Infinity;
  for (const u of units) {
    if (!u.info) continue;
    for (const d of u.deathRecords ?? [])
      firstDeathMs = Math.min(firstDeathMs, d.timestamp ?? 0);
  }
  return Number.isFinite(firstDeathMs) ? firstDeathMs : undefined;
}

/**
 * Whether an instant (seconds after the match start) is past the round's end
 * (the same, `roundEndMs` read as seconds): the timeline's own cut —
 * `buildMatchTimeline`'s `addEntry` drops an entry only when it is later than
 * the end, so an event logged at the end itself still prints. One boundary for
 * every reader that must agree with the rendered timeline (T117: a 3v3 log
 * ending at 62.000 s with refusals at 61.6 / 61.8 / 62.0 s is a ×3 run; batch
 * review 80-PIPE-96-B84).
 */
export function isPastRoundEnd(
  tSeconds: number,
  roundEndSeconds: number,
): boolean {
  return tSeconds > roundEndSeconds;
}

/**
 * The round's end, epoch ms: a Solo Shuffle round's ending death, else the
 * combat's end (`ARENA_MATCH_END`). `units` defaults to `combat.units` — the
 * round's every unit, players filtered by `info`. The one round end of cc-dr
 * F-CI1 (`[CC ON TEAM]` / `[CC ON ENEMY]` windows), missed-cleanse F-C3
 * (uncleansed windows) and cc-dr F-HG1 (healing gaps): events at or after it
 * are not in the round.
 */
export function roundEndMs(
  combat: {
    endTime: number;
    startInfo?: { bracket?: string };
    units?: Record<string, unknown> | ReadonlyArray<unknown>;
  },
  units?: ReadonlyArray<{
    info?: unknown;
    deathRecords?: ReadonlyArray<{ timestamp?: number }>;
  }>,
): number {
  const all =
    units ??
    ((combat.units ? Object.values(combat.units) : []) as ReadonlyArray<{
      info?: unknown;
      deathRecords?: ReadonlyArray<{ timestamp?: number }>;
    }>);
  return shuffleRoundEndMs(combat, all) ?? combat.endTime;
}

/**
 * Where the round's DAMAGE stops for the burst readers (pipeline T237, user
 * ruling R111): `roundEndMs`, and never past the combat's own end (a guard: on
 * the 605 capture every round's log ends after its deciding death). The
 * one bound of the aligned burst window's total / average / pick / observed
 * span (`enemyCDs.ts`) and of the bounded segments' per-second damage
 * (`burstWindowDecisionPoints.ts`), through `isRoundLandedDamageRow`; the
 * scans that sum the same damage (scan5 t91, t159, t223, t223readers, t234)
 * import it.
 */
export function roundDamageEndMs(
  combat: Parameters<typeof roundEndMs>[0],
): number {
  return Math.min(roundEndMs(combat), combat.endTime);
}

/** 3v3 only: the first friendly player death, epoch ms — the instant the
 * match is decided (user ruling 2026-09-30) — or undefined for other brackets
 * / a match with no friendly player death. "Friendly" is the log's own side,
 * the same reaction the death candidates tag `side=friendly`. */
export function threesDecidedMs(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  combat: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  units: any[],
): number | undefined {
  if (bracketKey(combat?.startInfo?.bracket) !== "3v3") return undefined;
  let firstMs = Infinity;
  for (const u of units) {
    if (!u.info || u.reaction !== CombatUnitReaction.Friendly) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const d of (u.deathRecords ?? []) as any[])
      firstMs = Math.min(firstMs, d.timestamp ?? Infinity);
  }
  return Number.isFinite(firstMs) ? firstMs : undefined;
}

/** The last playable instant, epoch ms: where the round is over
 * (`roundOver`, arenaLeave.ts; pipeline T490, user rulings R125 / 2026-12-03
 * / R131) — a Solo Shuffle round's ending death; elsewhere the first death
 * that is no trade (a death on each side within 5 s), in every bracket; or
 * the first leave of the arena. It was a Solo Shuffle round's ending death
 * or a 3v3's deciding FRIENDLY death, and nothing for a 2v2. The one
 * definition behind the menu cut, the owner gate's `untilS`, the
 * could-respond window's round end and crisis feasibility (codex 20-F17-01
 * #1) — and the instant the analysed round is cut at
 * (`combatUpToRoundOver`). `units` are the units whose deaths count (the
 * round's players); a leave is read off `combat.units`. */
export function playableEndMs(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  combat: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  units: any[],
): number | undefined {
  return roundOver(combat ?? { startTime: 0, endTime: Infinity }, units)?.atMs;
}

/**
 * The death that decided the round (user ruling R161, pipeline T521): the
 * lone death `roundOver` ends the round at (T490, R131 — the first death no
 * trade answered; a Solo Shuffle round's first death), its unit and its own
 * instant. Undefined when a leave ended the round or nothing did (every
 * death traded, or none). The header's "finish" link and the replay's jump
 * to the death replay it (`finishDeathPick`).
 */
export function decidingDeath(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  combat: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  units: any[],
): { unitId: string; ms: number } | undefined {
  const over = roundOver(combat ?? { startTime: 0, endTime: Infinity }, units);
  return over?.why === "death" && over.deathMs !== undefined
    ? { unitId: over.unitId, ms: over.deathMs }
    : undefined;
}

/**
 * Was a control still on when the round ended — so cut there, and its line
 * says `still on them when the round ended`? Its removal is after the round's
 * end, or the log never closed it (`noRemoved`: its end is an estimate the
 * round's end capped) and that end is not before it. A logged removal on the
 * round-ending ms itself ended it. One predicate for the incoming windows,
 * roots and disarms (`ccTrinketAnalysis`) and the outgoing chains
 * (`analyzeOutgoingCCChains` → missed-sync `endedBy=the round's end`; codex
 * 20-F19-05: an unclosed Psychic Scream the log's end capped read cut on its
 * line and not in the chain).
 */
export function stillOnAtRoundEnd(
  removeMs: number,
  noRemoved: boolean | undefined,
  roundEnd: number,
): boolean {
  return removeMs > roundEnd || (noRemoved === true && removeMs >= roundEnd);
}
