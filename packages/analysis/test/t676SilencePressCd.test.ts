/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T676 (codex research candres-1 C5): the `[SILENCE] … no aura
 * logged` line stands for the enemy's press and states that press's
 * cooldown and return, as its `[PRESS]` line would (`pressCooldownParts`).
 * 1215 2c832cac r2 0:22: `Solar Beam (60s cd, back 1:22)` on the press line,
 * nothing on the silence line that replaced it.
 */
import { CombatUnitReaction } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { emitSilenceEntries } from "../src/context/timelineSections/silence";
import type { RawStreams } from "../src/utils/rawStreams";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T676 — the no-aura silence line states its press's cooldown", () => {
  const druid = makeUnit("e1", {
    name: "Druid",
    reaction: CombatUnitReaction.Hostile,
    spellCastEvents: [
      makeSpellCastEvent("78675", at(89.811), "p1", "Me", "e1", "Druid"),
    ] as never,
  });
  const owner = makeUnit("p1", {
    name: "Me",
    reaction: CombatUnitReaction.Friendly,
    info: {},
  });
  const raw: RawStreams = {
    available: true,
    manaSamples: [],
    castFailed: [
      {
        tSeconds: 95.6,
        unitGuid: "p1",
        spellId: 2061,
        spellName: "Flash Heal",
        reason: "Can't do that while silenced",
      },
    ],
  } as never;
  const silenceLines = (offListPresses?: unknown[]) => {
    const lines: string[] = [];
    emitSilenceEntries({
      owner,
      ownerCDs: [],
      rawStreams: raw,
      allUnits: [owner, druid],
      friends: [owner],
      enemies: [druid],
      ccTrinketSummaries: [],
      enemyCCSummaries: [],
      matchStartMs: T0,
      roundEndAtMs: at(200),
      pid: () => "1(HPriest)",
      enemyPid: () => "4(BDruid)",
      actorLabel: () => "4(BDruid)",
      addEntry: (_t: number, ...l: string[]) => {
        lines.push(...l);
        return true;
      },
      silenceLineCount: 0,
      offListPresses: offListPresses as never,
    } as any);
    return lines.filter((l) => l.includes("no aura logged"));
  };
  const press = (over: Record<string, unknown> = {}) => ({
    unit: druid,
    spellId: "78675",
    timeSeconds: 89.811,
    cooldownSeconds: 60,
    charges: 1,
    readyAgainAtSeconds: 149.811,
    ...over,
  });

  it("the press's own cooldown and return, from the [PRESS] formatter", () => {
    expect(silenceLines([press()])).toEqual([
      "1:29  [SILENCE]   1(HPriest) ← Solar Beam (by 4(BDruid)) (60s cd, back 2:29) | no aura logged — silenced at 1:35 (Flash Heal refused); length not logged",
    ]);
  });
  it("the press at the cast's own ms over one 1 ms off (codex -1 #1)", () => {
    expect(
      silenceLines([
        press({ timeSeconds: 89.81, readyAgainAtSeconds: 149.81 }),
        press({ readyAgainAtSeconds: null }),
      ])[0],
    ).toContain("(by 4(BDruid)) (60s cd) | no aura logged");
  });
  it("an unpriced cooldown states nothing, as the [PRESS] line", () => {
    expect(silenceLines([press({ cooldownUnpriced: true })])[0]).toContain(
      "(by 4(BDruid)) | no aura logged",
    );
  });
  it("no press of that caster at that instant: the line as before", () => {
    expect(silenceLines([press({ timeSeconds: 89.5 })])[0]).toContain(
      "(by 4(BDruid)) | no aura logged",
    );
    expect(silenceLines(undefined)[0]).toContain(
      "(by 4(BDruid)) | no aura logged",
    );
  });
});
