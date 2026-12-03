/**
 * Pipeline T490, branch review 85-tk-L3-T490-1 #8: a round already cut,
 * handed in with the roster of the round as logged, reads the cut round's
 * own units — the same prompt as the logged round gives.
 */
import { CombatUnitReaction } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { buildMatchContext, ensureAnalysisData } from "../src";
import { combatUpToRoundOver, cutOfRound } from "../src/utils/arenaLeave";
import { loadLegacyMatchFixture } from "./helpers/legacyFixture";

beforeAll(async () => {
  await ensureAnalysisData();
});

it("a cut round with the logged roster gives the logged round's prompt", () => {
  const match = loadLegacyMatchFixture();
  const players = Object.values(match.units).filter((u) => u.info);
  const friends = players.filter(
    (u) => u.reaction === CombatUnitReaction.Friendly,
  );
  const enemies = players.filter(
    (u) => u.reaction === CombatUnitReaction.Hostile,
  );
  const cut = combatUpToRoundOver(match);
  // the fixture's only death (12.059 s) is before its logged end (15.5 s)
  expect(cutOfRound(cut)?.why).toBe("death");
  expect(buildMatchContext(cut, friends, enemies, {})).toBe(
    buildMatchContext(match, friends, enemies, {}),
  );
});
