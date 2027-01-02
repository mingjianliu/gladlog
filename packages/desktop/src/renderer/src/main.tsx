/* eslint-disable simple-import-sort/imports -- styles.css loads after the components it overrides (the sorter would hoist this side-effect import and change the CSS cascade) */
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { CoachSharePage, parseCoachHash } from "./coach/CoachSharePage";
import { LangProvider } from "./i18n/LangProvider";
import { ExportReportPage, parseExportHash } from "./report/ExportReportPage";
import "./styles.css";

if (import.meta.env.VITE_FIXTURE_MODE) {
  const { installFixtureBridge } = await import("./fixtureBridge");
  installFixtureBridge();
}

// C3 image export: an offscreen window arrives with `#export-report=<id>` →
// render only the export page
const exportReq = parseExportHash(window.location.hash);
const coachReq = parseCoachHash(window.location.hash);

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {exportReq ? (
      // Off-screen export window: follow the saved language, never ask.
      <LangProvider firstRunPicker={false}>
        <ExportReportPage
          matchId={exportReq.matchId}
          roundSeq={exportReq.roundSeq}
          range={exportReq.range}
        />
      </LangProvider>
    ) : coachReq ? (
      <LangProvider firstRunPicker={false}>
        <CoachSharePage {...coachReq} />
      </LangProvider>
    ) : (
      <LangProvider>
        <App />
      </LangProvider>
    )}
  </React.StrictMode>,
);
