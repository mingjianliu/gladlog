import { useEffect, useState } from "react";

import {
  type RoundOutcome,
  roundOutcomeOf,
  storedRoundOutcomes,
} from "../../../../shared/matchOutcome";
import { useT } from "../../i18n/LangProvider";
import type { StoredShuffle } from "../derive/types";
import { MatchReport } from "./MatchReport";
import { ReportShell } from "./ReportSkeleton";

/** Shuffle report header (P1-4): the W/L pill sequence IS the round switcher
 * (the rpt-round-tabs row has been removed); each pill reads `R{i} · W/L`,
 * with role=tab and left/right keyboard switching. */
export function ShuffleReport({
  shuffle,
  videoMatchId,
  ratingDelta = null,
  roundStats,
  onNeedRound,
  staged = false,
  skeletonTeamSizes,
  coachMarks = false,
  initialRound = 0,
  goTo = null,
  onSought,
}: {
  shuffle: StoredShuffle;
  /** The lobby's storage id — the whole recording hangs off it and is shared
   * by all 6 rounds (see the prop of the same name on MatchReport). */
  videoMatchId?: string;
  /** Rating change for the whole lobby (computed at the App layer); shown only
   * in the final round's header — rating settles when the lobby ends, so
   * showing it on an intermediate round would wrongly suggest "this round
   * gained/lost rating". */
  ratingDelta?: number | null;
  /** perf-1: W/L for the pill strip when a round is still a lazy null
   * placeholder (meta.roundStats; old rows without it degrade to a neutral
   * pill until the round loads). */
  roundStats?: Array<{
    win: boolean;
    undecided?: boolean;
    enemySpecIds?: readonly number[];
  }>;
  /** perf-1: ask the App layer to load a lazily-omitted round. */
  onNeedRound?: (roundIndex: number) => void;
  /** T93: passed through to MatchReport (fill the report in steps). */
  staged?: boolean;
  skeletonTeamSizes?: readonly number[];
  /** First-visit coach marks (T582), passed to the round's report. */
  coachMarks?: boolean;
  /** Round tab to open on (a notebook entry of a later round, GH #255 M4). */
  initialRound?: number;
  /** Go to a moment of a round, each time `nonce` changes. */
  goTo?: { round: number; tSeconds: number; nonce: number } | null;
  /** The report has gone there. */
  onSought?: () => void;
}) {
  const { t } = useT();
  const [active, setActive] = useState(() =>
    Math.min(Math.max(0, initialRound), Math.max(0, shuffle.rounds.length - 1)),
  );
  // during render, so that the seek below reaches the round it is for
  const [gone, setGone] = useState(goTo?.nonce);
  if (goTo && goTo.nonce !== gone) {
    setGone(goTo.nonce);
    if (shuffle.rounds.length > goTo.round) setActive(goTo.round);
  }
  const round = shuffle.rounds[active] ?? null;
  const roundLabel = t("report.shuffle.roundOf", {
    i: active + 1,
    n: shuffle.rounds.length,
  });
  // Lazy round placeholder: request it once per switch; when the round lands,
  // the doc object is replaced at the App layer and this re-renders.
  useEffect(() => {
    if (!round) onNeedRound?.(active);
  }, [round, active, onNeedRound]);
  const move = (delta: number) =>
    setActive((cur) =>
      Math.min(shuffle.rounds.length - 1, Math.max(0, cur + delta)),
    );
  // A loaded round, for the facts every round of the lobby shares.
  const known = shuffle.rounds.find((r) => r != null) ?? null;
  // the one round reading (B290 review 2): a loaded round by its teams, a
  // placeholder by its stored row; an undecided round is neither
  const stored = storedRoundOutcomes({ roundStats }).rounds;
  const outcomeOf = (
    r: StoredShuffle["rounds"][number] | null,
    i: number,
  ): RoundOutcome | null => (r ? roundOutcomeOf(r) : (stored[i] ?? null));
  return (
    <div className="rpt-shuffle">
      <ShuffleHead
        roundCount={shuffle.rounds.length}
        result={shuffle.result}
        outcomes={shuffle.rounds.map((r, i) => outcomeOf(r, i))}
        active={active}
        onSelect={setActive}
        onMove={move}
      />
      {/* key={round.id} is deliberately omitted (fix round 2, revised after
          review): a full remount would also reset `view` (you finish a round
          in the replay tab and get thrown back to the report tab) and would
          destroy and rebuild the <video> element for the recording shared via
          videoMatchId on every round switch (all 6 rounds share the lobby
          recording, so switching should be a seek, not a reload/flicker). The
          only state that actually goes stale across rounds is timeRange and
          winAi — both moved inside MatchReport and reset individually when
          matchId changes (see the prevMatchIdRef effect in that file), so
          there is no need to blow away the whole subtree via a key change. */}
      {round ? (
        <MatchReport
          source={round}
          roundLabel={roundLabel}
          matchId={round.id}
          videoMatchId={videoMatchId}
          coachScope={
            videoMatchId
              ? { kind: "round", matchId: videoMatchId, roundIndex: active }
              : undefined
          }
          externalSeek={
            goTo?.round === active ? { ...goTo, unitNames: [] } : null
          }
          onSought={onSought}
          staged={staged}
          skeletonTeamSizes={skeletonTeamSizes}
          coachMarks={coachMarks}
          ratingDelta={
            active === shuffle.rounds.length - 1 ? ratingDelta : null
          }
        />
      ) : (
        <ReportShell
          facts={{
            result: OUTCOME_RESULT[stored[active] ?? "undecided"],
            bracket: known?.bracket ?? "Rated Solo Shuffle",
            zoneId: known?.zoneId ?? "",
            startTime: 0,
            endTime: null,
          }}
          roundLabel={roundLabel}
          teamSizes={skeletonTeamSizes ?? [3, 3]}
          status={t("report.shell.loadingRound")}
        />
      )}
    </div>
  );
}

