import { useEffect, useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { roundClock } from "../derive/roundClock";
import type { inspectRound } from "../derive/roundInspector";

type Replay = Awaited<ReturnType<typeof inspectRound>>;
type Row = { second: number; scores: (number | null)[] };
const series = new WeakMap<Replay, Row[]>();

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
  const [rows, setRows] = useState<Row[] | null>(
    () => series.get(replay) ?? null,
  );
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (series.has(replay)) {
      setRows(series.get(replay)!);
      return;
    }
    let handle = 0;
    const result: Row[] = [];
    const stop = replay.deaths[0]?.t ?? replay.duration;
    const step = Math.max(0.5, Math.ceil(stop / 900) / 2);
    function batch() {
      const start = performance.now();
      try {
        while (result.length * step < stop) {
          const second = result.length * step;
          result.push({ second, scores: replay.riskAt(second) });
          if (performance.now() - start > 8) {
            handle = requestAnimationFrame(batch);
            return;
          }
        }
        series.set(replay, result);
        setRows(result);
      } catch {
        setFailed(true);
      }
    }
    handle = requestAnimationFrame(batch);
    return () => cancelAnimationFrame(handle);
  }, [replay]);
  if (failed) return <p role="status">{t("report.state.error")}</p>;
  if (!rows) return <p role="status">{t("report.state.loading")}</p>;
  const valid = rows.filter((r) => r.scores[index] != null);
  if (!valid.length) return <p>{t("report.state.noRisk")}</p>;
  const stop = replay.deaths[0]?.t ?? replay.duration;
  const peak = valid.reduce((a, b) =>
    a.scores[index]! >= b.scores[index]! ? a : b,
  );
  const max = Math.max(Number.EPSILON, peak.scores[index]!);
  const scores = replay.riskAt(at);
  const format = (score: number | null) =>
    score === null ? "—" : (score * 100).toFixed(2);
  const x = (s: number) => Math.min(600, (600 * s) / stop);
  const path = rows
    .map(({ second, scores }, i) =>
      scores[index] === null
        ? ""
        : (i && rows[i - 1].scores[index] != null ? "L" : "M") +
          x(second) +
          "," +
          (94 - (86 * scores[index]!) / max),
    )
    .join(" ");
  return (
    <section data-testid="risk-panel">
      <div className="round-risk-header">
        <strong>{t("report.state.riskLabel")}</strong>
        <button
          className="rpt-btn"
          type="button"
          onClick={() => seek(peak.second)}
        >
          {t("report.state.peak")} · {peak.second}s ·{" "}
          {format(peak.scores[index])}
        </button>
      </div>
      <button
        type="button"
        className="round-risk-chart"
        aria-label={t("report.state.seekGraph")}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (!e.detail || !rect.width) {
            seek(peak.second);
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
            d={path}
            stroke="#63dfcc"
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
          {format(scores[index])}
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
            <strong>{format(scores[i])}</strong>
          </button>
        ))}
      </div>
      <p>{t("report.state.riskLimit")}</p>
      {append && scores[index] != null && (
        <button
          type="button"
          className="rpt-btn"
          onClick={() =>
            append(
              [
                t("report.state.ask"),
                replay.players[index].name + " · " + at.toFixed(3) + "s",
                t("report.state.riskLabel") + " · " + format(scores[index]),
                t("report.state.riskLimit"),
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
