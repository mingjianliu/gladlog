import { restoreDecisionNotes } from "@gladlog/analysis/src/analysis/legacyDecisionNotes";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";

import { parseFactsBlock } from "../quality/promptQualityCheck";
import {
  archiveMenu,
  type DecisionArchive,
  restoreArchive,
} from "./decisionArchive";

const MENU_LINE =
  /^\s*- id=(\S+) type=(\S+) t=(\S+) units=(.*?) facts=\{(.*)\}\s*$/;

function parseRows(prompt: string): CandidateEvent[] {
  const out: CandidateEvent[] = [];
  for (const line of prompt.split("\n")) {
    const m = line.match(MENU_LINE);
    if (!m) continue;
    // The gate's parser, not a second copy: the ", " split is the same
    // predicate `checkFactsBlockIntegrity` enforces on the producers.
    const facts = parseFactsBlock(m[5]!);
    const tRaw = m[3]!;
    const t = tRaw === "whole-round" ? 0 : Number(tRaw.replace(/s$/, "")) || 0;
    out.push({
      id: m[1]!,
      type: m[2]!,
      t,
      unitNames: m[4]!.split("/").filter(Boolean),
      facts,
    });
  }
  return out;
}

/** Validate the same boundaries for staging, interpolation and replay.
 * Only historical captures may derive compatibility signals from text. */
export function readMenu(
  prompt: string,
  archive?: DecisionArchive,
  menuOnly = false,
) {
  const bounds = archiveMenu(prompt);
  const rows = parseRows(bounds.block);
  if (
    bounds.ids.length !== rows.length ||
    rows.some((r, i) => bounds.ids[i] !== r.id)
  )
    throw new Error("Incomplete event menu");
  if (archive !== undefined) restoreArchive(bounds, rows, archive);
  else if (!menuOnly) restoreDecisionNotes(prompt, rows);
  return { ...bounds, rows };
}

export function menuOf(
  prompt: string,
  archive?: DecisionArchive,
): CandidateEvent[] {
  return readMenu(prompt, archive).rows;
}
