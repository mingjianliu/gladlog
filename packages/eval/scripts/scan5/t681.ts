/** T681: a manual copy hides future changes to the generated reduction.
 * Check the full row so an override adding a talent condition stays valid. */
import { isDeepStrictEqual } from "node:util";

import { MITIGATION_OVERRIDES } from "@gladlog/analysis/src/data/mitigationData";
import generated from "@gladlog/analysis/src/data/mitigationGenerated.json";

import type { IRoundCtx } from "./ctx";

export const CHECKS = ["duplicateMitigationOverride"] as const;

const entries: Record<string, unknown> = generated.entries;

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const seen = new Set<string>();
  for (const player of ctx.players) {
    for (const aura of player.auraEvents ?? []) {
      const id = String(aura.spellId);
      if (seen.has(id) || !Object.hasOwn(entries, id)) continue;
      seen.add(id);
      ctx.bump("duplicateMitigationOverride");
      if (isDeepStrictEqual(MITIGATION_OVERRIDES[id], entries[id]))
        ctx.violate(
          "duplicateMitigationOverride",
          id,
          aura.logLine.timestamp,
          id,
          "A manual override duplicates the generated mitigation row",
        );
    }
  }
}
