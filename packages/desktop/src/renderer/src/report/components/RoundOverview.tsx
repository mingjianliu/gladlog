import { useEffect, useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { roundClock } from "../derive/roundClock";
import { inspectEvidence, type inspectRound } from "../derive/roundInspector";
import { spellLabel } from "../derive/spellLabel";
import type { ReportSource } from "../derive/types";

type Replay = Awaited<ReturnType<typeof inspectRound>>;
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
    unit = frame.units[index];
  const first = replay.deaths[0];
  const healer = replay.players.find(
    (p) => p.side === player.side && p.healer && p.id !== player.id,
  );
  const hp = (n: number | null) => (n === null ? "—" : n + "%");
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
            {player.name} <b>{hp(unit.hp)}</b>
          </h2>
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
              const u = frame.units[i];
              if (p.side !== side) return null;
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
                    <b>{hp(u.hp)}</b>
                  </span>
                  <i>
                    <i style={{ width: (u.hp ?? 0) + "%" }} />
                  </i>
                  <small>
                    {p.spec}
                    {u.controls.map(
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
                  t("report.round.reviewHp") + " · " + hp(unit.hp),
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
  replay: Replay;
  rescue: (p: Point) => void;
}) {
  const { lang, t } = useT();
  const [items, setItems] = useState<Awaited<
    ReturnType<typeof inspectEvidence>
  > | null>();
  const [only, setOnly] = useState(false);
  const [count, setCount] = useState(15);
  useEffect(() => {
    let live = true;
    void inspectEvidence(source).then(
      (x) => {
        if (live) setItems(x);
      },
      () => {
        if (live) setItems(null);
      },
    );
    return () => {
      live = false;
    };
  }, [source]);
  if (!items)
    return (
      <p role="status">
        {t(items === null ? "report.state.error" : "report.state.loading")}
      </p>
    );
  const flagged = items.filter(
    (x) => x.missing || !x.observed || x.obstacle || x.outside,
  );
  const rows = only ? flagged : items;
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
          <strong>
            {
              items.filter((x) => x.observed && (x.obstacle || x.outside))
                .length
            }
          </strong>
        </div>
        <div>
          <small>{t("report.round.missingAction")}</small>
          <strong>{items.filter((x) => x.missing).length}</strong>
        </div>
      </div>
      <p>{t("report.round.checksHelp")}</p>
      <div className="round-actions">
        {[false, true].map((b) => (
          <button
            type="button"
            key={String(b)}
            aria-pressed={only === b}
            onClick={() => {
              setOnly(b);
              setCount(15);
            }}
          >
            {t(b ? "report.round.checkFlag" : "report.round.checkAll")} ·{" "}
            {b ? flagged.length : items.length}
          </button>
        ))}
      </div>
      {!rows.length && (
        <p>
          {t(
            items.length
              ? "report.round.noConflict"
              : "report.round.checksEmpty",
          )}
        </p>
      )}
      {rows.slice(0, count).map((x, i) => (
        <button
          type="button"
          key={i}
          className="round-audit-row"
          disabled={x.missing}
          onClick={() => rescue(x)}
        >
          <strong>{roundClock(x.second)}s</strong>
          <span>
            {name(x.actor)} → {name(x.target)} ·{" "}
            {spellLabel(x.id, x.name, lang)}
            <small>
              {x.line === null
                ? ""
                : t("report.round.link") + " #" + (x.line + 1)}
              {x.healLine !== null &&
                " · " + t("report.round.sameHeal") + " #" + (x.healLine + 1)}
              {x.distance !== null &&
                " · " +
                  x.distance.toFixed(1) +
                  " " +
                  t("report.state.RescuePanel.yards")}
            </small>
          </span>
          <span
            data-flag={!!(x.obstacle || x.outside || x.missing || !x.observed)}
          >
            {[
              x.missing
                ? t("report.round.missingAction")
                : x.observed
                  ? t("report.round.confirm")
                  : t("report.round.indeterminate"),
              x.observedOnly && t("report.round.logOnly"),
              x.obstacle && t("report.round.location"),
              x.outside && t("report.round.far"),
            ]
              .filter(Boolean)
              .join(" · ")}
            {!x.missing && " ›"}
          </span>
        </button>
      ))}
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
