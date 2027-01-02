import type { CoachScope } from "../../../shared/globalCoach";
import { useT } from "../i18n/LangProvider";
import { useCoach } from "./coachContext";
import { SpeechIcon } from "./icons";

/** In a report: ask about what is on screen. */
export function AskCoachButton({ scope }: { scope: CoachScope }) {
  const { t } = useT();
  const { open } = useCoach();
  return (
    <button
      type="button"
      className="coach-ask-here"
      onClick={() => open({ scope })}
    >
      <SpeechIcon />
      {t(scope.kind === "round" ? "coach.askRound" : "coach.askMatch")}
    </button>
  );
}
