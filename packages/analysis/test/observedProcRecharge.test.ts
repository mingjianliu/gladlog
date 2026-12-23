import {
  type CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { chargeHistoryAt } from "../src/utils/cooldowns";
import { indexRecharge, recoveryEffects } from "../src/utils/replayRecharge";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

beforeAll(() => ensureAnalysisData());
const start = Date.UTC(2026, 11, 14);
const actor = "Player-1";
const sample = {
  arms: {
    spec: "71",
    auraId: "199854",
    target: "7384",
    source: "184783",
    node: 90282,
    entry: 112134,
    kind: "refund",
  },
  protection: {
    spec: "66",
    auraId: "85416",
    target: "31935",
    source: "85043",
    node: 81487,
    entry: 102453,
    kind: "reset",
  },
  fury: {
    spec: "72",
    auraId: "52437",
    target: "280735",
    source: "29725",
    node: 90430,
    entry: 112301,
    kind: "refund",
  },
} as const;

const aura = (id: string, at: number, event = LogEvent.SPELL_AURA_APPLIED) =>
  makeAuraEvent(
    event,
    id,
    start + at,
    actor,
    actor,
    "BUFF",
  ) as unknown as ICombatUnit["auraEvents"][number];

function fixture(type: keyof typeof sample) {
  const rule = sample[type];
  const gain = aura(rule.auraId, 4500);
  const unit = makeUnit(actor, {
    spec: rule.spec as CombatUnitSpec,
    info: {
      specId: Number(rule.spec),
      equipment: [],
      pvpTalents: [],
      talents: [{ id1: rule.node, id2: rule.entry, count: 1 }],
    },
    auraEvents: [gain],
  });
  const read = (
    at: number,
    beforeLine?: number,
    target: string = rule.target,
  ) =>
    indexRecharge(unit, unit, [], start)(target)?.(
      [start + 2000, start + 3000],
      start + at,
      2,
      [],
      [],
      12,
      beforeLine,
    )?.evidence ?? [];
  return { rule, gain, unit, read };
}

it.each(["arms", "protection", "fury"] as const)(
  "确认本人触发 %s 只作用到其技能并保留原始行截止",
  (type) => {
    const { gain, rule, read } = fixture(type);
    expect(read(4505)).toEqual([]);
    expect(read(4506, gain.logLine.lineIndex)).toEqual([]);
    expect(read(4506, gain.logLine.lineIndex! + 1)).toMatchObject([
      {
        source: rule.source,
        kind: rule.kind,
        lines: [gain.logLine.lineIndex],
      },
    ]);
    expect(read(4506, undefined, "20271")).toEqual([]);
    expect(read(4506, undefined, "24275")).toEqual([]);
  },
);

it("狂暴只凭本人猝死新获状态返斩杀，不从刷新、其他专精或通用技能行推断", () => {
  const f = fixture("fury");
  expect(f.read(4507, undefined, "5308")).toEqual([]);
  expect(f.read(4507, undefined, "163201")).toEqual([]);
  f.unit.auraEvents = [aura("52437", 4500, LogEvent.SPELL_AURA_REFRESH)];
  expect(f.read(4507)).toEqual([]);
  f.unit.auraEvents = [f.gain];
  f.unit.spec = "71" as CombatUnitSpec;
  expect(f.read(4507)).toEqual([]);
});

it("压制只补一层，进计时的下一层保持原时钟", () => {
  const { read } = fixture("arms");
  const result = chargeHistoryAt([2, 3], 12, 2, 4.507, {
    reductions: recoveryEffects(read(4507), start),
  });
  expect(result.charges).toBe(1);
  expect(result.nextRecharge).toBe(14);
});

it("重报、刷新、外人来源和重复应用不能再返层", () => {
  const f = fixture("arms");
  f.unit.auraEvents = [
    f.gain,
    aura(f.rule.auraId, 4600),
    aura(f.rule.auraId, 4700, LogEvent.SPELL_AURA_REFRESH),
  ] as typeof f.unit.auraEvents;
  expect(f.read(4900)).toHaveLength(1);
  f.gain.srcUnitId = "other";
  f.unit.auraEvents = [f.gain];
  expect(f.read(4900)).toEqual([]);
  f.gain.srcUnitId = actor;
  f.unit.auraEvents = [
    f.gain,
    ...Array.from({ length: 6 }, (_, i) => aura(String(890000 + i), 4504)),
  ] as typeof f.unit.auraEvents;
  expect(f.read(4900)).toEqual([]);
  const wrongType = fixture("arms");
  wrongType.gain.auraType = "DEBUFF";
  expect(wrongType.read(4900)).toEqual([]);
  const unselected = fixture("arms");
  unselected.unit.info!.talents = [];
  expect(unselected.read(4900)).toEqual([]);
});
