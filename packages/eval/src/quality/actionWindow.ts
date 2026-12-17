import { type ActionConstraint, actionFeasibility } from "./actionFeasibility";
import type { ActionPoint, CandidateEvent } from "@gladlog/analysis/src/analysis/types";

import { EXTERNAL_FREE_WINDOW_S } from "@gladlog/analysis/src/analysis/candidates/deathWindow";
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

/** The six inputs belong to a single actor, spell, recipient and instant. */
export function actionPointStatus(checks: ActionPoint["checks"]) {
  return actionFeasibility(
    axes.map((axis): ActionConstraint => {
      const value = checks[axis];
      if (value === null) return { state: "unknown" };
      if (typeof value !== "boolean")
        throw new Error("Invalid action constraint: " + axis);
      return { state: value ? "supported" : "restricted" };
    }),
  );
}

/** Constraint intersection at one instant. Missing observations cannot
 * override a restriction or serve as evidence that the skill could land. */
export function summarizeActionPoints(
  points: readonly ActionPoint[],
  deathS: number,
) {
  const blockedBy = new Map<Axis, number>();
  const missing = new Set<Axis>();
  const unknownBy = new Map<Axis, number>();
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
    const status = actionPointStatus(checks);
    for (const axis of axes) {
      const value = checks[axis];
      if (value === false) {
        blockedBy.set(axis, (blockedBy.get(axis) ?? 0) + 1);
      } else if (value === null) {
        missing.add(axis);
        unknownBy.set(axis, (unknownBy.get(axis) ?? 0) + 1);
      }
    }
    if (status === "blocked") blocked++;
    else if (status === "unknown") unknown++;
    else supported++;
  }
  return { supported, blocked, unknown, blockedBy, missing, unknownBy };
}

export function actionWindowNote(events: readonly CandidateEvent[]) {
  const entries = events.map((e) => {
    const points = e.actionPoints!;
    const { supported, blocked, unknown, blockedBy, unknownBy } =
      summarizeActionPoints(points, e.t);
    const n = points.length;
    const readings = axes.map((axis) => {
      const restricted = blockedBy.get(axis) ?? 0;
      const missing = unknownBy.get(axis) ?? 0;
      return `${labels[axis]}: ${n - restricted - missing}/${n} supported, ${restricted}/${n} restricted, ${missing}/${n} unknown`;
    });
    // Joint availability covers six checks. It says nothing by itself
    // about the intersection of the two spatial observations.
    const inReach = points.filter(
      ({ checks }) => checks.range === true && checks.sight === true,
    ).length;
    readings.push(
      `range and line of sight supported together at ${inReach}/${n} samples. The six-check total also requires global cooldown evidence`,
    );
    if (n && supported === n) {
      readings.push(
        'if mentioning availability, explicitly say "at the sampled moments" in the reply language. Leave the time between samples unknown',
      );
    }
    // Split only when all restricted points carry consistent source details.
    // A legacy combined gate alone cannot tell us that a spell was cooling.
    const limited = points.filter((p) => p.checks.cooldown === false);
    if (limited.length) {
      let cooling = 0;
      let recent = 0;
      for (const { cooldownTiming: timing } of limited) {
        if (!timing || timing.readyInTime !== false) continue;
        if (timing.reason === "cooling" && timing.readyAtInstant === false)
          cooling++;
        if (timing.reason === "recent-return" && timing.readyAtInstant === true)
          recent++;
      }
      if (cooling + recent === limited.length)
        readings.push(
          `cooldown timing breakdown: ${cooling}/${n} still cooling, ${recent}/${n} ready but within reaction margin`,
        );
    }
    return (
      `${e.facts.external}${e.facts.victim ? " for " + e.facts.victim : ""} at death ${e.facts.t}s: ${n} samples across all six checks, ` +
      `${supported} jointly supported, ${blocked} restricted, ${unknown} unresolved. ` +
      readings.join("; ")
    );
  });
  return (
    "- For external-unused, never quote freeGapS or describe a continuous casting window. Describe possible opportunities conditionally. " +
    "Even all samples passing cannot prove continuous freedom to cast. No sample count can prove or rule out a missed save, delivery or survival. " +
    "Use each check's own fraction of all samples. Restrictions can overlap. Never assign the joint total to one cause or call half or less a majority. " +
    "Unknown is neither blocked nor supported. Cooldown timing includes reaction margin. A refusal for another spell is not evidence for this save. " +
    entries.join(" / ")
  );
}
