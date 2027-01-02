import { useEffect, useRef, useState } from "react";

import type { CoachConversationView } from "../../../shared/globalCoach";
import { loadAnalysisData } from "../analysisData";
import { bridge } from "../bridge";
import { useT } from "../i18n/LangProvider";
import { useAnalysisDataEpoch } from "../report/components/useAnalysisData";
import { CoachShareDoc, SHARE_CSS, type ShareDetails } from "./CoachShareDoc";
import { sharedTurns, shareMarkdown } from "./share";
import { shareHtml } from "./shareHtml";

type Format = "png" | "html" | "text";
const SAVE = {
  png: "coach.share.saveImage",
  html: "coach.share.saveHtml",
  text: "coach.share.copy",
} as const;

export function ShareDialog({
  conversation: c,
  onClose,
}: {
  conversation: CoachConversationView;
  onClose: () => void;
}) {
  const { t, lang } = useT();
  useAnalysisDataEpoch(); // the preview again once the spell names are in
  const answered = sharedTurns(c, null);
  const [format, setFormat] = useState<Format>("png");
  const [hide, setHide] = useState(true);
  const [whole, setWhole] = useState(false);
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">(
    "idle",
  );
  const box = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const d = box.current;
    // jsdom has the element without its methods
    if (d?.showModal) d.showModal();
    else d?.setAttribute("open", "");
  }, []);
  const turnId = whole ? null : (answered.at(-1)?.id ?? null);
  const turns = sharedTurns(c, turnId);

  const save = async () => {
    setState("busy");
    try {
      // what is saved keeps whatever names it was saved with
      await loadAnalysisData();
      let saved: unknown = true;
      if (format === "text")
        await navigator.clipboard.writeText(
          shareMarkdown(c, turns, { hide, lang, t }),
        );
      else if (format === "png")
        saved = await bridge().coach.exportImage({ id: c.id, turnId, hide });
      else {
        const details: ShareDetails = {};
        for (const turn of turns)
          if (turn.moments)
            details[turn.id] = await bridge().coach.details(c.id, turn.id);
        saved = await bridge().app.saveTextFile({
          defaultName: "gladlog-coach.html",
          ext: "html",
          text: await shareHtml({
            conversation: c,
            turns,
            hide,
            lang,
            t,
            details,
          }),
        });
      }
      // null: the save dialog was cancelled
      setState(saved ? "done" : "idle");
    } catch {
      setState("failed");
    }
  };
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setState("idle");
  };

  return (
    <dialog
      ref={box}
      className="coach-share"
      aria-labelledby="coach-share-title"
      onClose={onClose}
      onClick={(e) => e.target === box.current && onClose()}
    >
      <style>{SHARE_CSS}</style>
      <div className="coach-share-body">
        <div
          className="coach-share-preview"
          role="img"
          aria-label={t("coach.share.preview")}
        >
          <CoachShareDoc
            conversation={c}
            turns={turns}
            hide={hide}
            lang={lang}
            t={t}
          />
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h2 id="coach-share-title">{t("coach.share.title")}</h2>
          <fieldset>
            <legend>{t("coach.share.as")}</legend>
            {(["png", "html", "text"] as const).map((f) => (
              <label key={f}>
                <input
                  type="radio"
                  name="coach-share-format"
                  checked={format === f}
                  onChange={() => change(setFormat)(f)}
                />
                <span>
                  {t(`coach.share.${f}`)}
                  <small>{t(`coach.share.${f}Hint`)}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <label>
            <input
              type="checkbox"
              checked={hide}
              aria-describedby={hide ? "coach-share-hide-hint" : undefined}
              onChange={(e) => change(setHide)(e.target.checked)}
            />
            {t("coach.share.hide")}
          </label>
          {hide && (
            <p id="coach-share-hide-hint" className="coach-note">
              {t("coach.share.hideHint")}
            </p>
          )}
          {answered.length > 1 && (
            <label>
              <input
                type="checkbox"
                checked={whole}
                onChange={(e) => change(setWhole)(e.target.checked)}
              />
              {t("coach.share.whole", { n: answered.length })}
            </label>
          )}
          <p className="coach-note" role="status">
            {state === "done" &&
              t(format === "text" ? "coach.share.copied" : "coach.share.saved")}
            {state === "failed" && t("coach.share.failed")}
          </p>
          <div>
            <button
              type="submit"
              className="coach-primary"
              disabled={state === "busy"}
            >
              {t(SAVE[format])}
            </button>
            <button type="button" onClick={onClose}>
              {t("coach.share.cancel")}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
