import { ensureAnalysisData } from "@gladlog/analysis";
import catalog from "@gladlog/analysis/src/actionWindows/actionOverrides.json";
import timers from "@gladlog/analysis/src/actionWindows/baseTimers.json";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { executionFacts } from "../scripts/roundState/actionExecution";
import { overrideCatalog } from "../scripts/roundState/actionOverrideFacts";

it("临时替代表与离线计时数据属于同一版本", () => {
  expect(catalog.build).toBe(timers.build);
  expect(new Set(catalog.edges.map(e => JSON.stringify(e))).size).toBe(catalog.edges.length);
});

const actor = "Player-1", start = 1796513290000;
const cast = (id: string, ms: number) => makeSpellCastEvent(id,start+ms,actor,"self",actor);
function begin(id: string, ms: number) {
  const c = cast(id,ms);
  c.logLine.event = LogEvent.SPELL_CAST_START;
  return c;
}
const on = (id: string, ms: number, type = LogEvent.SPELL_AURA_APPLIED) =>
  makeAuraEvent(type,id,start+ms,actor,actor,"BUFF");

beforeAll(ensureAnalysisData);
it("排队完成属于先前读条，不给后来技能补客户端按键时间", () => {
  const first = begin("2061", 1000), next = begin("2060", 2000);
  const success = cast("2061",2350);
  success.srcUnitFlags = 0x511;
  const u = makeUnit(actor, { castStartEvents: [first,next], spellCastEvents: [success] });
  expect(executionFacts(u,start,start+6000,[])).toMatchObject([{
    inputMs: null, completion: { line: first.logLine.lineIndex, queued: true },
  }]);
  expect(executionFacts(u,start,start+6000,null)).toEqual([]);
  success.srcUnitFlags = 0x512;
  expect(executionFacts(u,start,start+6000,[])).toEqual([]);
});

it.each([
  ["8092","1253591","1253593","17",0],
  ["1259431","1245523","1245470","1245483",380],
  ["107574","1719","335096","23881",0],
])("执行形态与原按钮分开保留 %s → %s → %s", (trigger,grant,variant,base,delay) => {
  const edge = cast(trigger,2000);
  const gain = on(grant,2000);
  const success = cast(variant,2000+delay);
  const u = makeUnit(actor,{spellCastEvents:[edge,success],auraEvents:[gain]});
  const facts = executionFacts(u,start,start+6000,[]);
  expect(facts).toHaveLength(1);
  expect(facts[0]).toMatchObject({spellId:variant, inputMs:null,links:[{
    carrier:grant,deltaMs:delay,prior:{id:trigger,line:edge.logLine.lineIndex},
    relations:expect.arrayContaining([expect.objectContaining({base,variant})]),
  }]});
  expect(facts[0].links[0].prior?.barLine).toBeUndefined();
});

it("移除后、同毫秒反序、失去原始行号都不能关联授权", () => {
  const gain = on("1719",2000), loss = on("1719",2010,LogEvent.SPELL_AURA_REMOVED);
  const success = cast("335096",2010);
  const inspect = (auraEvents: ReturnType<typeof on>[]) => executionFacts(
    makeUnit(actor,{spellCastEvents:[success],auraEvents}),start,start+6000,[]);
  expect(inspect([gain,loss])).toMatchObject([{links: [], removals:[{order:"before",line:loss.logLine.lineIndex}]}]);
  expect(inspect([on("1719",2010)])).toEqual([]);
  delete gain.logLine.lineIndex;
  expect(inspect([gain])).toEqual([]);
});

it("暗影之舞密集批次保留原成功和上次光环状态，不从密度推断新施法", () => {
  const old = on("185422",1000,LogEvent.SPELL_AURA_REMOVED);
  const success = cast("185313",2000);
  const burst = ["185422","196980","343173","257506","393969","394203"].map(id=>on(id,2000));
  const u=makeUnit(actor,{spellCastEvents:[success],auraEvents:[old,...burst]});
  const [fact]=executionFacts(u,start,start+6000,[]);
  expect(fact.batch).toHaveLength(6);
  expect(fact.batch?.[0]).toMatchObject({priorEvent:"SPELL_AURA_REMOVED", priorLine:old.logLine.lineIndex});
  expect(fact).toMatchObject({spellId:"185313",inputMs:null,links:[]});
});

