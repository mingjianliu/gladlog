import { useEffect, useState } from "react";

import type { ExportPageState } from "../../../shared/exportPage";
import type { CoachConversationView } from "../../../shared/globalCoach";
import { AnalysisDataError, loadAnalysisData } from "../analysisData";
import { bridge } from "../bridge";
import { useT } from "../i18n/LangProvider";
import { CoachShareDoc, SHARE_CSS } from "./CoachShareDoc";
import { sharedTurns } from "./share";

/** `#export-coach=<id>&names=0|1[&turn=<id>]`: the off-screen window that is
 * photographed (main/exportImage.ts). */
export function parseCoachHash(
  hash: string,
): { id: string; turnId: string | null; hide: boolean } | null {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  const id = q.get("export-coach");
  return id
    ? { id, turnId: q.get("turn"), hide: q.get("names") !== "1" }
    : null;
}

const tell = (s: ExportPageState) => {
  (window as unknown as { __gladlogExport?: ExportPageState }).__gladlogExport =
    s;
};

export function CoachSharePage({
  id,
  turnId,
  hide,
}: NonNullable<ReturnType<typeof parseCoachHash>>) {
  const { t, lang } = useT();
  const [c, setC] = useState<CoachConversationView | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        // the names of the spells would be missing from the picture for good
        await loadAnalysisData();
        const got = await bridge().coach.get(id);
        if (!got || sharedTurns(got, turnId).length === 0) return tell("error");
        if (alive) setC(got);
      } catch (e) {
        tell(e instanceof AnalysisDataError ? "no-data" : "error");
      }
    })();
    return () => {
      alive = false;
    };
  }, [id, turnId]);
  useEffect(() => {
    if (!c) return;
    let alive = true;
    void (async () => {
      await document.fonts?.ready.catch(() => undefined);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => alive && tell("ready")),
      );
    })();
    return () => {
      alive = false;
    };
  }, [c]);
  if (!c) return null;
  return (
    <>
      <style>{`html,body{background:#1d2026}${SHARE_CSS}`}</style>
      <CoachShareDoc
        conversation={c}
        turns={sharedTurns(c, turnId)}
        hide={hide}
        lang={lang}
        t={t}
      />
    </>
  );
}
