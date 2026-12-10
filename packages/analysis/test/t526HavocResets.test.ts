/**
 * Pipeline T526 (GH #226 item 7): two Havoc returns the ledger did not know.
 * Violent Transformation 452409 — an active Metamorphosis (its landing row
 * 200166) resets Immolation Aura's pool; Eternal Hunt 1270901 — the Blade
 * Dance / Death Sweep that spends its buff 1271092 refreshes its own
 * cooldown. And a press made before a full reset takes none of the two
 * seconds' charge slots of the presses after it.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionOwner,
  eventReductionsFor,
  eventTriggerTimesMs,
} from "../src/data/talentScriptedCooldowns";
import {
  cdAvailableAt,
  cooldownViewBefore,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const PID = "dh";
const T0 = 1_000_000;
const row = (event: LogEvent, spellId: string, ms: number): any => ({
  logLine: { event, timestamp: T0 + ms },
  timestamp: T0 + ms,
  spellId,
  srcUnitId: PID,
  destUnitId: PID,
});
const cast = (spellId: string, ms: number) =>
  row(LogEvent.SPELL_CAST_SUCCESS, spellId, ms);
// node, entry: A Fire Inside (+1 Immolation Aura charge), Violent
// Transformation, Eternal Hunt's third tier
const A_FIRE_INSIDE = { id1: 95143, id2: 117741, count: 1 };
const VIOLENT = { id1: 94912, id2: 117509, count: 1 };
const ETERNAL_HUNT = { id1: 110427, id2: 137047, count: 1 };
const havoc = (talents: any[], casts: [string, number][], auras: any[] = []) =>
  makeUnit(PID, {
    class: CombatUnitClass.DemonHunter,
    spec: CombatUnitSpec.DemonHunter_Havoc,
    info: { talents, pvpTalents: [] },
    spellCastEvents: casts.map(([id, ms]) =>
      makeSpellCastEvent(id, T0 + ms, ""),
    ),
    auraEvents: auras,
    actionOut: auras,
  } as any);
const combatOf = (u: any) =>
  ({
    startTime: T0,
    endTime: T0 + 300_000,
    units: { [PID]: u },
  }) as unknown as AtomicArenaCombat;
const unavailable = (entry: any) =>
  entry.casts
    .map((c: any) => c.timeSeconds as number)
    .filter((t: number) => {
      const before = cooldownViewBefore(entry, t);
      return before.casts.length > 0 && !cdAvailableAt(before, t);
    });

describe("T526 狂暴变形(浩劫):主动恶魔变形重置献祭光环", () => {
  const r = EVENT_COOLDOWN_REDUCTIONS["452409:havoc"]!;
  it("这一行归 452409,目标是献祭光环的四个 id,整池重置", () => {
    expect(eventReductionOwner("452409:havoc", r)).toBe("452409");
    expect(r.targets).toEqual(["258920", "427917", "452487", "456640"]);
    expect(r.seconds).toBe(Number.POSITIVE_INFINITY);
    expect(r.oneCharge).toBeUndefined();
    for (const id of r.targets) {
      expect(eventReductionsFor(id, (t) => t === "452409")).toContain(r);
      expect(eventReductionsFor(id, () => false)).not.toContain(r);
    }
  });
  it("触发是主动变形的落地行 200166,恶魔化的 162264 不算", () => {
    const u = {
      id: PID,
      spellCastEvents: [cast("200166", 34_966), cast("162264", 50_000)],
      actionOut: [row(LogEvent.SPELL_AURA_APPLIED, "162264", 50_000)],
      damageOut: [],
      missesOut: [],
    } as never;
    expect(eventTriggerTimesMs(u, r).map((t) => t - T0)).toEqual([34_966]);
  });
  it("a8512cca r2:变形前一次、变形后两秒内两次,三次都算按键且都可用", () => {
    const presses: [string, number][] = [
      ["258920", 24_363],
      ["258920", 34_626],
      ["200166", 34_966],
      ["258920", 35_256],
      ["258920", 36_191],
    ];
    const u = havoc([A_FIRE_INSIDE, VIOLENT], presses);
    const entry = unitCooldownEntry(u, combatOf(u), "258920")!;
    expect(entry.charges).toBe(2);
    expect(entry.casts.map((c) => c.timeSeconds)).toEqual([
      24.363, 34.626, 35.256, 36.191,
    ]);
    expect(unavailable(entry)).toEqual([]);
  });
  it("和重置同一毫秒的按键在重置之后:它占一格，之后 0.1 秒的重复行被并掉", () => {
    const u = havoc(
      [A_FIRE_INSIDE, VIOLENT],
      [
        ["258920", 24_363],
        ["200166", 34_966],
        ["258920", 34_966],
        ["258920", 35_766],
        ["258920", 35_866],
      ],
    );
    const entry = unitCooldownEntry(u, combatOf(u), "258920")!;
    expect(entry.casts.map((c) => c.timeSeconds)).toEqual([
      24.363, 34.966, 35.766,
    ]);
    expect(unavailable(entry)).toEqual([]);
  });
  it("没点这个天赋:变形后的第二次按键读作没有充能", () => {
    const u = havoc(
      [A_FIRE_INSIDE],
      [
        ["258920", 24_363],
        ["258920", 34_626],
        ["200166", 34_966],
        ["258920", 35_256],
      ],
    );
    const entry = unitCooldownEntry(u, combatOf(u), "258920")!;
    expect(unavailable(entry)).toEqual([35.256]);
  });
});

describe("T526 永恒追猎:用掉增益的那次刃舞刷新自己的冷却", () => {
  const r = EVENT_COOLDOWN_REDUCTIONS["1270901"]!;
  const spent = r.triggerSelfBuffSpentByCast!;
  const unit = (casts: any[], out: any[]) =>
    ({
      id: PID,
      spellCastEvents: casts,
      actionOut: out,
      damageOut: [],
      missesOut: [],
    }) as never;
  it("目标是刃舞和死亡横扫,整段重置", () => {
    expect(r.targets).toEqual(["188499", "210152"]);
    expect(r.seconds).toBe(Number.POSITIVE_INFINITY);
    expect(spent).toEqual({
      auraId: "1271092",
      byCastIds: ["188499", "210152"],
      withinMs: 1000,
    });
  });
  it("施放后 554 毫秒移除是触发(96ada059 r1),记在移除那一刻", () => {
    const u = unit(
      [cast("210152", 34_050)],
      [
        row(LogEvent.SPELL_AURA_APPLIED, "1271092", 31_043),
        row(LogEvent.SPELL_AURA_REMOVED, "1271092", 34_604),
      ],
    );
    expect(eventTriggerTimesMs(u, r).map((t) => t - T0)).toEqual([34_604]);
  });
  it("刚好 1000 毫秒算,1001 毫秒不算", () => {
    for (const [gap, n] of [
      [1000, 1],
      [1001, 0],
    ] as const) {
      const u = unit(
        [cast("188499", 10_000)],
        [row(LogEvent.SPELL_AURA_REMOVED, "1271092", 10_000 + gap)],
      );
      expect(eventTriggerTimesMs(u, r)).toHaveLength(n);
    }
  });
  it("增益自己到时(之前没有刃舞)不算;移除之后才按的刃舞也不算", () => {
    const u = unit(
      [cast("188499", 20_300)],
      [
        row(LogEvent.SPELL_AURA_APPLIED, "1271092", 12_000),
        row(LogEvent.SPELL_AURA_REMOVED, "1271092", 20_000),
      ],
    );
    expect(eventTriggerTimesMs(u, r)).toEqual([]);
  });
  it("别的技能旁边的移除不算", () => {
    const u = unit(
      [cast("198013", 10_000)],
      [row(LogEvent.SPELL_AURA_REMOVED, "1271092", 10_500)],
    );
    expect(eventTriggerTimesMs(u, r)).toEqual([]);
  });
  it("账本:用掉增益后 0.8 秒再按的死亡横扫是自己的一次按键且可用", () => {
    const auras = [
      row(LogEvent.SPELL_AURA_APPLIED, "1271092", 31_043),
      row(LogEvent.SPELL_AURA_REMOVED, "1271092", 34_604),
    ];
    const casts: [string, number][] = [
      ["210152", 34_050],
      ["210152", 34_874],
    ];
    const held = havoc([ETERNAL_HUNT], casts, auras);
    const entry = unitCooldownEntry(held, combatOf(held), "210152")!;
    expect(entry.casts.map((c) => c.timeSeconds)).toEqual([34.05, 34.874]);
    expect(unavailable(entry)).toEqual([]);
    // without the talent the second row inside 2 s folds into the first
    const bare = havoc([], casts, auras);
    const e2 = unitCooldownEntry(bare, combatOf(bare), "210152")!;
    expect(e2.casts.map((c) => c.timeSeconds)).toEqual([34.05]);
  });
});
