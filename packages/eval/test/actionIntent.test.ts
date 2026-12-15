import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, expect, it } from "vitest";

import { selfIntervention } from "../scripts/roundState/actionIntent";
import { actionSamples, observedPress } from "../scripts/roundState/alternatives";

beforeAll(async () => { await ensureAnalysisData(); }, 60000);

it("distinguishes caster saves from benefits granted to other units", () => {
  for (const [id, code] of [
    ["6940", "external-only"], ["199448", "external-only"],
    ["33786", "hostile-control-immunity"], ["221527", "hostile-control-immunity"],
    ["375901", "attacker-side-absorb"],
  ] as const) {
    expect(selfIntervention(id, "defensive", "a@1/" + id)).toMatchObject([
      { key: "target", state: "restricted", code },
    ]);
  }
  expect(selfIntervention("122470", "defensive", "ref")).toMatchObject([
    { state: "unknown", code: "hostile-anchor" },
  ]);
  for (const id of ["871", "642", "33206", "17"])
    expect(selfIntervention(id, "defensive", "ref")).toEqual([]);
  expect(selfIntervention("1953", "break-control", "ref")).toEqual([]);
});

it("requires more than an empty periodic amount to offer a self heal", () => {
  for (const id of ["185313", "131347"])
    expect(selfIntervention(id, "heal", "ref")[0]?.code).toBe("health-amount-unverified");
  for (const id of ["47585", "45438", "185311", "22842"])
    expect(selfIntervention(id, "heal", "ref")).toEqual([]);
});

it("supplements the timer grid without displacing its original checks", () => {
  const grid = [101, 601];
  const option = { actorId: "a", targetId: "a", kind: "heal" as const, label: "test", spellId: "1" };
  const times = actionSamples(grid, 1200, option, [option], () => [], () => 1100,
    undefined, undefined, (ms) => ms < 601 ? 550 : 1200);
  expect(times).toEqual([101, 550, 601, 1100]);
  expect(grid).toEqual([101, 601]);
});

it("binds a targetless self activation without inventing a target for ordinary heals", () => {
  const option = { actorId: "a", targetId: "a", kind: "heal" as const, spellId: "45438" };
  const press = { actorId: "a", selectedTargetId: null, line: 0, spellId: "45438" };
  expect(observedPress(option, [press])).toBe(press);
  expect(observedPress(option, [{ ...press, line: null }])).toBeUndefined();
  expect(observedPress(option, [{ ...press, actorId: "b" }])).toBeUndefined();
  expect(observedPress({ ...option, targetId: "b" }, [press])).toBeUndefined();
  expect(observedPress(option, [{ ...press, selectedTargetId: "b" }])).toBeUndefined();
  const heal = { ...option, spellId: "2061" };
  const cast = { ...press, spellId: "2061" };
  expect(observedPress(heal, [cast])).toBeUndefined();
  expect(observedPress(heal, [{ ...cast, selectedTargetId: "a" }])).toBeDefined();
});
