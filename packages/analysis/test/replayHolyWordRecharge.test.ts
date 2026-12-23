import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  makeReplayCooldown,
  type RechargeTrace,
} from "../src/utils/replayCooldown";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(() => ensureAnalysisData());

const start = Date.UTC(2026, 11, 15);
const owner = "Player-1";
const at = (ms: number) => start + ms;
const cast = (id: string, ms: number, source = owner) =>
  makeSpellCastEvent(id, at(ms), "ally", "ally", source);

const voiceOfHarmony = { id1: 82620, id2: 103754, count: 1 };
const naaru = { id1: 82629, id2: 103764, count: 2 };
const aura = (id: string, ms: number, event = LogEvent.SPELL_AURA_APPLIED) =>
  makeAuraEvent(event, id, at(ms), owner, owner, "BUFF");

function setup(
  triggers: ReturnType<typeof cast>[],
  {
    talents = [voiceOfHarmony],
    spec = 257,
    auras = [],
    spends = [2000, 4000],
  }: {
    talents?: (typeof voiceOfHarmony)[];
    spec?: number;
    auras?: ReturnType<typeof aura>[];
    spends?: number[];
  } = {},
) {
  const unit = makeUnit(owner, {
    class: CombatUnitClass.Priest,
    spec: String(spec) as CombatUnitSpec,
    info: {
      specId: spec,
      equipment: [],
      pvpTalents: [],
      talents,
    },
    auraEvents: auras,
    spellCastEvents: [...spends.map((ms) => cast("2050", ms)), ...triggers],
  });
  const combat = {
    startTime: start,
    endTime: at(120000),
    units: { [owner]: unit },
    rawLines: [],
  } as unknown as AtomicArenaCombat;
  const replay = makeReplayCooldown(combat, unit, (id) => id === "2050");
  return (ms: number, beforeLine?: number) => {
    let trace: RechargeTrace | undefined;
    const row = replay(at(ms), "live", {
      id: "2050",
      beforeLine,
      record: (value) => {
        trace = value;
      },
    }).find((r) => r.id === "2050");
    return { row, trace, adjustments: trace?.adjustments ?? [] };
  };
}

it("圣言术：静只接收原始成功行之前可见的快速治疗和愈合祷言减秒", () => {
  const flash = cast("2061", 11000);
  const mending = cast("33076", 12000);
  const read = setup([flash, mending]);
  expect(read(10999).adjustments).toEqual([]);
  expect(read(11005).adjustments).toEqual([]);
  expect(read(11006, flash.logLine.lineIndex).adjustments).toEqual([]);
  expect(read(11006, flash.logLine.lineIndex + 1).adjustments).toMatchObject([
    { source: "63733:2050", seconds: 6, lines: [flash.logLine.lineIndex] },
  ]);
  expect(read(12006, mending.logLine.lineIndex + 1).adjustments).toMatchObject([
    { source: "63733:2050", seconds: 6 },
    { source: "390994:2050", seconds: 4, lines: [mending.logLine.lineIndex] },
  ]);
});

it("跨目标重报只给一次减秒，不把另一牧师、缺行、读条开始或跳疗计入", () => {
  const flash = cast("2061", 11000);
  const duplicate = { ...cast("2061", 11001), destUnitId: owner };
  const malformed = cast("2061", 13000);
  delete malformed.logLine.lineIndex;
  const startOnly = cast("2061", 14000);
  startOnly.logLine.event = LogEvent.SPELL_CAST_START;
  const read = setup(
    [
      flash,
      duplicate,
      cast("2061", 12000, "other"),
      malformed,
      startOnly,
      cast("33110", 15000),
      cast("1250581", 16000),
    ],
    { talents: [] },
  );
  expect(read(18000).adjustments).toMatchObject([
    { source: "63733:2050", seconds: 6, lines: [flash.logLine.lineIndex] },
  ]);
});

it("同一按键变体共享一次减秒，按开场天赋购买级数读取", () => {
  const benediction = cast("1262763", 11000);
  const read = setup([benediction, cast("2061", 11001), cast("33076", 13000)], {
    talents: [naaru],
  });
  expect(read(15000).adjustments).toMatchObject([
    { source: "63733:2050", lines: [benediction.logLine.lineIndex] },
  ]);
  expect(read(15000).adjustments[0]?.seconds).toBeCloseTo(7.2);
  expect(setup([benediction], { spec: 256 })(15000).adjustments).toEqual([]);
  expect(setup([benediction], { spends: [11000] })(15000).adjustments).toEqual(
    [],
  );
});

it("跳过灵启神示的追加愈合祷言及重报批，正常后续按键仍计入", () => {
  const gain = aura("414556", 10000);
  const free = cast("33076", 11000);
  const consume = aura("414556", 11000, LogEvent.SPELL_AURA_REMOVED);
  const flash = cast("2061", 12000);
  const batch = Array.from({ length: 6 }, (_, i) => aura(String(i + 1), 12005));
  const paid = cast("33076", 24000);
  const read = setup([free, flash, paid], { auras: [gain, consume, ...batch] });
  expect(read(12005).adjustments).toEqual([]);
  expect(read(12006).adjustments).toEqual([]);
  expect(read(12006, batch[5]!.logLine.lineIndex).adjustments).toMatchObject([
    { source: "63733:2050", seconds: 6, lines: [flash.logLine.lineIndex] },
  ]);
  expect(read(12006, batch[5]!.logLine.lineIndex + 1).adjustments).toEqual([]);
  expect(read(24006).adjustments).toMatchObject([
    { source: "390994:2050", seconds: 4, lines: [paid.logLine.lineIndex] },
  ]);
});

it("减秒会改变回充估计，但只能撤回阻断，不能授予可用", () => {
  const actions = [11000, 13000, 15000, 17000, 19000, 21000, 23000, 25000].map(
    (ms) => cast("2061", ms),
  );
  const estimate = setup(actions)(27000);
  const baseline = setup([])(27000);
  expect(estimate.trace?.modeledCharges).toBeGreaterThan(0);
  expect(baseline.trace?.modeledCharges).toBe(0);
  expect(estimate.row).toMatchObject({
    state: "unknown",
    uncertainAdjustment: true,
  });
  expect(baseline.row?.state).toBe("unknown");
  expect(estimate.trace?.spendsMs).toEqual(baseline.trace?.spendsMs);
  expect(estimate.trace?.credits).toEqual([]);
  expect(estimate.trace?.restored).toEqual({
    refunded: 0,
    reset: 0,
    min: 0,
    max: 0,
  });
});

it("回退到同一毫秒附近的后来原始行不能抢走变体的减秒", () => {
  const primary = cast("2061", 11005);
  const laterLine = cast("1262763", 11000);
  const read = setup([primary, laterLine]);
  expect(read(11020, laterLine.logLine.lineIndex).adjustments).toMatchObject([
    { atMs: at(11005), seconds: 6, lines: [primary.logLine.lineIndex] },
  ]);
});
