import { ensureAnalysisData } from "@gladlog/analysis";
import { type AtomicArenaCombat, CombatUnitSpec as Spec } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeUnit } from "../../analysis/test/ported/testHelpers";
import { buildStepPayment } from "../scripts/roundState/actionPayment";

beforeAll(ensureAnalysisData);
const actor = "Player-1";
const at = Date.UTC(2026, 11, 5, 1, 7, 14);
const date = "12/4/2026 20:07:14.";
const base = actor + ",nil,0x511,0x0," + actor + ",nil,0x511,0x0";
function reading(t: number, type: number, value: number, capacity: number, cost?: number) {
  const event = cost === undefined ? "SPELL_HEAL" : "SPELL_CAST_SUCCESS";
  return date + t + "-5  " + event + "," + base + ",143924,Leech,1," + actor +
    ",0000000000000000,1026131,1094920,351,4258,1031,2920,0,0," +
    [type,value,capacity,cost ?? 0].join(",") + ",-2038.41,6666.87,0,1.1882,344,191,191,0,0,nil";
}
const mana = (value = 100000) => reading(800,0,value,250000);
const aura = (t: number, event = "APPLIED", id = "369299", dose = "") =>
  date + t + "-5  SPELL_AURA_" + event + "," + base + "," + id + ",Buff,1,BUFF" + dose;
