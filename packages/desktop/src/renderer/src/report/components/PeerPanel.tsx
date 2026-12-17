import type { peerMedallionWindows } from "@gladlog/analysis";
import { useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { roundClock } from "../derive/roundClock";
import { inspectPeers } from "../derive/roundInspector";
import { spellLabel } from "../derive/spellLabel";
import type { ReportSource } from "../derive/types";
import { useRoundPanel } from "./useRoundPanel";

type Windows = ReturnType<typeof peerMedallionWindows>;

export function PeerPanel({
  source,
  append,
  jump,
}: {
  source: ReportSource;
  append?: (message: string) => void;
  jump?: (atSeconds: number, playerId?: string) => void;
}) {
  const { lang, t } = useT();
  const [open, setOpen] = useState(true);
  const [selection, setSelection] = useState<number>();
  const { data: evidence } = useRoundPanel(source, inspectPeers, open);
  const windows = evidence === null ? null : evidence?.windows;
  const active =
    windows?.find((window) => window.atSeconds === selection) ??
    windows?.find((window) => window.observedPress !== null) ??
    windows?.[0];
  const label = (window: Windows[number]) =>
    `${window.atSeconds.toFixed(1)}s · ${spellLabel(window.control.spellId, window.control.spellName, lang)}`;
  const role =
    active?.role === "healer"
      ? t("report.state.PeerPanel.heal")
      : t("report.state.PeerPanel.other");
  const hp =
    active &&
    t("report.state.PeerPanel.hp", {
      own: active.ownHp,
      team: active.partyMinHp,
    });
  const observedPress = active?.observedPress;
  const action = observedPress
    ? t("report.state.PeerPanel.cast", {
        time: roundClock(observedPress.atSeconds),
      })
    : t("report.state.PeerPanel.unobserved");
  const band =
    active?.reference?.partyHealth === "atMost60"
      ? t("report.state.PeerPanel.lower")
      : active?.reference?.partyHealth === "over60"
        ? t("report.state.PeerPanel.upper")
        : t("report.state.PeerPanel.allHealth");
  const rate = active?.reference
    ? t("report.state.PeerPanel.rate", {
        rate: active.reference.ratePct,
        band: active.reference.sampleBand,
        rating: active.reference.minimumPersonalRating,
      })
    : t("report.state.PeerPanel.insufficient");
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{t("report.state.PeerPanel.title")}</summary>
      <p>{t("report.state.PeerPanel.limits")}</p>
      {windows === undefined && open && (
        <p role="status">{t("report.state.PeerPanel.loading")}</p>
      )}
      {windows === null && (
        <p role="status">{t("report.state.PeerPanel.error")}</p>
      )}
      {windows?.length === 0 && <p>{t("report.state.PeerPanel.empty")}</p>}
      {active && windows && (
        <div>
          <label>
            {t("report.state.PeerPanel.select")}
            <select
              value={active.atSeconds}
              onChange={(event) =>
                setSelection(Number(event.currentTarget.value))
              }
            >
              {windows.map((window) => (
                <option value={window.atSeconds} key={window.atSeconds}>
                  {label(window)}
                </option>
              ))}
            </select>
          </label>
          <div>
            {role} · {hp}
          </div>
          <div>{action}</div>
          {jump && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                className="rpt-btn"
                type="button"
                onClick={() => jump(active.atSeconds, evidence?.ownerId)}
              >
                {t("report.state.PeerPanel.jumpWindow")}
              </button>
              {observedPress && (
                <button
                  className="rpt-btn"
                  type="button"
                  onClick={() =>
                    jump(observedPress.atSeconds, evidence?.ownerId)
                  }
                >
                  {t("report.state.PeerPanel.jumpPress")}
                </button>
              )}
            </div>
          )}
          {active.reference && <div>{band}</div>}
          <div>{rate}</div>
          {append && active.reference && (
            <button
              type="button"
              data-testid="append-peers"
              onClick={() =>
                append(
                  [
                    `${t("report.state.PeerPanel.draft")} · ${label(active)} · ${role} · ${hp ?? ""}`,
                    action,
                    `${band} · ${rate}`,
                    t("report.state.PeerPanel.limits"),
                    t("report.state.PeerPanel.ask"),
                  ].join("\n"),
                )
              }
            >
              {t("report.state.PeerPanel.append")}
            </button>
          )}
        </div>
      )}
    </details>
  );
}
