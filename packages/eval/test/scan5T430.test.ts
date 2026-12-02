/**
 * T430 (GH #249): listGapPress `listed/enemy/kitOnly` — an enemy's listed
 * press with no line. Disarm presses print at their landing (`[DISARM]`,
 * ruling A54) as enemy controls do, so they leave the total as `disarm`.
 */
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { isDisarmPress } from "@gladlog/analysis/src/utils/castMissRows";
import { beforeAll, describe, expect, it } from "vitest";

import { scan } from "../scripts/corpusFactScan5";

const inTotal = (check: string, kind: string): boolean =>
  scan.inTotal!(check, kind);

describe("T430 — listGapPress disarm and refused-external accounting", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("the BM-9 disarm presses are disarms by the press lines' own test", () => {
    // Sticky Tar Bomb (disarms through 407032), Faerie Swarm, Grapple Weapon
    for (const id of ["407028", "209749", "233759"])
      expect(isDisarmPress(id)).toBe(true);
    // a wall is not
    expect(isDisarmPress("108416")).toBe(false);
  });

  it("an enemy disarm press with no press line is out of the total; an ally's is not", () => {
    expect(inTotal("listGapPress", "disarm/enemy/kitOnly")).toBe(false);
    expect(inTotal("listGapPress", "disarm/enemy/noLine")).toBe(false);
    expect(inTotal("listGapPress", "listed/enemy/kitOnly")).toBe(true);
    expect(inTotal("listGapPress", "refused/enemy/kitOnly")).toBe(false);
  });

  it("the landing an enemy disarm press defers to is asked in the total: t252 friendlyNoLine (codex 85-tk-L2-T430-1 #2)", () => {
    expect(inTotal("enemyDisarmLine", "friendlyNoLine")).toBe(true);
    expect(inTotal("enemyDisarmLine", "noLine")).toBe(true);
    expect(inTotal("enemyDisarmLine", "friendlyRoundEndTail")).toBe(false);
  });
});
