import { describe, expect, it } from "vitest";

import { defensiveAttemptsBefore } from "../src/analysis/defensiveAttempts";
import type { IMajorCooldownInfo } from "../src/utils/cooldowns";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const start = 1000000;
const cd = {
  spellId: "388615",
  spellName: "Restoral",
  tag: "Defensive",
} as IMajorCooldownInfo;
const fail = (tSeconds: number, spellId = 388615, unitGuid = "player-1") => ({
  unitGuid,
  tSeconds,
  spellId,
  spellName: "x",
  reason: "Not yet recovered",
});
function read(
  rows: ReturnType<typeof fail>[],
  success: number[],
  available = true,
) {
  const owner = makeUnit("player-1", {
    spellCastEvents: success.map((t) =>
      makeSpellCastEvent("388615", start + t, "player-1"),
    ),
  });
  return defensiveAttemptsBefore(
    owner,
    [cd],
    { available, manaSamples: [], castFailed: rows },
    start,
    105.191,
  );
}
describe("防御施法证据", () => {
  it("保留变形期间的拒绝和解除后成功，不推断目标", () => {
    const rows = [104.311, 104.486].map((t) => ({
      ...fail(t),
      reason: "无法在变形时那样做",
    }));
    expect(read(rows, [105191])).toEqual([
      {
        spell: "Restoral",
        spellId: "388615",
        refused: [
          { atMs: 104311, why: "under crowd control" },
          { atMs: 104486, why: "under crowd control" },
        ],
        successesMs: [105191],
      },
    ]);
  });
  it("仅保留五秒内本人的同技能，截止行包含，后一毫秒排除", () => {
    const result = read(
      [
        fail(100.19),
        fail(100.191),
        fail(102, 642),
        fail(102, 388615, "other"),
        fail(105.191),
        fail(105.192),
      ],
      [100190, 105191, 105192],
    );
    expect(result[0].refused.map((r) => r.atMs)).toEqual([100191, 105191]);
    expect(result[0].successesMs).toEqual([105191]);
  });
  it("无流、无失败与无成功分开，成功之前和之后不能互相替代", () => {
    expect(read([fail(101)], [], false)).toEqual([]);
    expect(read([], [101000])).toEqual([]);
    expect(read([fail(103)], [])[0].successesMs).toEqual([]);
    expect(read([fail(103)], [102000])[0].successesMs).toEqual([102000]);
  });
});

it("仅有基础技能的猎人按键失败不归给同一窗口里的其他自救技能", () => {
  const owner = makeUnit("player-1", { spellCastEvents: [] });
  const hunter = [
    ["109304", "Exhilaration"],
    ["186265", "Aspect of the Turtle"],
    ["264735", "Survival of the Fittest"],
  ].map(([spellId, spellName]) => ({
    ...cd,
    spellId,
    spellName,
    baselineOnly: true,
  }));
  const obs = defensiveAttemptsBefore(
    owner,
    hunter,
    {
      available: true,
      manaSamples: [],
      castFailed: [
        fail(51.599, 109304),
        fail(52.369, 109304),
        fail(52.972, 109304),
      ],
    },
    start,
    52.882,
  );
  expect(obs.map((r) => r.spell)).toEqual(["Exhilaration"]);
  expect(obs[0].refused.map((r) => r.atMs)).toEqual([51599, 52369]);
});
