import type { CandidateEvent } from "@gladlog/analysis";
import { isTimedCandidate } from "@gladlog/analysis";

/** Evidence-chain jump target: the earliest instant among the events a finding
 *  references, plus every unit involved. */
interface JumpTarget {
  /** Seconds relative to the start of the match */
  t: number;
  unitNames: string[];
}

/**
 * The candidates a finding references, split by whether each has a moment
 * (`isTimedCandidate` — the menu's own whole-round test): `timed` earliest
 * first, `wholeRound` in menu order. A whole-round observation's `t` is a
 * placeholder 0, not the round's opening: no reader may take it as a moment
 * (advice repair F1: a death card that also cited a "never pressed this
 * round" row replayed, anchored and dated at 0:00).
 */
export function splitEvidence(
  candidates: readonly CandidateEvent[],
  eventIds: readonly string[],
): { timed: CandidateEvent[]; wholeRound: CandidateEvent[] } {
  const hits = candidates.filter(
    (c) => eventIds.includes(c.id) && Number.isFinite(c.t),
  );
  return {
    timed: hits.filter(isTimedCandidate).sort((a, b) => a.t - b.t),
    wholeRound: hits.filter((c) => !isTimedCandidate(c)),
  };
}

/**
 * Resolves a finding's eventIds into a replay jump target: the earliest of
 * the referenced events that have a moment, and the units of every
 * referenced event.
 *
 * Returns null when no candidate event matches, or when every match is a
 * whole-round observation — the caller uses that to **not jump** (rather than
 * jumping to 0:00). An event of the round's first second is a moment and
 * resolves to 0. This lookup logic used to be inlined in
 * StructuredAnalysisPanel with no test coverage at all: a seeded E2E cannot
 * exercise it (fabricated eventIds never hit real candidates), so it can only be
 * pinned down by unit tests at this layer.
 */
export function resolveJumpTarget(
  candidates: readonly CandidateEvent[],
  eventIds: readonly string[],
): JumpTarget | null {
  const hits = candidates.filter((c) => eventIds.includes(c.id));
  const timed = hits.filter(isTimedCandidate);
  if (timed.length === 0) return null;
  const earliest = timed.reduce((a, b) => (a.t <= b.t ? a : b));
  return {
    t: earliest.t,
    unitNames: [...new Set(hits.flatMap((e) => e.unitNames))],
  };
}
