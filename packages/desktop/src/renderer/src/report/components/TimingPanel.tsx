import type { MitigationTimingReport } from "@gladlog/analysis";
import { useEffect, useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { roundClock } from "../derive/roundClock";
import { inspectTiming } from "../derive/roundInspector";
import { spellLabel } from "../derive/spellLabel";
import type { ReportSource } from "../derive/types";

type Props = {
  source: ReportSource;
  append?: (message: string) => void;
  jump?: (atSeconds: number, playerId?: string) => void;
};
type Loaded = { start: number; report: MitigationTimingReport };
type Cast = MitigationTimingReport["results"][number];
const keyOf = (cast: Cast) => cast.id + "@" + cast.at;

export function TimingPanel(props: Props) {
  return <Timing key={props.source.id} {...props} />;
}

function Timing({ source, append, jump }: Props) {
  const { lang, t } = useT();
  const [loaded, setLoaded] = useState<Loaded>();
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [unitId, setUnitId] = useState("");
  const [castKey, setCastKey] = useState("");
  const [movement, setMovement] = useState<number>();

  useEffect(() => {
    let cancelled = false;
    void inspectTiming(source)
      .then((data) => {
        if (cancelled) return;
        setLoaded(data);
        setPhase("ready");
      })
      .catch(() => {
        if (!cancelled) setPhase("error");
      });
    return () => {
      cancelled = true;
    };
  }, [source, attempt]);

  const results = loaded?.report.results ?? [];
  const players = new Map(results.map((row) => [row.unitId, row.unit]));
  const player = players.has(unitId) ? unitId : results[0]?.unitId;
  const casts = results.filter((row) => row.unitId === player);
  const cast = casts.find((row) => keyOf(row) === castKey) ?? casts[0];
  const variant =
    cast?.variants.find((row) => row.movement === movement) ??
    cast?.variants[0];
  const secondsOf = (at: number) => (at - (loaded?.start ?? 0)) / 1000;
  const time = (at: number) =>
    roundClock(secondsOf(at)) + t("report.state.TimingPanel.seconds");
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 0 });
  const percent = new Intl.NumberFormat(lang, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const spell = (row: Cast) =>
    spellLabel(row.id, row.logName ?? row.name, lang);
  const signed = (value: number) =>
    (value > 0 ? "+" : "") + number.format(value);
  const duration = (offset: number) =>
    (lang === "zh"
      ? offset < 0
        ? t("report.state.TimingPanel.earlier")
        : t("report.state.TimingPanel.later")
      : "") +
    Math.abs(offset / 1000) +
    t("report.state.TimingPanel.seconds") +
    (lang === "zh"
      ? ""
      : " " +
        (offset < 0
          ? t("report.state.TimingPanel.earlier")
          : t("report.state.TimingPanel.later")));

  const lines: [string, string][] = [];
  if (cast && variant) {
    const hpShare =
      variant.maxHp && variant.maxHp > 0
        ? " (" +
          percent.format(Math.abs(variant.delta) / variant.maxHp) +
          t("report.state.TimingPanel.maxHp") +
          ")"
        : "";
    lines.push(
      [t("report.state.TimingPanel.impact"), signed(variant.delta) + hpShare],
      [t("report.state.TimingPanel.lost"), signed(variant.lostProtection)],
      [t("report.state.TimingPanel.gained"), signed(-variant.gainedProtection)],
      [t("report.state.TimingPanel.hits"), number.format(variant.n)],
      [t("report.state.TimingPanel.excluded"), number.format(variant.excluded)],
      [
        t("report.state.TimingPanel.sample"),
        (variant.hp > 0 && variant.hp < 0.05
          ? "<" + percent.format(0.001)
          : percent.format(variant.hp / 100)) +
          " · " +
          time(variant.sampleMs),
      ],
      [
        t("report.state.TimingPanel.castLine"),
        cast.line === null
          ? t("report.state.TimingPanel.missing")
          : "#" + (cast.line + 1),
      ],
      [
        t("report.state.TimingPanel.auraLine"),
        cast.appLine === null
          ? t("report.state.TimingPanel.missing")
          : "#" + (cast.appLine + 1),
      ],
      [t("report.state.TimingPanel.endLine"), "#" + (cast.endLine + 1)],
    );
    if (variant.nextPress !== null)
      lines.push([
        t("report.state.TimingPanel.press"),
        time(variant.nextPress),
      ]);
    const hit = variant.events.find((e) => e.line >= 0);
    if (hit)
      lines.push([
        t("report.state.TimingPanel.firstHit"),
        "#" + (hit.line + 1) + " · " + time(hit.at),
      ]);
    if (cast.baseline) {
      lines.push(
        [
          t("report.state.TimingPanel.verified"),
          number.format(cast.baseline.n),
        ],
        [
          t("report.state.TimingPanel.errorRate"),
          percent.format(cast.baseline.wape),
        ],
        [
          t("report.state.TimingPanel.noWallError"),
          percent.format(cast.baseline.nullWape),
        ],
      );
    }
  }
  const readiness =
    variant?.status === "modeled"
      ? t("report.state.TimingPanel.modeled")
      : t("report.state.TimingPanel.uncertain");

  return (
    <section aria-label={t("report.state.TimingPanel.heading")}>
      <h3 data-testid="timing-panel">
        {t("report.state.TimingPanel.heading")}
      </h3>
      {phase === "loading" && (
        <p role="status">{t("report.state.TimingPanel.loading")}</p>
      )}
      {phase === "error" && (
        <p role="alert">
          {t("report.state.TimingPanel.error")}{" "}
          <button
            type="button"
            className="rpt-btn"
            onClick={() => {
              setPhase("loading");
              setAttempt((n) => n + 1);
            }}
          >
            {t("report.state.TimingPanel.retry")}
          </button>
        </p>
      )}
      {phase === "ready" && (!cast || !variant) && (
        <p>{t("report.state.TimingPanel.empty")}</p>
      )}
      {cast && variant && (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <label>
              {t("report.state.TimingPanel.player")}{" "}
              <select
                value={player}
                onChange={(event) => {
                  setUnitId(event.target.value);
                  setCastKey("");
                  setMovement(undefined);
                }}
              >
                {Array.from(players, ([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("report.state.TimingPanel.cast")}{" "}
              <select
                value={keyOf(cast)}
                onChange={(event) => {
                  setCastKey(event.target.value);
                  setMovement(undefined);
                }}
              >
                {casts.map((row) => (
                  <option key={keyOf(row)} value={keyOf(row)}>
                    {spell(row)} · {time(row.at)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("report.state.TimingPanel.time")}{" "}
              <select
                value={variant.movement}
                onChange={(event) => setMovement(Number(event.target.value))}
              >
                {cast.variants.map((row) => (
                  <option key={row.movement} value={row.movement}>
                    {time(row.at)} · {duration(row.movement)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {jump && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                type="button"
                className="rpt-btn"
                onClick={() => jump(secondsOf(cast.at), cast.unitId)}
              >
                {t("report.state.TimingPanel.jumpCast")}
              </button>
              <button
                type="button"
                className="rpt-btn"
                onClick={() => jump(secondsOf(variant.at), cast.unitId)}
              >
                {t("report.state.TimingPanel.jumpAlternative")}
              </button>
            </div>
          )}
          <p>{readiness}</p>
          {!cast.baseline && (
            <p>
              {t("report.state.TimingPanel.estimate")}{" "}
              {t("report.state.TimingPanel.legacy")}
            </p>
          )}
          <dl aria-label={t("report.state.TimingPanel.evidence")}>
            {lines.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {append && (
            <button
              type="button"
              className="rpt-btn"
              data-testid="append-timing"
              onClick={() => {
                append(
                  [
                    t("report.state.TimingPanel.prompt"),
                    cast.unit +
                      " · " +
                      spell(cast) +
                      " · " +
                      time(cast.at) +
                      " → " +
                      time(variant.at),
                    readiness,
                    ...lines.map(([label, value]) => label + " · " + value),
                    ...(!cast.baseline
                      ? [
                          t("report.state.TimingPanel.estimate"),
                          t("report.state.TimingPanel.legacy"),
                        ]
                      : []),
                    t("report.state.TimingPanel.scope"),
                  ].join("\n"),
                );
              }}
            >
              {t("report.state.TimingPanel.append")}
            </button>
          )}
        </>
      )}
      <p>{t("report.state.TimingPanel.scope")}</p>
    </section>
  );
}
