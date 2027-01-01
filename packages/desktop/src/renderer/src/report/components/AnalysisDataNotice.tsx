import { useT } from "../../i18n/LangProvider";
import { reloadWindow } from "../../reloadWindow";
import { useAnalysisDataState } from "./useAnalysisData";

/** The way back from a failed load (analysisData.ts). Gone once the tables
 * came in after all: an old failure message may still stand beside it. */
export function ReloadWindowButton() {
  const { t } = useT();
  if (useAnalysisDataState() !== "failed") return null;
  return (
    <button
      type="button"
      className="rpt-btn"
      data-testid="data-reload"
      onClick={() => reloadWindow()}
    >
      {t("report.data.reload")}
    </button>
  );
}

/**
 * Says that the spell / talent data could not be loaded, and offers the way
 * back. Nothing while it loads or once it is in. `brief`: beside a button it
 * disables; without it, over the page whose readings may be wrong.
 */
export function AnalysisDataNotice({ brief }: { brief?: boolean }) {
  const { t, lang } = useT();
  if (useAnalysisDataState() !== "failed") return null;
  return (
    <div className="rpt-data-notice" role="alert" data-testid="data-notice">
      <p>
        {t("report.data.failed")}
        {/* a space between sentences in English, none in Chinese */}
        {!brief && (lang === "en" ? " " : "") + t("report.data.failedPage")}
      </p>
      <ReloadWindowButton />
      {!brief && <small>{t("report.data.reloadHint")}</small>}
    </div>
  );
}
