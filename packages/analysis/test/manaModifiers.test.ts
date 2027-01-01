import type { ICombatUnit } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  affordableAt,
  affordableWithin,
  manaPrice,
  unaffordableIntervals,
} from "../src/utils/resourceAt";

const round = { startTime: 0, endTime: 20000 };
function caster(
  spec: number,
  mana: number,
  buff = "",
  id1 = 0,
  id2 = 0,
  count = 1,
) {
  return {
    id: "self",
    spec: String(spec),
    info: { talents: id1 ? [{ id1, id2, count }] : [], pvpTalents: [] },
    advancedActions: [1000, 2500].map((timestamp) => ({
      advancedActorId: "self",
      logLine: { timestamp },
      advancedActorPowers: [{ type: 0, current: mana, max: 250000 }],
    })),
    auraEvents: buff
      ? ["APPLIED", "REMOVED"].map((kind, i) => ({
          timestamp: 2000 + i * 1000,
          spellId: buff,
          srcUnitId: "self",
          destUnitId: "self",
          auraType: "BUFF",
          logLine: { timestamp: 2000 + i * 1000, event: "SPELL_AURA_" + kind },
        }))
      : [],
    spellCastEvents: [],
  } as unknown as ICombatUnit;
}
const cost = (u: ICombatUnit, id: string, ms = 2500) =>
  affordableAt(u, id, ms, undefined, round)?.cost;

describe("mana discounts require a matching power slot and activation", () => {
  it("applies rank and PvP scaling once, without discounting unrelated buttons", () => {
    expect(cost(caster(65, 0, "", 81570, 102551), "82326")).toBe(8750);
    const priest = caster(257, 0, "", 109019, 134852);
    expect(cost(priest, "527")).toBe(2438);
    expect(cost(priest, "528")).toBe(4500);
    expect(cost(priest, "32375")).toBe(15000);
    expect(cost(priest, "2061")).toBe(6525);
    expect(cost(caster(256, 0, "", 109019, 134852), "32375")).toBe(15000);
    expect(cost(caster(65, 0, "", 81570, 1), "82326")).toBe(17500);
  });
  it("separates the PvP pick from merely being a druid", () => {
    const u = caster(105, 5100);
    expect(cost(u, "145205")).toBe(8500);
    const picked = {
      ...u,
      info: { ...u.info, pvpTalents: ["233673"] },
    } as ICombatUnit;
    expect(cost(picked, "145205")).toBe(5100);
  });
  it("Echo's second slot and Reversion's first slot scale per purchase", () => {
    for (const [rank, echo, rev] of [
      [1, 4038, 4675],
      [2, 3325, 3850],
      [3, 4750, 5500],
    ] as const) {
      const u = caster(1468, 0, "", 93263, 115568, rank);
      expect(cost(u, "364343")).toBe(echo);
      expect(cost(u, "366155")).toBe(rev);
      expect(cost(u, "357170")).toBe(rev);
    }
  });
  it.each([
    [257, "215769", "2061"],
    [264, "378081", "77472"],
    [264, "443454", "77472"],
    [105, "16870", "8936"],
  ] as const)("prices %i under %s only while active", (spec, buff, id) => {
    const u = caster(spec, 0, buff);
    expect(cost(u, id, 1999)).toBeGreaterThan(0);
    expect(cost(u, id, 2000)).toBe(0);
    expect(cost(u, id, 3000)).toBeGreaterThan(0);
    expect(affordableWithin(u, id, 1000, 3000, undefined, round)).toBe(true);
    expect(unaffordableIntervals(u, id, 1000, 4000, undefined, round)).toEqual([
      { from: 1000, to: 2000 },
      { from: 3000, to: 4000 },
    ]);
  });
  it("does not spend the next-cast waiver twice, or grant Innervate a waiver", () => {
    const u = caster(105, 0, "16870");
    u.auraEvents.push(...caster(105, 0, "29166").auraEvents);
    u.spellCastEvents.push({
      spellId: "8936",
      srcUnitId: "self",
      logLine: { event: "SPELL_CAST_SUCCESS", timestamp: 2300 },
    } as never);
    expect(cost(u, "8936", 2200)).toBe(0);
    expect(cost(u, "774", 2200)).toBeGreaterThan(0);
    expect(cost(u, "8936", 2301)).toBe(6300);
  });
});

