/**
 * Advice repair 02 (C10): a Solo Shuffle round is over at its first death;
 * its `[MATCH END]` line reads where the log ends, up to 2 s later. When that
 * is a later printed second the line says so.
 */
import { describe, expect, it } from "vitest";

import {
  buildMatchEndBlock,
  MATCH_END_AFTER_FIRST_DEATH_NOTE,
  MATCH_END_AFTER_FIRST_DEATH_RE,
} from "../src/context/timelineHelpers";
import { SOLO_SHUFFLE_BRACKET } from "../src/utils/roundEnd";
import { makeUnit } from "./ported/testHelpers";

const head = (over: {
  endSeconds: number;
  bracket?: string;
  friendly?: number[];
  enemy?: number[];
  leftArena?: string;
  logRanOnToSeconds?: number;
}): string => {
  const owner = makeUnit("unit-1", { name: "Owner" });
  const lines = buildMatchEndBlock({
    matchStartMs: 0,
    matchEndMs: over.endSeconds * 1000,
    matchEndSeconds: over.endSeconds,
    ...(over.bracket ? { bracket: over.bracket } : {}),
    owner,
    friends: [owner],
    enemies: [],
    friendlyDeaths: (over.friendly ?? []).map((atSeconds) => ({ name: "Mate", atSeconds })),
    enemyDeaths: (over.enemy ?? []).map((atSeconds) => ({ name: "Foe", atSeconds })),
    pid: (n) => n,
    enemyPid: (n) => n,
    ...(over.leftArena ? { leftArena: over.leftArena } : {}),
    ...(over.logRanOnToSeconds !== undefined ? { logRanOnToSeconds: over.logRanOnToSeconds } : {}),
  });
  return lines.find((l) => l.includes("[MATCH END]"))!;
};

describe("单排的终局行晚于首死秒时写明两者", () => {
  it("首死 159.354 秒、日志到 161.35 秒：行上写首死 2:39、本行读 2:41", () => {
    const line = head({ endSeconds: 161.35, bracket: SOLO_SHUFFLE_BRACKET, friendly: [159.354] });
    expect(line).toContain(MATCH_END_AFTER_FIRST_DEATH_NOTE("2:39", "2:41"));
    expect(MATCH_END_AFTER_FIRST_DEATH_RE.exec(line)?.slice(1)).toEqual(["2:39", "2:41"]);
  });
  it("取两队里最早的死亡，后来的死亡不算", () => {
    const line = head({ endSeconds: 182.7, bracket: SOLO_SHUFFLE_BRACKET, friendly: [180.844], enemy: [180.717] });
    expect(line).toContain("first death is at 3:00; this line and the roster under it read 3:02");
  });
  it("首死与日志末尾印在同一秒：不加", () => {
    expect(head({ endSeconds: 94.49, bracket: SOLO_SHUFFLE_BRACKET, friendly: [94.375] })).not.toContain("first death");
  });
  it("没有死亡、或不是单排：不加", () => {
    expect(head({ endSeconds: 120, bracket: SOLO_SHUFFLE_BRACKET })).not.toContain("first death");
    expect(head({ endSeconds: 161.35, bracket: "3v3", friendly: [159.354] })).not.toContain("first death");
    expect(head({ endSeconds: 161.35, friendly: [159.354] })).not.toContain("first death");
  });
  it("行上已经写了离场或「日志继续」的切点时不再叠加", () => {
    const left = head({ endSeconds: 161.35, bracket: SOLO_SHUFFLE_BRACKET, friendly: [159.354], leftArena: "2(X)" });
    expect(left).toContain("left the arena here");
    expect(left).not.toContain("first death");
  });
});