/** The lobby line: title + the W/L pill strip that is the round switcher.
 * Without onSelect it is the same strip as a still picture - the loading
 * shell draws it from the list row before the match is read (T93). */
/** A round outcome as a report header's result text ("" = none said). */
export const OUTCOME_RESULT: Record<RoundOutcome, string> = {
  win: "Win",
  loss: "Loss",
  undecided: "",
};

export function ShuffleHead({
  roundCount,
  result,
  outcomes,
  active,
  onSelect,
  onMove,
}: {
  roundCount: number;
  result: string;
  /** Per round: won, lost, undecided (the log names no winner), or null
   * while the round is not loaded and nothing is stored. */
  outcomes: Array<RoundOutcome | null>;
  active: number;
  onSelect?: (i: number) => void;
  onMove?: (delta: number) => void;
}) {
  const { t } = useT();
  // The lobby-level `result` reads "Lose" on a 3-3 lobby whose rating went
  // up; the rounds are the record, so once every round is known they are
  // what the title prints.
  // An undecided round counts on neither side (3W / 2L / 1 undecided reads
  // 3-2, B290 review 2).
  const won = outcomes.filter((o) => o === "win").length;
  const lost = outcomes.filter((o) => o === "loss").length;
  const record =
    outcomes.length > 0 && outcomes.every((o) => o !== null)
      ? `${won}-${lost}`
      : result;
  return (
    <div className="rpt-shuffle-head">
      <span className="rpt-shuffle-title">
        {t("report.shuffle.title", { n: roundCount, result: record })}
      </span>
      <span className="rpt-shuffle-seq" role="tablist">
        {outcomes.map((o, i) => {
          const win = o === "win" ? true : o === "loss" ? false : null;
          return (
            <i
              key={i}
              role="tab"
              aria-selected={i === active}
              aria-label={`${t("report.shuffle.round", { i: i + 1 })}${
                win == null
                  ? ""
                  : t(win ? "report.shuffle.won" : "report.shuffle.lost")
              }`}
              tabIndex={i === active ? 0 : -1}
              className={[
                "rpt-shuffle-pill",
                win == null ? "" : win ? "w" : "l",
                i === active ? "cur" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onClick={onSelect ? () => onSelect(i) : undefined}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") onMove?.(-1);
                else if (e.key === "ArrowRight") onMove?.(1);
              }}
              title={t("report.shuffle.round", { i: i + 1 })}
              style={onSelect ? { cursor: "pointer" } : undefined}
            >
              {/* UI review 2026-08-21 #4: under 640px of container width
                  the pills collapse to the round number (CSS swaps the two
                  spans); the full label stays in aria-label/title. */}
              <span className="rpt-shuffle-pill-full">
                R{i + 1}
                {win == null
                  ? ""
                  : t(
                      win
                        ? "report.shuffle.pillWin"
                        : "report.shuffle.pillLoss",
                    )}
              </span>
              <span className="rpt-shuffle-pill-short" aria-hidden="true">
                {i + 1}
              </span>
            </i>
          );
        })}
      </span>
    </div>
  );
}