it("preserves the exemption pending review even when the discounted cost fits", () => {
  const u = caster(65, 8750, "", 81570, 102551);
  expect(affordableAt(u, "82326", 1000)?.affordable).toBe(true);
  expect(
    affordableWithin(u, "82326", 1000, 1500, undefined, round, "accusation"),
  ).toBe(false);
  expect(
    unaffordableIntervals(
      u,
      "82326",
      1000,
      1500,
      undefined,
      round,
      "accusation",
    ),
  ).toEqual([{ from: 1000, to: 1500 }]);
});
it("resolves a grant between samples and excludes hostile and foreign grants", () => {
  const u = caster(257, 0, "215769");
  expect(affordableWithin(u, "2061", 1000, 2100, undefined, round)).toBe(true);
  expect(cost(u, "527")).toBe(0);
  expect(cost(u, "32375")).toBe(0);
  expect(cost(u, "528")).toBe(5000);
  const other = caster(264, 0, "378081");
  other.auraEvents.forEach((a) => (a.srcUnitId = "elsewhere"));
  expect(cost(other, "77472")).toBe(5950);
});

it("charges the first matching slot once and keeps the other resources separate", () => {
  const u = caster(264, 0, "378081");
  u.spellCastEvents.push({
    spellId: "8004",
    srcUnitId: "self",
    logLine: { event: "SPELL_CAST_SUCCESS", timestamp: 2250 },
  } as never);
  expect(cost(u, "77472", 2100)).toBe(0);
  expect(cost(u, "77472", 2350)).toBe(5950);
  expect(cost(caster(1468, 0, "359618"), "364343")).toBe(4750);
});

it("does not grant a form from a removal alone or mistake a learned button for an active aura", () => {
  const u = caster(257, 0, "215769");
  u.auraEvents.shift();
  expect(cost(u, "2061")).toBe(6525);
  expect(cost(caster(264, 0), "77472")).toBe(5950);
});

it("uses the original stated price before applying a single reduction", () => {
  const u = caster(65, 5000, "", 81570, 102551);
  u.spellCastEvents.push({
    spellId: "82326",
    srcUnitId: "self",
    powerCosts: [{ type: 0, cost: 10000 }],
    logLine: { event: "SPELL_CAST_SUCCESS", timestamp: 1200 },
  } as never);
  expect(cost(u, "82326")).toBe(5000);
  expect(affordableAt(u, "82326", 2500, undefined, round)?.affordable).toBe(
    true,
  );
});

it("only prices a receipt-only modifier on a proven, matching button", () => {
  const u = caster(256, 5000, "114255");
  expect(cost(u, "186263")).toBe(10000);
  expect(
    manaPrice(u, "186263", undefined, "fact", { provenAura: "114255" })?.at(
      2500,
    ),
  ).toBe(5000);
  expect(
    manaPrice(u, "527", undefined, "fact", { provenAura: "114255" })?.at(2500),
  ).toBe(3250);
});

it("multiplies independent discounts before rounding to whole mana", () => {
  const shaman = caster(264, 0, "114052", 81038, 101920);
  expect(cost(shaman, "77472")).toBe(Math.round(5950 * 0.75 * 0.85));
  expect(cost(shaman, "77472", 3100)).toBe(5058);
  const holy = caster(257, 0, "", 82634, 103770);
  expect(manaPrice(holy, "2061", round, "fact", { provenAura: "114255" })?.at(2500))
    .toBe(Math.round(6525 * 0.5 * 0.85));
});

it("requires the active form or proc, not just the learned button", () => {
  expect(cost(caster(256, 0, "", 82577, 103702), "194509")).toBe(13500);
  expect(cost(caster(256, 0, "472433"), "194509")).toBe(8100);
  expect(cost(caster(256, 0, "355897"), "2061")).toBe(8100);
  expect(cost(caster(257, 0, "200183"), "2050")).toBe(1781);
  expect(cost(caster(257, 0, "200183"), "34861")).toBe(2494);
  expect(cost(caster(270, 0, "325197"), "124682")).toBe(7200);
  expect(cost(caster(1468, 0, "", 94947, 117544), "373861")).toBe(15938);
  expect(cost(caster(257, 0, "", 82634, 103770), "1262763")).toBe(4314);
});

