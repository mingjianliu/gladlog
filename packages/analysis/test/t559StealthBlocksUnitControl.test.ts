/* eslint-disable @typescript-eslint/no-explicit-any -- hand-built parse fixtures */
/**
 * Pipeline T559 (GH #268 J1, 30570a19 r3 D4): a rogue pressed Shadowmeld at
 * 1:02.048 and was out of sight until her Cheap Shot at 1:04.435, yet
 * `[PEEL OPTION]` counted Intimidation usable on her 1:00–1:05. A holder
 * stealthed in Prowl / Shadowmeld blocks a control that needs a unit target
 * (`controlNeedsUnitTarget`) over the runs `stealthedAt` reads
 * (`stealthRunIntervals`); an area control still lands.
 */
import {
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { ccTargetBlockerIntervals } from "../src/utils/ccTargetState";
import { stealthedAt, stealthRunIntervals } from "../src/utils/stealthControl";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const ms = (s: number) => Math.round(T0 + s * 1000);
const auraRow = (
  event: LogEvent,
  spellId: string,
  src: string,
  dest: string,
  atS: number,
): any => ({
  spellId,
  spellName: `S${spellId}`,
  srcUnitId: src,
  srcUnitName: src,
  destUnitId: dest,
  destUnitName: dest,
  timestamp: ms(atS),
  logLine: { event, timestamp: ms(atS), parameters: [] },
});
const castRow = (
  spellId: string,
  src: string,
  dest: string,
  atS: number,
): any => ({
  spellId,
  spellName: `S${spellId}`,
  srcUnitId: src,
  srcUnitName: src,
  destUnitId: dest,
  destUnitName: dest,
  timestamp: ms(atS),
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: ms(atS),
    parameters: [],
  },
});
const unit = (id: string, over: Record<string, unknown> = {}): any => ({
  id,
  name: id,
  type: 1,
  spec: CombatUnitSpec.Rogue_Assassination,
  class: CombatUnitClass.Rogue,
  reaction: 2,
  info: {},
  spellCastEvents: [],
  auraEvents: [],
  damageOut: [],
  damageIn: [],
  healIn: [],
  healOut: [],
  deathRecords: [],
  advancedActions: [],
  ...over,
});
const combatOf = (...units: any[]): any => ({
  startTime: T0,
  endTime: ms(120),
  units: Object.fromEntries(units.map((u) => [u.id, u])),
  startInfo: { bracket: "3v3" },
});

const SHADOWMELD = "58984";
const PROWL = "5215";
const INTIMIDATION = "19577";
const INTIMIDATING_SHOUT = "5246";

/** Shadowmeld 62.048, no REMOVED; Cheap Shot (her first own press) 64.435 */
const meldRogue = () =>
  unit("r", {
    spellCastEvents: [
      castRow(SHADOWMELD, "r", "", 62.048),
      castRow("1833", "r", "x", 64.435),
    ],
    auraEvents: [
      auraRow(LogEvent.SPELL_AURA_APPLIED, SHADOWMELD, "r", "r", 62.048),
    ],
  });

