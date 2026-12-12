import { fmtTime } from "@gladlog/analysis";
import { useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { classColor } from "../data/gameConstants";
import type { CastControlSummary } from "../derive/castControl";
import type { KickDashRow } from "../derive/kickDash";
import { missedKickLabel } from "../derive/kickText";
import { spellLabel } from "../derive/spellLabel";
import { spellMessage } from "../derive/spellMessage";
import { ReportSpellIcon, SpellMessage } from "./ReportSpellIcon";
import { UnitName } from "./UnitName";

/**
 * The kick dashboard (backlog #2): logged interrupts and per-player
 * landed/juked/missed kick aggregates, with an expandable per-cast audit.
 * Same predicate as the burst ledger's "kick audit" (analyzeKickAudit); this
 * view adds the enemy side and a whole-match comparison. Each ▶ jumps to the
 * replay (the same seek pipeline as findings).
 */
export function KickDashboard({
  rows,
  castControl = null,
  onSeek,
}: {
  rows: KickDashRow[];
  /** The log recorder's own cast control (user request 2026-09-26); null =
   * not the recorder's log / streams not loaded yet — nothing is shown. */
  castControl?: CastControlSummary | null;
  onSeek?: (tSeconds: number, unitNames: string[]) => void;
}) {
  const { t, lang } = useT();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const castStrip = castControl ? (
    <CastControlStrip c={castControl} onSeek={onSeek} />
  ) : null;
  // Keep the card shell on empty data (P1-1): the feature stays discoverable
  // in short rounds with no kicks
  if (rows.length === 0)
    return (
      <div className="rpt-ledger" data-testid="kick-dash">
        <div className="rpt-ledger-head">
          <span className="rpt-ledger-title">{t("report.kickDash.title")}</span>
        </div>
        <p className="rpt-ledger-empty">{t("report.kickDash.empty")}</p>
        {castStrip}
      </div>
    );
  return (
    <div className="rpt-ledger" data-testid="kick-dash">
      <div className="rpt-ledger-head">
        <span className="rpt-ledger-title">{t("report.kickDash.title")}</span>
        {rows.some(
          (r) =>
            r.hasLoggedInterruptsAfterEnd ||
            (r.analysedEndS !== undefined &&
              r.entries.some((k) => k.atSeconds > r.analysedEndS!)),
        ) && (
          <span
            className="rpt-outside-note"
            data-testid="outside-span-totals"
            title={t("report.outsideSpan.title")}
          >
            {t("report.outsideSpan.totals")}
          </span>
        )}
      </div>
      <table className="rpt-stats">
        <thead>
          <tr>
            <th>{t("report.common.player")}</th>
            <th title={t("report.kickDash.loggedTitle")}>
              {t("report.kickDash.col.logged")}
            </th>
            <th>{t("report.kickDash.col.casts")}</th>
            <th>{t("report.kickDash.col.landed")}</th>
            <th>{t("report.kickDash.col.juked")}</th>
            <th>{t("report.kickDash.col.missed")}</th>
            <th>{t("report.kickDash.col.rate")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const expandable = r.entries.length > 0;
            const expanded = expandable && !!open[r.unitId];
            return [
              <tr
                key={r.unitId}
                className={[
                  r.reaction === "Hostile" ? "rpt-stats-enemy" : "",
                  expandable ? "rpt-stats-expandable" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onClick={
                  expandable
                    ? () => setOpen((o) => ({ ...o, [r.unitId]: !o[r.unitId] }))
                    : undefined
                }
              >
                <td>
                  <span
                    className="rpt-meter-dot"
                    style={{
                      background: classColor(r.classId),
                      borderColor: classColor(r.classId),
                    }}
                  />
                  <UnitName name={r.name} />
                  {expandable && (
                    <span className="rpt-stats-caret">
                      {expanded ? " ▾" : " ▸"}
                    </span>
                  )}
                </td>
                <td>{r.loggedInterrupts}</td>
                <td>{r.total}</td>
                <td>{r.landed}</td>
                <td>{r.juked}</td>
                <td>{r.missed}</td>
                <td className="rpt-stats-dim">
                  {r.landedRate === null
                    ? "—"
                    : `${Math.round(r.landedRate * 100)}%`}
                  {/* The notes go under the percentage, not beside it: in
                      the 1/3-width card "60%(落空含 1 次被免疫/反射)" ran into
                      the card edge. */}
                  {(r.silenced > 0 || r.refused > 0 || r.unknown > 0) && (
                    <span className="rpt-kick-note">
                      {r.silenced > 0
                        ? t("report.kickDash.silencedN", { n: r.silenced })
                        : ""}
                      {r.refused > 0
                        ? t("report.kickDash.refusedN", { n: r.refused })
                        : ""}
                      {r.unknown > 0
                        ? t("report.kickDash.unknownN", { n: r.unknown })
                        : ""}
                    </span>
                  )}
                </td>
              </tr>,
              expanded ? (
                <tr key={`${r.unitId}-d`} className="rpt-stats-detail-row">
                  <td colSpan={7}>
                    <div className="rpt-stats-detail-group">
                      {r.entries.map((k, i) => (
                        <span key={i} className="rpt-stats-detail-item">
                          <span className="rpt-stats-detail-t">
                            {fmtTime(k.atSeconds)}
                          </span>{" "}
                          <ReportSpellIcon
                            id={k.kickSpellId}
                            name={spellLabel(
                              k.kickSpellId,
                              k.kickSpellName,
                              lang,
                            )}
                          />
                          {r.analysedEndS !== undefined &&
                            k.atSeconds > r.analysedEndS && (
                              <span
                                className="rpt-outside-tag"
                                data-testid="outside-span-tag"
                                title={t("report.outsideSpan.title")}
                              >
                                {t("report.outsideSpan.tag")}
                              </span>
                            )}
                          {k.result === "landed" && (
                            <SpellMessage
                              parts={
                                spellMessage(lang, "report.kicks.landed", {
                                  spell: { name: k.interruptedSpellName ?? "" },
                                }).parts
                              }
                            />
                          )}
                          {k.result === "juked" && (
                            <SpellMessage
                              parts={
                                spellMessage(
                                  lang,
                                  k.jukedChannelStoppedAgoS !== undefined
                                    ? "report.kicks.jukedChannel"
                                    : "report.kicks.jukedFake",
                                  { spell: { name: k.jukedBySpellName ?? "" } },
                                ).parts
                              }
                            />
                          )}
                          {k.result === "silenced" &&
                            (k.openCastSpellName ? (
                              <SpellMessage
                                parts={
                                  spellMessage(
                                    lang,
                                    "report.kicks.silencedOpen",
                                    { spell: { name: k.openCastSpellName } },
                                  ).parts
                                }
                              />
                            ) : (
                              t("report.kicks.silenced")
                            ))}
                          {k.result === "missed" &&
                            ` ${missedKickLabel(k, lang)}`}
                          {k.result === "unknown" &&
                            ` ${t("report.kicks.unknown")}`}
                          {onSeek && (
                            <button
                              className="rpt-stats-detail-jump"
                              title={t("report.common.replayHere")}
                              onClick={() =>
                                onSeek(Math.max(0, k.atSeconds - 3), [r.name])
                              }
                            >
                              ▶
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              ) : null,
            ];
          })}
        </tbody>
      </table>
      {castStrip}
    </div>
  );
}

/**
 * The recorder's own cast control: hardcasts, the ones they stopped
 * themselves (median progress), kicks eaten, and the enemy kicks those stops
 * baited — the same `ownerCastCancels` facts the coach menu's kick-eaten line
 * carries. A stopped cast is not called a fake: moving stops a cast bar too;
 * only a baited kick is shown as one.
 */
function CastControlStrip({
  c,
  onSeek,
}: {
  c: CastControlSummary;
  onSeek?: (tSeconds: number, unitNames: string[]) => void;
}) {
  const { t, lang } = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="rpt-stats-detail-group" data-testid="cast-control">
      <span className="rpt-stats-detail-item rpt-cast-control-line">
        <UnitName name={c.name} />
        {t("report.castControl.line", {
          hardcasts: c.hardcasts,
          cancels: c.cancels.length,
          median:
            c.medianCancelPct !== null
              ? t("report.castControl.median", { pct: c.medianCancelPct })
              : "",
          kicked: c.kicked,
          baited: c.baitedKicks.length,
        })}
        {c.baitedKicks.length > 0 && (
          <button
            className="rpt-stats-detail-jump"
            title={t("report.castControl.expand")}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "▾" : "▸"}
          </button>
        )}
      </span>
      {open &&
        c.baitedKicks.map((b, i) => (
          <span key={i} className="rpt-stats-detail-item">
            <span className="rpt-stats-detail-t">{fmtTime(b.atSeconds)}</span>{" "}
            <UnitName name={b.kickerName} />
            <SpellMessage
              parts={
                spellMessage(lang, "report.castControl.baited", {
                  kick: { name: b.kickSpellName },
                  bait: { name: b.baitSpellName },
                }).parts
              }
            />
            {onSeek && (
              <button
                className="rpt-stats-detail-jump"
                title={t("report.common.replayHere")}
                onClick={() =>
                  onSeek(Math.max(0, b.atSeconds - 3), [c.name, b.kickerName])
                }
              >
                ▶
              </button>
            )}
          </span>
        ))}
    </div>
  );
}
