import { useEffect, useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { roundClock } from "../derive/roundClock";
import { roundHealthHint } from "../derive/roundHealth";
import { inspectEvidence, type inspectRound } from "../derive/roundInspector";
import { spellLabel } from "../derive/spellLabel";
import type { ReportSource } from "../derive/types";

type Replay = Awaited<ReturnType<typeof inspectRound>>;
type CheckedEvents = Awaited<ReturnType<typeof inspectEvidence>>;
type Point = { second: number; actor: string; target: string; id?: string };
type Props = {
  replay: Replay;
  index: number;
  at: number;
  frame: ReturnType<Replay["at"]>;
  choose: (i: number) => void;
  rescue: (p: Point) => void;
  details: () => void;
  seek: (at: number) => void;
  append?: (s: string) => void;
};
export function RoundOverview({
  replay,
  index,
  at,
  frame,
  choose,
  rescue,
  details,
  seek,
  append,
}: Props) {
  const { t, lang } = useT();
  const player = replay.players[index],
    unit = frame.facts(player.id).vitals;
  const first = replay.deaths[0];
  const healer = replay.players.find(
    (p) => p.side === player.side && p.healer && p.id !== player.id,
  );
  const hp = (u: typeof unit) =>
    u.hp != null ? u.hp + "%" : u.healthDeath ? t("report.state.healthDeath") : "—";
  const hint = roundHealthHint(unit, t);
  const format = new Intl.NumberFormat(lang);
  const facts = [
    [t("report.round.received"), format.format(unit.damage)],
    [t("report.round.restored"), format.format(unit.heal)],
    [t("report.round.blocked"), format.format(unit.absorb)],
  ];
  const stamp = t("report.round.snapshot", {
    name: player.name,
    time: roundClock(at),
  });
  return (
    <section className="round-overview" data-testid="round-overview">
      <div className="round-headline">
        <div>
          <small>
            {first
              ? t(
                  at <= first.t ? "report.round.before" : "report.round.after",
                  { seconds: roundClock(Math.abs(first.t - at)) },
                )
              : t("report.round.alone")}
          </small>
          <h2>
            {player.name} <b>{hp(unit)}</b>
          </h2>
          {hint && <small>{hint}</small>}
        </div>
        {first && (
          <div className="round-landmark">
            <span>
              {t("report.round.deathAt")} · {roundClock(first.t)}s ·{" "}
              {replay.players[first.i].name}
            </span>
            <div>
              {[10, 5, 2, 1]
                .filter((n) => n <= first.t)
                .map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={Math.abs(first.t - at - n) < 0.0005}
                    onClick={() => {
                      choose(first.i);
                      seek(Math.round((first.t - n) * 1000) / 1000);
                    }}
                  >
                    −{n}s
                  </button>
                ))}
            </div>
          </div>
        )}
      </div>
      <div className="round-vitals">
        {facts.map(([k, v]) => (
          <div key={k}>
            <small>
              {t("report.round.trend")} · {k}
            </small>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      <div className="round-sides">
        {[0, 1].map((side) => (
          <div key={side}>
            <h4>
              {t(side === 0 ? "report.round.team" : "report.round.enemy")}
            </h4>
            {replay.players.map((p, i) => {
              if (p.side !== side) return null;
              const readingAt = frame.facts(p.id);
              const u = readingAt.vitals;
              const reading = roundHealthHint(u, t);
              return (
                <button
                  key={p.id}
                  type="button"
                  className="round-person"
                  data-side={side}
                  aria-pressed={i === index}
                  onClick={() => choose(i)}
                >
                  <span>
                    <strong>{p.name}</strong>
                    <b>{hp(u)}</b>
                  </span>
                  <i>
                    <i style={{ width: (u.hp ?? 0) + "%" }} />
                  </i>
                  {reading && <small className="round-health-hint">{reading}</small>}
                  <small>
                    {p.spec}
                    {readingAt.control.active.map(
                      (c) => " · " + spellLabel(c.id, c.name, lang),
                    )}
                  </small>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <p>{t("report.round.statusNote")}</p>
      <div className="round-actions">
        <button type="button" onClick={details}>
          {t("report.round.details")}
        </button>
        {healer && (
          <button
            type="button"
            onClick={() =>
              rescue({ second: at, actor: healer.id, target: player.id })
            }
          >
            {t("report.round.rescueJump")} · {healer.name}
          </button>
        )}
        {append && (
          <button
            type="button"
            data-testid="round-summary-draft"
            onClick={() =>
              append(
                [
                  t("report.state.ask"),
                  stamp,
                  t("report.round.reviewHp") + " · " + (unit.hp === null ? "—" : unit.hp + "%"),
                  t("report.round.trend"),
                  ...facts.map((x) => x.join(" · ")),
                  t("report.state.limit"),
                ].join("\n"),
              )
            }
          >
            {t("report.state.append")}
          </button>
        )}
      </div>
    </section>
  );
}
export function RoundChecks({
  source,
  replay,
  rescue,
}: {
  source: ReportSource;
  replay: Pick<Replay, "players">;
  rescue: (p: Point) => void;
}) {
  const { lang, t } = useT();
  const [loaded, setLoaded] = useState<{
    source: ReportSource;
    items: CheckedEvents | null;
  }>();
  const [filter, setFilter] = useState<"all" | "review" | "attribution">("all");
  const [count, setCount] = useState(15);
  useEffect(() => {
    let live = true;
    void inspectEvidence(source).then(
      (x) => {
        if (live) setLoaded({ source, items: x });
      },
      () => {
        if (live) setLoaded({ source, items: null });
      },
    );
    return () => {
      live = false;
    };
  }, [source]);
  const items = loaded?.source === source ? loaded.items : undefined;
  if (!items)
    return (
      <p role="status">
        {t(items === null ? "report.state.error" : "report.state.loading")}
      </p>
    );
  const isMissing = (x: CheckedEvents[number]) =>
    x.kind === "cast" && x.missing;
  const hasConflict = (x: CheckedEvents[number]) =>
    x.kind === "cast" && x.observed && (x.obstacle || x.outside);
  const hasDifferentRecipient = (x: CheckedEvents[number]) =>
    x.effectTargetId !== null && x.effectTargetId !== x.target;
  const needsReview = (x: CheckedEvents[number]) =>
    isMissing(x) || hasConflict(x) || hasDifferentRecipient(x) ||
    x.cooldownBefore === "on-cooldown-modeled";
  const flagged = items.filter(needsReview);
  const filters = {
    all: { rows: items, label: t("report.round.checkAll") },
    review: { rows: flagged, label: t("report.round.checkFlag") },
    attribution: {
      rows: items.filter((x) => x.kind !== "cast"),
      label: t("report.round.checkAttribution"),
    },
  };
  const rows = filters[filter].rows;
  const name = (id: string) =>
    replay.players.find((p) => p.id === id)?.name ?? "—";
  return (
    <section data-testid="round-checks">
      <div className="round-vitals">
        <div>
          <small>{t("report.round.listed")}</small>
          <strong>{items.length}</strong>
        </div>
        <div>
          <small>{t("report.round.disagree")}</small>
          <strong>{items.filter(hasConflict).length}</strong>
        </div>
        <div>
          <small>{t("report.round.missingAction")}</small>
          <strong>{items.filter(isMissing).length}</strong>
        </div>
      </div>
      <p>{t("report.round.checksHelp")}</p>
      <div className="round-actions">
        {(["all", "review", "attribution"] as const).map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={filter === id}
            onClick={() => {
              setFilter(id);
              setCount(15);
            }}
          >
            {filters[id].label} · {filters[id].rows.length}
          </button>
        ))}
      </div>
      {!rows.length && (
        <p>
          {t(
            !items.length
              ? "report.round.checksEmpty"
              : filter === "attribution"
                ? "report.round.noAttribution"
                : "report.round.noConflict",
          )}
        </p>
      )}
      {rows.slice(0, count).map((x, i) => {
        const { kind } = x;
        const cast = kind === "cast";
        const canOpen = cast && x.observed && !x.missing;
        const evidence = [
          x.line !== null && `${t("report.round.link")} #${x.line + 1}`,
          x.triggerLine !== null &&
            `${t("report.round.triggerLine")} #${x.triggerLine + 1}`,
          x.effectLine !== null &&
            `${t("report.round.effectLine")} #${x.effectLine + 1}`,
          x.auraLine != null && `${t("report.round.auraLine")} #${x.auraLine + 1}`,
          x.healLine !== null &&
            `${t("report.round.sameHeal")} #${x.healLine + 1}`,
          cast &&
            x.distance !== null &&
            `${x.distance.toFixed(1)} ${t("report.state.RescuePanel.yards")}`,
        ].filter(Boolean);
        const detail = (
          <>
            <strong>{roundClock(x.second)}s</strong>
            <span>
              {name(x.actor)} · {spellLabel(x.id, x.name, lang)}
              <small>
                {t("report.round.loggedTarget")} · {name(x.target)}
                {x.effectTargetId !== null &&
                  ` · ${t("report.round.effectRecipient")} · ${name(x.effectTargetId)}`}
              </small>
              {evidence.length > 0 && <small>{evidence.join(" · ")}</small>}
            </span>
            <span data-flag={needsReview(x)}>
              {[
                cast
                  ? x.observed
                    ? t("report.round.confirm")
                    : t("report.round.indeterminate")
                  : t(`report.round.eventKind.${kind}`),
                x.cooldownBefore === "on-cooldown-modeled" && t("report.round.cdConflict"),
                x.withinSlack && t("report.round.slack"),
                isMissing(x) && t("report.round.missingAction"),
                cast && x.observedOnly && t("report.round.logOnly"),
                cast && x.observed && x.obstacle && t("report.round.location"),
                cast && x.observed && x.outside && t("report.round.far"),
              ]
                .filter(Boolean)
                .join(" · ")}
              {canOpen && " ›"}
            </span>
          </>
        );
        const key = `${x.line ?? x.second}:${kind}:${i}`;
        return canOpen ? (
          <button
            type="button"
            key={key}
            className="round-audit-row"
            onClick={() => rescue(x)}
          >
            {detail}
          </button>
        ) : (
          <div key={key} className="round-audit-row">{detail}</div>
        );
      })}
      {rows.length > count && (
        <button
          type="button"
          className="rpt-btn"
          onClick={() => setCount(count + 25)}
        >
          {t("report.round.more")}
        </button>
      )}
    </section>
  );
}
