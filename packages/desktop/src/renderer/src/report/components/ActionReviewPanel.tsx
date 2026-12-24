import { type ActionReview, SPELL_NAMES_ZH_GENERATED } from "@gladlog/analysis";
import { useEffect, useState } from "react";

import type { MessageKey } from "../../../../shared/i18n";
import { bridge } from "../../bridge";
import { useT } from "../../i18n/LangProvider";
import { roundClock } from "../derive/roundClock";
import { spellLabel } from "../derive/spellLabel";

type ActionWindow = ActionReview["windows"][number];
type ActionOption = ActionWindow["options"][number];
type Load =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error" }
  | { status: "ready"; review: ActionReview };
type Props = {
  storageId: string | null;
  roundId: string;
  startMs: number;
  players: ReadonlyArray<{ id: string; name: string }>;
  seek?: (second: number) => void;
  append?: (text: string) => void;
};

const conditionKeys: Readonly<Record<string, MessageKey | undefined>> = {
  cooldown: "report.actionReview.key.cooldown",
  gcd: "report.actionReview.key.gcd",
  life: "report.actionReview.key.life",
  form: "report.actionReview.key.form",
  target: "report.actionReview.key.target",
  resource: "report.actionReview.key.resource",
  commitment: "report.actionReview.key.commitment",
  control: "report.actionReview.key.control",
  school: "report.actionReview.key.school",
  range: "report.actionReview.key.range",
  sight: "report.actionReview.key.sight",
  reach: "report.actionReview.key.reach",
  "follow-up": "report.actionReview.key.follow-up",
  castTime: "report.actionReview.key.castTime",
  "break-mechanic": "report.actionReview.key.break-mechanic",
  "movement-control": "report.actionReview.key.movement-control",
  path: "report.actionReview.key.path",
};

const explanations: Readonly<Record<string, MessageKey | undefined>> = {
  "variable-prefix-estimate": "report.actionReview.code.estimate",
  variable: "report.actionReview.code.variable",
  "gcd-recent-press": "report.actionReview.code.recent",
  "area-coverage-unresolved": "report.actionReview.code.coverage",
};

