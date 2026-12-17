import { expect, it } from "vitest";

import { roundRiskHealth, scoreRoundRisk } from "../src/utils/roundRisk";

it("区分新鲜、沿用、过期、无效与尚未到来的血量样本", () => {
  const read = (hp: number | null, sampleMs: number | null) => ({
    dead: false, hp, sampleMs,
  });
  expect(roundRiskHealth([
    read(55, 3500), read(17, 2500), read(20, 2499),
    read(null, 3900), read(90, null), read(90, 4001), read(0, 4000),
  ], 4000)).toEqual([
    { state: "fresh", ageMs: 500, hp: 55, baseline: 0.45 },
    { state: "carried", ageMs: 1500, hp: 17, baseline: 0.83 },
    { state: "stale", ageMs: 1501, hp: null, baseline: null },
    { state: "missing", ageMs: 100, hp: null, baseline: null },
    { state: "missing", ageMs: null, hp: null, baseline: null },
    { state: "missing", ageMs: null, hp: null, baseline: null },
    { state: "fresh", ageMs: 0, hp: 0, baseline: null },
  ]);
});

it("模型只给有血量的角色评分，首死后模型与血量参照同时停止", () => {
  const unit = {
    dead: false, hp: 30, maxHp: 100, sampleMs: 1000,
    damage: 45, heal: 2, absorb: 0, controls: [], locks: [],
    effects: [], pos: null,
  };
  const players = [
    { side: 0, healer: false }, { side: 0, healer: true },
    { side: 1, healer: false }, { side: 1, healer: true },
  ];
  const units = [unit, { ...unit, hp: null }, { ...unit, hp: 0 }, { ...unit, hp: 90 }];
  const scores = scoreRoundRisk(players, units, 1);
  expect(scores[0]).toBeGreaterThan(0);
  expect(scores[1]).toBeNull();
  expect(scores[2]).toBeNull();
  expect(scores[3]).toBeGreaterThan(0);
  expect(roundRiskHealth(units, 1000).map((reading) => reading.baseline)).toEqual([
    0.7, null, null, 0.1,
  ]);
  const post = [{ ...unit, dead: true }, ...units.slice(1)];
  expect(scoreRoundRisk(players, post, 1)).toEqual([null, null, null, null]);
  expect(roundRiskHealth(post, 1000).map((reading) => reading.baseline)).toEqual([
    null, null, null, null,
  ]);
});
