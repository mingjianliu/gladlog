/** What a running AI analysis is doing. The panel shows these steps instead of
 * the reply: text the audit has not passed never leaves main (user ruling
 * 2026-12-30, FIX-ANALYSIS-PROGRESS). Fixed words only — the event has no
 * field a piece of the reply could travel in. */
export type AnalysisStage = "writing" | "fixing" | "reviewing";

/** One step the run entered. `attempt` 2 = the first reply was not valid JSON
 * and the whole answer is being written again. */
export interface AnalysisStep {
  stage: AnalysisStage;
  attempt: 1 | 2;
}

/** Payload of `gladlog:analysis:stage`, sent as each step starts. */
export interface AnalysisStageEvent extends AnalysisStep {
  matchId: string;
}

/** The steps so far plus the one that just started, one entry per stage (a
 * second attempt takes the first one's place). Main keeps the list for a panel
 * that remounts, the panel builds the same list from the events. Adding a step
 * the list already has changes nothing, so a panel can lay the events it heard
 * over a snapshot taken before or after them. */
export function withStep(
  steps: readonly AnalysisStep[],
  { stage, attempt }: AnalysisStep,
): AnalysisStep[] {
  if (!steps.some((s) => s.stage === stage))
    return [...steps, { stage, attempt }];
  return steps.map((s) =>
    s.stage === stage && attempt > s.attempt ? { stage, attempt } : s,
  );
}
