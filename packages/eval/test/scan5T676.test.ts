/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5 `t676` (pipeline T676): a `[SILENCE] … no aura logged` line prints
 * its press's cooldown and return as the `[PRESS]` formatter would.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { perRound } from "../scripts/scan5/perRound";
import { run } from "../scripts/scan5/t676";

const START = 1_000_000;

function scan(
  line: string,
  press: Record<string, unknown>,
  extraPresses: Record<string, unknown>[] = [],
): string[] {
  const hits: string[] = [];
  const beam = (s: number) => ({
    spellId: "78675",
    spellName: "Solar Beam",
    srcUnitId: "e1",
    destUnitId: "p1",
    logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: START + s * 1000 },
  });
  const druid = {
    id: "e1",
    name: "Druid",
    info: {},
    reaction: CombatUnitReaction.Hostile,
    spellCastEvents: [beam(89.811)],
    auraEvents: [],
  };
  const owner = {
    id: "p1",
    name: "Me",
    info: {},
    reaction: CombatUnitReaction.Friendly,
    spellCastEvents: [],
    auraEvents: [],
  };
  const legacy = {
    startTime: START,
    endTime: START + 200_000,
    startInfo: { bracket: "3v3" },
    units: {},
  };
  // the producer's presses, as perRound serves them to the scan
  perRound(legacy, `offListPresses|${roundEndMs(legacy as never)}`, () => [
    ...extraPresses.map((p) => ({ unit: druid, ...p })),
    {
      unit: druid,
      spellId: "78675",
      timeSeconds: 89.811,
      cooldownSeconds: 60,
      charges: 1,
      readyAgainAtSeconds: 149.811,
      ...press,
    },
  ]);
  run({
    lines: [line],
    start: START,
    legacy,
    players: [druid, owner],
    units: [druid, owner],
    owner,
    rawStreams: () => ({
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
    }),
    unitOfPid: (pid: string) => (pid === "4" ? druid : undefined),
    bump: () => {},
    violate: (check: string, kind: string) => hits.push(`${check}|${kind}`),
  } as any);
  return hits;
}

const line = (cd: string) =>
  `1:29  [SILENCE]   1(HPriest) ← Solar Beam (by 4(BDruid))${cd} | no aura logged — silenced at 1:35 (Flash Heal refused); length not logged`;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 t676", () => {
  it("印了 (60s cd, back 2:29):对;没印:missing;印错:differs", () => {
    expect(scan(line(" (60s cd, back 2:29)"), {})).toEqual([]);
    expect(scan(line(""), {})).toEqual(["noAuraSilencePressCd|missing"]);
    expect(scan(line(" (60s cd, back 2:30)"), {})).toEqual([
      "noAuraSilencePressCd|differs",
    ]);
  });
  it("同一秒里另有一次更早的按键:按沉默自己那一次的毫秒挑(codex -1 #2)", () => {
    expect(
      scan(line(" (60s cd, back 2:29)"), {}, [
        {
          spellId: "78675",
          timeSeconds: 89.1,
          cooldownSeconds: 60,
          charges: 1,
          // a return the right press does not have: picking this one
          // prints no `back` (codex -1b #2)
          readyAgainAtSeconds: null,
        },
      ]),
    ).toEqual([]);
  });
  it("冷却没法定价:什么都不印才对", () => {
    expect(scan(line(""), { cooldownUnpriced: true })).toEqual([]);
  });
});
