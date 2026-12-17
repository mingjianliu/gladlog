import {
  CombatUnitReaction,
  type IAuraEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { buildMatchContext } from "../src/context/buildMatchContext";
import { ensureAnalysisData } from "../src/data/ensure";
import { ARENA_LEAVE_AURA_ID } from "../src/utils/advancedActions";
import { combatUpToRoundOver, cutOfRound } from "../src/utils/arenaLeave";
import type { ICCInstance } from "../src/utils/ccTrinketAnalysis";
import { wasSpellLockedOutThroughWindow } from "../src/utils/deathOutcomeAnalysis";
import * as enemyCDs from "../src/utils/enemyCDs";
import { loadLegacyMatchFixture } from "./helpers/legacyFixture";
import { makeAuraEvent } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);

it("T490: the logged roster cannot bring a later kill back into a pre-cut round", () => {
  const match = loadLegacyMatchFixture();
  const players = Object.values(match.units).filter((u) => u.info);
  const friends = players.filter(
    (u) => u.reaction === CombatUnitReaction.Friendly,
  );
  const enemies = players.filter(
    (u) => u.reaction === CombatUnitReaction.Hostile,
  );
  const owner = match.units[match.playerId]!;
  const original = buildMatchContext(match, friends, enemies, { owner });
  expect(original).toContain("[KICK]");
  expect(original).toContain("[DEATH]");
  expect(original).toMatch(/^0:12 +\[KILL\]/m);

  // The real fixture records a Counterspell at 8s and a death at 12.059s.
  // Move the analysis boundary earlier, keeping all those logged rows.
  const leaveAt = match.startTime + 7000;
  const off = makeAuraEvent(
    LogEvent.SPELL_AURA_REMOVED,
    ARENA_LEAVE_AURA_ID,
    leaveAt,
    owner.id,
    owner.id,
  ) as IAuraEvent;
  const leaver = {
    ...owner,
    auraEvents: [...owner.auraEvents, off].sort(
      (a, b) => a.timestamp - b.timestamp,
    ),
  };
  const logged = { ...match, units: { ...match.units, [owner.id]: leaver } };
  const cut = combatUpToRoundOver(logged);
  expect(cutOfRound(cut)).toMatchObject({ why: "leave", atMs: leaveAt });
  const loggedTeam = friends.map((u) => (u.id === owner.id ? leaver : u));
  const read = (round: typeof logged) =>
    buildMatchContext(round, loggedTeam, enemies, { owner: leaver });
  const expected = read(logged);
  expect(expected).not.toContain("[KICK]");
  expect(expected).not.toContain("[DEATH]");
  const actual = read(cut);
  // The defective reader hid the death row yet leaked its killing
  // blow and dead-player status into the earlier round.
  expect(actual).not.toMatch(/^0:12 +\[KILL\]|dead\(0:12\)/m);
  expect(actual).toEqual(expected);
});

it("T659: the fourth argument remains the requested lockout window even with no cooldown entry", () => {
  const cc: ICCInstance = {
    atSeconds: 18,
    durationSeconds: 2,
    spellId: "118",
    spellName: "Polymorph",
    sourceId: "mage",
    sourceName: "Mage",
    sourceSpec: "Frost",
    damageTakenDuring: 0,
    trinketState: "uncertain",
    drInfo: null,
    distanceYards: null,
    losBlocked: null,
  };
  const summary = { playerName: "Healer", ccInstances: [cc] };
  const blocked = (seconds?: number) =>
    wasSpellLockedOutThroughWindow(summary, 20, () => false, seconds);
  expect(blocked()).toBe(false);
  expect(() => blocked(2)).not.toThrow();
  expect(blocked(2)).toBe(true);
  expect(blocked(3)).toBe(false);
});

// R192 retired an unused API. This guard measures only the export surface,
// never a changed player-facing outcome or a change to the prompt.
it("T636: the retired enemy timeline formatter stays off the module API", () => {
  expect(enemyCDs.reconstructEnemyCDTimeline).toBeTypeOf("function");
  expect(Object.keys(enemyCDs)).not.toContain(
    "formatEnemyCDTimelineForContext",
  );
});