function run(id: string, spec: Spec, lines: string[], ms = at + 950, since = at, breakId = "336126") {
  const unit = makeUnit(actor, { spec, info: { teamId: "0" }, auraEvents: [] });
  const combat = { startTime: at, units: { [actor]: unit }, rawLines: [
    date + "000-5  ARENA_MATCH_START,572,42,3v3,0",
    date + "000-5  COMBATANT_INFO," + actor + ",0," + "0,".repeat(26) + spec + ",[],(),[],[],2500,0",
    ...lines,
  ] } as unknown as AtomicArenaCombat;
  return buildStepPayment(combat, () => since)(unit, {
    spellId: id, targetId: actor, openInputs: ["resource","gcd"], refs: [], delaysMs: [0,250],
  }, ms, breakId);
}
it("佯攻只用本人当前能量，不能借未来回能、队友或其他资源", () => {
  const query = (...rows: string[]) => run("1966",Spec.Rogue_Assassination,rows);
  expect(query(reading(800,3,35,100)).openInputs).toEqual(["gcd"]);
  for (const lines of [[reading(800,3,34,100),reading(951,3,80,100)],
    [reading(800,3,70,100).replace("Player-1,0000","Player-2,0000")], [mana()],
    [reading(800,3,101,100)],[reading(950,3,80,100)], [reading(800,3,80,100),reading(950,3,20,100)]])
    expect(query(...lines).openInputs).toContain("resource");
});
it("成功行是扣费前的读数，扣一次且不把零费用行当作新授权", () => {
  const query = (v: number, cost: number) =>
    run("364343",Spec.Evoker_Preservation,[reading(700,19,v,5,cost),mana()]);
  expect(query(4,2).payment?.token).toMatchObject({ state: "covered", sample: { debit: 2 } });
  expect(query(3,2).payment?.token?.state).toBe("short");
  expect(query(4,0).openInputs).toContain("resource");
  expect(query(5,2).openInputs).toEqual(["gcd"]);
});
it("回响减至一层再刷新，两项授权分别有依据，不能借给逆转", () => {
  const rows = [aura(100),aura(150,"APPLIED_DOSE","369299",",2"),
    aura(200,"REMOVED_DOSE","369299",",1"),aura(200,"REFRESH")];
  const query = (lines: string[]) => run("364343",Spec.Evoker_Preservation,lines);
  expect(query([...rows,mana()])).toMatchObject({ openInputs: ["gcd"], payment: {
    token: { state: "granted", waiver: { aura: "369299", remaining: 1 } }, nominalMana: 4750 } });
  for (const extra of [[], [mana(4000)]])
    expect(query([...rows,...extra])).toMatchObject({openInputs:["gcd"],payment:{
      nominalMana:4750, token:{waiver:{effect:914512,manaEffect:1027211,remaining:1}}}});
  expect(run("366155",Spec.Evoker_Preservation,rows)).toMatchObject({
    openInputs:["resource","gcd"],payment:{basis:"mana",nominalMana:5500}});
  for (const extra of [[aura(750,"REMOVED"),mana()], [aura(650)], [aura(700,"APPLIED_DOSE","369299",",3")],
    [mana(),aura(950,"REMOVED")],[reading(700,0,70000,250000,10),mana()]])
    expect(query([...rows,...extra]).openInputs).toContain("resource");
});
it("法力豁免不能越过消费或由刷新重新产生，不能借给前招", () => {
  const echo = (lines:string[]) => run("364343",Spec.Evoker_Preservation,lines);
  const spend = reading(450,0,75000,250000,0);
  expect(echo([aura(100),spend,aura(600,"REFRESH")]).openInputs).toContain("resource");
  expect(echo([aura(100),aura(200,"APPLIED_DOSE","369299",",2"),
    aura(300,"APPLIED_DOSE","369299",",3")]).openInputs).toContain("resource");
  expect(run("364343",Spec.Evoker_Preservation,[aura(100)],at+950,at,"1953").openInputs).toContain("resource");
});
it("拒绝孤立刷新、异常层数、错来源、错专精、过期与时钟断裂", () => {
  for (const line of [aura(200,"REFRESH"),aura(200,"APPLIED_DOSE","369299",",2"),
    aura(200).replace(actor,"Player-2"),aura(200,"APPLIED","223819"),aura(949)])
    expect(run("364343",Spec.Evoker_Preservation,[line,mana()]).payment?.token?.state).not.toBe("granted");
  expect(run("364343",Spec.Evoker_Preservation,[aura(100),mana()],at+15100).payment?.token?.state).not.toBe("granted");
  expect(run("364343",Spec.Evoker_Preservation,[aura(100),mana()],at+950,at+200).openInputs).toContain("resource");
});
it("神圣意图按专精和技能授权，不能用神圣骑士的授权覆盖惩戒", () => {
  const rows = [aura(200,"APPLIED","223819"),mana()];
  expect(run("85673",Spec.Paladin_Holy,rows).openInputs).toEqual(["gcd"]);
  for (const id of ["85222","85673"])
    expect(run(id,Spec.Paladin_Holy,rows.slice(0,1))).toMatchObject({openInputs:["gcd"],
      payment:{nominalMana:1500,token:{waiver:{effect:334770,manaEffect:1085499}}}});
  // Holy Eternal Flame has its mana price in slot 2, not slot 1.
  const first = rows.slice(0,1);
  expect(run("156322",Spec.Paladin_Holy,first)).toMatchObject({openInputs:["gcd"],
    payment:{nominalMana:1500,powerRows:[307068,307070],
      token:{waiver:{effect:334770,manaEffect:1222178}}}});
  for (const stale of [
    [...first, aura(400,"REMOVED","223819")],
    [...first, reading(500,0,250000,250000,1500), aura(700,"REFRESH","223819")],
    [aura(200,"APPLIED","408458")],
  ]) expect(run("156322",Spec.Paladin_Holy,stale).payment?.token?.waiver).toBeUndefined();
  expect(run("156322",Spec.Paladin_Retribution,[aura(200,"APPLIED","408458")])
    .openInputs).toContain("resource");
  expect(run("85673",Spec.Paladin_Retribution,rows).openInputs).toContain("resource");
  expect(run("156322",Spec.Paladin_Retribution,[aura(200,"APPLIED","408458"),mana()]).payment)
    .toMatchObject({ nominalMana: 25000, token: { type: 9, required: 3, state: "granted" } });
});
it("抚慰之雾按首个周期和整段分别预算，不外推可持续或治疗落地", () => {
  const query = (v: number) => run("115175",Spec.Monk_Mistweaver,[mana(v)]);
  expect(query(38546)).toMatchObject({ openInputs: ["gcd"], payment: {
    channel: { firstUnits: 1000, fullUnits: 8000, durationMs: 8000 }, nominalMana: 8000 } });
  expect(query(32000)).toMatchObject({ openInputs: ["resource","gcd"], payment: {
    channel: { firstBalance: "covered" }, balance: "thin-margin" } });
  expect(run("115175",Spec.Monk_Windwalker,[mana()]).openInputs).toContain("resource");
});
it("活血术按专精选法力或能量，不叠加异专精费用", () => {
  expect(run("116670",Spec.Monk_Mistweaver,[mana()]).payment?.nominalMana).toBe(7500);
  expect(run("116670",Spec.Monk_Windwalker,[reading(700,3,30,100)]).openInputs).toEqual(["gcd"]);
  expect(run("116670",Spec.Monk_Windwalker,[mana()]).openInputs).toContain("resource");
});

