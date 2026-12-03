/**
 * Pipeline T486 (GH #225 §E 13, GH #257 class 2): the HP on the
 * `[MATCH END]` line is the grid's reading at the line's own printed second
 * — the `[STATE]` tick's — not a row logged later inside that second
 * (752313de 2:44: 96 % printed, the grid reads 95 %, a Renew 34 ms past the
 * second).
 */
import { describe, expect, it } from "vitest";

import { buildMatchEndBlock } from "../src/context/timelineHelpers";
import { gridHpPct } from "../src/utils/cooldowns";
import { makeAdvancedAction, makeUnit } from "./ported/testHelpers";

const MAX = 1_000;
const block = (endSeconds: number, rows: Array<[number, number]>) => {
  const owner = makeUnit("unit-1", {
    name: "Owner",
    advancedActions: rows.map(([ms, hp]) =>
      makeAdvancedAction(ms, 0, 0, MAX, hp),
    ),
  });
  const lines = buildMatchEndBlock({
    matchStartMs: 0,
    matchEndMs: endSeconds * 1000,
    matchEndSeconds: endSeconds,
    owner,
    friends: [owner],
    enemies: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    pid: (n) => n,
    enemyPid: (n) => n,
  });
  return { owner, state: lines[lines.length - 1]! };
};

describe("[MATCH END] HP reads the grid (T486)", () => {
  it("a heal logged after the printed second, before the end, is not in it", () => {
    const { owner, state } = block(164.4, [
      [163_900, 950],
      [164_034, 960],
    ]);
    expect(gridHpPct(owner, 164_000)).toBe(95);
    expect(state).toBe("  friends Owner:95%");
  });

  it("a row at the printed second itself counts", () => {
    expect(
      block(26.9, [
        [25_500, 760],
        [26_000, 780],
        [26_433, 700],
      ]).state,
    ).toBe("  friends Owner:78%");
  });

  it("a row logging a negative current HP reads 0, on the tick and here", () => {
    const { owner, state } = block(10, [[9_900, -200]]);
    expect(gridHpPct(owner, 10_000)).toBe(0);
    expect(state).toBe("  friends Owner:0%");
  });

  it("no row before the second inside the sampler's radius: the first after it", () => {
    expect(block(10.5, [[10_200, 400]]).state).toBe("  friends Owner:40%");
    expect(block(10.5, [[2_000, 400]]).state).toBe("  friends Owner:?");
  });
});
