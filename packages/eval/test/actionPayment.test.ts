import { ensureAnalysisData } from "@gladlog/analysis";
import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { buildStepPayment, readBudget } from "../scripts/roundState/actionPayment";
import { dropCensus } from "../scripts/roundState/paymentReadings";

beforeAll(ensureAnalysisData);
const actor = "Player-1";
const at = Date.UTC(2026, 11, 5, 1, 7, 14);
const date = "12/4/2026 20:07:14.";
const base = actor + ",nil,0x511,0x0," + actor + ",nil,0x511,0x0";
const snapshot = date + "700-5  SPELL_HEAL," + base + ",143924,Leech,1," + actor +
  ",0000000000000000,1026131,1094920,351,4258,1031,2920,0,0,0,56520,273000,0,-2038.41,6666.87,0,1.1882,344,191,191,0,0,nil";
const aura = (event: LogEvent, t: number, id = "369299") => {
  const r = makeAuraEvent(event, id, t, actor, actor, "BUFF");
  r.logLine.lineIndex = 2;
  return r;
};
function query(id: string, spec = CombatUnitSpec.Druid_Restoration,
  auraEvents: ReturnType<typeof aura>[] = [], extra = "", since: number | null = at - 20000, breakId = "336126", mana = 56520) {
  const unit = makeUnit(actor, { spec, info: { teamId: "0" }, auraEvents });
  const combat = {
    startTime: at, units: { [actor]: unit },
    rawLines: [
      date + "000-5  ARENA_MATCH_START,572,42,3v3,0",
      date + "000-5  COMBATANT_INFO," + actor + ',0,' + "0,".repeat(26) + spec + ",[],(),[],[],2500,0",
      snapshot.replace("56520,", mana + ","), extra,
    ],
  } as unknown as AtomicArenaCombat;
  return buildStepPayment(combat, () => since)(unit, {
    spellId: id, targetId: actor, openInputs: ["gcd", "resource"], refs: [], delaysMs: [0, 250],
  }, at + 950, breakId);
}

it("萌芽按回春术计价，保留原始效果、公共冷却和时限", () => {
  expect(query("155777")).toMatchObject({
    spellId: "155777", openInputs: ["gcd"], delaysMs: [0, 250],
    payment: { buttonId: "774", basis: "mana", nominalMana: 4725, balance: "covered" },
  });
  expect(query("774", CombatUnitSpec.Druid_Balance).payment?.nominalMana).toBe(12500);
});
it("无基础费用须有校准，缺表、时钟断裂保留未知", () => {
  expect(query("22812").openInputs).toEqual(["gcd"]);
  expect(query("472433").openInputs).toContain("resource");
  expect(query("99999999").openInputs).toContain("resource");
  expect(query("22812", CombatUnitSpec.Druid_Restoration, [], "", null).openInputs).toContain("resource");
});
it("忽略未来，阻止同毫秒扣费或断档前采样", () => {
  const debit = "-5  SPELL_CAST_SUCCESS," + base + ",774,Rejuvenation,8";
  const spec = CombatUnitSpec.Druid_Restoration;
  expect(query("774", spec, [], date + "951" + debit).payment?.balance).toBe("covered");
  expect(query("774", spec, [], date + "950" + debit).payment?.balance).toBe("intervening");
  expect(query("774", spec, [], "", at + 701).payment?.balance).toBe("missing");
});
it("旧读数、容量不符、重复池、收支变化均不确认为够用", () => {
  const row = { at: 10, line: 1, pools: [{ current: 5, max: 10 }], barrier: false };
  const read = (rows: typeof row[], ms = 310) => readBudget(rows, 0, ms, 5).balance;
  expect(read([row])).toBe("thin-margin");
  const high = { ...row, pools: [{ current: 100000, max: 110000 }] };
  expect(read([high], 1510)).toBe("covered");
  expect(read([high], 1511)).toBe("stale");
  expect(read([{ ...row, pools: [...row.pools, ...row.pools] }])).toBe("missing");
  expect(read([{ ...row, pools: [{ current: 11, max: 10 }] }])).toBe("missing");
  expect(read([row, { ...row, pools: [{ current: 4, max: 10 }] }])).toBe("intervening");
  expect(read([row, { ...row, at: 310, line: 2, barrier: true }])).toBe("intervening");
  expect(readBudget([row], 0, 310, 6).balance).toBe("short");
});
it("精华迸发消耗后剩一层再刷新，不能把回响全价视作零", () => {
  const spec = CombatUnitSpec.Evoker_Preservation;
  const spent = aura(LogEvent.SPELL_AURA_REMOVED_DOSE, at - 4000);
  spent.amount = 1;
  const refreshed = aura(LogEvent.SPELL_AURA_REFRESH, at - 4000);
  const seen = [spent, refreshed];
  expect(query("364343", spec, seen)).toMatchObject({
    openInputs: ["gcd", "resource"],
    payment: { basis: "multiple", balance: "covered", nominalMana: 4750, grant: { scope: "essence" } },
  });
  for (const rows of [[refreshed], [...seen, aura(LogEvent.SPELL_AURA_REMOVED, at)],
    [aura(LogEvent.SPELL_AURA_APPLIED, at + 950)], [aura(LogEvent.SPELL_AURA_APPLIED, at - 15000)]])
    expect(query("364343", spec, rows).payment?.grant).toBeUndefined();
});
it("激活独立标记，移除后失效，不能替代余额证据", () => {
  const spec = CombatUnitSpec.Druid_Restoration;
  const free = aura(LogEvent.SPELL_AURA_APPLIED, at, "29166");
  expect(query("774", spec, [free]).payment?.grant?.scope).toBe("mana");
  expect(query("774", spec, [free, aura(LogEvent.SPELL_AURA_REMOVED, at + 800, "29166")]).payment?.grant).toBeUndefined();
});

