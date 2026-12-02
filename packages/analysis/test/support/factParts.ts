/**
 * GH #229 / T383: every structured phrase a candidate carries renders to the
 * very string its `facts` hold — the prompt reads `facts`, the desktop reads
 * the parts, and the two must never say different things.
 */
import { expect } from "vitest";

import {
  type PhrasePart,
  renderPhraseEn,
} from "../../src/analysis/phraseParts";
import type { CandidateEvent } from "../../src/analysis/types";

/** Asserts `facts[k] === renderPhraseEn(factParts[k])` for every part of
 * every event; returns the fact keys checked (`type.key`), so a caller can
 * pin which families it covered. */
export function expectFactPartsRenderFacts(
  events: readonly CandidateEvent[],
): string[] {
  const seen: string[] = [];
  for (const e of events)
    for (const [k, part] of Object.entries(e.factParts ?? {})) {
      expect(e.facts[k], `${e.id} ${k}`).toBe(
        renderPhraseEn(part as PhrasePart),
      );
      seen.push(`${e.type}.${k}`);
    }
  return [...new Set(seen)].sort();
}
