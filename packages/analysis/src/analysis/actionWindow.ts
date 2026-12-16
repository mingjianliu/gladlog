import type { ActionPoint, CandidateEvent } from "./types";

export const EXTERNAL_FREE_WINDOW_S = 5;
const axes = ["control", "cooldown", "gcd", "mana", "range", "sight"] as const;
type Axis = (typeof axes)[number];
const labels: Record<Axis, string> = {
  control: "control or school lock",
  cooldown: "cooldown timing",
  gcd: "global cooldown",
  mana: "mana",
  range: "range",
  sight: "line of sight",
};

/** Constraint intersection at one instant. Missing observations cannot
 * override a restriction or serve as evidence that the skill could land. */
export function summarizeActionPoints(
  points: readonly ActionPoint[],
  deathS: number,
) {
  const blockedBy = new Map<Axis, number>();
  const missing = new Set<Axis>();
  let supported = 0,
    blocked = 0,
    unknown = 0;
  const grid = Math.round(deathS * 1000);
  let prev = -1;
  for (const { ms, checks } of points) {
    if (
      !Number.isFinite(grid) ||
      !Number.isSafeInteger(ms) ||
      ms <= prev ||
      ms < grid - EXTERNAL_FREE_WINDOW_S * 1000 ||
      ms >= grid
    )
      throw new Error("Invalid action sample time");
    prev = ms;
    let restricted = false,
      incomplete = false;
    for (const axis of axes) {
      const value = checks[axis];
      if (value === false) {
        restricted = true;
        blockedBy.set(axis, (blockedBy.get(axis) ?? 0) + 1);
      } else if (value === null) {
        incomplete = true;
        missing.add(axis);
      } else if (value !== true)
        throw new Error("Invalid action constraint: " + axis);
    }
    if (restricted) blocked++;
    else if (incomplete) unknown++;
    else supported++;
  }
  return { supported, blocked, unknown, blockedBy, missing };
}

export function actionWindowNote(events: readonly CandidateEvent[]) {
  const entries = events.map((e) => {
    const points = e.actionPoints!;
    const { supported, blocked, unknown, blockedBy, missing } =
      summarizeActionPoints(points, e.t);
    const causes = [...blockedBy].map(([k, n]) => labels[k] + " " + n);
    const gaps = [...missing].map((k) => labels[k]);
    return (
      e.facts.external +
      " at death " +
      e.facts.t +
      "s: " +
      points.length +
      " samples, " +
      supported +
      " jointly supported, " +
      blocked +
      " restricted, " +
      unknown +
      " unresolved" +
      (causes.length
        ? " (overlapping restrictions: " + causes.join(", ") + ")"
        : "") +
      (gaps.length ? "; incomplete readings for " + gaps.join(", ") : "")
    );
  });
  return (
    `- For external-unused, for the listed saves NEVER quote freeGapS or describe a continuous casting window. If discussing one, explain the main restriction or uncertainty in plain language. A supported sample is only a possible opportunity. Missing evidence is not a blocker. These samples before death intersect control, cooldown timing, global cooldown, mana, range and line of sight at each instant. They cannot establish continuous freedom, successful delivery or a missed save. If none jointly supported, keep advice conditional. ` +
    entries.join(" / ")
  );
}
