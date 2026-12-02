import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervalsUncached } from "../src/utils/auraIntervals";
import { buffDurationRangeForCaster } from "../src/utils/buffDuration";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

// Pipeline T344 (user ruling 2026-11-29): Melt Armor 441172 gains 12 s for
// each further Deep Breath that hits the target (its cinders 353759 applied
// on that unit), at most one extension; the number is the corpus's.

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const MELT = "441172";
const CINDERS = "353759";
const MELT_ARMOR = { id1: 94921, id2: 117518, count: 1 };
const OTHER = { id1: 82092, id2: 103152, count: 1 };

function round(talent: typeof OTHER, cindersAt: number[], meltAt = 10) {
  const evoker = makeUnit("evoker", {
    name: "Evoker",
    spec: CombatUnitSpec.Evoker_Devastation,
    info: { talents: [talent], pvpTalents: [] },
  } as unknown as Parameters<typeof makeUnit>[1]);
  const rows = [
    ...cindersAt.map((s) =>
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        CINDERS,
        at(s),
        "evoker",
        "enemy-1",
      ),
    ),
    // the REMOVED is lost
    makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      MELT,
      at(meltAt),
      "evoker",
      "enemy-1",
    ),
  ].sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);
  const target = makeUnit("enemy-1", { name: "Target", auraEvents: rows });
  return {
    target,
    combat: {
      startTime: T0,
      endTime: at(120),
      units: { evoker, "enemy-1": target },
    },
  };
}

const melt = (r: { spellId: string; fromS: number; toS: number }[]) =>
  r.filter((i) => i.spellId === MELT).map((i) => [i.fromS, i.toS]);

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("灼甲:每多一口深呼吸扫到目标 +12s,最多延长一次(T344)", () => {
  it("只被扫到一次:12s", () => {
    const { target, combat } = round(MELT_ARMOR, [9.99]);
    expect(melt(buildAuraIntervalsUncached(target, combat))).toEqual([
      [10, 22],
    ]);
  });

  it("第二口扫到:24s", () => {
    const { target, combat } = round(MELT_ARMOR, [9.99, 14]);
    expect(melt(buildAuraIntervalsUncached(target, combat))).toEqual([
      [10, 34],
    ]);
  });

  it("第三口不再延长:上限一次", () => {
    const { target, combat } = round(MELT_ARMOR, [9.99, 14, 20]);
    expect(melt(buildAuraIntervalsUncached(target, combat))).toEqual([
      [10, 34],
    ]);
  });

  it("同一口吐息在灼甲之后 300ms 内记的那条不算第二口", () => {
    const { target, combat } = round(MELT_ARMOR, [10.1]);
    expect(melt(buildAuraIntervalsUncached(target, combat))).toEqual([
      [10, 22],
    ]);
  });

  it("灼甲已经到期后才来的一口不延长", () => {
    const { target, combat } = round(MELT_ARMOR, [9.99, 23]);
    expect(melt(buildAuraIntervalsUncached(target, combat))).toEqual([
      [10, 22],
    ]);
  });

  it("无施加时刻的时长区间:点了天赋 12–24s,没点 12s", () => {
    const talented = round(MELT_ARMOR, []).combat.units.evoker;
    const plain = round(OTHER, []).combat.units.evoker;
    expect(buffDurationRangeForCaster(MELT, talented)).toEqual({
      min: 12,
      max: 24,
    });
    expect(buffDurationRangeForCaster(MELT, plain)).toEqual({
      min: 12,
      max: 12,
    });
  });

  it("没点灼甲天赋:官方 12s", () => {
    const { target, combat } = round(OTHER, [9.99, 14]);
    expect(melt(buildAuraIntervalsUncached(target, combat))).toEqual([
      [10, 22],
    ]);
  });
});
