/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t680 (T680, ruling R190): a `[BURST ANSWERED]` line crediting an
 * Aura Mastery that took the immunity branch is flagged; one under Devotion
 * Aura is clean.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t680";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const row = (spellId: string, s: number, event: string, dest = "hpal") => ({
  spellId,
  spellName: spellId,
  srcUnitId: "hpal",
  destUnitId: dest,
  timestamp: at(s),
  logLine: { event, timestamp: at(s) },
});
const LINE =
  "3:45  [BURST ANSWERED]   enemy opened Doom Winds (2(EShaman)): 3(HPaladin) answered with Aura Mastery in 0.4s; 1(AWarrior) bottomed at 30% at 3:50";

function scan(immunity: boolean, pressS = 225.4) {
  const out: string[] = [];
  const hpal: any = {
    id: "hpal",
    name: "3(HPaladin)",
    reaction: 1,
    spellCastEvents: [
      row("31821", pressS, LogEvent.SPELL_CAST_SUCCESS as string),
    ],
    auraEvents: [
      row("31821", pressS, LogEvent.SPELL_AURA_APPLIED as string),
      ...(immunity
        ? [row("317929", pressS, LogEvent.SPELL_AURA_APPLIED as string)]
        : []),
    ],
  };
  const units = [hpal];
  run({
    lines: [LINE],
    units,
    players: units,
    start: START,
    end: at(300),
    unitOfPid: (p: string) => (p === "3" ? hpal : undefined),
    bump: () => {},
    violate: (c: string, kind: string) => out.push(`${c}/${kind}`),
  } as any);
  return out;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 t680", () => {
  it("an immunity-branch Aura Mastery credited: flagged", () => {
    expect(scan(true)).toEqual([
      "burstAnsweredImmunityAuraMastery/immunity branch credited",
    ]);
  });
  it("a Devotion Aura Mastery credited: clean", () => {
    expect(scan(false)).toEqual([]);
  });
  it("no press at the stated instant: not judged", () => {
    expect(scan(true, 230)).toEqual([]);
  });
  // codex 85-tk-L11-T680-1 #4: the window's upper end is open — 226.450 s
  // is 451 ms after the latest opener (225.999 s), rendered `0.5s`
  it("the stated instant's upper end is open", () => {
    expect(scan(true, 226.449)).toEqual([
      "burstAnsweredImmunityAuraMastery/immunity branch credited",
    ]);
    expect(scan(true, 226.45)).toEqual([]);
  });
});
