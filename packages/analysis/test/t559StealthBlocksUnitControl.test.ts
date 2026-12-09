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
    expect(v!.fromS).toBeCloseTo(62.048, 3);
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
});
