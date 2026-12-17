import { restoreDecisionNotes } from "@gladlog/analysis/src/analysis/decisionNotes";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";

import { parseFactsBlock } from "../quality/promptQualityCheck";
import { type DecisionArchive, restoreArchive } from "./decisionArchive";

const MENU_LINE =
  /^\s*- id=(\S+) type=(\S+) t=(\S+) units=(.*?) facts=\{(.*)\}\s*$/;

export function menuOf(prompt: string, archive?: DecisionArchive): CandidateEvent[] {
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
  if (archive !== undefined) restoreArchive(prompt, out, archive);
  else restoreDecisionNotes(prompt, out);
  return out;
}
