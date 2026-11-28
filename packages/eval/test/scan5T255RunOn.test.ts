/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the checks read them untyped */
/**
 * scan5 t255 `offensiveTagNoCooldownUp` asks the product's own tag on the
 * product's own bounds — the round's players and bracket with them
 * (`offensiveReadBounds`), or T308's run-on is off (sol 80-WSL-BW57-6 #2:
 * Breath of Sindragosa pressed at 10 s, no REMOVED, a hit at 22 s; the
 * product rightly tags a Divine Shield at 21.5 s, and the scan, on bounds
 * without the units, flagged it).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run as runFact8 } from "../scripts/scan5/fact8";
import { run } from "../scripts/scan5/t255";

const START = 1_000_000;
const at = (s: number): number => START + Math.round(s * 1000);
let line = 0;
const row = (event: string, s: number, extra: Record<string, unknown>) => ({
  timestamp: at(s),
  logLine: { event, timestamp: at(s), lineIndex: line++ },
  ...extra,
});
const BOS = "1249658";

function violations(hitAtS: number | undefined): string[] {
  const dk: any = {
    id: "dk",
    name: "DK",
    pid: "1",
    reaction: CombatUnitReaction.Friendly,
    spec: "251",
    info: {},
    spellCastEvents: [
      row(LogEvent.SPELL_CAST_SUCCESS, 10, {
        srcUnitId: "dk",
        destUnitId: "dk",
        spellId: BOS,
        spellName: "Breath of Sindragosa",
      }),
    ],
    auraEvents: [
      row(LogEvent.SPELL_AURA_APPLIED, 10, {
        srcUnitId: "dk",
        destUnitId: "dk",
        spellId: BOS,
        spellName: "Breath of Sindragosa",
        auraType: "BUFF",
      }),
    ],
    damageOut:
      hitAtS === undefined
        ? []
        : [
            row(LogEvent.SPELL_DAMAGE, hitAtS, {
              srcUnitId: "dk",
              destUnitId: "pal",
              spellId: BOS,
              spellName: "Breath of Sindragosa",
              amount: -10_000,
              effectiveAmount: -10_000,
            }),
          ],
    healOut: [],
    deathRecords: [],
  };
  const pal: any = {
    id: "pal",
    name: "Paladin",
    pid: "3",
    reaction: CombatUnitReaction.Hostile,
    spec: "65",
    info: {},
    spellCastEvents: [],
    auraEvents: [],
    damageOut: [],
    healOut: [],
    deathRecords: [],
  };
  const players = [dk, pal];
  const lines = [
    "0:21  [ENEMY DEF]   3(Paladin) (Holy Paladin): Divine Shield (immune) [friendly offensive CD active]",
  ];
  const end = at(60);
  const seen: string[] = [];
  run({
    lines,
    text: lines.join("\n"),
    menu: "",
    rawLines: [],
    legacy: {
      startTime: START,
      endTime: end,
      units: Object.fromEntries(players.map((p) => [p.id, p])),
      startInfo: { bracket: "3v3" },
    },
    players,
    units: players,
    byName: new Map(players.map((p) => [p.name, p])),
    owner: dk,
    unitOfPid: (pid: string | undefined) => players.find((p) => p.pid === pid),
    pidOf: (name: string) => players.find((p) => p.name === name)?.pid,
    start: START,
    end,
    roundEndAt: end,
    bump: () => {},
    violate: (check: string) => seen.push(check),
  } as any);
  return seen.filter((c) => c === "offensiveTagNoCooldownUp");
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 t255: the tag on the product's bounds (sol 80-WSL-BW57-6 #2)", () => {
  it("a hit past the official end runs the burst on: the tag at 21 s stands", () => {
    expect(violations(22)).toEqual([]);
  });
  it("no evidence past the official end: the tag is still caught", () => {
    expect(violations(undefined)).toEqual(["offensiveTagNoCooldownUp"]);
  });
});

describe("scan5 fact8 auraActivationNoLine on the product's bounds (sol 80-WSL-BW57-7 #3)", () => {
  // an enemy Kingsbane pressed at 10 s, its 385627 never REMOVED, the
  // stacking 394095 at 26 s and a tick at 28 s: the press runs on to 28 s
  // (T308), so the 26 s stack is the press's own effect, no activation
  const unit = (id: string, reaction: number, spec: string, extra: any) => ({
    id,
    name: id,
    pid: id === "dk" ? "1" : "4",
    reaction,
    spec,
    info: { teamId: id === "dk" ? "0" : "1" },
    spellCastEvents: [],
    auraEvents: [],
    damageOut: [],
    healOut: [],
    deathRecords: [],
    ...extra,
  });
  const rogue = (tickAtS: number | undefined): any =>
    unit("rogue", CombatUnitReaction.Hostile, "259", {
      spellCastEvents: [
        row(LogEvent.SPELL_CAST_SUCCESS, 10, {
          srcUnitId: "rogue",
          destUnitId: "dk",
          spellId: "385627",
          spellName: "Kingsbane",
        }),
      ],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 10, {
          srcUnitId: "rogue",
          destUnitId: "rogue",
          spellId: "385627",
          spellName: "Kingsbane",
          auraType: "BUFF",
        }),
        row(LogEvent.SPELL_AURA_APPLIED, 26, {
          srcUnitId: "rogue",
          destUnitId: "rogue",
          spellId: "394095",
          spellName: "Kingsbane",
          auraType: "BUFF",
        }),
        row(LogEvent.SPELL_AURA_REMOVED, 40, {
          srcUnitId: "rogue",
          destUnitId: "rogue",
          spellId: "394095",
          spellName: "Kingsbane",
          auraType: "BUFF",
        }),
      ],
      damageOut:
        tickAtS === undefined
          ? []
          : [
              row(LogEvent.SPELL_DAMAGE, tickAtS, {
                srcUnitId: "rogue",
                destUnitId: "dk",
                spellId: "385627",
                spellName: "Kingsbane",
                amount: -10_000,
                effectiveAmount: -10_000,
              }),
            ],
    });
  function fact8Kinds(tickAtS: number | undefined): string[] {
    const dk: any = unit("dk", CombatUnitReaction.Friendly, "251", {});
    const players = [dk, rogue(tickAtS)];
    const end = at(60);
    const seen: string[] = [];
    runFact8({
      lines: [],
      text: "",
      menu: "",
      rawLines: [],
      legacy: {
        startTime: START,
        endTime: end,
        units: Object.fromEntries(players.map((p) => [p.id, p])),
        startInfo: { bracket: "3v3" },
      },
      players,
      units: players,
      byName: new Map(players.map((p) => [p.name, p])),
      owner: dk,
      unitOfPid: (pid: string | undefined) =>
        players.find((p) => p.pid === pid),
      pidOf: (name: string) => players.find((p) => p.name === name)?.pid,
      start: START,
      end,
      roundEndAt: end,
      firstOwnerOfRound: true,
      bump: () => {},
      violate: (check: string, kind: string) => seen.push(`${check}|${kind}`),
    } as any);
    return seen.filter((k) => k.startsWith("auraActivationNoLine|"));
  }
  it("the tick at 28 s runs the press on: the 26 s stack is the press's", () => {
    expect(fact8Kinds(28)).toEqual([]);
  });
  it("with no evidence past the official end the 26 s stack is still caught", () => {
    expect(fact8Kinds(undefined)).toEqual([
      "auraActivationNoLine|enemy/Kingsbane",
    ]);
  });
});