it.each([
  ["1245523","1245470",1],
  ["1239525","1239123",0],
  ["1256579","1256581",14],
])("临近成功行的移除独立列出，不把 %s 的移除当授权或施法者意图", (id,variant,lag) => {
  const grant = on(id, 1000);
  const removal = on(id, 1200, LogEvent.SPELL_AURA_REMOVED);
  const press = cast(variant,1200+lag);
  const u = makeUnit(actor,{spellCastEvents:[press],auraEvents:[grant,removal]});
  const [fact] = executionFacts(u,start,start+6000,[]);
  expect(fact).toMatchObject({spellId:variant, links:[],inputMs:null,removals:[{
    carrier:id, relations:expect.arrayContaining([expect.objectContaining({carrier:id,variant})]), line:removal.logLine.lineIndex, deltaMs:-lag || 0, order:"before",
  }]});
  expect(executionFacts(makeUnit(actor,{spellCastEvents:[cast(variant,1301)],auraEvents:[grant,removal]}),
    start,start+6000,[])).toEqual([]);
});

it("同毫秒先施法后移除按原始行序记录，重新广播不算移除", () => {
  const press = cast("1253593",2100);
  const off = on("1253591",2100,LogEvent.SPELL_AURA_REMOVED);
  const fact = (rows: ReturnType<typeof on>[]) =>
    executionFacts(makeUnit(actor,{spellCastEvents:[press],auraEvents:rows}),start,start+6000,[]);
  expect(fact([off])).toMatchObject([{removals:[{line:off.logLine.lineIndex,order:"after"}]}]);
  expect(fact([off,on("1253591",2101)])).toEqual([]);
});

it("同一载体的移除缺少行号时不能沿用旧授权", () => {
  const grant = on("1719",1000);
  const removal = on("1719",1100,LogEvent.SPELL_AURA_REMOVED);
  delete removal.logLine.lineIndex;
  const press = cast("335096",1101);
  const u = makeUnit(actor,{spellCastEvents:[press],auraEvents:[grant,removal]});
  expect(executionFacts(u,start,start+6000,[])).toEqual([]);
});

it.each([1995,2210])("行序夹在中间的移除不能因时间戳倒走而漏掉 %i", ms => {
  const gain = on("1719", 2000);
  const loss = on("1719",ms,LogEvent.SPELL_AURA_REMOVED);
  const success = cast("335096",2200);
  const u = makeUnit(actor,{spellCastEvents:[success],auraEvents:[gain,loss]});
  expect(executionFacts(u,start,start+6000,[])).toEqual([]);
});

it("中间有刷新或无来源移除时不沿用旧行", () => {
  for (const event of [LogEvent.SPELL_AURA_REMOVED,LogEvent.SPELL_AURA_REFRESH]) {
    const gain = on("1719",2000);
    const change = on("1719",2100,event);
    if (event === LogEvent.SPELL_AURA_REMOVED) change.srcUnitId = "0000000000000000";
    const u = makeUnit(actor,{spellCastEvents:[cast("335096",2201)],auraEvents:[gain,change]});
    expect(executionFacts(u,start,start+6000,[])).toEqual([]);
  }
});

it("逐条保留原形态、载体和技能，缺少按钮不猜测，共享类别不等于共享计时", () => {
  const all = overrideCatalog(start);
  expect(all.map(e => [e.carrier,e.base,e.variant])).toEqual(catalog.edges);
  expect(all.filter(e => e.kind === "unknown-base").every(e =>
    !e.timerAlias && !e.category && !e.charge && !e.forcedForSpec)).toBe(true);
  expect(all.filter(e => e.variant === "1241413")).toMatchObject([
    {carrier:"1241410",base:"275773",charge:"1663",multipleBases:true,timerAlias:false},
    {carrier:"1277026",base:"275779",charge:"1663",multipleBases:true,timerAlias:false},
  ]);
  expect(all.find(e => e.variant === "383332")).toMatchObject({category:"2041",timerAlias:false});
  expect(all.find(e => e.variant === "335097")).toMatchObject({charge:"1672",timerAlias:true});
  expect(all.find(e => e.variant === "414658")).toMatchObject({talentPair:true,forcedForSpec:null});
  expect(all.filter(e => e.forcedForSpec)).toMatchObject([
    {base:"17",variant:"1253593",carrier:"1253591",forcedForSpec:"256"},
  ]);
});

