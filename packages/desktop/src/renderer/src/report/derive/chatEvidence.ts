import { combatUpToRoundOver } from "@gladlog/analysis";

import type { ChatEvidence } from "../../../../shared/chatProtocol";
import { buildAnalysisInput } from "./analysisInput";
import { toLegacySafe } from "./legacySource";
import type { ReportSource } from "./types";

/**
 * What a coach-chat answer may cite in this match (GH #262): the event menu
 * of the analysis input -- the same `buildAnalysisInput` the findings prompt
 * is built from, so the ids are the ones the analysis session was shown --
 * plus the players' names and the length of the analysed span, for
 * health-line spans. That span is the one the match context covers
 * (`combatUpToRoundOver`, as in buildWindowAnalysisRequest): the round is
 * over at its first untraded death or a leave, and the coach was shown
 * nothing after it.
 *
 * Precondition as for buildAnalysisInput: await ensureAnalysisData() first.
 * null when there is no analysis input (no owner, a trimmed document).
 */
export function buildChatEvidence(
  source: ReportSource,
  matchId: string,
): ChatEvidence | null {
  const input = buildAnalysisInput(source, matchId);
  if (!input) return null;
  try {
    const legacy = toLegacySafe(source);
    return {
      events: input.candidates.map((c) => ({
        id: c.id,
        type: c.type,
        ...(c.facts.t !== undefined ? { t: c.facts.t } : {}),
        unitNames: c.unitNames,
        ...(c.spell !== undefined ? { spell: c.spell } : {}),
        facts: c.facts,
      })),
      unitNames: Object.values(legacy.units)
        .filter((u) => u.info)
        .map((u) => u.name),
      durationS:
        (combatUpToRoundOver(legacy).endTime - legacy.startTime) / 1000,
    };
  } catch {
    return null;
  }
}
