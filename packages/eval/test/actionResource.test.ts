import { ensureAnalysisData } from "@gladlog/analysis";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { buildActionResource } from "../scripts/roundState/actionResource";

const actor = "Player-1";
const other = "Player-2";
const date = "12/4/2026 20:07:14.";
const at = Date.UTC(2026, 11, 5, 1, 7, 14);
const start = at - 30000;
const startStamp = "12/4/2026 20:06:44.000-5";
const sampleMs = at + 700;
const instant = at + 950;
const base = `${actor},nil,0x511,0x0,${actor},nil,0x511,0x0`;
const snapshot = `${date}700-5  SPELL_HEAL,${base},143924,Leech,1,${actor},0000000000000000,1026131,1094920,351,4258,1031,2920,0,0,0,5652,273000,0,-2038.41,6666.87,0,1.1882,344,191,191,0,0,nil`;
const fillers = ["06:49", "06:54", "06:59", "07:04", "07:09"].map((t) =>
  `12/4/2026 20:${t}.000-5  SWING_MISSED,${base},MISS`);
const sample = { sampleMs, sampleLine: 7 + fillers.length };
function setup({
  extra = "",
  granted = at - 12460,
  caster = actor,
  owns = true,
  batch = false,
  layered = false,
  unspent = false,
  applied = true,
  gained = true,
  paid = true,
  spec = CombatUnitSpec.Priest_Discipline,
} = {}) {
  const aura = (event: LogEvent, t: number, line: number, amount?: number) => {
    const row = makeAuraEvent(event, "114255", t, caster, actor, "BUFF");
    row.logLine.lineIndex = line + fillers.length;
    row.amount = amount;
    return row;
  };
  const stacks = layered ? [
    ...(gained ? [aura(LogEvent.SPELL_AURA_APPLIED_DOSE, at, 4, 2)] : []),
    ...(unspent ? [] : [
      aura(LogEvent.SPELL_AURA_REMOVED_DOSE, at, 5, 1),
      aura(LogEvent.SPELL_AURA_REFRESH, at, 6),
    ]),
  ] : [];
  const auras = [
    ...(applied ? [aura(LogEvent.SPELL_AURA_APPLIED, granted, 2)] : []),
    ...stacks,
    ...(batch ? Array.from({ length: 5 }, (_, i) =>
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(i + 20), granted + 2, actor, actor, "BUFF"),
    ) : []),
  ];
  const unit = makeUnit(actor, {
    class: CombatUnitClass.Priest,
    spec,
    info: { teamId: "0", talents: [{ id1: 82716, id2: 103868, count: 1 }] },
    auraEvents: auras,
  });
  const roster = `COMBATANT_INFO,${actor},0,${"0,".repeat(26)}256,${owns ? "[(82716,103868,1)]" : "[]"},(),[],[],2500,0`;
  const combat = {
    startTime: start,
    units: { [actor]: unit },
    rawLines: [
      `${startStamp}  ARENA_MATCH_START,572,42,3v3,0`,
      `${startStamp}  ${roster}`,
      ...fillers,
      "",
      layered && paid ? `${date}000-5  SPELL_CAST_SUCCESS,${base},186263,Shadow Mend,32` : "",
      "", "", "", snapshot, extra,
    ],
  } as unknown as AtomicArenaCombat;
  const query = buildActionResource(unit, combat, () => start);
  return (id = "186263", current = 5652, ms = instant) => query(id, ms, sample, 10000, current);
}
beforeAll(ensureAnalysisData);
it("开局天赋、本人光涌与原始采样共同支持半价", () => {
  expect(setup()()).toContain("mana:5652/5000");
  expect(setup({ layered: true })()).toContain("L8");
});
it("剂量必须连到初次施加、两层和实际消费，刷新不续时", () => {
  expect(setup({ layered: true, applied: false })()).toBeUndefined();
  expect(setup({ layered: true, gained: false })()).toBeUndefined();
  expect(setup({ layered: true, paid: false })()).toBeUndefined();
  expect(setup({ layered: true, unspent: true, paid: false })()).toBeUndefined();
  expect(setup({ layered: true, granted: instant - 20000 })()).toBeUndefined();
});
it("拒绝错误来源、天赋、专精、重同步与无效快照", () => {
  expect(setup({ caster: other })()).toBeUndefined();
  expect(setup({ owns: false })()).toBeUndefined();
  expect(setup({ spec: CombatUnitSpec.Priest_Holy })()).toBeUndefined();
  expect(setup({ batch: true })()).toBeUndefined();
  expect(setup()("17")).toBeUndefined();
  expect(setup()("186263", 3373)).toBeUndefined();
  expect(setup()("186263", NaN)).toBeUndefined();
  expect(setup()("186263", 5652, sampleMs + 300)).toContain("mana:5652/5000");
  expect(setup()("186263", 5652, sampleMs + 301)).toBeUndefined();
});
it("采样后的未标价动作和敌方周期吸蓝保留未知", () => {
  const cast = `${date}900-5  SPELL_CAST_SUCCESS,${base},2061,Flash Heal,2`;
  expect(setup({ extra: cast })()).toBeUndefined();
  const refusal = `${date}900-5  SPELL_CAST_FAILED,${base},186263,Shadow Mend,32,Not enough mana`;
  expect(setup({ extra: refusal })()).toBeUndefined();
  const drain = `${date}950-5  SPELL_PERIODIC_LEECH,${other},nil,0x512,0x0,${actor},nil,0x511,0x0,500,Drain,32`;
  expect(setup({ extra: drain })()).toBeUndefined();
  expect(setup({ extra: cast.replace(".900-", ".951-") })()).toContain("mana:5652/5000");
});
it("死亡会中断光涌证明，采样后法力下降或容量变化会中断读数", () => {
  const death = `${date}600-5  UNIT_DIED,${base},0`;
  const later = snapshot.replace(".700-", ".900-");
  expect(setup({ extra: death })()).toBeUndefined();
  expect(setup({ extra: later.replace(",5652,", ",4999,") })()).toBeUndefined();
  expect(setup({ extra: later.replace(",273000,", ",274000,") })()).toBeUndefined();
  expect(setup({ extra: later.replace(",5652,", ",5700,") })()).toContain("mana:5652/5000");
  expect(setup({ extra: later.replace(".900-", ".951-").replace(",5652,", ",4999,") })())
    .toContain("mana:5652/5000");
});
