import { ensureAnalysisData } from "@gladlog/analysis";
import { parseLine } from "@gladlog/parser";
import { CombatUnitSpec as Spec } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeUnit } from "../../analysis/test/ported/testHelpers";
import { indexPower, tokenBudget } from "../scripts/roundState/stepPower";

beforeAll(ensureAnalysisData);
const id = "Player-1";
const base = id + ",nil,0x511,0x0," + id + ",nil,0x511,0x0";
const line = "12/4/2026 20:07:14.100-5  SPELL_CAST_SUCCESS," + base +
  ",364343,Echo,1," + id + ",0000000000000000,1026131,1094920,351,4258,1031,2920,0,0,19|0,3|100000,5|250000,2|4750,-2038.41,6666.87,0,1.1882,344,191,191,0,0,nil";
const sample = parseLine(line)!;
const at = sample.timestamp;
function aura(dt: number, index: number, what = "APPLIED", spellId = "376850") {
  return { srcUnitId: id, destUnitId: id, timestamp: at + dt, spellId, auraType: "BUFF",
    logLine: { timestamp: at + dt, lineIndex: index, event: "SPELL_AURA_" + what } };
}
function query(age: number, events: ReturnType<typeof aura>[] = [], raw = line, barrier = false, stats = Array(22).fill(0)) {
  const unit = makeUnit(id, { spec: Spec.Evoker_Preservation, info: { teamId: "0", statValues: stats }, auraEvents: events });
  const index: Parameters<typeof indexPower>[0] = new Map();
  indexPower(index,parseLine(raw)!,10,id);
  if (barrier) indexPower(index,{...sample,timestamp:at+500,advanced:undefined},11,id);
  return tokenBudget(unit,index.get(id)!,at-10000,at+age,
    { type:19, row:232564, units:2, rate:false }, () => false);
}
it("精华恢复保留小数进度的不确定性，不能用估算替代实付余额",()=>{
  expect(query(1000)).toMatchObject({state:"short",recovery:{ low:1,high:2 }});
  expect(query(6000)).toMatchObject({state:"stale",recovery:{ low:2,high:3 }});
  expect(query(30000)).toMatchObject({state:"stale",recovery:{ low:5,high:5 }});
  expect(query(2000,[],line,true).recovery).toBeUndefined();
  expect(query(2000,[],line,false,[]).recovery).toBeUndefined();
});
it("分段叠加急速和能量汹涌，刷新延长但不叠乘，移除提前截止",()=>{
  const x=query(7000,[aura(500,12),aura(3500,14,"REFRESH"),aura(6000,15,"REMOVED")]);
  expect(x.recovery).toMatchObject({low:3,high:4,sourceLine:10,afterDebit:1});
  expect(x.recovery?.gain).toBeCloseTo(2.5);
  expect(query(7000,[aura(500,12)]).recovery?.gain).toBeCloseTo(2.2);
  expect(query(7000,[aura(500,12),aura(1000,13,"APPLIED","10060")]).recovery?.gain).toBeCloseTo(2.58);
  expect(query(7000,[aura(500,12),aura(7200,13,"REMOVED")])).toEqual(query(7000,[aura(500,12)]));
});
it("重复、倒序、错误来源、末批未齐与不明确付款不生成精华估计",()=>{
  for(const rows of [[aura(500,11),aura(800,12)],[aura(500,15),aura(600,14,"REMOVED")],
    [{...aura(150,11),srcUnitId:"Player-2"}],[aura(6999,12)],[aura(500,12,"REFRESH")]]) {
    expect(query(7000,rows).recovery).toBeUndefined();
  }
  expect(query(7000,[],line.replace("2|4750","0|4750")).recovery).toBeUndefined();
});
it("裂解标称扣三，毁灭将至紧随本人减层才在估算中减一，不改历史付款快照", () => {
  const cast = line.replace("364343,Echo","356995,Disintegrate").replace(
    "19|0,3|100000,5|250000,2|4750", "19,3,5,3");
  const dose = line.split("SPELL_CAST_SUCCESS")[0] + "SPELL_AURA_REMOVED_DOSE," + base +
    ",411055,Imminent Destruction,0xc,BUFF,3";
  const unit = makeUnit(id, { spec: Spec.Evoker_Devastation, info: { teamId: "0", statValues: Array(22).fill(0) } });
  function estimate(receipt: string, index = 11, time = 1000, payer = cast, free = false) {
    const map: Parameters<typeof indexPower>[0] = new Map();
    if (free) indexPower(map, { ...parseLine(dose.replace("411055", "359618").replace("REMOVED_DOSE", "APPLIED"))!,
      timestamp: at - 1000 }, 9);
    indexPower(map,parseLine(payer)!,10,id);
    indexPower(map,parseLine(receipt)!,index);
    return tokenBudget(unit,map.get(id)!,at-5000,at+time,{type:19,row:232532,units:3,rate:false},()=>false);
  }
  const exact = cast.replace("19,3,5,3", "19,2,5,3");
  const observed = estimate(dose,11,150,exact);
  expect(observed).toMatchObject({ state:"intervening",required:3,
    recovery:{estimateOnly:true,afterDebit:0,low:0,high:1,discount:{effect:1077334,line:11}} });
  expect(observed.sample).toBeUndefined();
  expect(observed.waiver).toBeUndefined();
  expect(estimate(dose,11,6000,exact)).toMatchObject({ state:"stale",recovery:{afterDebit:0} });
  for (const bad of [estimate(dose,11,5,exact), estimate(dose,12,150,exact),
    estimate(dose,11,150,exact,true), estimate(dose,11,150,exact.replace("19,2,5,3","19,1,5,3")),
    estimate(dose,11,150,exact.replace("356995","364343")),
    estimate(dose,11,150,exact.replace("19,2,5,3","19,2,7,3")),
    estimate(dose.replace("BUFF,3","BUFF,0"),11,150,exact),
    estimate(dose.replace(id,"Player-2"),11,150,exact)])
    expect(bad.recovery).toBeUndefined();
  expect(estimate(dose)).toMatchObject({ state:"short", sample:{debit:3},
    recovery:{afterDebit:1,low:1,high:2,discount:{effect:1077334,line:11}} });
  expect(estimate(dose,11,1000,cast,true).recovery).toBeUndefined();
  expect(estimate(dose,11,5).recovery).toBeUndefined();
  for (const mismatch of [estimate(dose,12),estimate(dose,9),estimate(dose.replace(id,"Player-2")),
    estimate(dose.replace("BUFF,3","BUFF,0")),estimate(dose.replace(".100-5",".101-5")),
    estimate(dose,11,1000,cast.replace("356995","364343")),estimate(dose,11,1000,cast.replace("19,3,5,3","19,3,5,2"))])
    expect(mismatch.recovery?.discount).toBeUndefined();
});
it("增辉喷发的被动减费须见本人确选，其他减免和缺失天赋不能推算", () => {
  const eruption = line.replace("364343,Echo","395160,Eruption").replace(
    "19|0,3|100000,5|250000,2|4750", "19,4,6,3");
  const selected = { id1: 93206, id2: 115505, count: 1 };
  function read(talents: typeof selected[], aura?: string, cast = eruption) {
    const unit = makeUnit(id, { spec: Spec.Evoker_Augmentation, info: {
      teamId: "0", statValues: Array(22).fill(0), talents, pvpTalents: [],
    } });
    const map: Parameters<typeof indexPower>[0] = new Map();
    if (aura) indexPower(map, { ...parseLine(line.split("SPELL_CAST_SUCCESS")[0] +
      "SPELL_AURA_APPLIED," + base + "," + aura + ",Power,0xc,BUFF")!, timestamp: at - 500 }, 8);
    indexPower(map,parseLine(cast)!,10,id);
    return tokenBudget(unit,map.get(id)!,at-5000,at+150,{type:19,row:265672,units:3,rate:false},()=>false);
  }
  const exact = eruption.replace("19,4,6,3", "19,2,6,3");
  expect(read([selected],undefined,exact)).toMatchObject({state:"intervening", required:3,
    recovery:{estimateOnly:true,afterDebit:0,discount:{talent:"406904",units:1}}});
  for (const bad of [read([],undefined,exact),read([selected],"392268",exact),
    read([selected],undefined,exact.replace("19,2,6,3","19,1,6,3"))])
    expect(bad.recovery).toBeUndefined();
  expect(read([selected])).toMatchObject({ state:"short", sample:{debit:3},
    recovery:{afterDebit:2,low:2,high:3,discount:{talent:"406904",effect:1070005,units:1}} });
  for (const bad of [read([]),read([selected,selected]),read([{...selected, id2: 115506}]),
    read([selected],"459574"),read([selected],"392268"),read([selected],"417402")])
    expect(bad.recovery).toBeUndefined();
  expect(read([selected],undefined,eruption.replace("19,4,6,3","19,4,6,2")).recovery?.discount).toBeUndefined();
});