it("第二段匹配完整三元组，跨版本按日志时间读取计时别名", () => {
  const all = overrideCatalog(start);
  expect(all.find(e => e.carrier === "342246" && e.variant === "342247"))
    .toMatchObject({kind:"second-stage",timerAlias:false});
  expect(all.find(e => e.carrier === "371159" && e.variant === "342247")?.kind)
    .not.toBe("second-stage");
  expect(all.find(e => e.variant === "370564")?.kind).toBe("second-stage");
  const wake = (ms:number) => overrideCatalog(ms).find(e => e.variant === "1259431");
  expect(wake(Date.UTC(2026,7,1))).toMatchObject({category:"2427",timerAlias:false});
  expect(wake(start)).toMatchObject({category:"2427",timerAlias:true});
});

it("多原按钮保留历史行和已移除的授权，不把后续成功或旧增益当当前可用", () => {
  const base = cast("275773",100);
  const old = on("1241410",200);
  const off = on("1241410",300,LogEvent.SPELL_AURA_REMOVED);
  const gain = on("1277026",400);
  const press = cast("1241413",2000);
  const future = cast("275779",2000);
  const u = makeUnit(actor,{spellCastEvents:[base,press,future],auraEvents:[old,off,gain]});
  const fact = executionFacts(u,start,start+6000,[]).find(f=>f.spellId==="1241413");
  expect(fact).toMatchObject({links:[],removals:[],history:[
    {carrierConflict:false,relation:{base:"275773"},carrierEvent:{line:off.logLine.lineIndex,event:LogEvent.SPELL_AURA_REMOVED},
      baseSuccess:{line:base.logLine.lineIndex,ageMs:1900}},
    {carrierConflict:false,relation:{base:"275779"},carrierEvent:{line:gain.logLine.lineIndex,ageMs:1600},baseSuccess:null},
  ]});
});

it.each(["reversed","unknown","other"])("多按钮历史标出中间移除冲突 %s，不能只显示旧应用", reason => {
  const gain = on("1241410",100);
  const off = on("1241410",reason === "reversed" ? 2001 : 1500,LogEvent.SPELL_AURA_REMOVED);
  if (reason !== "reversed") off.srcUnitId = reason === "other" ? "Player-2" : "";
  const press = cast("1241413",2000);
  const u = makeUnit(actor,{spellCastEvents:[press],auraEvents:[gain,off]});
  const [fact] = executionFacts(u,start,start+6000,[]);
  expect(fact?.history?.[0]).toMatchObject({
    carrierEvent:{line:gain.logLine.lineIndex},carrierConflict:true,
  });
  expect(fact?.links).toEqual([]);
  expect(fact?.removals).toEqual([]);
});

it.each([actor,"Player-2"])("移除行先于增益但时间落在中间时，链接和历史均标出断点 %s", source => {
  const off = on("1241410",1850,LogEvent.SPELL_AURA_REMOVED);
  off.srcUnitId = source;
  const gain = on("1241410",1700);
  const press = cast("1241413",2000);
  const u = makeUnit(actor,{spellCastEvents:[press],auraEvents:[off,gain]});
  const [fact] = executionFacts(u,start,start+6000,[]);
  expect(fact?.links).toEqual([]);
  expect(fact?.history?.[0].carrierConflict).toBe(true);
});

it("同毫秒但成功之后移除，不能否决成功前的应用", () => {
  const gain = on("1241410",1800);
  const press = cast("1241413",2000);
  const off = on("1241410",2000,LogEvent.SPELL_AURA_REMOVED);
  const u = makeUnit(actor,{spellCastEvents:[press],auraEvents:[gain,off]});
  const [fact] = executionFacts(u,start,start+6000,[]);
  expect(fact?.links).toHaveLength(1);
  expect(fact?.history?.[0].carrierConflict).toBe(false);
});
