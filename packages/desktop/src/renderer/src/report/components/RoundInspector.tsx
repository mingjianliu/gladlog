import { withoutAbsorption } from "@gladlog/analysis";
import { useMemo, useRef, useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { roundClock } from "../derive/roundClock";
import { inspectRound } from "../derive/roundInspector";
import { spellLabel } from "../derive/spellLabel";
import type { ReportSource } from "../derive/types";
import { PeerPanel } from "./PeerPanel";
import { RescuePanel } from "./RescuePanel";
import { RoundRiskPanel } from "./RoundRiskPanel";
import { TimingPanel } from "./TimingPanel";

type Replay = Awaited<ReturnType<typeof inspectRound>>;
type Props = {
  source: ReportSource;
  second?: number;
  seek?: (second: number) => void;
  pause?: () => void;
  append?: (message: string) => void;
};
export function RoundInspector(props: Props) {
  return (
    <Inspector
      key={props.source.id + "@" + props.source.startTime}
      {...props}
    />
  );
}
function Inspector({ source, second, pause, append, seek }: Props) {
  const { t, lang } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [replay, setReplay] = useState<Replay>();
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState(0);
  const [index, setIndex] = useState(0);
  const [review, setReview] = useState(false);
  const [active, setActive] = useState(false);
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState<
    "status" | "risk" | "rescue" | "timing" | "peers"
  >("status");
  const onlyReview = tab === "timing" || tab === "peers";
  const close = () => {
    setActive(false);
    dialog.current?.close();
  };
  const insert = append
    ? (text: string) => {
        append(text);
        close();
      }
    : undefined;
  async function open() {
    pause?.();
    dialog.current?.showModal();
    setFailed(false);
    setActive(true);
    try {
      const r = await inspectRound(source);
      if (!replay) setIndex(r.ownerIndex ?? 0);
      setReplay(r);
      setAt(Math.min(r.duration, Math.max(0, second ?? at)));
    } catch {
      setFailed(true);
    }
  }
  const frame = useMemo(
    () => replay?.at(at, review ? "review" : "live"),
    [replay, at, review],
  );
  const statuses: Record<string, string> = {
    unknown: t("report.state.unknown"),
    "on-cooldown-modeled": t("report.state.cooling"),
    "ready-modeled": t("report.state.ready"),
    "passive-lockout-observed": t("report.state.lockout"),
    passive: t("report.state.passive"),
    unavailable: t("report.state.unavailable"),
  };
  const u = frame?.units[index];
  const p = replay?.players[index];
  const absent = t("report.state.unknown");
  const list = (xs: string[]) => xs.join(", ") || absent;
  const anchor = (from?: number, line?: number | null) =>
    from == null || !replay
      ? ""
      : " · " +
        ((from - replay.start) / 1000).toFixed(3) +
        "s" +
        (line == null ? "" : " #" + (line + 1));
  const pressure = u ? withoutAbsorption(u).extraPressurePct : null;
  const history =
    review && p
      ? (replay?.shields ?? []).filter(
          (s) => s.holderId === p.id && s.coverage.length,
        )
      : [];
  const rows =
    u && replay
      ? [
          [t("report.state.hp"), u.hp == null ? absent : u.hp + "%"],
          [
            t("report.state.flows"),
            [u.damage, u.heal, u.absorb].map((x) => Math.round(x)).join(" / "),
          ],
          [
            t("report.state.resource"),
            list(
              (u.powers ?? []).map((power) =>
                [power.type, power.current, power.max].join(" / "),
              ),
            ),
          ],
          [
            t("report.state.location"),
            u.pos ? u.pos.map((v) => v.toFixed(1)).join(", ") : absent,
          ],
          [
            t("report.state.pressure"),
            pressure == null ? absent : pressure.toFixed(1) + "%",
          ],
          ...(review
            ? [
                [
                  t("report.state.coverage"),
                  u.pressedShield === "covered"
                    ? list(
                        history
                          .filter((h) =>
                            h.coverage.some(
                              (c) =>
                                c.fromMs <=
                                  replay.start + Math.round(at * 1000) &&
                                replay.start + Math.round(at * 1000) <= c.toMs,
                            ),
                          )
                          .map((h) => "#" + h.spellId),
                      )
                    : absent,
                ],
              ]
            : []),
          [
            t("report.state.controls"),
            list(
              u.controls.map(
                (c) =>
                  spellLabel(c.id, c.name, lang) +
                  anchor(c.from, c.fromLine) +
                  (review ? anchor(c.to ?? undefined, c.toLine) : ""),
              ),
            ),
          ],
          [
            t("report.state.dr"),
            list(
              Object.entries(u.dr).map(
                ([key, v]) =>
                  key +
                  " " +
                  v +
                  anchor(u.drEvidence?.[key]?.from, u.drEvidence?.[key]?.line),
              ),
            ),
          ],
          [
            t("report.state.locks"),
            list(u.locks.map((x) => x.school + anchor(x.from, x.line))),
          ],
          [
            t("report.state.cast"),
            u.casting
              ? spellLabel(u.castEvidence?.id, u.casting, lang) +
                anchor(u.castEvidence?.from, u.castEvidence?.line) +
                (review
                  ? anchor(
                      u.castEvidence?.to ?? undefined,
                      u.castEvidence?.endLine,
                    )
                  : "")
              : absent,
          ],
          [
            t("report.state.effects"),
            list(
              u.effects.map(
                (e) =>
                  spellLabel(e.id, e.name, lang) +
                  " #" +
                  e.id +
                  anchor(e.from, e.line),
              ),
            ),
          ],
          [
            t("report.state.cd"),
            list(
              u.cooldowns
                .filter((c) => c.kind !== "other")
                .map(
                  (c) =>
                    spellLabel(c.id, c.name, lang) +
                    " · " +
                    (statuses[c.state] ?? c.state) +
                    (c.readyMs === null
                      ? ""
                      : " @" +
                        ((c.readyMs - replay.start) / 1000).toFixed(1) +
                        "s"),
                ),
            ),
          ],
          [
            t("report.state.sample"),
            u.sampleMs === null
              ? absent
              : ((u.sampleMs - replay.start) / 1000).toFixed(3) +
                "s" +
                (u.sampleLine === null ? "" : " · #" + (u.sampleLine + 1)),
          ],
        ]
      : [];
  const mode = review ? t("report.state.review") : t("report.state.live");
  return (
    <>
      <button
        type="button"
        className="rpt-btn"
        data-testid="inspect-round"
        onClick={() => void open()}
      >
        {t("report.state.title")}
      </button>
      <dialog
        ref={dialog}
        className="round-inspector"
        aria-label={t("report.state.title")}
        onClose={() => setActive(false)}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <strong>{t("report.state.title")}</strong>
          <button className="rpt-btn" type="button" onClick={close}>
            {t("report.state.close")}
          </button>
        </div>
        {failed ? (
          <p>{t("report.state.error")}</p>
        ) : active && replay && p && u ? (
          <>
            <nav className="round-tabs" aria-label={t("report.state.title")}>
              {(["status", "rescue", "risk", "timing", "peers"] as const).map(
                (id) => (
                  <button
                    type="button"
                    key={id}
                    data-testid={"state-" + id}
                    aria-pressed={tab === id}
                    onClick={() => setTab(id)}
                  >
                    {t(`report.state.${id}`)}
                  </button>
                ),
              )}
            </nav>
            {onlyReview ? (
              <>
                <p>{t("report.state.reviewOnly")}</p>
                {tab === "timing" ? (
                  <TimingPanel source={source} append={insert} />
                ) : (
                  <PeerPanel source={source} append={insert} />
                )}
              </>
            ) : (
              <>
                <div className="round-picker">
                  <label>
                    {t("report.state.time")} · {roundClock(at)}s
                    <input
                      type="range"
                      min={0}
                      max={replay.duration}
                      step={0.001}
                      value={at}
                      style={{ width: "100%" }}
                      onChange={(e) => setAt(Number(e.target.value))}
                    />
                  </label>
                  <input
                    aria-label={t("report.state.precise")}
                    type="number"
                    min="0"
                    max={replay.duration}
                    step={0.001}
                    value={at}
                    onChange={(e) => {
                      const v = e.currentTarget.valueAsNumber;
                      if (Number.isFinite(v))
                        setAt(
                          Math.max(
                            0,
                            Math.min(
                              replay.duration,
                              Math.round(v * 1000) / 1000,
                            ),
                          ),
                        );
                    }}
                  />
                  <select
                    aria-label={t("report.state.player")}
                    value={index}
                    onChange={(e) => setIndex(Number(e.target.value))}
                  >
                    {replay.players.map((player, i) => (
                      <option key={player.id} value={i}>
                        {player.name} · {player.spec}
                      </option>
                    ))}
                  </select>
                  {tab !== "risk" && (
                    <label>
                      <input
                        type="checkbox"
                        checked={review}
                        onChange={(e) => setReview(e.target.checked)}
                      />
                      {t("report.state.review")}
                    </label>
                  )}
                  {seek && (
                    <button
                      className="rpt-btn"
                      type="button"
                      onClick={() => {
                        seek(at);
                        close();
                      }}
                    >
                      {t("report.state.seek")}
                    </button>
                  )}
                  {(review || tab === "risk") && replay.deaths?.length > 0 && (
                    <button
                      className="rpt-btn"
                      type="button"
                      onClick={() => {
                        setIndex(replay.deaths[0]!.i);
                        setAt(
                          Math.max(
                            0,
                            (replay.deaths[0]!.t * 1000 - 1000) / 1000,
                          ),
                        );
                      }}
                    >
                      {t("report.state.jumpDeath")}
                    </button>
                  )}
                </div>
                {tab === "risk" ? (
                  <RoundRiskPanel
                    replay={replay}
                    at={at}
                    index={index}
                    choose={setIndex}
                    seek={setAt}
                    append={insert}
                  />
                ) : tab === "rescue" ? (
                  <RescuePanel
                    source={source}
                    at={at}
                    index={index}
                    review={review}
                    append={insert}
                  />
                ) : (
                  <>
                    <p>
                      {t("report.state.limit")}{" "}
                      {!replay.hasRaw && t("report.state.noRaw")}
                    </p>
                    <dl>
                      {rows.map(([key, value]) => (
                        <div key={key}>
                          <dt>{key}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <details>
                      <summary>{t("report.state.trace")}</summary>
                      <input
                        type="search"
                        value={filter}
                        placeholder={t("report.state.search")}
                        aria-label={t("report.state.search")}
                        onChange={(e) => setFilter(e.target.value)}
                      />
                      <dl>
                        {u.cooldowns
                          .filter((c) =>
                            (spellLabel(c.id, c.name, lang) + " " + c.id)
                              .toLowerCase()
                              .includes(filter.trim().toLowerCase()),
                          )
                          .map((c, i) => (
                            <div key={c.id + "-" + i}>
                              <dt>
                                {c.name} #{c.id}
                              </dt>
                              <dd>
                                {statuses[c.state] ?? c.state}
                                {c.pressMs != null && (
                                  <div>
                                    {t("report.state.elapsed")}
                                    {anchor(c.pressMs)}
                                  </div>
                                )}
                                {c.readyMs != null && (
                                  <div>
                                    {t("report.state.readyAt")}
                                    {anchor(c.readyMs)}
                                  </div>
                                )}
                              </dd>
                            </div>
                          ))}
                      </dl>
                    </details>
                    {history.length > 0 && (
                      <details>
                        <summary>
                          {t("report.state.shieldLife")} · {history.length}
                        </summary>
                        {history.map((h, i) => (
                          <div key={i}>
                            #{h.spellId} ·{" "}
                            {replay.players.find((v) => v.id === h.casterId)
                              ?.name ?? absent}{" "}
                            {h.coverage.map((c, j) => (
                              <button
                                className="rpt-btn"
                                type="button"
                                key={j}
                                onClick={() =>
                                  setAt(
                                    Math.max(
                                      0,
                                      Math.min(
                                        replay.duration,
                                        (c.fromMs - replay.start) / 1000,
                                      ),
                                    ),
                                  )
                                }
                              >
                                {((c.fromMs - replay.start) / 1000).toFixed(3)}–
                                {((c.toMs - replay.start) / 1000).toFixed(3)}s
                              </button>
                            ))}
                          </div>
                        ))}
                      </details>
                    )}
                    {append && (
                      <button
                        type="button"
                        className="rpt-btn"
                        data-testid="append-state"
                        onClick={() => {
                          append(
                            [
                              t("report.state.ask"),
                              p.name + " · " + roundClock(at) + "s · " + mode,
                              ...rows.map((r) => r.join(" · ")),
                              t("report.state.limit"),
                            ].join("\n"),
                          );
                          close();
                        }}
                      >
                        {t("report.state.append")}
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </>
        ) : (
          <p>{t("report.state.loading")}</p>
        )}
      </dialog>
    </>
  );
}
