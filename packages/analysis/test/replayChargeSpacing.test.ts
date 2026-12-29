import { type AtomicArenaCombat, CombatUnitClass, CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { roundState } from "../src/utils/roundState";
import { makeReplayCooldown } from "../src/utils/replayCooldown";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => { await ensureAnalysisData(); });

const start = Date.UTC(2026, 11, 29);
const owner = "Player-1";
function sample(id: string, times: number[], doubleDance: boolean) {
  const dance = id === "185313";
  const spec = dance ? CombatUnitSpec.Rogue_Subtlety : CombatUnitSpec.Monk_Windwalker;
  const unit = makeUnit(owner, {
    class: dance ? CombatUnitClass.Rogue : CombatUnitClass.Monk,
    spec,
    info: {
      talents: dance && doubleDance ? [{ id1: 101715, id2: 125619, count: 1 }] : [],
      equipment: [], pvpTalents: [], specId: Number(spec),
    },
    spellCastEvents: times.map(t => makeSpellCastEvent(id, start + t, owner, owner, owner)),
  });
  const combat = {
    startTime: start, endTime: start + 240_000, units: { [owner]: unit },
    startInfo: {}, rawLines: [],
  } as unknown as AtomicArenaCombat;
  return { combat, unit };
}
function read(id: string, times: number[], expanded = false, doubleDance = true, display = true) {
  const { combat, unit } = sample(id, times, doubleDance);
  const at = makeReplayCooldown(combat, unit, expanded ? () => true : undefined, undefined, display ? "round-display" : undefined);
  return (ms: number, mode: "live" | "review" = "live") =>
    at(start + ms, mode).find(r => r.id === id);
}

it.each(["live", "review"] as const)("Zenith keeps its spare charge through the short lock (%s)", mode => {
  const at = read("1249625", [38621, 54969]);
  expect(at(38620, mode)?.state ?? "unknown").toBe("unknown");
  for (const ms of [38621, 39000, 54000, 54620]) {
    expect(at(ms, mode)).toMatchObject({
      state: "on-cooldown-modeled", readyMs: start + 54621,
      chargeStock: { remaining: 1, capacity: 2, spacingUntilMs: start + 54621 },
    });
  }
  expect(at(54621, mode)).toMatchObject({
    state: "ready-modeled", chargeStock: { remaining: 1, capacity: 2 },
  });
  expect(at(54621, mode)?.chargeStock?.spacingUntilMs).toBeUndefined();
  expect(at(55000, mode)).toMatchObject({
    state: "on-cooldown-modeled", readyMs: start + 128621,
    chargeStock: { remaining: 0, capacity: 2 },
  });
});

it("Double Dance uses six seconds, independently of the 20 s charge recovery", () => {
  const at = read("185313", [10000, 16010]);
  expect(at(12000)).toMatchObject({
    state: "on-cooldown-modeled", readyMs: start + 16000,
    chargeStock: { remaining: 1, capacity: 2, spacingUntilMs: start + 16000 },
  });
  expect(at(16000)?.state).toBe("ready-modeled");
  expect(at(17000)?.state).not.toBe("ready-modeled");
  expect(at(17000)?.chargeStock?.remaining).toBe(0);
});

it("a real cast just before the estimated boundary still spends a charge", () => {
  const at = read("1249625", [16885, 32868]);
  expect(at(32867)).toEqual(read("1249625", [16885])(32867));
  expect(at(32868)).toMatchObject({ pressMs: start + 32868, chargeStock: { remaining: 0 } });
});

it("leaves the expanded action-window reader on its existing rules", () => {
  for (const id of ["1249625", "185313"]) {
    const row = read(id, [10000], true)(11000);
    expect(row?.state).toBe("ready-modeled");
    expect(row).not.toHaveProperty("chargeStock");
  }
});

it("never grants a charge to a rogue without Double Dance", () => {
  expect(read("185313", [10000], false, false)(12000)).toBeUndefined();
});

it("keeps the longer spacing lock across a nearly complete recharge", () => {
  const at = read("1249625", [10000, 95000]);
  expect(at(97000)).toMatchObject({
    readyMs: start + 111000, chargeStock: { remaining: 0, capacity: 2 },
  });
  expect(at(101000)).toMatchObject({
    state: "on-cooldown-modeled", readyMs: start + 111000,
    chargeStock: { remaining: 1, capacity: 2 },
  });
  expect(at(111000)?.state).toBe("ready-modeled");
});

it("does not show zero charges beside a rounded ready reading", () => {
  const at = read("1249625", [10000, 30000]);
  const row = at(99900);
  expect(row?.state).toBe("ready-modeled");
  expect(row?.chargeStock).toBeUndefined();
  expect(at(100000)?.chargeStock?.remaining).toBe(1);
});

it("leaves the default offline success audit outside the display rule", () => {
  for (const id of ["185313", "1249625"]) {
    const row = read(id, [10000, 16000], false, true, false)(15999);
    expect(row?.chargeStock).toBeUndefined();
    expect(row?.state).not.toBe("on-cooldown-modeled");
  }
});

it("does not round away the recast delay when a later charge is almost ready", () => {
  const at = read("1249625", [10300, 84200]);
  expect(at(100000)).toMatchObject({
    state: "on-cooldown-modeled", readyMs: start + 100300,
    chargeStock: { remaining: 0, spacingUntilMs: start + 100200 },
  });
  expect(at(100300)?.state).toBe("ready-modeled");
});

it("keeps the offline roundState press audit separate from the inspector", () => {
  const id = "1249625";
  const { combat, unit } = sample(id, [10200, 84200, 100200], false);
  const ms = start + 100199;
  const audit = roundState(combat, [unit], []);
  const display = roundState(combat, [unit], [], undefined, undefined, "round-display");
  expect(audit.cooldownAt(owner, id, ms, "live")?.state).toBe("ready-modeled");
  expect(display.cooldownAt(owner, id, ms, "live")?.state).toBe("on-cooldown-modeled");
});
