import { deepStrictEqual } from "node:assert";

import { combatUpToRoundOver, cutOfRound } from "@gladlog/analysis";
import { endRowLine } from "@gladlog/analysis/src/utils/arenaLeave";

import {
  buildCoverageManifest,
  type ParsedCombat,
} from "../quality/coverageManifest";
import { demonFormRefusals } from "../quality/demonFormRefusals";

/** R125/R131/T507. Share the scope of the prompt, never its selection of
 * facts. Count from the original parser arrays, then independently verify
 * that clipping the combat did not lose any in-scope coverage. */
export function buildPromptCoverage(combat: ParsedCombat, matchId: string) {
  const logged = {
    ...buildCoverageManifest(combat, matchId),
    demonFormRefusals: demonFormRefusals(combat),
  };
  const round = combatUpToRoundOver(combat);
  const over = cutOfRound(round);
  if (!over) return { manifest: logged, logged, cut: undefined };
  const cut = { ...over, lineIndex: endRowLine(combat, over) };
  const manifest = buildCoverageManifest(combat, matchId, cut);
  deepStrictEqual(
    buildCoverageManifest(round, matchId),
    manifest,
    "Prompt coverage differs from the original rows at the round boundary",
  );
  return {
    manifest: { ...manifest, demonFormRefusals: demonFormRefusals(round) },
    logged,
    cut,
  };
}
