import { buildRescueState, combatUpToRoundOver } from "@gladlog/analysis";

import { toLegacySafe } from "./legacySource";
import { inspectRound } from "./roundInspector";
import { sourceMemo } from "./sourceMemo";
import type { ReportSource } from "./types";

export async function inspectRescue(source: ReportSource) {
  const replay = await inspectRound(source);
  return sourceMemo(
    source,
    replay.hasRaw ? "rescue-inspector:raw" : "rescue-inspector",
    () => buildRescueState(combatUpToRoundOver(toLegacySafe(source)), replay),
  );
}
