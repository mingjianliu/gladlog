import type { GladMatch, GladShuffleRound } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";

import { ensureAnalysisData } from "../data/ensure";
import { combatUpToRoundOver } from "../utils/arenaLeave";
import { parseRawStreams } from "../utils/rawStreams";
import { playableEndMs } from "../utils/roundEnd";
import { type AlternativeWindow, evaluateActionWindows } from "./alternatives";

/** Absolute log milliseconds. A model output cannot prove a cast or delivery. */
export interface ActionReview {
  startMs: number;
  endMs: number;
  windows: {
    fromMs: number;
    toMs: number;
    anchorMs: number;
    targetId: string;
    cause: "crisis" | "death";
    hpPct: number | null;
    options: {
      actorId: string;
      targetId: string;
      spellId: string | null;
      kind: "heal" | "defensive" | "break-control" | "mobility" | "move";
      status: "observed" | "conditional" | "hypothesis" | "blocked" | "unknown";
      snapshotMs: number | null;
      firstObservedMs: number | null;
      firstEvidenceMs: number | null;
      constraints: {
        key: string;
        state: "supported" | "restricted" | "unknown";
        required: boolean;
        code?: string;
        latestFinishMs?: number | null;
        /** One-based, relative to this round. */
        lines: number[];
      }[];
    }[];
  }[];
}

// Only round-relative raw references have this form. Other references
// (DB2 ids, timestamps, owner-relative roster rows) are not log lines.
function linesOf(refs: string[], count: number) {
  const lines = new Set<number>();
  for (const ref of refs) {
    if (!/^L[0-9]+$/.test(ref)) continue;
    const line = Number(ref.slice(1));
    if (line < count) lines.add(line + 1);
  }
  return [...lines];
}

/** Drop log contents and audit-only details before crossing the worker boundary. */
export function projectActions(
  { startMs, endMs, windows }: {startMs: number; endMs: number; windows: AlternativeWindow[]},
  lineCount: number,
): ActionReview {
  return {
    startMs, endMs,
    windows: windows.map(({ fromMs, toMs, anchorMs, targetId, cause, hpPct, options }) => ({
      fromMs, toMs, anchorMs, targetId, cause, hpPct,
      options: options.map(o => ({
        actorId: o.actorId, targetId: o.targetId, spellId: o.spellId,
        kind: o.kind, status: o.status, snapshotMs: o.snapshotMs,
        firstObservedMs: o.firstObservedMs, firstEvidenceMs: o.firstEvidenceMs,
        constraints: o.constraints.map(c => ({
          key: c.key, state: c.state, required: c.required !== false,
          ...(c.code && { code: c.code }),
          ...(c.latestFinishMs != null && { latestFinishMs: c.latestFinishMs }),
          lines: linesOf(c.refs, lineCount),
        })),
      })),
    })),
  };
}

/** Accept a complete parser round, never a slim document or lobby-wide raw stream. */
export async function inspectActions(item: GladMatch | GladShuffleRound): Promise<ActionReview> {
  await ensureAnalysisData();
  const { rawLines } = item;
  if (!rawLines?.length) throw new Error("Missing action window source");
  const legacy = combatUpToRoundOver(toLegacyMatch({ ...item, kind: "match", rawLines: [] }));
  const start = legacy.startTime;
  const end = legacy.endTime;
  const roundEndAt = Math.min(end, playableEndMs(legacy, Object.values(legacy.units)) ?? Infinity);
  const streams = parseRawStreams(rawLines.join("\n"), start, (end - start) / 1000);
  if (!streams.available) throw new Error("Missing action stream");
  const result = evaluateActionWindows({
    legacy, rawLines, start, roundEndAt, rawStreams: () => streams,
  });
  return projectActions(result, rawLines.length);
}
