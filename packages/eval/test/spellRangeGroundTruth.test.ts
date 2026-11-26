/**
 * spellRangeGroundTruth (pipeline T298): an ally buff is measured to the
 * ally its aura landed on, not to the cast row's destination.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  buffLandingsByCaster,
  buffRecipientOf,
  RECIPIENT_LEAD_MS,
  RECIPIENT_MS,
} from "../scripts/spellRangeGroundTruth";

type Players = Parameters<typeof buffLandingsByCaster>[0];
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
const unit = (id: string, auraEvents: unknown[] = []) => ({ id, auraEvents });
const TEAM: Record<string, string> = { E: "0", A: "0", B: "0", X: "1" };
const friendly = (id: string) => TEAM[id] === "0";
const landingsOf = (players: unknown[], from = 0, to = 1e9) =>
  buffLandingsByCaster(players as Players, from, to).get("E");
/** the evoker E casts Prescience 409311 at the enemy X */
const recipient = (
  players: unknown[],
  castMs: number,
  castsMs: number[] = [castMs],
  spellId = "409311",
) =>
  buffRecipientOf(
    landingsOf(players),
    spellId,
    castMs,
    castsMs,
    "E",
    "X",
    friendly,
  );

describe("spellRangeGroundTruth — ally-buff recipient (T298)", () => {
  const onA = [
    unit("E"),
    unit("A", [aura("E", "A", "410089", 1_000)]),
    unit("X", [aura("E", "X", "410089", 1_000, "DEBUFF")]),
  ];

  it("measures Prescience to the ally its aura 410089 landed on", () => {
    expect(recipient(onA, 1_000)).toEqual({ kind: "ally", id: "A" });
    // logged up to RECIPIENT_MS after, or RECIPIENT_LEAD_MS ahead of, the row
    expect(recipient(onA, 1_000 - RECIPIENT_MS)).toEqual({
      kind: "ally",
      id: "A",
    });
    expect(recipient(onA, 1_000 + RECIPIENT_LEAD_MS)).toEqual({
      kind: "ally",
      id: "A",
    });
  });

  it("outside the window, or another spell: no recipient", () => {
    expect(recipient(onA, 1_000 - RECIPIENT_MS - 1).kind).toBe("none");
    expect(recipient(onA, 1_000 + RECIPIENT_LEAD_MS + 1).kind).toBe("none");
    expect(recipient(onA, 1_000, [1_000], "853").kind).toBe("none");
  });

  it("a landing belongs to the caster's nearest cast of the spell (review #2)", () => {
    // casts at 1 000 and 1 050: a landing at 1 013 is the first cast's
    const two = [
      unit("E"),
      unit("A", [aura("E", "A", "410089", 1_013)]),
      unit("B", [aura("E", "B", "410089", 1_061)]),
    ];
    expect(recipient(two, 1_050, [1_000, 1_050])).toEqual({
      kind: "ally",
      id: "B",
    });
    expect(recipient(two, 1_000, [1_000, 1_050])).toEqual({
      kind: "ally",
      id: "A",
    });
  });

  it("the row's destination, the caster, several allies", () => {
    // a buff on the destination itself (a mind-controlled player): keep it
    expect(
      recipient(
        [unit("E"), unit("X", [aura("E", "X", "410089", 1_000)])],
        1_000,
      ),
    ).toEqual({ kind: "dest" });
    // on the caster only (review #3)
    expect(
      recipient([unit("E", [aura("E", "E", "410089", 999)])], 1_000).kind,
    ).toBe("self");
    expect(
      recipient(
        [
          unit("E"),
          unit("A", [aura("E", "A", "410089", 1_000)]),
          unit("B", [
            aura(
              "E",
              "B",
              "410089",
              1_100,
              "BUFF",
              LogEvent.SPELL_AURA_REFRESH,
            ),
          ]),
        ],
        1_000,
      ).kind,
    ).toBe("several");
  });

  it("landings outside the round's bounds are not read (review #1)", () => {
    expect(landingsOf(onA, 2_000, 9_000)).toBeUndefined();
    expect(landingsOf(onA, 0, 9_000)?.map((l) => l.destId)).toEqual(["A"]);
  });
});
