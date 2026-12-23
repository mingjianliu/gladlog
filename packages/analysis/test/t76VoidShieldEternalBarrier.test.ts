/**
 * T76 (GH #123): Eternal Barrier 238135 lengthens Power Word: Shield by 5 s
 * by a class mask that also covers Void Shield 1253593 — the same button
 * under Master the Darkness. 605 files: 334 clean applications ran exactly
 * 5 s past the 15 s the predicate read.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import { auraRunCapOf } from "../src/utils/auraSurelyUp";
import { buffFullDurationForCaster } from "../src/utils/buffDuration";
import { talentModifierOwnershipOf } from "../src/utils/talentOwnership";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

// Discipline spec node 86730 / entry 103688 (talentIdMap.json)
const ETERNAL_BARRIER = { id1: 86730, id2: 103688, count: 1 };
const VOID_SHIELD = "1253593";

describe("Void Shield under Eternal Barrier", () => {
  it("a Discipline holder's Void Shield runs 20 s, as its Power Word: Shield does", () => {
    const holder = makeUnit("p1", {
      spec: CombatUnitSpec.Priest_Discipline,
      info: { talents: [ETERNAL_BARRIER], pvpTalents: [] } as never,
    });
    expect(talentModifierOwnershipOf(holder, "238135")).toBe("yes");
    expect(buffFullDurationForCaster(VOID_SHIELD, holder)).toBe(20);
    expect(buffFullDurationForCaster("17", holder)).toBe(20);
  });

  it.each(["1300008", "1300009"])("展开视界 %s 按永恒屏障估计缺失的末端，实测移除优先", (id) => {
    const startTime = Date.UTC(2026, 11, 1);
    const end = (talents: (typeof ETERNAL_BARRIER)[], removed = false) => {
      const aura = (event: LogEvent, seconds: number) =>
        makeAuraEvent(event, id, startTime + seconds * 1000, "p", "p", "BUFF");
      const priest = makeUnit("p", {
        spec: CombatUnitSpec.Priest_Discipline,
        info: { talents, pvpTalents: [] },
        auraEvents: [
          aura(LogEvent.SPELL_AURA_APPLIED, 2),
          ...(removed ? [aura(LogEvent.SPELL_AURA_REMOVED, 5)] : []),
        ],
      });
      return buildAuraIntervals(priest, {
        startTime, endTime: startTime + 30000, units: { p: priest },
      }).find((row) => row.spellId === id)?.toS;
    };
    expect(end([ETERNAL_BARRIER])).toBe(22);
    expect(end([ETERNAL_BARRIER], true)).toBe(5);
    expect(end([])).toBe(17);
    expect(buffFullDurationForCaster(id, undefined)).toBe(15);
  });

  it.each(["1300008", "1300009"])("复制盾 %s 的吸收额核销只能截短缺末行的单次应用", (id) => {
    const startTime = Date.UTC(2026, 11, 1);
    const target = "ally";
    const caster = makeUnit("disc", {
      spec: CombatUnitSpec.Priest_Discipline,
      info: { talents: [ETERNAL_BARRIER], pvpTalents: [] },
    });
    const aura = (at: number, event = LogEvent.SPELL_AURA_APPLIED) =>
      makeAuraEvent(event, id, startTime + at, "disc", target, "BUFF");
    const applied = { ...aura(2000), amount: 148058 };
    const absorb = (at: number, amount: number): ReturnType<typeof makeAuraEvent> => ({
      ...aura(at, LogEvent.SPELL_ABSORBED), absorbedAmount: amount,
    });
    const first = absorb(3000, 142518);
    const last = absorb(7214, 5540);
    const read = (
      hits = [first, last],
      rows: ReturnType<typeof makeAuraEvent>[] = [applied],
      fullStream?: typeof rows,
    ) => {
      const ally = makeUnit(target, { auraEvents: rows, absorbsIn: hits });
      return buildAuraIntervals(ally, {
        startTime, endTime: startTime + 30000, units: { ally, disc: caster },
      }, undefined, fullStream as typeof ally.auraEvents).find((row) => row.spellId === id)!;
    };
    const iv = read();
    expect(iv.inferredEnd).toBe(true);
    expect(iv.toS).toBeCloseTo(7.214);
    expect(auraRunCapOf(iv, startTime)?.anchors[0]?.capMs).toBe(startTime + 7214);
    for (const bad of [
      [first], [last, first], [first, last, absorb(7400, 1)],
      [first, { ...last, absorbedAmount: 5541 }],
      [first, { ...last, srcUnitId: "other" }],
      [first, { ...last, destUnitId: "other" }],
      [first, { ...last, spellId: "17" }],
      [first, { ...last, logLine: { ...last.logLine, lineIndex: first.logLine.lineIndex } }],
    ]) expect(read(bad).toS).toBe(22);
    const batch = Array.from({ length: 6 }, (_, i) => ({ ...aura(2000), spellId: String(1000 + i) }));
    expect(read([first, last], [applied], [applied, ...batch]).toS).toBe(22);
    expect(read([first, last], [applied, aura(8000, LogEvent.SPELL_AURA_REMOVED)]).toS).toBe(8);
    expect(read([first, last], [applied, aura(4000, LogEvent.SPELL_AURA_REFRESH)]).toS).toBe(24);
  });

  it("神圣的祷言触发盾不套用戒律天赋", () => {
    const holy = makeUnit("holy", {
      spec: CombatUnitSpec.Priest_Holy,
      info: { talents: [ETERNAL_BARRIER], pvpTalents: [] },
    });
    expect(buffFullDurationForCaster("1246768", holy)).toBe(15);
  });

  it("no caster, and a Shadow priest, keep the DB2 15 s", () => {
    expect(buffFullDurationForCaster(VOID_SHIELD, undefined)).toBe(15);
    const shadow = makeUnit("p2", {
      spec: CombatUnitSpec.Priest_Shadow,
      info: { talents: [ETERNAL_BARRIER], pvpTalents: [] } as never,
    });
    expect(buffFullDurationForCaster(VOID_SHIELD, shadow)).toBe(15);
  });
});