describe("T559 — a stealthed holder is no target for a unit-targeted control", () => {
  it("Shadowmeld 到她自己第一次出手为止挡住 Intimidation", () => {
    const rogue = meldRogue();
    const ivs = ccTargetBlockerIntervals(
      rogue,
      combatOf(rogue),
      INTIMIDATION,
      "Intimidation",
    );
    const v = ivs.find((iv) => iv.spellId === SHADOWMELD);
    expect(v).toBeDefined();
    // from the hide's settle (HIDE_SETTLE_MS) to her first own press
    expect(v!.fromS).toBeCloseTo(62.548, 3);
    expect(v!.toS).toBeCloseTo(64.435, 3);
  });

  it("范围控制(Intimidating Shout)照样落地:不挡", () => {
    const rogue = meldRogue();
    const ivs = ccTargetBlockerIntervals(
      rogue,
      combatOf(rogue),
      INTIMIDATING_SHOUT,
      "Intimidating Shout",
    );
    expect(ivs.some((iv) => iv.spellId === SHADOWMELD)).toBe(false);
  });

  it("区间与 stealthedAt 逐点一致(REMOVED、出手、重新上 Prowl)", () => {
    const druid = unit("d", {
      spellCastEvents: [
        castRow(PROWL, "d", "", 10),
        castRow("1822", "d", "x", 14.5),
        castRow(PROWL, "d", "", 20),
      ],
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, PROWL, "d", "d", 10),
        auraRow(LogEvent.SPELL_AURA_REMOVED, PROWL, "d", "d", 14.5),
        auraRow(LogEvent.SPELL_AURA_APPLIED, PROWL, "d", "d", 20),
        auraRow(LogEvent.SPELL_AURA_REMOVED, PROWL, "d", "d", 23.25),
        auraRow(LogEvent.SPELL_AURA_APPLIED, SHADOWMELD, "d", "d", 30),
      ],
    });
    const units = [druid];
    const runs = stealthRunIntervals(druid, units);
    for (let s = 0; s <= 40; s += 0.05) {
      const at = ms(s);
      const inRun = runs.some((r) => r.fromMs <= at && at < r.toMs);
      expect(inRun, `at ${s.toFixed(2)} s`).toBe(
        stealthedAt(druid, at, units) !== undefined,
      );
    }
    expect(runs.length).toBe(3);
    for (const rogueAt of [62, 62.1, 63, 64.4, 64.435, 64.5]) {
      const rogue = meldRogue();
      expect(
        stealthRunIntervals(rogue, [rogue]).some(
          (r) => r.fromMs <= ms(rogueAt) && ms(rogueAt) < r.toMs,
        ),
      ).toBe(stealthedAt(rogue, ms(rogueAt), [rogue]) !== undefined);
    }
  });

  const blockersOf = (target: any, others: any[], caster?: any) =>
    ccTargetBlockerIntervals(
      target,
      combatOf(target, ...others),
      INTIMIDATION,
      "Intimidation",
      caster,
    ).filter((iv) => iv.spellId === SHADOWMELD || iv.spellId === PROWL);

  it("不到 0.5 秒的 Prowl 不挡(codex -1 #1)", () => {
    // 1215 a91a6313 r6:Prowl 19.815–20.046
    const druid = unit("d", {
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, PROWL, "d", "d", 19.815),
        auraRow(LogEvent.SPELL_AURA_REMOVED, PROWL, "d", "d", 20.046),
      ],
    });
    expect(blockersOf(druid, [])).toEqual([]);
  });

  it("施法者开着 Spectral Sight:那段不挡(codex -1 #2)", () => {
    const dh = unit("h", {
      reaction: 1,
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, "188501", "h", "h", 63),
        auraRow(LogEvent.SPELL_AURA_REMOVED, "188501", "h", "h", 63.5),
      ],
    });
    const ivs = blockersOf(meldRogue(), [dh], dh);
    expect(ivs.map((iv) => [iv.fromS, iv.toS])).toEqual([
      [62.548, 63],
      [63.5, 64.435],
    ]);
  });

  it("敌方对她的成功施法让她重新可被选中(codex -1 #3)", () => {
    // 1215 e7264a66 r4:Shadowstep 对着 Shadowmeld 的治疗
    const rogue = meldRogue();
    const enemy = unit("e", {
      reaction: 1,
      spellCastEvents: [castRow("36554", "e", "r", 63.2)],
    });
    const ivs = blockersOf(rogue, [enemy]);
    expect(ivs).toHaveLength(1);
    expect(ivs[0]!.toS).toBeCloseTo(63.2, 3);
  });

  it("打中她的那一毫秒 stealthedAt 仍读潜行,区间也含它(codex -1 #5)", () => {
    const rogue = unit("r", {
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, SHADOWMELD, "r", "r", 1),
      ],
      damageIn: [
        {
          spellId: "0",
          srcUnitId: "e",
          destUnitId: "r",
          amount: -1000,
          effectiveAmount: -1000,
          timestamp: ms(3),
          logLine: {
            event: LogEvent.SWING_DAMAGE,
            timestamp: ms(3),
            parameters: [],
          },
        },
      ],
    });
    const enemy = unit("e", { reaction: 1 });
    const runs = stealthRunIntervals(rogue, [rogue, enemy]);
    for (const at of [ms(2.999), ms(3), ms(3) + 1])
      expect(runs.some((r) => r.fromMs <= at && at < r.toMs)).toBe(
        stealthedAt(rogue, at, [rogue, enemy]) !== undefined,
      );
  });

  it("BROKEN 结束潜行，之后没有行也不再开一段(B293-2 #2)", () => {
    // Prowl 10 s 上、12 s BROKEN,之后无行:只有 [10, 12)
    for (const ev of [
      LogEvent.SPELL_AURA_BROKEN,
      LogEvent.SPELL_AURA_BROKEN_SPELL,
    ]) {
      const druid = unit("d", {
        spec: CombatUnitSpec.Druid_Feral,
        class: CombatUnitClass.Druid,
        auraEvents: [
          auraRow(LogEvent.SPELL_AURA_APPLIED, PROWL, "d", "d", 10),
          auraRow(ev, PROWL, "d", "d", 12),
        ],
      });
      expect(stealthRunIntervals(druid, [druid])).toEqual([
        { spellId: PROWL, fromMs: ms(10), toMs: ms(12) },
      ]);
      for (const s of [11, 12, 12.5, 30])
        expect(stealthedAt(druid, ms(s), [druid]), `at ${s} s`).toBe(
          s < 12 ? PROWL : undefined,
        );
    }
    // 1215 d550dd92 r1:同一毫秒 REMOVED 再 BROKEN_SPELL,不开新段
    const meld = unit("m", {
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, SHADOWMELD, "m", "m", 5),
        auraRow(LogEvent.SPELL_AURA_REMOVED, SHADOWMELD, "m", "m", 8),
        auraRow(LogEvent.SPELL_AURA_BROKEN_SPELL, SHADOWMELD, "m", "m", 8),
      ],
    });
    expect(stealthRunIntervals(meld, [meld]).map((r) => r.toMs)).toEqual([
      ms(8),
    ]);
    expect(stealthedAt(meld, ms(8.1), [meld])).toBeUndefined();
  });
});
