import {
  combatUpToRoundOver,
  ensureAnalysisData,
  peerMedallionWindows,
} from "@gladlog/analysis";
import { CombatUnitReaction } from "@gladlog/parser-compat";
import { useEffect, useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { toLegacySafe } from "../derive/legacySource";
import { roundClock } from "../derive/roundClock";
import { sourceMemo } from "../derive/sourceMemo";
import { spellLabel } from "../derive/spellLabel";
import type { ReportSource } from "../derive/types";

type Windows = ReturnType<typeof peerMedallionWindows>;

export function PeerPanel({
  source,
  append,
}: {
  source: ReportSource;
  append?: (message: string) => void;
}) {
  const { lang, t } = useT();
  const [open, setOpen] = useState(true);
  const [selection, setSelection] = useState<number>();
  const [result, setResult] = useState<{
    source: ReportSource;
    windows: Windows | null;
  }>();

  useEffect(() => {
    if (!open) return;
    let current = true;
    void ensureAnalysisData()
      .then(() => {
        if (!current) return;
        const windows = sourceMemo(source, "peer-medallion", () => {
          const combat = combatUpToRoundOver(toLegacySafe(source));
          if (!combat) return [];
          const players = Object.values(combat.units).filter(
            (unit) => unit.info,
          );
          const friends = players.filter(
            (unit) => unit.reaction === CombatUnitReaction.Friendly,
          );
          const enemies = players.filter(
            (unit) => unit.reaction === CombatUnitReaction.Hostile,
          );
          const owner = friends.find((unit) => unit.id === combat.playerId);
          return owner
            ? peerMedallionWindows(combat, friends, enemies, owner)
            : [];
        });
        setResult({ source, windows });
      })
      .catch(() => {
        if (current) setResult({ source, windows: null });
      });
    return () => {
      current = false;
    };
  }, [open, source]);

  const windows = result?.source === source ? result.windows : undefined;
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
  const action = active?.observedPress
    ? t("report.state.PeerPanel.cast", {
        time: roundClock(active.observedPress.atSeconds),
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
