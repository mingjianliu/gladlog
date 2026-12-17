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
type Result = ReturnType<Data["inspect"]>;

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
  const [load, setLoad] = useState<{ source: ReportSource; data: Data | null }>();
  const [selectedTarget, setTarget] = useState(initialTargetId ?? "");
  const [selectedSkill, setSkill] = useState(initialSkillId ?? "");
  useEffect(() => {
    let ignore = false;
    void inspectRescue(source).then(
      (data) => {
        if (!ignore) setLoad({ source, data });
      },
      () => {
        if (!ignore) setLoad({ source, data: null });
      },
    );
    return () => {
      ignore = true;
    };
  }, [source]);
  if (load?.source !== source)
    return <p>{t("report.state.RescuePanel.pending")}</p>;
  if (!load.data) return <p>{t("report.state.RescuePanel.failed")}</p>;
  const data = load.data;
  const actor = data.players[index];
  if (!actor) return null;
  const mode = review ? "review" : "live";
  const targets = data.targets(actor.id);
  const skills = data.spells(actor.id, at, mode);
  const exact = skills.filter((s) => s.observedNow);
  const skill = selectedSkill
    ? skills.find((s) => s.id === selectedSkill)
    : exact.length === 1 ? exact[0] : skills[0];
  const observed = skill
    ? (data.observedTargets?.(actor.id, skill.id, at, mode) ?? [])
    : [];
  const target = selectedTarget
    ? targets.find((p) => p.id === selectedTarget)
    : observed.length > 1
      ? undefined
      : targets.find((p) => p.id === observed[0]) ??
        targets.find((p) => p.id !== actor.id) ??
        actor;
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
  const cooldown = (value: string, reason: Result["cooldownGap"]["before"]) =>
    value === "unknown" && reason
      ? t(`report.state.RescuePanel.gap.${reason}`)
      :
    value === "ready-modeled"
      ? t("report.state.RescuePanel.ready")
      : value === "on-cooldown-modeled"
        ? t("report.state.RescuePanel.cooling")
        : value === "passive"
          ? t("report.state.RescuePanel.passive")
          : value === "unavailable"
            ? t("report.state.RescuePanel.unavailable")
            : t("report.state.RescuePanel.unknown");
  const spaceReason = (reason: Result["positionEvidence"]["rangeReason"] | Result["positionEvidence"]["sightReason"]) =>
    reason ? ` · ${t(`report.state.RescuePanel.reason.${reason}`)}` : "";
  const rangeLabel = t(result?.positionEvidence?.rangeReference
    ? "report.state.RescuePanel.reference"
    : result?.positionEvidence?.rangeReason === "self-observed"
      ? "report.state.RescuePanel.rangeObserved"
      : "report.state.RescuePanel.range");
  const rangeReading = (value: Result) => {
    const ref = value.positionEvidence?.rangeReference;
    if (ref) return [
      measure(ref.yards),
      t(ref.unitTarget
        ? "report.state.RescuePanel.referenceOnly"
        : "report.state.RescuePanel.unverifiedTarget"),
      ref.mismatch && t("report.state.RescuePanel.referenceMismatch"),
    ].filter(Boolean).join(" · ");
    return value.positionEvidence?.rangeReason === "self-observed"
      ? t("report.state.RescuePanel.reason.self-observed")
      : `${measure(value.nominal)}${spaceReason(value.positionEvidence?.rangeReason)}`;
  };
  const positionLabel = (sample: Result["positionEvidence"]["actor"]) => {
    const label = t(`report.round.position.${sample.state}`);
    if (sample.ageMs === null) return label;
    const lines = sample.samples.flatMap(({ line }) => line === null ? [] : [String(line + 1)]);
    return [label, `${sample.ageMs} ms`, sample.method && t(`report.round.method.${sample.method}`),
      lines.length > 0 && `${t("report.round.link")} #${lines.join(", #")}`].filter(Boolean).join(" · ");
  };
  const cooldownEvidence = (value: Result): [string, string][] =>
    value.status === "observed"
      ? [
          [t("report.state.RescuePanel.cooldownBefore"), cooldown(value.cooldownBefore, value.cooldownGap?.before)],
          [t("report.state.RescuePanel.cooldownAfter"), cooldown(value.cooldown, value.cooldownGap?.after)],
        ]
      : [[t("report.state.RescuePanel.cooldown"), cooldown(value.cooldown, value.cooldownGap?.after)]];
  const effectRecipient = (value: Result) =>
    review && value.status === "observed" && value.effectTargetId
      ? data.players.find((p) => p.id === value.effectTargetId)?.name ??
        t("report.state.RescuePanel.unknown")
      : null;
  const recipient = result ? effectRecipient(result) : null;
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
      {skills.length > 0 ? (
        <div>
          <label>
            {t("report.state.RescuePanel.skill")}{" "}
            <select
              value={skill?.id ?? ""}
              onChange={(event) => setSkill(event.target.value)}
            >
              {!skill && (
                <option value="" disabled>
                  {t("report.state.RescuePanel.chooseSkill")}
                </option>
              )}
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
          {observed.length > 1 && !target && !selectedTarget && (
            <p>{t("report.state.RescuePanel.ambiguousTarget")}</p>
          )}
          {skill?.observedOnly && (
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
            <dt>{rangeLabel}</dt>
            <dd>
              {rangeReading(result)}
              {result.outOfRange && ` · ${t("report.state.RescuePanel.out")}`}
            </dd>
          </div>
          <div>
            <dt>{t("report.state.RescuePanel.sight")}</dt>
            <dd>
              {t(`report.state.RescuePanel.sightCopy.${result.geometry}`)}{spaceReason(result.positionEvidence?.sightReason)}
            </dd>
          </div>
          {result.positionEvidence && actor.id !== target.id && (
            <>
              <div><dt>{t("report.round.fromSample")}</dt><dd>{positionLabel(result.positionEvidence.actor)}</dd></div>
              <div><dt>{t("report.round.toSample")}</dt><dd>{positionLabel(result.positionEvidence.target)}</dd></div>
              {(result.positionEvidence.rangeConflict || result.positionEvidence.sightConflict) && (
                <div><dt>{t("report.round.split")}</dt><dd>{t("report.round.conflictingSamples")}</dd></div>
              )}
            </>
          )}
          {result.cooldownEvidence?.before?.returnWithinSlack && (
            <div><dt>{t("report.round.slack")}</dt><dd>{seconds(result.cooldownEvidence.before.readyMs)}</dd></div>
          )}
          {result.status === "observed" && result.cooldownBefore === "on-cooldown-modeled" && (
            <div><dt>{t("report.round.cdConflict")}</dt><dd>{t("report.round.trustLog")}</dd></div>
          )}
          {cooldownEvidence(result).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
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
          {result.status === "observed" && (
            <div>
              <dt>{t("report.round.loggedTarget")}</dt>
              <dd>{target.name}</dd>
            </div>
          )}
          {recipient && (
            <div>
              <dt>{t("report.round.effectRecipient")}</dt>
              <dd>{recipient}</dd>
            </div>
          )}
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
                      {cooldownEvidence(evidence).map(([label, value]) =>
                        evidence.status === "observed" ? `${label} · ${value}` : value,
                      ).join(" · ")} ·{" "}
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
                `${t("report.state.RescuePanel.distance")} · ${measure(result.distance)} · ${rangeLabel} · ${rangeReading(result)}`,
                `${t("report.state.RescuePanel.sight")} · ${t(`report.state.RescuePanel.sightCopy.${result.geometry}`)}${spaceReason(result.positionEvidence?.sightReason)}`,
                ...cooldownEvidence(result).map(([label, value]) => `${label} · ${value}`),
                `${t("report.state.RescuePanel.sample")} · ${actor.name} ${anchor(result.actorSample.ms, result.actorSample.line)} · ${target.name} ${anchor(result.targetSample.ms, result.targetSample.line)}`,
                ...(result.status === "observed"
                  ? [`${t("report.round.loggedTarget")} · ${target.name}`]
                  : []),
                ...(recipient ? [`${t("report.round.effectRecipient")} · ${recipient}`] : []),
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
