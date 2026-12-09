import { useT } from "../i18n/LangProvider";

/**
 * How to turn on Advanced Combat Logging (T581, GH #152 §13): shown in the
 * onboarding and where a match lacks it (the replay's empty state). Without
 * it the log has no positions or health, so the replay and the health curves
 * stay empty.
 */
export function AdvancedLoggingHelp() {
  const { t } = useT();
  return (
    <div className="acl-help" data-testid="acl-help">
      <p className="acl-help-title">{t("nav.acl.title")}</p>
      <ol>
        <li>{t("nav.acl.step1")}</li>
        <li>{t("nav.acl.step2")}</li>
        <li>{t("nav.acl.step3")}</li>
      </ol>
    </div>
  );
}