it("明确无基础扣费的起手不改变预算，同毫秒、成功、配对及有费技能仍阻断", () => {
  const price = (id: string, t = 900, event = "START") =>
    query("33206", CombatUnitSpec.Priest_Discipline, [],
      date + t + "-5  SPELL_CAST_" + event + "," + base + "," + id + ",Spell,2").payment;
  expect(price("421453")).toMatchObject({ balance: "covered", zeroStarts: [{ id: "421453", line: 3 }] });
  for (const p of [price("421453", 950), price("421453", 700), price("421453", 900, "SUCCESS"),
    price("194509"), price("472433"), price("99999999")])
    expect(p?.balance).toBe("intervening");
});

it("校准计入一次区间内起手的余额下降，端点、双起手和成功行不混入", () => {
  function measure(...times: number[]) {
    const drops: Record<string, number> = {};
    const observe = dropCensus(drops);
    const read = (ms: number, current: number) => snapshot.replace("700-5", ms + "-5").replace("56520,", current + ",");
    observe(parseLine(read(100, 100000))!);
    for (const time of times) {
      const kind = time < 0 ? "SUCCESS" : "START";
      observe(parseLine(date + Math.abs(time) + "-5  SPELL_CAST_" + kind + "," + base + ",421453,Spell,2")!);
    }
    const ordinary = observe(parseLine(read(500, 50000))!);
    return { ordinary, drops };
  }
  expect(measure()).toEqual({ ordinary: 50000, drops: {} });
  expect(measure(200)).toEqual({ ordinary: 0, drops: { "421453": 50000 } });
  for (const result of [measure(100), measure(500), measure(200, 300), measure(-200)])
    expect(result).toEqual({ ordinary: 0, drops: {} });
});

it("解控自身先扣费，闪现后冰盾按合计法力校验，未定价和复合解控保留未知", () => {
  const run = (id: string, mana: number) =>
    query("11426", CombatUnitSpec.Mage_Frost, [], "", at, id, mana);
  expect(run("336126", 38046).openInputs).toEqual(["gcd"]);
  expect(run("1953", 38046)).toMatchObject({
    openInputs: ["gcd", "resource"],
    payment: { balance: "thin-margin", breakMana: 5000, nominalMana: 7500 },
  });
  expect(run("1953", 43046).openInputs).toEqual(["gcd"]);
  for (const id of ["99999999", "364343", "472433"])
    expect(run(id, 100000).openInputs).toContain("resource");
  expect(query("22812", CombatUnitSpec.Druid_Restoration, [], "", at, "1953", 35000).openInputs).toContain("resource");
});
