import type { RefObject } from "react";

import { useT } from "../i18n/LangProvider";

export function CoachComposer({
  draft,
  setDraft,
  first,
  scopes,
  scope,
  setScope,
  answering,
  onSend,
  onStop,
  inputRef,
}: {
  draft: string;
  setDraft: (s: string) => void;
  /** Nothing has been asked in this conversation. */
  first: boolean;
  scopes: { key: string; label: string }[];
  scope: string;
  setScope: (key: string) => void;
  answering: boolean;
  onSend: () => void;
  onStop: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const { t } = useT();
  return (
    <form
      className="coach-composer"
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
    >
      <textarea
        ref={inputRef}
        rows={2}
        aria-label={t("coach.ask.label")}
        placeholder={t(first ? "coach.ask.first" : "coach.ask.placeholder")}
        value={draft}
        maxLength={4000}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          // Enter also picks a word in a Chinese input method
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing)
            return;
          e.preventDefault();
          if (!answering) onSend();
        }}
      />
      <div>
        <label>
          {t("coach.scope.label")}
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            {scopes.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {answering ? (
          <button type="button" className="coach-stop" onClick={onStop}>
            {t("coach.stop")}
          </button>
        ) : (
          <button
            type="submit"
            className="coach-primary"
            disabled={!draft.trim()}
          >
            {t("coach.send")}
          </button>
        )}
      </div>
    </form>
  );
}
