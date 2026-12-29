import { withoutAbsorption } from "@gladlog/analysis";
import { useEffect, useMemo, useRef, useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { roundClock } from "../derive/roundClock";
import { roundHealthHint } from "../derive/roundHealth";
import { inspectRound } from "../derive/roundInspector";
import { spellLabel } from "../derive/spellLabel";
import type { ReportSource } from "../derive/types";
import { ActionReviewPanel } from "./ActionReviewPanel";
import { PeerPanel } from "./PeerPanel";
import { RescuePanel } from "./RescuePanel";
import { RoundChecks,RoundOverview } from "./RoundOverview";
import { RoundRiskPanel } from "./RoundRiskPanel";
import { TimingPanel } from "./TimingPanel";

type Replay = Awaited<ReturnType<typeof inspectRound>>;
type Props = {
  source: ReportSource;
  /** Undefined for callers without archive review. Null means no archive id. */
  actionStorageId?: string | null;
  second?: number;
  workbench?: boolean;
  autoReview?: boolean;
  nearby?: (second: number, player: string) => void;
  draftReady?: boolean;
  seek?: (second: number) => void;
  pause?: () => void;
  append?: (message: string) => void;
};
export function RoundInspector(props: Props) {
  // A reloaded archive may have the same id and start time with a new source.
  const [revision, setRevision] = useState({ source: props.source, number: 0 });
  if (revision.source !== props.source)
    setRevision({ source: props.source, number: revision.number + 1 });
  return (
    <Inspector
      key={JSON.stringify([
        revision.number,
        props.source.id,
        props.source.startTime,
        props.actionStorageId === undefined ? false : props.actionStorageId,
      ])}
      {...props}
    />
  );
}
function Inspector({
  source,
  actionStorageId,
  second,
  pause,
  append,
  seek,
  workbench,
  autoReview,
  nearby,
  draftReady,
}: Props) {
  const { t, lang } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [replay, setReplay] = useState<Replay>();
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState(0);
  const [index, setIndex] = useState(0);
  const [review, setReview] = useState(false);
  const [active, setActive] = useState(false);
  const [filter, setFilter] = useState("");
  const [draft, setDraft] = useState("");
  const [target, setTarget] = useState<{ target: string; id?: string }>();
  const [tab, setTab] = useState<
    "overview" | "checks" | "status" | "risk" | "rescue" | "timing" | "peers" | "actions"
  >(workbench ? "overview" : "status");
  const onlyReview = tab === "timing" || tab === "peers";
  const close = () => {
    setActive(false);
    dialog.current?.close();
  };
  const insert = workbench
    ? (text: string) => {
        setDraft((old) => (old ? old + "\n\n" + text : text));
        dialog.current?.scrollTo?.(0, 0);
      }
    : append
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
      const death = workbench && !replay ? r.deaths[0] : undefined;
      if (!replay) setIndex(death?.i ?? r.ownerIndex ?? 0);
      setReplay(r);
      setAt(
        Math.min(
          r.duration,
          Math.max(
            0,
            second ??
              (death
                ? Math.max(0, Math.round((death.t - 1) * 1000) / 1000)
                : at),
          ),
        ),
      );
    } catch {
      setFailed(true);
    }
  }
  const didOpen = useRef(false);
  useEffect(() => {
    if (autoReview && !didOpen.current) {
      didOpen.current = true;
      void open();
    }
    // The dev preview opens once on mount. Never reopen on cursor changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoReview]);
  const jump = (sec: number, id?: string) => {
    if (!replay || !Number.isFinite(sec)) return;
    const i = replay.players.findIndex((p) => p.id === id);
    if (i >= 0) setIndex(i);
    setAt(Math.max(0, Math.min(replay.duration, sec)));
    setTab("status");
    setReview(false);
    setFilter("");
    dialog.current?.scrollTo?.(0, 0);
  };
  const rescue = (point: {
    second: number;
    actor: string;
    target: string;
    id?: string;
  }) => {
    jump(point.second, point.actor);
    // Log checks may use later evidence to identify a copy or replay.
    if (tab === "checks") setReview(true);
    setTarget(point);
    setTab("rescue");
  };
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
  const p = replay?.players[index];
  const facts = p ? frame?.facts(p.id) : undefined;
  const u = facts?.vitals;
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
  const shield = review ? facts?.pressedShield : undefined;
  const rows =
    u && replay && facts
      ? [
          [
            t("report.state.hp"),
            u.hp != null ? u.hp + "%" : u.healthDeath
              ? t("report.state.healthDeath") + anchor(u.healthDeath.ms, u.healthDeath.line)
              : absent,
            roundHealthHint(u, t),
          ],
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
            facts.position.past.point ? facts.position.past.point.map((v) => v.toFixed(1)).join(", ") : absent,
          ],
          [
            t("report.state.pressure"),
            pressure == null ? absent : pressure.toFixed(1) + "%",
          ],
          ...(review
            ? [
                [
                  t("report.state.coverage"),
                  shield?.state === "covered"
                    ? list(shield.sources.map((s) => "#" + s.spellId))
                    : absent,
                ],
              ]
            : []),
          [
            t("report.state.controls"),
            list(
              facts.control.active.map(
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
              Object.entries(facts.control.dr).map(
                ([key, v]) =>
                  key +
                  " " +
                  v +
                  anchor(facts.control.evidence?.[key]?.from, facts.control.evidence?.[key]?.line),
              ),
            ),
          ],
          [
            t("report.state.locks"),
            list(facts.control.locks.map((x) => x.school + anchor(x.from, x.line))),
          ],
          [
            t("report.state.cast"),
            facts.cast
              ? spellLabel(facts.cast.id, facts.cast.name, lang) +
                anchor(facts.cast.from, facts.cast.line) +
                (review
                  ? anchor(
                      facts.cast.to ?? undefined,
                      facts.cast.endLine,
                    )
                  : "")
              : absent,
          ],
          [
            t("report.state.effects"),
            list(
              facts.effects.map(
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
              facts.cooldowns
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
  const title = t(workbench ? "report.round.workbench" : "report.state.title");
  const mode = review ? t("report.state.review") : t("report.state.live");
  return (
    <>
      <button
        type="button"
        className={workbench ? "round-launch" : "rpt-btn"}
        data-testid={workbench ? "round-launch" : "inspect-round"}
        onClick={() => void open()}
      >
        {title}
      </button>
      <dialog
        ref={dialog}
        className="round-inspector"
        data-workbench={workbench}
        aria-label={title}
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
          <strong>{title}</strong>
          <button className="rpt-btn" type="button" onClick={close}>
            {t("report.state.close")}
          </button>
        </div>
        {failed ? (
          <p>{t("report.state.error")}</p>
        ) : active && replay && p && u && facts ? (
          <>
            <nav className="round-tabs" aria-label={title}>
              {(
                [
                  "overview",
                  "status",
                  "rescue",
                  "actions",
                  "risk",
                  "timing",
                  "peers",
                  "checks",
                ] as const
              ).filter((id) => id !== "actions" || actionStorageId !== undefined).map((id) => (
                <button
                  type="button"
                  key={id}
                  data-testid={"state-" + id}
                  aria-pressed={tab === id}
                  onClick={() => {
                    if (id === "rescue" && tab !== "rescue")
                      setTarget(undefined);
                    setTab(id);
                  }}
                >
                  {id === "overview" || id === "checks"
                    ? t(`report.round.${id}`)
                    : id === "actions"
                      ? t("report.actionReview.tab")
                      : t(`report.state.${id}`)}
                </button>
              ))}
            </nav>
            {workbench && draft && (
              <div className="round-notes">
                <textarea
                  aria-label={t("report.round.draftLabel")}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <div>
                  {draftReady && append ? (
                    <button
                      type="button"
                      className="rpt-btn"
                      onClick={() => {
                        append(draft);
                        setDraft("");
                        close();
                      }}
                    >
                      {t("report.round.draftOpen")}
                    </button>
                  ) : (
                    <small>{t("report.round.copyHelp")}</small>
                  )}
                  <button
                    className="rpt-btn"
                    type="button"
                    onClick={() => setDraft("")}
                  >
                    {t("report.round.clear")}
                  </button>
                </div>
              </div>
            )}
            {tab === "checks" ? (
              <RoundChecks source={source} replay={replay} rescue={rescue} />
            ) : tab === "actions" ? (
              <ActionReviewPanel
                storageId={actionStorageId ?? null}
                roundId={source.id}
                startMs={source.startTime}
                players={replay.players}
                seek={seek ? (second) => {
                  seek(second);
                  close();
                } : undefined}
                append={workbench && draftReady && append ? insert : undefined}
              />
            ) : onlyReview ? (
              <>
                <p>{t("report.state.reviewOnly")}</p>
                {tab === "timing" ? (
                  <TimingPanel source={source} append={insert} jump={jump} />
                ) : (
                  <PeerPanel source={source} append={insert} jump={jump} />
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
                    onChange={(e) => {
                      setIndex(Number(e.target.value));
                      setTarget(undefined);
                    }}
                  >
                    {replay.players.map((player, i) => (
                      <option key={player.id} value={i}>
                        {player.name} · {player.spec}
                      </option>
                    ))}
                  </select>
                  {tab !== "risk" && tab !== "overview" && (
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
                  {nearby && (
                    <button
                      type="button"
                      className="rpt-btn"
                      onClick={() => {
                        nearby(at, p.name);
                        close();
                      }}
                    >
                      {t("report.round.eventJump")}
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
                {tab === "overview" && frame ? (
                  <RoundOverview
                    replay={replay}
                    frame={frame}
                    index={index}
                    at={at}
                    choose={setIndex}
                    seek={setAt}
                    rescue={rescue}
                    details={() => setTab("status")}
                    append={insert}
                  />
                ) : tab === "risk" ? (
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
                    key={index}
                    initialTargetId={target?.target}
                    initialSkillId={target?.id}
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
                      {rows.map(([key, value, hint]) => (
                        <div key={key}>
                          <dt>{key}</dt>
                          <dd>{hint ?? value}</dd>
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
                        {facts.cooldowns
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
                                {c.chargeStock && (
                                  <div>
                                    {t("report.state.chargeStock", {
                                      n: c.chargeStock.remaining,
                                      max: c.chargeStock.capacity,
                                    })}
                                  </div>
                                )}
                                {c.chargeStock?.spacingUntilMs != null && (
                                  <div>
                                    {t("report.state.spacingLeft", {
                                      seconds: (Math.ceil((c.chargeStock.spacingUntilMs -
                                        replay.start - Math.round(at * 1000)) / 100) / 10).toFixed(1),
                                    })}
                                  </div>
                                )}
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
                    {insert && (
                      <button
                        type="button"
                        className="rpt-btn"
                        data-testid="append-state"
                        onClick={() => {
                          insert(
                            [
                              t("report.state.ask"),
                              p.name + " · " + roundClock(at) + "s · " + mode,
                              ...rows.map(([key, value]) => [key, value].join(" · ")),
                              t("report.state.limit"),
                            ].join("\n"),
                          );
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
