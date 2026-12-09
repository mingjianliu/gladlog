import { useState } from "react";

import type { CleanupSummary } from "../../../main/libraryCleanup";
import { bridge } from "../bridge";
import { useT } from "../i18n/LangProvider";

/** 1,234,567 → "1.2 MB". */
export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/**
 * Settings → Storage (T642, GH #152 §19, ruling R202): how big the match
 * library is, how much of it is raw logs (always kept), and a cleanup of the
 * data the app can rebuild. "Check" plans (sizes only); "Free up" runs the
 * cleanup, which main re-plans itself.
 */
export function StorageCleanup() {
  const { t } = useT();
  const [plan, setPlan] = useState<CleanupSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{
    removed: number;
    freedBytes: number;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await fn();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const check = () =>
    run(async () => {
      setDone(null);
      setPlan(await bridge().matches.cleanupPlan());
    });
  const clean = () =>
    run(async () => {
      const r = await bridge().matches.cleanupRun();
      setDone(r);
      setPlan(await bridge().matches.cleanupPlan());
    });
  return (
    <section className="dash-card" data-testid="storage-cleanup">
      <span className="settings-group-head">
        <span className="rpt-card-label">{t("settings.group.storage")}</span>
      </span>
      <p className="settings-storage-note">{t("settings.storage.note")}</p>
      {plan && (
        <p className="settings-storage-summary" data-testid="storage-summary">
          {t("settings.storage.summary", {
            total: fmtBytes(plan.libraryBytes),
            raw: fmtBytes(plan.rawBytes),
            free: fmtBytes(plan.totalBytes),
            n: plan.count,
          })}
        </p>
      )}
      {done && (
        <p className="settings-storage-summary" data-testid="storage-done">
          {done.removed > 0
            ? t("settings.storage.done", {
                freed: fmtBytes(done.freedBytes),
                n: done.removed,
              })
            : t("settings.storage.nothing")}
        </p>
      )}
      {failed && (
        <p className="settings-saved-failed">{t("settings.storage.failed")}</p>
      )}
      <span className="settings-actions">
        <button type="button" disabled={busy} onClick={() => void check()}>
          {t("settings.storage.check")}
        </button>
        {plan && plan.count > 0 && (
          <button type="button" disabled={busy} onClick={() => void clean()}>
            {t("settings.storage.run", { free: fmtBytes(plan.totalBytes) })}
          </button>
        )}
      </span>
    </section>
  );
}
