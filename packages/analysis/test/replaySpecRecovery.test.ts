import { CombatUnitClass, CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { chargeHistoryAt } from "../src/utils/cooldowns";
import { indexRecharge, recoveryEffects } from "../src/utils/replayRecharge";
import { makeAuraEvent, makeDamageEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const start = Date.UTC(2026, 11, 13);
const owner = "Player-1";
const enemy = "Player-2";

function unitFor(spec: CombatUnitSpec, cls: CombatUnitClass, node: number, entry: number) {
  return makeUnit(owner, {
    class: cls, spec,
    info: {
      talents: [{ id1: node, id2: entry, count: 1 }],
      equipment: [],
      pvpTalents: [],
      specId: Number(spec),
    },
  });
}

it.each([
  { spec: CombatUnitSpec.Hunter_Survival, cls: CombatUnitClass.Hunter,
    talent: "460198", node: 102268, entry: 126328, trigger: "259489",
    target: "259495", kind: "talent", seconds: 1, reduced: 10.5, charges: 0 },
  { spec: CombatUnitSpec.DeathKnight_Frost, cls: CombatUnitClass.DeathKnight,
    talent: "1249658", node: 76093, entry: 96222, trigger: "1249658",
    target: "47568", kind: "refund", seconds: undefined, reduced: 11.5, charges: 1 },
])("$trigger 的真实施放只改变相应专精的 $target 普通回充", (row) => {
  const unit = unitFor(row.spec, row.cls, row.node, row.entry);
  const cast = makeSpellCastEvent(row.trigger, start + 5000, enemy, "enemy", owner) as typeof unit.spellCastEvents[number];
  cast.logLine.lineIndex = 10;
  const activity = [cast];
  const spends = [start + 1500, start + 3000];
  const at = (end = 5006, beforeLine?: number, opening = unit) =>
    indexRecharge(unit, opening, activity, start)(row.target)?.(spends, start + end, 2, [], [], 10, beforeLine)
      .evidence.filter(e => e.source === row.talent) ?? [];
  expect(at(5005)).toEqual([]);
  expect(at(5006, 10)).toEqual([]);
  const seen = at(5006, 11);
  expect(seen).toMatchObject([{ kind: row.kind, source: row.talent, lines: [10] }]);
  expect(seen[0]?.seconds).toBe(row.seconds);
  const revised = chargeHistoryAt([1.5, 3], 10, 2, 5.006, { reductions: recoveryEffects(seen, start) });
  expect(revised).toMatchObject({ charges: row.charges, nextRecharge: row.reduced });

  cast.logLine.event = LogEvent.SPELL_CAST_START;
  expect(at()).toEqual([]);
  cast.logLine.event = LogEvent.SPELL_CAST_SUCCESS;
  cast.srcUnitId = "Pet-0-1";
  expect(at()).toEqual([]);
  cast.srcUnitId = owner;
  expect(at(5006, 11, { ...unit, info: { ...unit.info!, talents: [] } })).toEqual([]);
});

it("收割者增益独立返还一次灵魂收割，刷新和异源没有返还", () => {
  const unit = unitFor(CombatUnitSpec.DeathKnight_Unholy, CombatUnitClass.DeathKnight, 109392, 133517);
  const aura = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "1242654", start + 5000, owner, owner, "BUFF") as typeof unit.auraEvents[number];
  aura.logLine.lineIndex = 20;
  unit.auraEvents = [aura];
  const at = (beforeLine?: number) => indexRecharge(unit, unit, [], start)("343294")?.(
    [start + 1500], start + 5006, 1, [], [], 10, beforeLine,
  ).evidence ?? [];
  expect(at(20)).toEqual([]);
  expect(at(21)).toMatchObject([{ kind: "refund", source: "377514", lines: [20] }]);
  aura.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  expect(at()).toEqual([]);
  aura.logLine.event = LogEvent.SPELL_AURA_APPLIED;
  aura.srcUnitId = enemy;
  expect(at()).toEqual([]);
});

it("奥术碎片按可见命中缩短奥术宝珠，同毫秒的副本不给第二次", () => {
  const unit = unitFor(CombatUnitSpec.Mage_Arcane, CombatUnitClass.Mage, 94655, 117258);
  const hit = (line: number, t: number, source = owner, id = "443763") => {
    const hit = makeDamageEvent(start + t, 100, enemy) as typeof unit.damageOut[number];
    hit.srcUnitId = source;
    hit.spellId = id;
    hit.logLine.lineIndex = line;
    return hit;
  };
  unit.damageOut = [hit(11, 5000), hit(10, 5000), hit(12, 5001, enemy),
    hit(13, 5002, owner, "443722"), hit(14, 5003)];
  const at = (end: number, beforeLine?: number, opening = unit) => indexRecharge(unit, opening, [], start)("153626")?.(
    [start + 1500], start + end, 1, [], [], 20, beforeLine,
  ).evidence ?? [];
  expect(at(5005)).toEqual([]);
  expect(at(5006, 10)).toEqual([]);
  expect(at(5006, 11)).toMatchObject([{ kind: "talent", source: "444986", seconds: 0.3, lines: [10] }]);
  expect(at(5010)).toMatchObject([
    { kind: "talent", source: "444986", seconds: 0.3, lines: [10] },
    { kind: "talent", source: "444986", seconds: 0.3, lines: [14] },
  ]);
  expect(at(5010, 20, { ...unit, info: { ...unit.info!, talents: [] } })).toEqual([]);
});
