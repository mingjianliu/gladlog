/**
 * scan5 fact9 `petKickerMissed` (T434): a kick-eaten row that withholds its
 * count (no `nearestKickerDistYd`, no `kickersInRange` — a ready kicker had
 * no position at the cast start) claims nothing about the pet, so it is not
 * read; a row that prints a count with no nearest still is.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/fact9";

const pos = (timestamp: number, x: number) => ({
  timestamp,
  advancedActorPositionX: x,
  advancedActorPositionY: 0,
});

function scan(facts: string): { checked: number; kinds: string[] } {
  const owner = {
    id: "Player-1",
    name: "Victim",
    reaction: 1,
    advancedActions: [pos(9_000, 0), pos(12_000, 0)],
    castStartEvents: [
      {
        spellId: "585",
        logLine: { event: "SPELL_CAST_START", timestamp: 10_000 },
      },
    ],
    actionIn: [
      {
        srcUnitId: "Pet-0-1",
        extraSpellId: "585",
        logLine: { event: "SPELL_INTERRUPT", timestamp: 11_000 },
      },
    ],
    auraEvents: [],
    spellCastEvents: [],
  };
  const enemy = { id: "Player-2", name: "Warlock", reaction: 2 };
  const pet = {
    id: "Pet-0-1",
    name: "Felhunter",
    reaction: 2,
    ownerId: "Player-2",
    advancedActions: [pos(9_000, 20), pos(12_000, 20)],
    auraEvents: [],
    spellCastEvents: [
      {
        spellId: "19647",
        logLine: { event: "SPELL_CAST_SUCCESS", timestamp: 11_000 },
      },
    ],
  };
  let checked = 0;
  const kinds: string[] = [];
  run({
    owner,
    ownerName: "Victim",
    players: [owner, enemy],
    units: [owner, enemy, pet],
    menu: `- id=kick-eaten:Player-1:11 type=kick-eaten t=11s units=Victim/Warlock's pet facts={t=11, interrupted=Smite, kick=Spell Lock, ${facts}}`,
    lines: [],
    start: 0,
    firstOwnerOfRound: false,
    bump: (check: string) => {
      if (check === "petKickerMissed") checked++;
    },
    violate: (check: string, kind: string) => {
      if (check === "petKickerMissed") kinds.push(kind);
    },
  } as never);
  return { checked, kinds };
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 petKickerMissed", () => {
  it("计数被扣下(既无最近打断者也无人数)的行不读", () => {
    expect(scan("lockout=5.0, sourceDistYd=20")).toEqual({
      checked: 0,
      kinds: [],
    });
  });

  it("给了人数却没有最近打断者:漏数了宠物", () => {
    expect(scan("lockout=5.0, kickersInRange=0")).toEqual({
      checked: 1,
      kinds: ["uncounted"],
    });
  });

  it("最近打断者比宠物远:nearer;比宠物近:不算", () => {
    expect(scan("nearestKickerDistYd=30, kickersInRange=1").kinds).toEqual([
      "nearer",
    ]);
    expect(scan("nearestKickerDistYd=20, kickersInRange=1").kinds).toEqual([]);
  });
});
