import {
  readTacticalPlan,
  type TacticalPlan,
} from "@gladlog/analysis/src/analysis/tacticalPlan";
import type { RawFinding } from "@gladlog/analysis/src/analysis/types";

import type { Action } from "./tacticalAudit";

export interface PlanEvidence {
  roster: ReadonlyMap<number, string>;
  actors: ReadonlySet<string>;
  actions: readonly Action[];
  durationMs: number;
  inspect: (
    actor: string,
    target: string,
    spell: string,
    ms: number,
  ) => unknown;
}

const cues = new Set([
  "SPELL_CAST_SUCCESS",
  "SPELL_CAST_START",
  "SPELL_AURA_APPLIED",
  "SPELL_INTERRUPT",
]);

// The roster and spell must match in the rendered second. Duplicate ticks
// aren't a cue. Never search adjacent seconds, pick a convenient source or
// pretend two distinct timestamps are a single observation.
export function resolveCue(
  cue: NonNullable<TacticalPlan["cue"]>,
  c: PlanEvidence,
) {
  const source = c.roster.get(cue.source);
  const rows = c.actions.filter(
    (a) =>
      a.src === source &&
      a.name === cue.spell &&
      Math.floor(a.at / 1000) === cue.second &&
      cues.has(a.kind),
  );
  if (!rows.length) return { state: "unmatched" as const };
  if (new Set(rows.map((a) => a.at)).size !== 1)
    return { state: "ambiguous" as const, lines: rows.map((a) => a.line) };
  return {
    state: "located" as const,
    at: rows[0].at,
    lines: rows.map((a) => a.line),
  };
}

export function checkPlan(
  raw: RawFinding & { plan?: unknown },
  c: PlanEvidence,
) {
  const bound = readTacticalPlan(raw.plan, raw, c.roster);
  if (bound.status !== "bound") return bound;
  const p = bound.plan;
  const actor = c.roster.get(p.actor)!;
  if (!c.actors.has(actor))
    return { status: "invalid" as const, reason: "enemy-actor" };
  const cue = p.cue ? resolveCue(p.cue, c) : { state: "general" as const };
  const result = { ...bound, cue };
  if (cue.state !== "located" || p.kind !== "cast" || p.target === null)
    return result;
  // A boundary probe, not a claim that the player had a whole global or
  // should have reacted in one millisecond. "Before" is not foreknowledge.
  const ms =
    cue.at + (p.timing === "before" ? -1 : p.timing === "after" ? 1 : 0);
  if (ms < 0 || ms > c.durationMs)
    return { ...result, boundary: { state: "outside-round" } };
  return {
    ...result,
    boundary: {
      ms,
      reading: c.inspect(actor, c.roster.get(p.target)!, p.action, ms),
    },
  };
}

// Match rendered prose, including interpolation. The caller supplies the
// original raw row only for survivors of the first full audit.
export function checkRetainedPlan(
  finding: RawFinding,
  before: readonly RawFinding[],
  sources: readonly {
    raw: RawFinding & { plan?: unknown };
    rendered: RawFinding;
  }[],
  c: PlanEvidence,
) {
  const same = (f: RawFinding) =>
    f.title === finding.title &&
    f.category === finding.category &&
    f.severity === finding.severity &&
    f.explanation === finding.explanation &&
    JSON.stringify(f.eventIds) === JSON.stringify(finding.eventIds);
  if (!before.some(same)) return { status: "repaired-unbound" as const };
  const matches = sources.filter((s) => same(s.rendered));
  if (matches.length !== 1)
    return {
      status: "invalid" as const,
      reason: matches.length ? "ambiguous-finding" : "unmatched-finding",
    };
  return checkPlan(matches[0].raw, c);
}
