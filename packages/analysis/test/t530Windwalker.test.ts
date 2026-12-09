/**
 * Pipeline T530 (GH #234): two Windwalker cooldown facts.
 *  - Veteran's Eye 450987 is a flat 5 % of haste the rating floor leaves
 *    out (DB2 SpellEffect 1151269, aura 193);
 *  - Xuen's Battlegear 392993: a full Spinning Crane Kick gives Fists of
 *    Fury 0.25 s back per unique target struck, 1.25 s at most (effects
 *    1310867 / 1310868 × PvpMultiplier 0.5).
 */
import {
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  PASSIVE_HASTE_TALENTS,
  passiveHasteFactorOf,
} from "../src/data/hasteRating";
import {
  CHANNEL_PULSE_GAP_MS,
  channelTargetTriggers,
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionsFor,
  eventTriggersFor,
} from "../src/data/talentScriptedCooldowns";
import { unitCooldownOf } from "../src/utils/cooldowns";
import { makeUnit } from "./ported/testHelpers";

// a 22-field stat block, spell haste 7th from the end (layout: T144)
const block = (haste: number) => [
  620,
  2981,
  55972,
  504,
  0,
  0,
  0,
  0,
  217,
  217,
  217,
  0,
  0,
  haste,
  haste,
  haste,
  0,
  939,
  1742,
  1742,
  1742,
  1152,
];
const VETERANS_EYE = { id1: 101249, id2: 125070, count: 1 };

describe("T530 — Veteran's Eye is 5 % of haste on top of the rating", () => {
  const monk = (talents: object[], haste?: number) =>
    makeUnit("p", {
      class: CombatUnitClass.Monk,
      spec: CombatUnitSpec.Monk_Windwalker,
      info: {
        talents,
        pvpTalents: [],
        ...(haste === undefined ? {} : { statValues: block(haste) }),
      },
    } as never);
  it("the table: 450987 → 5", () => {
    expect(PASSIVE_HASTE_TALENTS).toEqual({ "450987": 5 });
    expect(passiveHasteFactorOf((t) => t === "450987")).toBeCloseTo(1.05, 9);
    expect(passiveHasteFactorOf(() => false)).toBe(1);
  });
  it("a holder's Fists of Fury and Rising Sun Kick: ÷ (1.2 × 1.05)", () => {
    for (const spell of ["113656", "107428"]) {
      const plain = unitCooldownOf(monk([], 880), spell)!;
      const held = unitCooldownOf(monk([VETERANS_EYE], 880), spell)!;
      expect(plain.hasteFactor).toBeCloseTo(1.2, 9);
      expect(held.hasteFactor).toBeCloseTo(1.2 * 1.05, 9);
      expect(held.unhastedCooldownSeconds).toBe(plain.unhastedCooldownSeconds);
      expect(held.cooldownSeconds).toBeCloseTo(
        plain.unhastedCooldownSeconds! / (1.2 * 1.05),
        9,
      );
    }
  });
  it("no readable rating: a holder's cooldown stays unpriced", () => {
    const held = unitCooldownOf(monk([VETERANS_EYE]), "113656")!;
    expect(held.hasteFactor).toBeUndefined();
    expect(held.cooldownSeconds).toBe(
      unitCooldownOf(monk([]), "113656")!.cooldownSeconds,
    );
  });
  it("a cooldown haste does not scale keeps its number for a holder", () => {
    // Touch of Death: no aura 416 row covers it
    const a = unitCooldownOf(monk([], 880), "322109")!;
    const b = unitCooldownOf(monk([VETERANS_EYE], 880), "322109")!;
    expect(b.cooldownSeconds).toBe(a.cooldownSeconds);
    expect(b.hasteFactor).toBeUndefined();
  });
});

