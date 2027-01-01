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
  auraEvents: ReturnType<typeof aura>[] = [], extra = "", since: number | null = at - 20000, breakId = "336126", mana = 56520, openingPvp = "()") {
  const unit = makeUnit(actor, { spec, info: { teamId: "0" }, auraEvents });
  const combat = {
    startTime: at, units: { [actor]: unit },
    rawLines: [
      date + "000-5  ARENA_MATCH_START,572,42,3v3,0",
      date + "000-5  COMBATANT_INFO," + actor + ',0,' + "0,".repeat(26) + spec + ",[]," + openingPvp + ",[],[],2500,0",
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
it("激活只回蓝，不提供免蓝凭证", () => {
  const spec = CombatUnitSpec.Druid_Restoration;
  const free = aura(LogEvent.SPELL_AURA_APPLIED, at, "29166");
  expect(query("774", spec, [free]).payment?.grant).toBeUndefined();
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

const rawAura = (when: number, id: number, event = "APPLIED", source = actor) =>
  `${date}${when}-5  SPELL_AURA_${event},${base.replace(actor, source)},${id},Proc,8,BUFF`;
const rawCast = (when: number, id: number, event = "SUCCESS") =>
  `${date}${when}-5  SPELL_CAST_${event},${base},${id},Spell,8`;
function regrowthPayment(rows: string[], options: {
  spec?: CombatUnitSpec; talents?: string; atMs?: number; mana?: number; breakId?: string; since?: number;
} = {}) {
  const {
    spec = CombatUnitSpec.Druid_Restoration, talents = "[(82050,103101,1),(104125,128707,1)]",
    atMs = at + 950, mana = 4673, breakId = "336126", since = at - 2000,
  } = options;
  const unit = makeUnit(actor, { spec, info: { teamId: "0" } });
  const opening = "12/4/2026 20:07:12.000-5  ";
  const rawLines = [
    opening + "ARENA_MATCH_START,572,42,3v3,0",
    opening + "COMBATANT_INFO," + actor + ",0," + "0,".repeat(26) + spec + "," + talents + ",(),[],[],2500,0",
    ...rows, snapshot.replace("56520,", mana + ","),
  ];
  const combat = { rawLines, startTime: at - 2000, units: { [actor]: unit } } as unknown as AtomicArenaCombat;
  return buildStepPayment(combat, () => since)(unit, {
    spellId: "8936", targetId: "Player-2", openInputs: ["gcd", "resource"], refs: [], delaysMs: [0, 250],
  }, atMs, breakId);
}

it("恢复与野性的三种愈合法力掩码保持各自专精、费用槽和前招", () => {
  const nature = [rawAura(500, 132158), rawCast(500, 132158)];
  expect(regrowthPayment(nature)).toMatchObject({
    openInputs: ["gcd"], delaysMs: [0, 250], targetId: "Player-2",
    payment: { basis: "mana", nominalMana: 6300, manaWaiver: { aura: "132158", effect: 170814, powerRow: 367, line: 2, activationLine: 3 } },
  });
  expect(regrowthPayment([rawAura(300, 29166), rawAura(500, 16870)])).toMatchObject({
    openInputs: ["gcd"], payment: { nominalMana: 6300, manaWaiver: { aura: "16870", effect: 8561, powerRow: 367 } },
  });
  expect(regrowthPayment([rawAura(500, 69369)], { spec: CombatUnitSpec.Druid_Feral, talents: "[]" })).toMatchObject({
    openInputs: ["gcd"], payment: { nominalMana: 25000, manaWaiver: { aura: "69369", effect: 100285, powerRow: 305252 } },
  });
  expect(regrowthPayment(nature, { breakId: "18562", mana: 36000 })).toMatchObject({
    openInputs: ["gcd"], payment: { breakMana: 3500, balance: "covered" },
  });
  expect(regrowthPayment(nature, { breakId: "18562", mana: 3000 })).toMatchObject({
    openInputs: ["gcd", "resource"], payment: { breakMana: 3500, balance: "short" },
  });
  expect(regrowthPayment(nature, { breakId: "99999999" }).openInputs).toContain("resource");
});

it("刷新、竞争消费、施法在途、断档及未见激活均维持愈合名义费用", () => {
  const gain = rawAura(500, 132158);
  const activation = rawCast(500, 132158);
  const nature = [gain, activation];
  for (const rows of [
    [gain], [gain, rawCast(700, 132158)], [rawAura(500, 132158, "APPLIED", "Player-3"), activation],
    [rawAura(500, 132158, "REFRESH"), activation], [...nature, rawAura(800, 132158, "REFRESH")],
    [...nature, rawAura(950, 132158, "REMOVED")], [...nature, rawCast(950, 1264664)],
    [...nature, rawCast(950, 33786, "START")], [rawCast(490, 8936, "START"), ...nature],
    [rawAura(450, 132158), ...nature], [...nature, rawAura(550, 16870)],
    [...nature, `${date}799-5  SPELL_DISPEL,${base.replace(actor, "Player-3")},370,Purge,8,132158,Proc,8,BUFF`],
    [...nature, `${date}799-5  SPELL_STOLEN,${base.replace(actor, "Player-3")},30449,Spellsteal,64,132158,Proc,8,BUFF`],
    [...nature, `${date}799-5  UNIT_DIED,${base}`],
    [...nature, ...[21, 22, 23, 24, 25, 26].map(id => rawAura(800, id))],
  ]) {
    const step = regrowthPayment(rows);
    expect(step.payment?.manaWaiver).toBeUndefined();
    expect(step.openInputs).toContain("resource");
  }
  for (const options of [
    { talents: "[]" }, { talents: "[(82050,103101,1),(82050,103101,1)]" },
    { spec: CombatUnitSpec.Druid_Feral }, { since: at + 501 }, { atMs: at + 505 },
  ]) expect(regrowthPayment(nature, options).payment?.manaWaiver).toBeUndefined();

  const feral = { spec: CombatUnitSpec.Druid_Feral, talents: "[]" };
  expect(regrowthPayment([rawAura(500, 69369)], { ...feral, atMs: at + 12500 }).payment?.manaWaiver).toBeUndefined();
  expect(regrowthPayment([rawAura(500, 69369, "REFRESH")], feral).payment?.manaWaiver).toBeUndefined();
  expect(regrowthPayment([rawAura(500, 16870)], { talents: "[(82050,103101,1)]" }).payment?.manaWaiver).toBeUndefined();

  const future = rawAura(951, 132158, "REMOVED");
  expect(regrowthPayment([...nature, future]).payment?.manaWaiver).toMatchObject({ aura: "132158" });
  expect(regrowthPayment([gain, activation, rawAura(541, 132158, "REMOVED"),
    rawAura(600, 132158), rawCast(600, 132158)]).payment?.manaWaiver).toMatchObject({ line: 5 });
});

it("已按原行顺序闭合的前次愈合不会阻止新获节能施法", () => {
  const gain = rawAura(500, 16870);
  const start = rawCast(440, 8936, "START");
  const success = rawCast(440, 8936);
  expect(regrowthPayment([start, success, gain]).payment?.manaWaiver).toMatchObject({ aura: "16870" });
  expect(regrowthPayment([success, start, gain]).payment?.manaWaiver).toBeUndefined();
});

it("开场选中分担重负仅减防护荣耀圣令的第三槽法力，圣能留待核验", () => {
  const run = (pvp: string, spec = CombatUnitSpec.Paladin_Protection, id = "85673",
    breaker = "336126", extra = "", mana = 56520, since: number | null = at) =>
    query(id, spec, [aura(LogEvent.SPELL_AURA_APPLIED, at + 600, "327510")],
      extra, since, breaker, mana, pvp);
  const proof = { talent: 468454, effect: 1182148, powerRow: 305305, rosterLine: 2 };
  const coveredMana = run("(468454)");
  expect(coveredMana).toMatchObject({
    openInputs: ["gcd", "resource"],
    payment: { basis: "multiple", nominalMana: 50000, manaWaiver: proof },
  });
  expect(coveredMana.payment?.token).toBeUndefined();
  expect(coveredMana.payment?.balance).toBeUndefined();
  const before = run("()");
  expect(before).toMatchObject({
    openInputs: ["gcd", "resource"],
    payment: { basis: "multiple", nominalMana: 50000, balance: "thin-margin" },
  });
  expect(before.payment?.manaWaiver).toBeUndefined();
  expect(run("(468454)", CombatUnitSpec.Paladin_Protection, "85673", "1044")).toMatchObject({
    openInputs: ["gcd", "resource"],
    payment: { nominalMana: 50000, breakMana: 3500, balance: "covered", manaWaiver: proof },
  });
  expect(run("(468454)", CombatUnitSpec.Paladin_Protection, "85673", "1044", "", 3000)).toMatchObject({
    openInputs: ["gcd", "resource"], payment: { breakMana: 3500, balance: "short", manaWaiver: proof },
  });
  for (const rejected of [
    run("(468454,468454)"),
    run("(468454)", CombatUnitSpec.Paladin_Holy),
    run("(468454)", CombatUnitSpec.Paladin_Retribution),
    run("(468454)", CombatUnitSpec.Paladin_Protection, "53600"),
    run("(468454)", CombatUnitSpec.Paladin_Protection, "85673", "336126", "", 56520, null),
    run("()", CombatUnitSpec.Paladin_Protection, "85673", "336126",
      date + "810-5  COMBATANT_INFO," + actor + ",0," + "0,".repeat(26) + "66,[],(468454),[],[],2500,0"),
  ]) expect(rejected.payment?.manaWaiver).toBeUndefined();
});

it("自然迅捷撤销范围从更早激活开始，闭合在激活前的愈合保持独立", () => {
  const activation = rawCast(500, 132158);
  const gain = rawAura(504, 132158);
  const proof = { manaWaiver: { aura: "132158", activationLine: 2 } };
  expect(regrowthPayment([activation, gain]).payment).toMatchObject(proof);
  expect(regrowthPayment([rawCast(495, 8936, "START"), rawCast(499, 8936), activation, gain]).payment)
    .toMatchObject({ manaWaiver: { aura: "132158", activationLine: 4 } });
  expect(regrowthPayment([activation, gain, rawCast(951, 8936)]).payment).toMatchObject(proof);

  for (const rows of [
    [activation, rawCast(502, 8936), gain],
    [rawCast(500, 339), activation, gain],
    [rawCast(495, 8936, "START"), activation, rawCast(501, 8936), gain],
    [activation, `${date}502-5  UNIT_DIED,${base}`, gain],
    [activation, `${date}502-5  SPELL_DISPEL,${base.replace(actor, "Player-3")},370,Purge,8,132158,Proc,8,BUFF`, gain],
    [activation, rawAura(502, 132158, "REMOVED"), gain],
    [rawCast(504, 132158), gain, rawCast(504, 8936)],
  ]) {
    const step = regrowthPayment(rows);
    expect(step.payment?.manaWaiver, rows.join("\n")).toBeUndefined();
    expect(step.openInputs).toContain("resource");
  }
});

it("计入开场购买的减耗，仍保留原本缺蓝的免责", () => {
  const spec = CombatUnitSpec.Paladin_Holy;
  const unit = makeUnit(actor, {spec, info: {teamId:"0", talents:[{id1:81570,id2:102551,count:1}]}});
  const combat = {
    startTime: at, units: {[actor]:unit},
    rawLines: [
      date+"000-5  ARENA_MATCH_START,572,42,3v3,0",
      date+"000-5  COMBATANT_INFO,"+actor+",0,"+"0,".repeat(26)+spec+",[(81570,102551,1)],(),[],[],2500,0",
      snapshot.replace("56520,", "10000,"),
    ],
  } as unknown as AtomicArenaCombat;
  const price = () => buildStepPayment(combat,()=>at)(unit,{
    spellId:"82326",targetId:actor,openInputs:["gcd","resource"],refs:[],delaysMs:[0,250],
  },at+950,"336126");
  const step = price();
  expect(step.payment).toMatchObject({nominalMana:17500,adjustedMana:8750,adjustedBalance:"thin-margin",balance:"short"});
  combat.rawLines![1] = combat.rawLines![1]!.replace("[(81570,102551,1)]", "[]");
  expect(price().payment?.adjustedMana).toBeUndefined();
  expect(step.openInputs).toContain("resource");
});

it("keeps the post-debit sample and the independent success barrier", () => {
  const spent = rawCast(800, 774) + snapshot.slice(snapshot.indexOf(",1," + actor + ",0000000000000000") + 2)
    .replace(",273000,0,", ",273000,4725,");
  const result = query("774", CombatUnitSpec.Druid_Restoration, [], spent);
  expect(result.payment?.balance).toBe("intervening");
  expect(result.payment?.sample?.mana).toBe(51795);
});
