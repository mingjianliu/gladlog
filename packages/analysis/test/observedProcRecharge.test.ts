import {
  type CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { chargeHistoryAt } from "../src/utils/cooldowns";
import { indexRecharge, recoveryEffects } from "../src/utils/replayRecharge";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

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

function rampage(variant = "", target = "85288") {
  const press = makeSpellCastEvent("184367", start + 4400, "enemy", "enemy", actor);
  press.powerCosts = [{ type: 1, cost: 800 }];
  press.logLine.lineIndex = 10;
  const gain = aura("383873", variant === "late" ? 4501 : 4500);
  gain.logLine.lineIndex = 12;
  const rows = [gain];
  const casts = [press];
  if (variant === "absent") casts.pop();
  if (variant === "unpaid") press.powerCosts[0].cost = 0;
  if (variant === "order") press.logLine.lineIndex = 13;
  if (variant === "copy") casts.push({ ...press, logLine: { ...press.logLine, lineIndex: 11 } });
  if (variant === "refresh") gain.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  if (variant === "icd") {
    const prior = aura("383873", 4150);
    prior.logLine.lineIndex = 6;
    const drop = aura("383873", 4200, LogEvent.SPELL_AURA_REMOVED);
    drop.logLine.lineIndex = 7;
    rows.unshift(prior, drop);
  }
  const unit = makeUnit(actor, {
    spec: "72" as CombatUnitSpec,
    info: { specId: 72, equipment: [], pvpTalents: [],
      talents: variant === "unselected" ? [] : [{ id1: 90407, id2: 112276, count: 1 }] },
    auraEvents: rows, spellCastEvents: casts,
  });
  return (at: number, line?: number) => indexRecharge(unit, unit, unit.spellCastEvents, start)(target)?.(
    [start + 2000, start + 3000], start + at, 2, [], [], 12, line,
  )?.evidence ?? [];
}

it.each(["85288", "335097"])("暴怒实付与劈斩回执在 %s 共用池中只返一层", (id) => {
  const read = rampage("", id);
  expect(read(4505)).toEqual([]);
  expect(read(4506, 12)).toEqual([]);
  const receipt = read(4506, 13);
  expect(receipt).toMatchObject([{ source: "383877", lines: [10, 12], kind: "refund" }]);
  const result = chargeHistoryAt([2, 3], 12, 2, 4.507, {
    reductions: recoveryEffects(receipt, start),
  });
  expect(result.charges).toBe(1);
  expect(result.nextRecharge).toBe(14);
});
it.each(["absent", "unpaid", "order", "copy", "refresh", "late", "icd", "unselected"])(
  "劈斩不完整证据不返层 %s", (variant) => expect(rampage(variant)(4510)).toEqual([]),
);
