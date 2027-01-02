import { useEffect, useRef } from "react";

import type {
  CoachConversationView,
  CoachProgress,
  CoachRound,
  CoachTurn,
} from "../../../shared/globalCoach";
import type { MessageKey } from "../../../shared/i18n";
import { useT } from "../i18n/LangProvider";
import { renderMarkdown } from "../report/derive/markdown";
import { useCoachText } from "./coachText";
import { MomentGrid } from "./MomentGrid";

const IDEAS: MessageKey[] = [
  "coach.idea.breaks",
  "coach.idea.dodge",
  "coach.idea.defensive",
];

export function CoachThread({
  conversation,
  progress,
  inLibrary,
  onOpenMoment,
  onRetry,
  onIdea,
}: {
  conversation: CoachConversationView | null;
  progress: CoachProgress | null;
  inLibrary: (matchId: string) => boolean;
  onOpenMoment: (round: CoachRound, tS: number) => void;
  onRetry: (turn: CoachTurn) => void;
  onIdea: (question: string) => void;
}) {
  const { t } = useT();
  const text = useCoachText(
    conversation?.ledger ?? { rounds: [], players: [], me: [] },
  );
  // A new question, and its answer when it comes, start at the top: an answer
  // is read from its first line, which is the result.
  const last = useRef<HTMLElement | null>(null);
  const turns = conversation?.turns ?? [];
  const status = turns.at(-1)?.status;
  useEffect(() => {
    last.current?.scrollIntoView?.({ block: "start" });
  }, [conversation?.id, turns.length, status]);

  if (turns.length === 0)
    return (
      <div className="coach-thread coach-empty">
        <h2>{t("coach.empty.title")}</h2>
        <p>{t("coach.empty.text")}</p>
        <ul>
          {IDEAS.map((k) => (
            <li key={k}>
              <button type="button" onClick={() => onIdea(t(k))}>
                {t(k)}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );

  return (
    <div className="coach-thread">
      {turns.map((turn, i) => (
        <article
          key={turn.id}
          ref={i === turns.length - 1 ? last : undefined}
          className="coach-turn"
        >
          <p className="coach-question">{text(turn.question)}</p>
          {turn.status === "pending" && (
            <p className="coach-progress" role="status">
              {t(`coach.progress.${progress?.phase ?? "loading"}`, {
                n: progress?.step ?? 1,
              })}
            </p>
          )}
          {turn.answer && renderMarkdown(turn.answer, text)}
          {turn.moments && conversation && (
            <MomentGrid
              moments={turn.moments}
              ledger={conversation.ledger}
              inLibrary={inLibrary}
              onOpen={onOpenMoment}
            />
          )}
          {turn.status === "done" &&
            turn.coverage &&
            turn.coverage.matches > 0 && (
              <p className="coach-note coach-covered">
                {t("coach.covered", {
                  matches: turn.coverage.matches,
                  rounds: turn.coverage.rounds,
                })}
                {turn.coverage.logMatches < turn.coverage.matches &&
                  ` ${t("coach.coveredLog", { n: turn.coverage.logMatches })}`}
                {turn.coverage.missing > 0 &&
                  ` ${t("coach.coveredMissing", { n: turn.coverage.missing })}`}
              </p>
            )}
          {(turn.status === "failed" || turn.status === "stopped") && (
            <div className="coach-failed" role="status">
              <p>
                {turn.status === "stopped"
                  ? t("coach.stopped")
                  : (turn.error ?? t("coach.failed.interrupted"))}
              </p>
              {i === turns.length - 1 && (
                <button type="button" onClick={() => onRetry(turn)}>
                  {t("coach.retry")}
                </button>
              )}
            </div>
          )}
        </article>
      ))}
    </div>
  );
}
