import { KICK_RUN_SPEED_YD_S } from "@gladlog/analysis/src/analysis/candidates/kickPriority";
import type { PositionSampleEvidence } from "@gladlog/analysis/src/utils/replayPosition";
import { distanceBetween } from "@gladlog/analysis/src/utils/roundState";

import type { PlanEvidence } from "../../src/quality/structuredTactics";
import type { observationCards } from "./tacticalObservations";

type Kick = ReturnType<typeof observationCards>["kicks"][number];
type Sample = Pick<
  PositionSampleEvidence,
  "point" | "state" | "sampleLine" | "ageMs"
>;
type SpaceInput = Pick<
  PlanEvidence,
  "actions" | "roster" | "actors" | "durationMs"
> & {
  owner: string;
  position: (id: string, ms: number) => Sample;
  castRange: (spell: string) => number | null;
};

// Offline sensitivity only. A point on the far side of the target's nominal
// cast circle need not be reachable, visible or safe. Never select a target
// by proximity or look at a later success to fill an empty destination.
export function kickSpace(k: Kick, c: SpaceInput) {
  const setup = k.setup;
  if (!setup) return { state: "unbound" as const };
  const start = setup.sample + 1,
    end = k.landedAt;
  const kicker = c.roster.get(Number(setup.enemy));
  if (
    !kicker ||
    c.actors.has(kicker) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    start >= end ||
    end > c.durationMs
  )
    return { state: "unbound" as const };
  const receipts = c.actions.filter(
    (a) => a.kind === "SPELL_INTERRUPT" && a.at === end && a.dst === c.owner,
  );
  const starts = c.actions.filter(
    (a) =>
      a.src === c.owner &&
      a.at === start &&
      a.name === k.interrupted &&
      (a.kind === "SPELL_CAST_START" || a.kind === "SPELL_CAST_SUCCESS"),
  );
  if (
    receipts.length !== 1 ||
    receipts[0].src !== kicker ||
    receipts[0].name !== k.enemyInterrupt ||
    starts.length !== 1
  )
    return { state: "unbound" as const };
  const cast = starts[0];
  const roster = [...c.roster];
  const target = roster.find(([, id]) => id === cast.dst);
  const unknown = !cast.dst || /^0+$/.test(cast.dst);
  // These are geometric references only. No spell eligibility is inferred.
  const scenarios = target
    ? [target]
    : unknown
      ? roster.filter(([, id]) => id !== c.owner)
      : [];
  const range = c.castRange(cast.id);
  const kick = Number(k.enemyNominalYd);
  const nominalKickYd = Number.isFinite(kick) && kick > 0 ? kick : null;
  const walkYd = ((end - start) * KICK_RUN_SPEED_YD_S) / 1000;
  const snapshot = (ms: number) => {
    const samples = new Map<string, Sample>();
    for (const id of new Set([
      c.owner,
      kicker,
      ...scenarios.map(([, id]) => id),
    ]))
      samples.set(id, c.position(id, ms));
    const pos = (id: string) => {
      const s = samples.get(id)!;
      return { pos: s.state === "fresh" ? s.point : null };
    };
    const distance = (a: string, b: string) => distanceBetween(pos(a), pos(b));
    const ownerKickerYd = distance(c.owner, kicker);
    return {
      ms,
      samples: roster.flatMap(([pid, id]) => {
        const s = samples.get(id);
        return s
          ? [{ pid, state: s.state, line: s.sampleLine, ageMs: s.ageMs }]
          : [];
      }),
      ownerKickerYd,
      // Extra separation needed just to reach the nominal kick boundary.
      // Neither a path length nor a claim that a reposition was possible.
      gapToKickEdgeYd:
        ownerKickerYd === null || nominalKickYd === null
          ? null
          : Math.max(0, nominalKickYd - ownerKickerYd),
      targets: scenarios.map(([pid, id]) => {
        const ownerTargetYd = distance(c.owner, id);
        const kickerTargetYd = distance(kicker, id);
        // Triangle inequality in a static, unobstructed plane. This is a
        // nominal margin, not movement available to the caster during the bar.
        const farEdgeMarginYd =
          id !== c.owner &&
          ownerTargetYd !== null &&
          kickerTargetYd !== null &&
          ownerKickerYd !== null &&
          range !== null &&
          nominalKickYd !== null
            ? kickerTargetYd + range - nominalKickYd
            : null;
        return {
          pid,
          side: id === c.owner ? "self" : c.actors.has(id) ? "ally" : "enemy",
          ownerTargetYd,
          kickerTargetYd,
          farEdgeMarginYd,
        };
      }),
    };
  };
  return {
    state: target
      ? ("recorded" as const)
      : unknown
        ? ("roster-hypotheses" as const)
        : ("unresolved" as const),
    startLine: cast.line,
    interruptLine: receipts[0].line,
    kicker: Number(setup.enemy),
    target: target?.[0] ?? null,
    castRangeYd: range,
    nominalKickYd,
    walkYd,
    beforeStart: snapshot(start - 1),
    beforeInterrupt: snapshot(end - 1),
  };
}