it("uses the caster's Chi-Ji press when there is no self aura", () => {
  const monk = caster(270, 0);
  monk.spellCastEvents.push({
    spellId: "325197", srcUnitId: monk.id,
    logLine: { event: "SPELL_CAST_SUCCESS", timestamp: 2000 },
  } as never);
  expect(cost(monk, "124682", 1999)).toBe(9000);
  expect(cost(monk, "124682")).toBe(7200);
  expect(manaPrice(monk, "124682", { ...round, endTime: 40000 })?.at(28000)).toBe(9000);
});

function paid(u: ICombatUnit, spellId: string, amount: number) {
  u.advancedActions[1]!.logLine.lineIndex = 2;
  u.spellCastEvents.push({
    spellId, srcUnitId: u.id, powerCosts: [{type: 0, cost: amount}],
    logLine: { event: "SPELL_CAST_SUCCESS", timestamp: 2500, lineIndex: 2 },
  } as never);
  return u;
}

it("debits Echo at the paid rank on both streams, not at its list price", () => {
  const u = paid(caster(1468, 8000, "", 93263, 115568, 2), "364343", 4750);
  const expected = { mana: 4675, cost: 3850, affordable: true };
  expect(affordableAt(u, "357170", 2600, undefined, round)).toEqual(expected);
  const fallback = { matchStartMs: 0, rawStreams: { available: true, castFailed: [],
    manaSamples: [{ unitGuid: "self", tSeconds: 2.5, mana: 8000, manaMax: 250000,
      manaDebit: 4750, manaSpellId: "364343" }] } };
  expect(affordableAt({ ...u, advancedActions: [] }, "357170", 2600, fallback, round)).toEqual(expected);
});

it("uses the grant at the actual cast, even after removal at query time", () => {
  const mend = paid(caster(256, 12000, "114255"), "186263", 10000);
  const radiance = paid(caster(256, 16000, "472433"), "194509", 13500);
  expect(affordableAt(mend, "73325", 3100, undefined, round)?.mana).toBe(7000);
  expect(affordableAt(radiance, "73325", 3100, undefined, round)?.mana).toBe(7900);
  const capped = paid(caster(256, 12000, "114255"), "186263", 4000);
  expect(affordableAt(capped, "73325", 3100, undefined, round)?.mana).toBe(10000);
});

it("does not decide across a missing rank, ambiguous grant or unidentified success row", () => {
  const echo = paid(caster(1468, 9000, "", 93263, 115568, 3), "364343", 4750);
  expect(affordableAt(echo, "357170", 2600, undefined, round)).toBeNull();
  const mend = paid(caster(256, 12000, "114255"), "186263", 10000);
  mend.auraEvents.shift();
  expect(affordableAt(mend, "73325", 2600, undefined, round)).toBeNull();
  const old = paid(caster(256, 12000), "186263", 10000);
  delete old.advancedActions[1]!.logLine.lineIndex;
  expect(affordableAt(old, "73325", 2600, undefined, round)).toBeNull();
});

it("does not grant a replayed buff or join a cast by only one key", () => {
  const u = caster(256, 8000, "472433");
  for (let i = 0; i < 5; i++)
    u.auraEvents.push({ ...u.auraEvents[0]!, spellId: String(1000 + i) });
  expect(cost(u, "194509")).toBe(13500);
  const stale = paid(caster(256, 12000), "186263", 10000);
  stale.spellCastEvents[0]!.logLine.timestamp = 2499;
  expect(affordableAt(stale, "73325", 2600, undefined, round)?.mana).toBe(12000);
  const other = paid(caster(256, 12000), "186263", 10000);
  other.spellCastEvents[0]!.logLine.lineIndex = 1;
  expect(affordableAt(other, "73325", 2600, undefined, round)?.mana).toBe(12000);
});

