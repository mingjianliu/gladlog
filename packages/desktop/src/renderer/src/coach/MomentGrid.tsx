import { useMemo, useState } from "react";

import type {
  CoachLedger,
  CoachMoment,
  CoachRound,
} from "../../../shared/globalCoach";
import { formatDateTime } from "../i18n/format";
import { useT } from "../i18n/LangProvider";
import { SPEC_NAMES_ZH } from "../report/data/specNames";
import { clock, useCoachText, WHEN } from "./coachText";

const ROWS = 12;

type Placed = CoachMoment & { round: CoachRound };

/** The moments of an answer: a row per match, a cell per round, the number
 * of moments in it. A cell opens its first moment. */
export function MomentGrid({
  moments,
  ledger,
  inLibrary,
  onOpen,
}: {
  moments: readonly CoachMoment[];
  ledger: CoachLedger;
  inLibrary: (matchId: string) => boolean;
  onOpen: (round: CoachRound, tS: number) => void;
}) {
  const { t, lang } = useT();
  const text = useCoachText(ledger);
  const [at, setAt] = useState<number | null>(null);
  const [all, setAll] = useState(false);

  // the newest match first, then in the order they happened
  const placed = useMemo(
    () =>
      moments
        .flatMap((m): Placed[] => {
          const round = ledger.rounds[m.r - 1];
          return round ? [{ ...m, round }] : [];
        })
        .sort(
          (a, b) =>
            b.round.matchStartMs - a.round.matchStartMs ||
            a.round.roundIndex - b.round.roundIndex ||
            a.tS - b.tS,
        ),
    [moments, ledger],
  );
  const rows = useMemo(() => {
    const byMatch = new Map<string, { round: CoachRound; cells: number[][] }>();
    placed.forEach((m, i) => {
      const row = byMatch.get(m.round.matchId) ?? {
        round: m.round,
        cells: Array.from({ length: m.round.roundsInMatch }, () => []),
      };
      row.cells[m.round.roundIndex]?.push(i);
      byMatch.set(m.round.matchId, row);
    });
    return [...byMatch.values()];
  }, [placed]);
  if (placed.length === 0) return null;

  const columns = Math.max(...rows.map((r) => r.cells.length));
  const shown = all ? rows : rows.slice(0, ROWS);
  const open = (i: number) => {
    const m = placed[i]!;
    setAt(i);
    onOpen(m.round, m.tS);
  };
  const spec = (r: CoachRound) =>
    (lang === "zh" && r.spec ? SPEC_NAMES_ZH[r.spec] : r.spec) ?? "";
  const when = (r: CoachRound) => formatDateTime(r.matchStartMs, lang, WHEN);
  const step = (by: number) => {
    for (let i = at! + by; i >= 0 && i < placed.length; i += by)
      if (inLibrary(placed[i]!.round.matchId)) return open(i);
  };

  return (
    <div className="coach-moments">
      <div
        className="coach-grid"
        style={{ "--rounds": columns } as React.CSSProperties}
      >
        {columns > 1 && (
          <>
            <span className="coach-grid-head">{t("coach.grid.rounds")}</span>
            {Array.from({ length: columns }, (_, i) => (
              <span key={i} className="coach-grid-head coach-grid-no">
                {i + 1}
              </span>
            ))}
          </>
        )}
        {shown.map(({ round, cells }) => {
          const here = inLibrary(round.matchId);
          return [
            <span key={round.matchId} className="coach-grid-match">
              {spec(round)}
              <span>{when(round)}</span>
            </span>,
            ...Array.from({ length: columns }, (_, i) => {
              const hits = cells[i] ?? [];
              const key = `${round.matchId}#${i}`;
              if (hits.length === 0)
                return (
                  <span
                    key={key}
                    className={
                      i < cells.length ? "coach-cell" : "coach-cell is-none"
                    }
                  />
                );
              return (
                <button
                  key={key}
                  type="button"
                  className={`coach-cell is-hit${at !== null && hits.includes(at) ? " is-open" : ""}`}
                  data-heat={Math.min(3, hits.length)}
                  disabled={!here}
                  title={here ? undefined : t("coach.grid.gone")}
                  aria-label={t("coach.grid.cell", {
                    spec: spec(round),
                    when: when(round),
                    i: i + 1,
                    n: hits.length,
                    t: clock(placed[hits[0]!]!.tS),
                  })}
                  onClick={() => open(hits[0]!)}
                >
                  {hits.length}
                </button>
              );
            }),
          ];
        })}
      </div>
      {shown.length < rows.length && (
        <button
          type="button"
          className="coach-quiet coach-grid-more"
          onClick={() => setAll(true)}
        >
          {t("coach.grid.more", { n: rows.length - shown.length })}
        </button>
      )}
      {at === null ? (
        <p className="coach-note">
          {t("coach.grid.caption", {
            n: placed.length,
            rounds: new Set(placed.map((m) => m.r)).size,
          })}
        </p>
      ) : (
        <div className="coach-moment" aria-live="polite">
          <p>
            <b>{clock(placed[at]!.tS)}</b> {text(placed[at]!.label)}
          </p>
          <div>
            <button type="button" disabled={at === 0} onClick={() => step(-1)}>
              {t("coach.grid.prev")}
            </button>
            <button
              type="button"
              disabled={at === placed.length - 1}
              onClick={() => step(1)}
            >
              {t("coach.grid.next")}
            </button>
            <span className="coach-note">
              {t("coach.grid.at", { i: at + 1, n: placed.length })}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
