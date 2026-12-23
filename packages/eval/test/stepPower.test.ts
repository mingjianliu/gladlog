import { ensureAnalysisData } from "@gladlog/analysis";
import { type AtomicArenaCombat, CombatUnitSpec as Spec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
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
function run(id: string, spec: Spec, lines: string[], ms = at + 950, since = at, breakId = "336126",
  parsed: Parameters<typeof makeUnit>[1] = {}) {
  const unit = makeUnit(actor, { spec, info: { teamId: "0" }, auraEvents: [], ...parsed });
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

const purge = (t: number, event = "SPELL_DISPEL", spell = "369299", target = actor) =>
  date + t + "-5  " + event + "," + base.replace(actor, "Player-2").replace(actor, target) +
    ",30449,Spellsteal,64," + spell + ",Buff,1,BUFF";
const echoAt = (lines: string[], t = 950) => run("364343", Spec.Evoker_Preservation, lines, at + t);
it.each(["SPELL_DISPEL", "SPELL_STOLEN"])("回响在 %s 确认后失去两项授权，后续刷新或加层不复活", event => {
  const rows = [aura(100), purge(400, event), aura(500, "REFRESH")];
  expect(echoAt(rows, 399).payment?.token?.state).toBe("granted");
  for (const time of [400, 501, 950])
    expect(echoAt(rows, time).openInputs).toContain("resource");
  expect(echoAt([...rows, aura(600, "APPLIED_DOSE", "369299", ",2")]).payment?.token?.waiver).toBeUndefined();
  expect(echoAt([...rows, aura(700, "REMOVED"), aura(800)]).payment?.token?.state).toBe("granted");
});
it("不同增益、其他目标和驱散失败均不撤回，失效后仍能凭独立资源读数支付", () => {
  for (const e of [purge(400,"SPELL_DISPEL","223819"), purge(400,"SPELL_STOLEN","369299","Player-3"),
    purge(400,"SPELL_DISPEL_FAILED")])
    expect(echoAt([aura(100), e]).payment?.token?.state).toBe("granted");
  expect(echoAt([aura(100), purge(400), reading(700,19,4,5), mana()])).toMatchObject({
    openInputs: ["gcd"], payment: { nominalMana: 4750, token: { state: "covered" } },
  });
});
it("死亡后的加层、单项授权的刷新和未闭合重列均不能另起授权", () => {
  const died = date + "400-5  UNIT_DIED," + base;
  expect(echoAt([aura(100), died, aura(600,"APPLIED_DOSE","369299",",2")]).openInputs).toContain("resource");
  const swipe = (rows: string[]) => run("5221", Spec.Druid_Feral, rows);
  const grant = aura(100, "APPLIED", "135700");
  for (const mid of [died, purge(400, "SPELL_STOLEN", "135700"), reading(400,3,25,100,25)])
    expect(swipe([grant,mid,aura(600,"REFRESH","135700")]).openInputs).toContain("resource");
  expect(swipe([grant,aura(600,"APPLIED","135700")]).openInputs).toContain("resource");
  // A separate, ordered removal and application is not a refresh.
  expect(swipe([grant,aura(599,"REMOVED","135700"),aura(600,"APPLIED","135700")])
    .payment?.token?.state).toBe("granted");
});
it("后续无关重报从第六条可见时撤回，普通单次应用不受影响", () => {
  const rows = [aura(100), ...Array.from({ length: 6 }, (_, n) => aura(n === 5 ? 704 : 700, "APPLIED", String(7000 + n)))];
  const auraEvents = [100, 700, 700, 700, 700, 700, 704].map((t, i) =>
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, i ? String(6999 + i) : "369299", at + t, actor, actor, "BUFF"));
  const parsed = (t: number) => run("364343", Spec.Evoker_Preservation, rows, at + t, at, "336126", { auraEvents });
  // A converted row beyond the query must not hide the raw batch.
  expect(run("364343", Spec.Evoker_Preservation, rows, at + 704, at, "336126", {
    auraEvents: [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "1", at + 999, actor, actor, "BUFF")],
  }).openInputs).toContain("resource");
  expect(parsed(703).payment?.token?.state).toBe("granted");
  expect(parsed(704).openInputs).toContain("resource");
  expect(echoAt(rows, 703).payment?.token?.state).toBe("granted");
  expect(echoAt(rows, 704).openInputs).toContain("resource");
  expect(echoAt([...rows,aura(800,"REFRESH")]).openInputs).toContain("resource");
});

it("转换后的受驱散或死亡记录也能独立截断授权，不能提前使用未来行", () => {
  const logLine = { timestamp: at + 500, event: LogEvent.SPELL_DISPEL, lineIndex: 3 };
  for (const parsed of [
    { actionIn: [{ destUnitId: actor, extraSpellId: "369299", logLine }] },
    { deathRecords: [{ ...logLine, event: LogEvent.UNIT_DIED }] },
  ]) {
    const query = (t: number) => run("364343", Spec.Evoker_Preservation, [aura(100)], at + t, at, "336126", parsed);
    expect(query(499).payment?.token?.state).toBe("granted");
    expect(query(500).openInputs).toContain("resource");
  }
});
