import type { roundState } from "@gladlog/analysis";

type Timer = ReturnType<ReturnType<typeof roundState>["cooldownAt"]>;

// Keep the discrepancy visible even if a possible mechanism weakened
// the verdict. A scheduled return alone cannot disprove a second charge.
export function rechargeFinding(timer: Timer, spell: string, line: number, at: number) {
  if (!timer || timer.state !== "on-cooldown-modeled" || timer.pressMs == null || timer.pressMs >= at || timer.id !== spell)
    return;
  const candidate = timer.possibleRecall;
  const deadline = timer.readyMs;
  if (deadline == null || deadline <= at) return;
  return {
    spell, line, at, prior: timer.pressMs, earlyMs: deadline - at,
    status: candidate ? "possible-reduction" : "blocked",
    basis: timer.basis, evidence: candidate?.lines ?? [],
  };
}
