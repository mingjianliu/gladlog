import {
  ROUND_RISK_HORIZON_SECONDS,
  ROUND_RISK_LOCATE_SECONDS,
  roundRiskHealth,
} from "@gladlog/analysis";
import { useEffect, useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { roundClock } from "../derive/roundClock";
import type { inspectRound } from "../derive/roundInspector";

type InspectedRound = Awaited<ReturnType<typeof inspectRound>>;
type Replay = Pick<InspectedRound, "start" | "duration" | "deaths" | "players" | "riskAt"> & {
  at(second: number, mode: "live"): { units: Parameters<typeof roundRiskHealth>[0] };
};
type Row = {
  second: number;
  scores: (number | null)[];
  health: ReturnType<typeof roundRiskHealth>;
};
const series = new WeakMap<Replay, Row[]>();

function riskRow(replay: Replay, second: number): Row {
  const ms = replay.start + Math.round(second * 1000);
  return {
    second,
    scores: replay.riskAt(second),
    health: roundRiskHealth(replay.at(second, "live").units, ms),
  };
}

function peakOf(rows: Row[], value: (row: Row) => number | null) {
  let peak: { second: number; value: number } | undefined;
  for (const row of rows) {
    const score = value(row);
    if (score !== null && (!peak || score > peak.value))
      peak = { second: row.second, value: score };
  }
  return peak;
}

/** Read past-only snapshots in short slices. Don't block scrubbing, and drop
 * unfinished work if the dialog closes or the report changes. */
export function RoundRiskPanel({
  replay,
  at,
  index,
  choose,
  seek,
  append,
}: {
  replay: Replay;
  at: number;
  index: number;
  choose: (i: number) => void;
  seek: (s: number) => void;
  append?: (text: string) => void;
}) {
  const { t } = useT();
  const [read, setRead] = useState<{ replay: Replay; rows: Row[] | null }>();
  useEffect(() => {
    if (series.has(replay)) return;
    let handle = 0;
    const result: Row[] = [];
    const stop = replay.deaths[0]?.t ?? replay.duration;
    const step = Math.max(0.5, Math.ceil(stop / 900) / 2);
    function batch() {
      const start = performance.now();
      try {
        while (result.length * step < stop) {
          const second = result.length * step;
          result.push(riskRow(replay, second));
          if (performance.now() - start > 8) {
            handle = requestAnimationFrame(batch);
            return;
          }
        }
        series.set(replay, result);
        setRead({ replay, rows: result });
      } catch {
        setRead({ replay, rows: null });
      }
    }
    handle = requestAnimationFrame(batch);
    return () => cancelAnimationFrame(handle);
  }, [replay]);
  const rows = read?.replay === replay ? read.rows : series.get(replay);
  if (rows === null) return <p role="status">{t("report.state.error")}</p>;
  if (!rows) return <p role="status">{t("report.state.loading")}</p>;
  const death = replay.deaths[0];
  const stop = death?.t ?? replay.duration;
  const model = (row: Row) => row.scores[index] ?? null;
  const baseline = (row: Row) => row.health[index]?.baseline ?? null;
  const paired = rows.filter((row) => model(row) !== null && baseline(row) !== null);
  const peak = peakOf(paired, model);
  const low = peakOf(paired, baseline);
  const current = rows.find((row) => row.second === at) ?? riskRow(replay, at);
  const score = model(current);
  const format = (score: number | null) =>
    score === null ? "—" : (score * 100).toFixed(2);
  const hpAt = (reading: Row["health"][number]) =>
    `${t(`report.risk.${reading.state}`)}${reading.ageMs === null ? "" : ` · ${(reading.ageMs / 1000).toFixed(3)}s`}`;
  const x = (s: number) => stop <= 0 ? 0 : Math.min(600, (600 * s) / stop);
  const path = (value: (row: Row) => number | null) =>
    rows.map((row, i) => {
      const v = value(row);
      if (v === null) return "";
      const draw = i > 0 && value(rows[i - 1]) !== null ? "L" : "M";
      return `${draw}${x(row.second)},${94 - 86 * v}`;
    }).join(" ");
  const jump = (label: string, point: ReturnType<typeof peakOf>, hp = false) =>
    point && (
      <button className="rpt-btn" type="button" onClick={() => seek(point.second)}>
        {label} · {roundClock(point.second)}s · {hp ? `${format(1 - point.value)}%` : format(point.value)}
      </button>
    );
  const early = paired.filter(({ second }) =>
    stop - second >= ROUND_RISK_LOCATE_SECONDS &&
    stop - second <= ROUND_RISK_HORIZON_SECONDS,
  );
  const terminal = paired.filter(({ second }) => stop - second < ROUND_RISK_LOCATE_SECONDS);
  return (
    <section data-testid="risk-panel">
      <div className="round-risk-header">
        <strong>{t("report.state.riskLabel")}</strong>
        {jump(t("report.state.peak"), peak)}
        {jump(t("report.risk.lowest"), low, true)}
      </div>
      {!peak && <p>{t("report.risk.noPair")}</p>}
      <button
        type="button"
        className="round-risk-chart"
        aria-label={t("report.state.seekGraph")}
        disabled={stop <= 0}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (!e.detail || !rect.width) {
            if (peak) seek(peak.second);
            return;
          }
          seek(
            Math.max(
              0,
              Math.min(
                stop,
                Math.round(
                  ((e.clientX - rect.left) * stop * 1000) / rect.width,
                ) / 1000,
              ),
            ),
          );
        }}
      >
        <svg
          viewBox="0 0 600 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d="M0 94H600 M0 51H600 M0 8H600"
            stroke="#35465d"
            strokeDasharray="3 5"
          />
          <path
            d={path(model)}
            stroke="#63dfcc"
            strokeWidth={2}
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={path((row) => model(row) === null ? null : baseline(row))}
            stroke="#9eb5e0"
            strokeDasharray="5 4"
            strokeWidth={2}
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
          <path d={`M${x(at)} 0V100`} stroke="#ffdb96" strokeWidth={2} />
        </svg>
      </button>
      <div className="round-risk-header">
        <span>0s</span>
        <span>
          {replay.players[index].name} · {roundClock(at)}s ·{" "}
          {format(score)} · {hpAt(current.health[index])}
        </span>
        <span>{stop.toFixed(1)}s</span>
      </div>
      <div className="round-roster">
        {replay.players.map((p, i) => (
          <button
            key={p.id}
            data-side={p.side}
            type="button"
            aria-pressed={i === index}
            onClick={() => choose(i)}
          >
            {p.name}
            <strong>{format(current.scores[i])}</strong>
            <span>{t("report.risk.health")} · {current.health[i].hp ?? "—"}{current.health[i].hp === null ? "" : "%"}</span>
            <small>{hpAt(current.health[i])}</small>
          </button>
        ))}
      </div>
      {death && (
        <>
          {([
            [t("report.risk.early", {near: ROUND_RISK_LOCATE_SECONDS, far: ROUND_RISK_HORIZON_SECONDS}), early],
            [t("report.risk.terminal", {near: ROUND_RISK_LOCATE_SECONDS}), terminal],
          ] as const).map(([label, window]) => (
            <div key={label}>
              <h4>{label}</h4>
              <div className="round-risk-header">
                {jump(t("report.risk.model"), peakOf(window, model))}
                {jump(t("report.risk.baseline"), peakOf(window, baseline), true)}
                {!window.length && <span>{t("report.risk.noPair")}</span>}
              </div>
            </div>
          ))}
          <p>{t("report.risk.windowLimit")}</p>
        </>
      )}
      <p>{t("report.risk.limit")}</p>
      {append && score !== null && (
        <button
          type="button"
          className="rpt-btn"
          onClick={() =>
            append(
              [
                t("report.state.ask"),
                replay.players[index].name + " · " + at.toFixed(3) + "s",
                t("report.state.riskLabel") + " · " + format(score),
                `${t("report.risk.health")} · ${current.health[index].hp}% · ${hpAt(current.health[index])}`,
                t("report.risk.limit"),
              ].join("\n"),
            )
          }
        >
          {t("report.state.append")}
        </button>
      )}
    </section>
  );
}