export function ActionReviewPanel({
  storageId,
  roundId,
  startMs,
  players,
  seek,
  append,
}: Props) {
  const { t, lang } = useT();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [retry, setRetry] = useState(0);
  const [windowIndex, setWindowIndex] = useState(0);
  const [optionIndex, setOptionIndex] = useState(0);

  useEffect(() => {
    if (!storageId) return;
    let current = true;
    async function loadReview(id: string) {
      try {
        const review = await bridge()?.matches?.getActionReview?.(
          id,
          roundId,
          startMs,
        );
        if (!current) return;
        setLoad(
          !review
            ? { status: "missing" }
            : review.startMs === startMs
              ? { status: "ready", review }
              : { status: "error" },
        );
      } catch {
        if (current) setLoad({ status: "error" });
      }
    }
    void loadReview(storageId);
    return () => {
      current = false;
    };
  }, [storageId, roundId, startMs, retry]);

  if (!storageId || load.status === "missing")
    return <p role="status">{t("report.actionReview.missing")}</p>;
  if (load.status === "loading")
    return <p role="status">{t("report.actionReview.loading")}</p>;
  if (load.status === "error")
    return (
      <>
        <p role="alert">{t("report.actionReview.error")}</p>
        <button
          className="rpt-btn"
          type="button"
          onClick={() => {
            setLoad({ status: "loading" });
            setRetry((count) => count + 1);
          }}
        >
          {t("report.state.TimingPanel.retry")}
        </button>
      </>
    );
  const { review } = load;
  const selected = review.windows[windowIndex];
  if (!selected) return <p role="status">{t("report.actionReview.empty")}</p>;

  const time = (ms: number) =>
    t("report.actionReview.seconds", { s: roundClock((ms - startMs) / 1000) });
  const player = (id: string) =>
    players.find((p) => p.id === id)?.name ||
    t("report.actionReview.unknownPlayer");
  const windowLabel = (item: ActionWindow) =>
    t("report.actionReview.windowLabel", {
      from: time(item.fromMs),
      to: time(item.toMs),
      target: player(item.targetId),
      cause: t(`report.actionReview.${item.cause}`),
    });
  const optionLabel = (item: ActionOption) =>
    t("report.actionReview.optionLabel", {
      actor: player(item.actorId),
      target: player(item.targetId),
      skill: item.spellId
        ? spellLabel(
            item.spellId,
            lang === "zh" ? SPELL_NAMES_ZH_GENERATED[item.spellId] : undefined,
            lang,
          ) || "#" + item.spellId
        : t(`report.actionReview.kind.${item.kind}`),
      status: t(`report.actionReview.${item.status}`),
    });

  const option = selected.options[optionIndex];
  const timing = option
    ? [
        option.snapshotMs == null
          ? null
          : t("report.actionReview.snapshot", {
              time: time(option.snapshotMs),
            }),
        option.firstObservedMs == null
          ? null
          : t("report.actionReview.observedAt", {
              time: time(option.firstObservedMs),
            }),
        option.firstEvidenceMs == null
          ? null
          : t("report.actionReview.evidenceAt", {
              time: time(option.firstEvidenceMs),
            }),
      ].filter((label) => label !== null)
    : [];
  const anchor = [
    option?.firstObservedMs,
    option?.firstEvidenceMs,
    option?.snapshotMs,
    selected.anchorMs,
  ].find((ms) => ms != null && ms >= startMs && ms <= review.endMs);
  const conditions = (option?.constraints ?? []).map((condition) => ({
    label: t(
      Object.hasOwn(conditionKeys, condition.key)
        ? conditionKeys[condition.key]!
        : "report.actionReview.key.other",
    ),
    details: [
      t(`report.actionReview.condition.${condition.state}`),
      condition.code && Object.hasOwn(explanations, condition.code)
        ? t(explanations[condition.code]!)
        : null,
      condition.required ? t("report.actionReview.required") : null,
      condition.lines.length
        ? t("report.actionReview.lines", { lines: condition.lines.join(", ") })
        : null,
      condition.key === "castTime" &&
      condition.latestFinishMs != null &&
      Number.isFinite(condition.latestFinishMs)
        ? t("report.actionReview.margin", {
            ms: selected.toMs - condition.latestFinishMs,
          })
        : null,
    ].filter((label) => label !== null),
  }));
  const scope = [
    option?.status === "unknown" ? t("report.actionReview.unknownScope") : null,
    t("report.actionReview.scope"),
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <section aria-label={t("report.actionReview.tab")}>
      <div className="action-review-pickers">
        <label>
          {t("report.actionReview.window")}
          <select
            value={windowIndex}
            onChange={(event) => {
              setWindowIndex(Number(event.currentTarget.value));
              setOptionIndex(0);
            }}
          >
            {review.windows.map((item, index) => (
              <option key={index} value={index}>
                {windowLabel(item)}
              </option>
            ))}
          </select>
        </label>
        {option && (
          <label>
            {t("report.actionReview.action")}
            <select
              value={optionIndex}
              onChange={(event) =>
                setOptionIndex(Number(event.currentTarget.value))
              }
            >
              {selected.options.map((item, index) => (
                <option key={index} value={index}>
                  {optionLabel(item)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {option && (
        <p className="action-review-summary">
          <strong>{optionLabel(option)}</strong>
        </p>
      )}
      <p className="action-review-times">
        <span>
          {t("report.actionReview.anchor", { time: time(selected.anchorMs) })}
        </span>
        {selected.hpPct != null && (
          <span>{t("report.actionReview.health", { hp: selected.hpPct })}</span>
        )}
        {timing.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </p>
      {option ? (
        <>
          <p>{scope}</p>
          {conditions.length ? (
            <dl aria-label={t("report.actionReview.conditions")}>
              {conditions.map(({ label, details }, index) => (
                <div key={index}>
                  <dt>{label}</dt>
                  <dd>{details.join(" · ")}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p>{t("report.actionReview.noConditions")}</p>
          )}
        </>
      ) : (
        <p>{t("report.actionReview.noActions")}</p>
      )}
      <div className="round-actions">
        {seek && anchor != null && (
          <button type="button" onClick={() => seek((anchor - startMs) / 1000)}>
            {t("report.actionReview.seek", { time: time(anchor) })}
          </button>
        )}
        {option && append && (
          <button
            type="button"
            onClick={() =>
              append(
                [
                  t("report.actionReview.draftWindow", {
                    window: windowLabel(selected),
                  }),
                  optionLabel(option),
                  ...timing,
                  ...conditions.map(({ label, details }) =>
                    [label, ...details].join(" · "),
                  ),
                  scope,
                ].join("\n"),
              )
            }
          >
            {t("report.actionReview.add")}
          </button>
        )}
      </div>
    </section>
  );
}