function spendWithRows(id: string, aura: string, rows: [string, number, number, number?][], earlier = false) {
  const radiance = id === "194509";
  const u = paid(caster(256, radiance ? 16000 : 12000), id, radiance ? 13500 : 10000);
  u.advancedActions[1]!.logLine.lineIndex = 10;
  u.spellCastEvents[0]!.logLine.lineIndex = 10;
  if (earlier) u.spellCastEvents.unshift({
    spellId: id, srcUnitId: u.id,
    logLine: {event: "SPELL_CAST_SUCCESS", timestamp: 2200, lineIndex: 5},
  } as never);
  for (const [kind, timestamp, lineIndex, amount] of rows) u.auraEvents.push({
    spellId: aura, srcUnitId: u.id, destUnitId: u.id, auraType: "BUFF", timestamp, amount,
    logLine: { event: "SPELL_AURA_" + kind, timestamp, lineIndex },
  } as never);
  return affordableAt(u, "73325", 2600, undefined, round);
}

it("spends the second Surge layer after a dose decrement and refresh", () => {
  expect(spendWithRows("186263", "114255", [
    ["APPLIED", 1500, 1], ["APPLIED_DOSE", 1700, 2, 2],
    ["REMOVED_DOSE", 2200, 6, 1], ["REFRESH", 2200, 7], ["REMOVED", 2510, 11],
  ], true)?.mana).toBe(7000);
});

it("a later grant at the success millisecond cannot fund this press", () => {
  for (const [line, amount] of [[11, 2000], [9, 7000]] as const)
    expect(spendWithRows("186263", "114255", [
      ["APPLIED", 2500, line], ["REMOVED", 2900, 12],
    ])?.mana).toBe(amount);
});

it("uses the row order of an expiring Evangelism buff", () => {
  for (const [line, amount] of [[11, 7900], [9, 2500]] as const)
    expect(spendWithRows("194509", "472433", [
      ["APPLIED", 1500, 1], ["REMOVED", 2500, line],
    ])?.mana).toBe(amount);
});

it("preserves unindexed legacy readings except at the payer's own success", () => {
  const u = paid(caster(256, 12000), "186263", 10000);
  u.advancedActions[1]!.logLine = { event: "ADVANCED_SAMPLE", timestamp: 2500 };
  delete u.spellCastEvents[0]!.logLine.lineIndex;
  expect(affordableAt(u, "73325", 2600, undefined, round)).toBeNull();
  u.spellCastEvents[0]!.logLine.timestamp = 2499;
  expect(affordableAt(u, "73325", 2600, undefined, round)?.mana).toBe(12000);
});

it("withholds a crossing balance for a missing mask and unexplained net debits", () => {
  const regrowth = paid(caster(105, 12000), "8936", 6300);
  expect(affordableAt(regrowth, "740", 2600, undefined, round)).toBeNull();
  for (const [spec, id, nominal] of [
    [264, "77472", 5950], [264, "61295", 3800], [270, "467307", 3125],
    [258, "197626", 1500], [65, "275773", 3000], [65, "1241413", 3000],
    [270, "124682", 9000],
  ] as const) {
    const u = paid(caster(spec, nominal), id, nominal);
    expect(affordableAt(u, id, 2600, undefined, round), id).toBeNull();
  }
});

it("retains the consumed Surge through a later removal in the success millisecond", () => {
  expect(spendWithRows("186263", "114255", [
    ["APPLIED", 1500, 1], ["REMOVED", 2500, 11],
  ])?.mana).toBe(7000);
});

it("keeps unexplained Rejuvenation and Holy Light spends indeterminate across the next price", () => {
  const druid = paid(caster(105, 12000), "774", 4725);
  const paladin = paid(caster(65, 20000, "", 81570, 102551), "82326", 17500);
  expect(affordableAt(druid, "740", 2600, undefined, round)).toBeNull();
  expect(affordableAt(paladin, "20473", 2600, undefined, round)?.affordable).toBe(true);
  const low = paid(caster(65, 10000, "", 81570, 102551), "82326", 17500);
  expect(affordableAt(low, "20473", 2600, undefined, round)).toBeNull();
});

it("does not assume full price when a consumable layer disappears just before SUCCESS in the same ms", () => {
  expect(spendWithRows("186263", "114255", [
    ["APPLIED", 1500, 1], ["REMOVED", 2500, 7],
  ])).toBeNull();
});
