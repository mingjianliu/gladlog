/**
 * spellRangeGroundTruth (pipeline T298): an ally buff is measured to the
 * ally its aura landed on, not to the cast row's destination.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  allyLandingsByCaster,
  buffRecipientOf,
  RECIPIENT_LEAD_MS,
  RECIPIENT_MS,
} from "../scripts/spellRangeGroundTruth";

type Players = Parameters<typeof allyLandingsByCaster>[0];
const aura = (
  src: string,
  dest: string,
  spellId: string,
  ms: number,
  auraType = "BUFF",
  event: string = LogEvent.SPELL_AURA_APPLIED,
) => ({
  srcUnitId: src,
  destUnitId: dest,
  spellId,
  auraType,
  logLine: { event, timestamp: ms },
});
const unit = (id: string, teamId: string, auraEvents: unknown[] = []) => ({
  id,
  info: { teamId },
  auraEvents,
});

describe("spellRangeGroundTruth — ally-buff recipient (T298)", () => {
  // the augmentation evoker E (team 0) casts Prescience 409311 at the enemy
  // X (team 1); its aura 410089 lands on the ally A
  const players = [
    unit("E", "0", [aura("E", "E", "410089", 1_000)]),
    unit("A", "0", [aura("E", "A", "410089", 1_000)]),
    unit("B", "0", [aura("E", "B", "999999", 1_000)]),
    unit("X", "1", [aura("E", "X", "410089", 1_000, "DEBUFF")]),
  ] as unknown as Players;
  const landings = allyLandingsByCaster(players).get("E");

  it("keeps only BUFF landings on other friendly players", () => {
    expect(landings?.map((l) => l.destId).sort()).toEqual(["A", "B"]);
  });

  it("measures Prescience to the ally its aura 410089 landed on", () => {
    expect(buffRecipientOf(landings, "409311", 1_000)).toBe("A");
    // logged up to RECIPIENT_MS after, or RECIPIENT_LEAD_MS ahead of, the row
    expect(buffRecipientOf(landings, "409311", 1_000 - RECIPIENT_MS)).toBe("A");
    expect(buffRecipientOf(landings, "409311", 1_000 + RECIPIENT_LEAD_MS)).toBe(
      "A",
    );
  });

  it("no landing of the cast's aura in the window: no recipient", () => {
    expect(
      buffRecipientOf(landings, "409311", 1_000 - RECIPIENT_MS - 1),
    ).toBeUndefined();
    expect(
      buffRecipientOf(landings, "409311", 1_000 + RECIPIENT_LEAD_MS + 1),
    ).toBeUndefined();
    // an enemy-target spell whose aura never goes to an ally
    expect(buffRecipientOf(landings, "853", 1_000)).toBeUndefined();
  });

  it("several recipients: no reading", () => {
    const two = allyLandingsByCaster([
      unit("E", "0"),
      unit("A", "0", [aura("E", "A", "116841", 5_000)]),
      unit("B", "0", [
        aura("E", "B", "116841", 5_100, "BUFF", LogEvent.SPELL_AURA_REFRESH),
      ]),
    ] as unknown as Players).get("E");
    expect(buffRecipientOf(two, "116841", 5_000)).toBeNull();
  });
});
