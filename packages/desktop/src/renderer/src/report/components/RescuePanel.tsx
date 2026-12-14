import { useEffect, useState } from "react";

import { useT } from "../../i18n/LangProvider";
import { roundClock } from "../derive/roundClock";
import { inspectRescue } from "../derive/roundInspector";
import { spellLabel } from "../derive/spellLabel";
import type { ReportSource } from "../derive/types";

type Props = {
  source: ReportSource;
  at: number;
  index: number;
  review: boolean;
  initialTargetId?: string;
  initialSkillId?: string;
  append?: (message: string) => void;
};
type Data = Awaited<ReturnType<typeof inspectRescue>>;

export function RescuePanel(props: Props) {
  return (
    <RescuePanelContent
      key={`${props.source.id}:${props.initialTargetId ?? ""}:${props.initialSkillId ?? ""}`}
      {...props}
    />
  );
}

function RescuePanelContent({
  source,
  at,
  index,
  review,
  append,
  initialTargetId,
  initialSkillId,
}: Props) {
  const { lang, t } = useT();
  const [load, setLoad] = useState<{ data: Data } | { failed: true }>();
  const [selectedTarget, setTarget] = useState(initialTargetId ?? "");
  const [selectedSkill, setSkill] = useState(initialSkillId ?? "");
  useEffect(() => {
    let ignore = false;
    void inspectRescue(source).then(
      (data) => {
        if (!ignore) setLoad({ data });
      },
      () => {
        if (!ignore) setLoad({ failed: true });
      },
    );
    return () => {
      ignore = true;
    };
  }, [source]);
  if (!load) return <p>{t("report.state.RescuePanel.pending")}</p>;
  if ("failed" in load) return <p>{t("report.state.RescuePanel.failed")}</p>;
  const data = load.data;
  const actor = data.players[index];
  if (!actor) return null;
  const mode = review ? "review" : "live";
  const targets = data.targets(actor.id);
  const skills = data.spells(actor.id, at, mode);
  const exact = skills.filter((s) => s.observedNow);
  const skill =
    skills.find((s) => s.id === selectedSkill) ??
    (exact.length === 1 ? exact[0] : skills[0]);
  const observed = skill
    ? (data.observedTargets?.(actor.id, skill.id, at, mode) ?? [])
    : [];
  const target =
    targets.find((p) => p.id === selectedTarget) ??
    (observed.length > 1
      ? undefined
      : (targets.find((p) => p.id === observed[0]) ??
        targets.find((p) => p.id !== actor.id) ??
        actor));
  const result =
    skill && target
      ? data.inspect(at, mode, actor.id, skill.id, target.id)
      : undefined;
  const death = data.firstDeath(at, mode);
  const seconds = (ms: number | null) =>
    ms === null
      ? t("report.state.RescuePanel.unknown")
      : `${roundClock((ms - data.start) / 1000)}s`;
  const anchor = (ms: number | null, line: number | null) =>
    `${seconds(ms)}${line === null ? "" : ` · ${t("report.state.RescuePanel.line")} ${line + 1}`}`;
  const castAnchor = (
    ms: number | null,
    line: number | null,
    lines: number[] = [],
  ) =>
    line === null && lines.length > 0
      ? `${seconds(ms)} · ${t("report.state.RescuePanel.castLines", { lines: lines.map((i) => i + 1).join(", ") })}`
      : anchor(ms, line);
  const measure = (v: number | null) =>
    v === null
      ? t("report.state.RescuePanel.unknown")
      : `${v.toFixed(1)} ${t("report.state.RescuePanel.yards")}`;
  const cooldown = (value: string) =>
    value === "ready-modeled"
      ? t("report.state.RescuePanel.ready")
      : value === "on-cooldown-modeled"
        ? t("report.state.RescuePanel.cooling")
        : value === "passive"
          ? t("report.state.RescuePanel.passive")
          : value === "unavailable"
            ? t("report.state.RescuePanel.unavailable")
            : t("report.state.RescuePanel.unknown");
  const describeStatus = (status: NonNullable<typeof result>["status"]) =>
    status === "observed"
      ? t("report.state.RescuePanel.observed")
      : status === "modeled-restriction"
        ? t("report.state.RescuePanel.modeled")
        : status === "inapplicable"
          ? t("report.state.RescuePanel.inapplicable")
          : t("report.state.RescuePanel.unknown");
  const actionText = result
    ? [
        describeStatus(result.status),
        result.outOfRange ? t("report.state.RescuePanel.out") : "",
        result.locked ? t("report.state.RescuePanel.locked") : "",
        ...result.controls.map((control) => control.name),
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  return (
    <section aria-label={t("report.state.RescuePanel.title")}>
      <h3>{t("report.state.RescuePanel.title")}</h3>
      {skill ? (
        <div>
          <label>
            {t("report.state.RescuePanel.skill")}{" "}
            <select
              value={skill.id}
              onChange={(event) => setSkill(event.target.value)}
            >
              {skills.map((item) => (
                <option value={item.id} key={item.id}>
                  {spellLabel(item.id, item.name, lang)}
                  {item.observedOnly
                    ? ` · ${t("report.state.RescuePanel.observedOnly")}`
                    : ""}
                </option>
              ))}
            </select>
          </label>{" "}
          <label>
            {t("report.state.RescuePanel.target")}{" "}
            <select
              value={target?.id ?? ""}
              onChange={(event) => setTarget(event.target.value)}
            >
              {!target && (
                <option value="" disabled>
                  {t("report.state.RescuePanel.chooseTarget")}
                </option>
              )}
              {targets.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          {!target && <p>{t("report.state.RescuePanel.ambiguousTarget")}</p>}
          {skill.observedOnly && (
            <p>{t("report.state.RescuePanel.observedOnlyDetail")}</p>
          )}
        </div>
      ) : (
        <p>{t("report.state.RescuePanel.noSpell")}</p>
      )}
      {result && target && (
        <dl>
          <div>
            <dt>{t("report.state.RescuePanel.distance")}</dt>
            <dd>{measure(result.distance)}</dd>
          </div>
          <div>
            <dt>{t("report.state.RescuePanel.range")}</dt>
            <dd>
              {measure(result.nominal)}
              {result.outOfRange && ` · ${t("report.state.RescuePanel.out")}`}
            </dd>
          </div>
          <div>
            <dt>{t("report.state.RescuePanel.sight")}</dt>
            <dd>
              {t(`report.state.RescuePanel.sightCopy.${result.geometry}`)}
            </dd>
          </div>
          <div>
            <dt>{t("report.state.RescuePanel.cooldown")}</dt>
            <dd>{cooldown(result.cooldown)}</dd>
          </div>
          <div>
            <dt>{t("report.state.RescuePanel.action")}</dt>
            <dd>
              {result.status === "observed"
                ? `${t("report.state.RescuePanel.observed")} ${castAnchor(result.observedMs, result.castLine, result.castLines)}`
                : result.status === "modeled-restriction"
                  ? t("report.state.RescuePanel.modeled")
                  : result.status === "inapplicable"
                    ? t("report.state.RescuePanel.inapplicable")
                    : t("report.state.RescuePanel.unknown")}
              {result.controls.length > 0 &&
                ` · ${t("report.state.RescuePanel.blocked")} (${result.controls.map((control) => spellLabel(control.id, control.name, lang)).join(", ")})`}
              {result.locked && ` · ${t("report.state.RescuePanel.locked")}`}
            </dd>
          </div>
          {result.lastCast && result.observedMs === null && (
            <div>
              <dt>{t("report.state.RescuePanel.recentCast")}</dt>
              <dd>
                {castAnchor(
                  result.lastCast.ms,
                  result.lastCast.line,
                  result.lastCast.lines,
                )}
              </dd>
            </div>
          )}
          <div>
            <dt>{t("report.state.RescuePanel.sample")}</dt>
            <dd>
              {actor.name}:{" "}
              {anchor(result.actorSample.ms, result.actorSample.line)} ·{" "}
              {target.name}:{" "}
              {anchor(result.targetSample.ms, result.targetSample.line)}
            </dd>
          </div>
        </dl>
      )}
      {death && (
        <div>
          <h4>{t("report.state.RescuePanel.first")}</h4>
          <p>
            {death.name} · {anchor(death.ms, death.line)} ·{" "}
            {t("report.state.RescuePanel.checkpoint")}{" "}
            {seconds(death.checkpoint)} (
            {death.hp === null
              ? t("report.state.RescuePanel.unknown")
              : `${death.hp}% HP`}
            )
          </p>
          {death.rescuedBy.length === 0 ? (
            <p>{t("report.state.RescuePanel.noHealer")}</p>
          ) : (
            death.rescuedBy.map(({ player, effective, options }) => (
              <details key={player.id}>
                <summary>
                  {player.name} · {t("report.state.RescuePanel.effective")}{" "}
                  {effective.toLocaleString(lang)}
                </summary>
                <ul>
                  {options.map(({ id, name, evidence }) => (
                    <li key={id}>
                      {spellLabel(id, name, lang)} ·{" "}
                      {evidence.status === "modeled-restriction"
                        ? t("report.state.RescuePanel.modeled")
                        : evidence.status === "observed"
                          ? t("report.state.RescuePanel.observed")
                          : evidence.status === "inapplicable"
                            ? t("report.state.RescuePanel.inapplicable")
                            : t("report.state.RescuePanel.unknown")}
                      {" · "}
                      {cooldown(evidence.cooldown)} ·{" "}
                      {measure(evidence.distance)} ·{" "}
                      {t(
                        `report.state.RescuePanel.sightCopy.${evidence.geometry}`,
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            ))
          )}
        </div>
      )}
      <p>{t("report.state.RescuePanel.limits")}</p>
      {append && skill && target && result && (
        <button
          type="button"
          className="rpt-btn"
          data-testid="append-rescue"
          onClick={() =>
            append(
              [
                `${t("report.state.RescuePanel.title")} · ${roundClock(at)}s · ${review ? t("report.state.RescuePanel.review") : t("report.state.RescuePanel.live")}`,
                `${actor.name} → ${target.name} · ${spellLabel(skill.id, skill.name, lang)}`,
                `${t("report.state.RescuePanel.action")} · ${actionText}`,
                `${t("report.state.RescuePanel.distance")} · ${measure(result.distance)} · ${t("report.state.RescuePanel.range")} · ${measure(result.nominal)}`,
                `${t("report.state.RescuePanel.sight")} · ${t(`report.state.RescuePanel.sightCopy.${result.geometry}`)} · ${t("report.state.RescuePanel.cooldown")} · ${cooldown(result.cooldown)}`,
                `${t("report.state.RescuePanel.sample")} · ${actor.name} ${anchor(result.actorSample.ms, result.actorSample.line)} · ${target.name} ${anchor(result.targetSample.ms, result.targetSample.line)}`,
                ...(result.observedMs === null
                  ? []
                  : [
                      castAnchor(
                        result.observedMs,
                        result.castLine,
                        result.castLines,
                      ),
                    ]),
                ...(result.observedOnly
                  ? [t("report.state.RescuePanel.observedOnlyDetail")]
                  : []),
                t("report.state.RescuePanel.limits"),
              ].join("\n"),
            )
          }
        >
          {t("report.state.RescuePanel.append")}
        </button>
      )}
    </section>
  );
}