it("已起手的神圣能量技能可能占用同一授权，纯法力起手不占用精华", () => {
  const start = (id: string) => date + "500-5  SPELL_CAST_START," + base + "," + id + ",Spell,2";
  const holy = (id: string) => run("85673", Spec.Paladin_Holy,
    [aura(100,"APPLIED","223819"),start(id),mana()]);
  expect(holy("2812").openInputs).toContain("resource");
  expect(holy("99999999").openInputs).toContain("resource");
  expect(run("364343", Spec.Evoker_Preservation,[aura(100),start("361469"),mana()])
    .payment?.token?.state).toBe("granted");
});

it("授权之前已经起手的竞争技能，读完前不能预支授权", () => {
  const start = date + "100-5  SPELL_CAST_START," + base + ",2812,Denounce,2";
  const paid = reading(550,9,5,5,3).replace("143924,Leech","2812,Denounce");
  const query = (...rows: string[]) => run("85673",Spec.Paladin_Holy,
    [start,...rows,aura(650,"APPLIED","223819"),mana()]);
  expect(query().openInputs).toContain("resource");
  expect(query(paid.replace("2812","99999")).openInputs).toContain("resource");
  expect(query(paid).payment?.token?.state).toBe("granted");
});

it("在途消费同时约束授权和余额，已有零基础费用证据的起手除外", () => {
  const start = date + "100-5  SPELL_CAST_START," + base + ",2812,Denounce,2";
  const bonus = aura(500,"APPLIED","223819");
  for (const extra of [[],[bonus]]) {
    const query = (id: string) => run("85673",Spec.Paladin_Holy,
      [start.replace("2812",id),...extra,reading(700,9,3,5),mana()]);
    expect(query("2812").openInputs).toContain("resource");
    expect(query("99999999").openInputs).toContain("resource");
    expect(query("410126").payment?.token?.state).toBe(extra.length ? "granted" : "covered");
  }
});

it("后续明确结束读条的按键解除旧起手，队列重叠和附带效果不能解除", () => {
  const start = date + "100-5  SPELL_CAST_START," + base + ",116670,Vivify,2";
  const query = (t: number, id: string) => run("116670",Spec.Monk_Windwalker,
    [start,reading(t,3,90,100,20).replace("143924",id),reading(800,3,70,100)]);
  expect(query(600,"100780").payment?.token?.state).toBe("covered");
  expect(query(200,"100780").openInputs).toContain("resource");
  expect(query(600,"99999999").openInputs).toContain("resource");
});

it("同名连续起手后队列重叠内的成功行不能证明最后一笔消费已结算", () => {
  const start = (t: number) => date + t + "-5  SPELL_CAST_START," + base + ",116670,Vivify,2";
  const query = (t: number) => run("116670",Spec.Monk_Windwalker,
    [start(100),start(200),reading(t,3,90,100,30).replace("143924","116670"),reading(800,3,60,100)]);
  expect(query(250).openInputs).toContain("resource");
  expect(query(600).openInputs).toContain("resource");
  expect(query(601).payment?.token?.state).toBe("covered");
});