describe("T530 — a full Spinning Crane Kick returns Fists of Fury per unique target", () => {
  const T = 1_000_000;
  const row = EVENT_COOLDOWN_REDUCTIONS["392993:sck"]!;
  const cast = (s: number) => ({
    spellId: "101546",
    logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: T + s * 1000 },
  });
  const hit = (dest: string | undefined, s: number, id = "107270") => ({
    spellId: id,
    destUnitId: dest,
    logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: T + s * 1000 },
  });
  const pulses = (at: number, dests: (string | undefined)[], n = 4) =>
    Array.from({ length: n }, (_, k) =>
      dests.map((d) => hit(d, at + k * 0.3)),
    ).flat();
  const unit = (
    casts: number[],
    damageOut: object[],
    missesOut: object[] = [],
  ) => ({ spellCastEvents: casts.map(cast), damageOut, missesOut }) as never;

  it("the row: Fists of Fury, 0.25 s a target, 5 targets, owned by 392993", () => {
    expect(row.targets).toEqual(["113656"]);
    expect(row.talentSpellId).toBe("392993");
    expect(row.seconds).toBe(0.25);
    expect(row.triggerChannelTargets!.maxTargets * 0.25).toBe(1.25);
  });
  it("12 rows on 4 units in 4 pulses: one trigger of 1 s at the last pulse", () => {
    const g = channelTargetTriggers(
      unit([42.6], pulses(42.6, ["a", "b", "pet"]).concat([hit("c", 43.5)])),
      row,
    );
    expect(g).toHaveLength(1);
    expect(g[0]!.atMs).toBe(T + 43_500);
    expect(g[0]!.seconds).toBeCloseTo(1, 9);
  });
  it("more than 5 units: 1.25 s", () => {
    const g = channelTargetTriggers(
      unit([10], pulses(10, ["a", "b", "c", "d", "e", "f", "g"])),
      row,
    );
    expect(g.map((x) => x.seconds)).toEqual([1.25]);
  });
  it("a channel the log shows 3 pulses of gives nothing", () => {
    expect(
      channelTargetTriggers(unit([10], pulses(10, ["a", "b"], 3)), row),
    ).toEqual([]);
  });
  it("rows of one pulse share an instant; a row with no destination is no unit", () => {
    expect(CHANNEL_PULSE_GAP_MS).toBe(100);
    // 8 rows 20 ms apart are one pulse
    const onePulse = Array.from({ length: 8 }, (_, k) =>
      hit("a", 10 + k * 0.02),
    );
    expect(channelTargetTriggers(unit([10], onePulse), row)).toEqual([]);
    const g = channelTargetTriggers(
      unit([10], pulses(10, ["a", undefined])),
      row,
    );
    expect(g.map((x) => x.seconds)).toEqual([0.25]);
  });
  it("each cast is its own use: the next cast's rows are not this one's", () => {
    const g = channelTargetTriggers(
      unit([10, 11.5], [...pulses(10, ["a"]), ...pulses(11.5, ["a", "b"])]),
      row,
    );
    expect(g.map((x) => [x.atMs - T, x.seconds])).toEqual([
      [10_900, 0.25],
      [12_400, 0.5],
    ]);
  });
  it("the ledger's readers get it: Fists of Fury's rows for a holder, none for the rest", () => {
    const u = {
      ...(unit([42.6], pulses(42.6, ["a", "b", "c", "d"])) as object),
      spec: CombatUnitSpec.Monk_Windwalker,
    } as never;
    const holds = (t: string) => t === "392993";
    expect(
      eventTriggersFor(u, eventReductionsFor("113656", holds), holds).map(
        (g) => [g.atMs - T, g.seconds],
      ),
    ).toEqual([[43_500, 1]]);
    expect(eventReductionsFor("113656", () => false)).toEqual([]);
    // Rising Sun Kick is not a target of this row
    expect(
      eventReductionsFor("107428", holds).some((r) => r.triggerChannelTargets),
    ).toBe(false);
  });
  it("a hit a shield ate whole counts; an immune one and another spell's do not", () => {
    const miss = (dest: string, s: number, missType: string) => ({
      spellId: "107270",
      destUnitId: dest,
      missType,
      logLine: { event: LogEvent.SPELL_MISSED, timestamp: T + s * 1000 },
    });
    const g = channelTargetTriggers(
      unit(
        [10],
        [...pulses(10, ["a"]), hit("z", 10.3, "100784")],
        [miss("b", 10.3, "ABSORB"), miss("c", 10.3, "IMMUNE")],
      ),
      row,
    );
    expect(g.map((x) => x.seconds)).toEqual([0.5]);
  });
});
