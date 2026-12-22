import { ensureAnalysisData } from "@gladlog/analysis";
import { nodeMaps } from "@gladlog/analysis/src/data/talentStrings";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildActionCooldown } from "../scripts/roundState/actionCooldown";
import { buildIdentityProbe } from "../scripts/roundState/actionIdentity";

const start = Date.UTC(2026, 11, 10);
const actor = "Player-1",
  ally = "Player-2";
const aura = (
  ms: number,
  event = LogEvent.SPELL_AURA_APPLIED,
  id = "1253591",
  dest = actor,
) => makeAuraEvent(event, id, start + ms, actor, dest, "BUFF");
const spend = (id: string, ms: number) =>
  makeSpellCastEvent(id, start + ms, ally, "ally", actor);
type Aura = ReturnType<typeof aura>;
function probe(
  carriers: Aura[],
  effects: Aura[] = [],
  id = "17",
  more: ReturnType<typeof spend>[] = [],
) {
  const first = spend(id, 3000);
  // The fixture constructs the press last. Assign its physical order before
  // a same-ms dose loss without changing the order of any aura rows.
  carriers = carriers.map(row => ({ ...row, logLine: { ...row.logLine, lineIndex: row.logLine.lineIndex * 2 } }));
  const dose = carriers.find(a => a.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE);
  if (more.length && more.every(r => r.timestamp > first.timestamp))
    first.logLine.lineIndex = Math.min(...more.map(r => r.logLine.lineIndex)) - 1;
  if (dose) first.logLine.lineIndex = dose.logLine.lineIndex - 1;
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Priest_Discipline,
    class: CombatUnitClass.Priest,
    info: { talents: [{ id1: 82593, id2: 103722, count: 1 }], pvpTalents: [] },
    spellCastEvents: [first, ...more],
    auraEvents: carriers,
  });
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [actor]: u, [ally]: makeUnit(ally, { auraEvents: effects }) },
  } as unknown as AtomicArenaCombat;
  const read = buildIdentityProbe(combat, u);
  return (ms = 8000, since = 0, button = "17", press = 3000, slack = false) =>
    read(button, start + ms, undefined, slack ? "display-slack-only" : "press-identity", start + since, {
      state: slack || ms >= 9300 ? "ready-modeled" : "on-cooldown-modeled",
      pressMs: start + press,
      readyMs: start + 9300,
    });
}
beforeAll(async () => {
  await ensureAnalysisData();
});
it("only replaces the ordinary shield during the witnessed grant", () => {
  const grant = aura(5000);
  const read = probe([grant, aura(8800, LogEvent.SPELL_AURA_REMOVED)]);
  expect(read()).toMatchObject({
    code: "override-active",
    state: "restricted",
  });
  expect(read(8000, 0, "1253593")?.code).not.toBe("override-active");
  expect(read(8800)?.code).not.toBe("override-active");
  expect(read(8000, 3500)?.code).not.toBe("override-active");
  expect(read(8000, 0, "17", 2500)?.code).not.toBe("override-active");
  expect(probe([grant])(35000)?.code).not.toBe("override-active");
  expect(probe([aura(7600)])()?.code).not.toBe("override-active");
  expect(probe([grant])(4200)?.code).toBe("shared-shield-recovery");
});
it("vetoes missing consumption on any shield recipient, not a future effect", () => {
  const grant = aura(5000);
  const hit = (ms: number) =>
    aura(ms, LogEvent.SPELL_AURA_APPLIED, "1253593", ally);
  expect(probe([grant], [hit(6000)])()?.code).not.toBe("override-active");
  expect(probe([grant], [hit(8000)])()?.code).not.toBe("override-active");
  expect(probe([grant], [hit(8001)])()?.code).toBe("override-active");
  expect(
    probe([grant], [], "17", [spend("1253593", 5400)])(10000, 0, "17", 5400)
      ?.code,
  ).not.toBe("override-active");
});
it("a simultaneous spend requires explicit leftover stack and refresh", () => {
  const refresh = aura(3000, LogEvent.SPELL_AURA_REFRESH);
  const two = { ...aura(1800, LogEvent.SPELL_AURA_APPLIED_DOSE), amount: 2 };
  const dose = { ...aura(3000, LogEvent.SPELL_AURA_REMOVED_DOSE), amount: 1 };
  expect(probe([dose, aura(3000, LogEvent.SPELL_AURA_REFRESH)], [], "1253593")()?.code).not.toBe("override-active");
  expect(probe([refresh], [], "1253593")()?.code).not.toBe("override-active");
  expect(
    probe(
      [two, dose, aura(3000, LogEvent.SPELL_AURA_REFRESH)],
      [aura(3003, LogEvent.SPELL_AURA_APPLIED, "1253593", ally)],
      "1253593",
    )()?.code,
  ).toBe("override-active");
});

it("requires a still-unspent replacement to exclude the base shield in display slack", () => {
  const grant = aura(5000);
  const read = probe([grant, aura(9100, LogEvent.SPELL_AURA_REMOVED)]);
  expect(read(8900, 0, "17", 3000, true)).toMatchObject({
    state: "restricted",
    code: "override-active",
  });
  const consumed = aura(8800, LogEvent.SPELL_AURA_APPLIED, "1253593", ally);
  for (const check of [
    read(9100, 0, "17", 3000, true),
    read(8900, 3500, "17", 3000, true),
    read(8900, 0, "17", 3100, true),
    read(8900, 0, "1253593", 3000, true),
    probe([])(8900, 0, "17", 3000, true),
    probe([aura(8500)])(8900, 0, "17", 3000, true),
    probe([grant], [consumed])(8900, 0, "17", 3000, true),
  ]) expect(check).toBeUndefined();
});

function unmatched() {
  const cast = spend("1253593", 3000);
  const end = aura(3000, LogEvent.SPELL_AURA_REMOVED);
  const grant = aura(5000);
  const effects: Aura[] = [];
  const casts = [cast];
  const carriers = [end, grant];
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Priest_Discipline,
    class: CombatUnitClass.Priest,
    info: { talents: [{ id1: 82593, id2: 103722, count: 1 }], pvpTalents: [] },
    spellCastEvents: casts,
    auraEvents: carriers,
  });
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [actor]: u, [ally]: makeUnit(ally, { auraEvents: effects }) },
  } as unknown as AtomicArenaCombat;
  return {
    casts, carriers, end, grant, cast, effects,
    read: (ms = 8000, since = 0, id = "17") =>
      buildIdentityProbe(combat, u)(id, start + ms, undefined, "unmatched", start + since),
    gate: () => buildActionCooldown(combat, u, () => start)("17", start + 8000, undefined, undefined, ally),
  };
}

it("excludes only the base button after witnessed consumption and a separate grant without a timer match", () => {
  const { read, gate, end, grant, cast } = unmatched();
  expect(read()).toMatchObject({
    state: "restricted",
    code: "override-active",
    refs: expect.arrayContaining([cast, end, grant].map((row) => "L" + row.logLine.lineIndex)),
  });
  expect(gate()).toMatchObject({ state: "restricted", code: "override-active" });
  for (const value of [
    read(3000), read(4999), read(5000), read(5500), read(35000),
    read(8000, 3001), read(8000, 0, "1253593"), read(8000, 0, "194509"),
  ]) expect(value).toBeUndefined();
  expect(read(5501)?.code).toBe("override-active");
});

it("rejects a missing, foreign, reversed or ambiguous consumption and any intervening shield", () => {
  for (const edit of [
    ({ carriers }) => carriers.shift(),
    ({ end }) => (end.srcUnitId = ally),
    ({ grant }) => (grant.srcUnitId = ally),
    ({ end, cast }) => (end.logLine.lineIndex = cast.logLine.lineIndex - 1),
    ({ end }) => (end.logLine.timestamp += 1),
    ({ grant }) => (grant.logLine.event = LogEvent.SPELL_AURA_REFRESH),
    ({ casts }) => casts.push(spend("17", 3000)),
    ({ casts }) => casts.push(spend("1253593", 7100)),
    ({ carriers }) => carriers.push(aura(8000, LogEvent.SPELL_AURA_REMOVED)),
    ({ effects }) => effects.push(aura(8000, LogEvent.SPELL_AURA_APPLIED, "17", ally)),
  ] as ((fixture: ReturnType<typeof unmatched>) => void)[]) {
    const fixture = unmatched();
    edit(fixture);
    expect(fixture.read()).toBeUndefined();
  }
  const future = unmatched();
  future.effects.push(aura(8001, LogEvent.SPELL_AURA_APPLIED, "1253593", ally));
  expect(future.read()?.code).toBe("override-active");
});

it("加层只替换普通盾，不能把层数当成技能充能", () => {
  const two = { ...aura(5000, LogEvent.SPELL_AURA_APPLIED_DOSE), amount: 2 };
  const read = probe([two]);
  expect(read()).toMatchObject({ state: "restricted", code: "override-active" });
  expect(read(8000, 0, "1253593")?.state).not.toBe("supported");
  expect(probe([{ ...two, amount: 3 }])()?.code).not.toBe("override-active");
  expect(probe([two, aura(8000, LogEvent.SPELL_AURA_REMOVED)])()?.code).not.toBe("override-active");
});

it("消费伴随刷新沿用上次叠层到期点，后续交付阻断推断", () => {
  const two = { ...aura(1700, LogEvent.SPELL_AURA_APPLIED_DOSE), amount: 2 };
  const one = { ...aura(3000, LogEvent.SPELL_AURA_REMOVED_DOSE), amount: 1 };
  const rows = [two, one, aura(3000, LogEvent.SPELL_AURA_REFRESH)];
  const hit = (ms: number) => aura(ms, LogEvent.SPELL_AURA_APPLIED, "1253593", ally);
  const read = probe(rows, [hit(3014)], "1253593");
  expect(read(8000)?.code).toBe("override-active");
  expect(read(31699)?.code).toBe("override-active");
  expect(read(31700)?.code).not.toBe("override-active");
  expect(read(8000, 2000)?.code).not.toBe("override-active");
  expect(probe(rows, [hit(3014), hit(3040)], "1253593")()?.code).not.toBe("override-active");
  expect(probe(rows, [hit(3286)], "1253593")()?.code).not.toBe("override-active");
});

it("不把无法定价的刷新或二层记录当成升级已经消失", () => {
  for (const event of [LogEvent.SPELL_AURA_REFRESH, LogEvent.SPELL_AURA_APPLIED_DOSE]) {
    const current = { ...aura(1500, event), amount: 2 };
    const read = probe([aura(1000), current]);
    expect(read(8000, 0, "1253593")?.code).not.toBe("override-base-observed");
  }
});

it("满层再次刷新保留原到期点，不凭刷新发放额外充能", () => {
  const top = { ...aura(15600, LogEvent.SPELL_AURA_APPLIED_DOSE), amount: 2 };
  const refresh = aura(19000, LogEvent.SPELL_AURA_REFRESH);
  const earlier = spend("17", 11000);
  const run = (carriers: Aura[], effects: Aura[] = [], ms = 22000) =>
    probe(carriers, effects, "1253593", [earlier])(ms, 0, "1253593", 11000);
  expect(run([top, refresh])).toMatchObject({ state: "supported", code: "identity-replay" });
  expect(run([refresh])?.state).not.toBe("supported");
  expect(run([top, refresh], [], 45600)?.state).not.toBe("supported");
  expect(run([top, refresh, aura(22000, LogEvent.SPELL_AURA_REMOVED)])?.state).not.toBe("supported");
  expect(run([top, refresh], [aura(18999, LogEvent.SPELL_AURA_APPLIED, "1253593", ally)])?.state)
    .not.toBe("supported");
});

it("同一份满层刷新证据排除普通盾，不能掩盖先前已交付的盾", () => {
  const top = { ...aura(5000, LogEvent.SPELL_AURA_APPLIED_DOSE), amount: 2 };
  const refresh = aura(6500, LogEvent.SPELL_AURA_REFRESH);
  const read = probe([top, refresh], [], "1253593");
  expect(read()).toMatchObject({ state: "restricted", code: "override-active" });
  expect(read(35000)?.code).not.toBe("override-active");
  expect(read(8000, 5100)?.code).not.toBe("override-active");
  const delivery = aura(6200, LogEvent.SPELL_AURA_APPLIED, "1253593", ally);
  expect(probe([top, refresh], [delivery], "1253593")()?.code).not.toBe("override-active");
  expect(probe([top, refresh], [], "1253593", [spend("1253593", 6100)])(9500, 0, "17", 6100)?.code)
    .not.toBe("override-active");
});

it("新授权须由唯一在先的触发成功佐证，不能据此确认虚空盾可用", () => {
  const trigger = spend("8092", 7900);
  const grant = aura(7901);
  const read = probe([grant], [], "17", [trigger]);
  expect(read(7907)).toMatchObject({ state: "restricted", code: "override-active" });
  expect(read(7907)?.refs).toContain("L" + trigger.logLine.lineIndex);
  expect(read(7906)?.code).not.toBe("override-active");
  expect(read(7907, 0, "1253593")?.state).not.toBe("supported");
  expect(probe([grant], [], "17", [trigger, trigger])()?.code).not.toBe("override-active");
  expect(probe([grant], [], "17", [spend("8092", 7902)])()?.code).not.toBe("override-active");
  expect(probe([grant], [aura(7903, LogEvent.SPELL_AURA_APPLIED, "1253593", ally)], "17", [trigger])()?.code)
    .not.toBe("override-active");
  expect(probe([grant, aura(8000, LogEvent.SPELL_AURA_REMOVED)], [], "17", [trigger])()?.code)
    .not.toBe("override-active");
});

it("无计时匹配时也要核实触发归属、行序和完整批次", () => {
  function sample(at: number) {
    const f = unmatched();
    const cause = spend("47540", at);
    // Place the trigger immediately before the application in physical order.
    cause.logLine.lineIndex = f.grant.logLine.lineIndex;
    f.grant.logLine.lineIndex++;
    f.casts.push(cause);
    return { ...f, cause };
  }
  const good = sample(5000);
  expect(good.read(5006)).toMatchObject({
    code: "override-active",
    refs: expect.arrayContaining(["L" + good.cause.logLine.lineIndex]),
  });
  expect(good.read(5006, 5000)).toBeUndefined();
  const foreign = sample(5000);
  foreign.cause.srcUnitId = ally;
  expect(foreign.read(5006)).toBeUndefined();
  const reversed = sample(5000);
  reversed.cause.logLine.lineIndex = reversed.grant.logLine.lineIndex + 1;
  expect(reversed.read(5006)).toBeUndefined();
  expect(sample(4994).read(5006)).toBeUndefined();
  const batch = sample(4995);
  expect(batch.read(5006)?.code).toBe("override-active");
  // Only the trigger's batch overlaps these rows, not the grant's.
  const replay = sample(4995);
  replay.carriers.unshift(...Array.from({ length: 6 }, (_, i) =>
    aura(4991, LogEvent.SPELL_AURA_APPLIED, String(i + 1))));
  expect(replay.read(5006)).toBeUndefined();
});

it("旧按键落在密集光环批次时，独立的新授权只排除普通盾，不推断恢复", () => {
  function sample(withTrigger = true) {
    const cast = spend("1253593", 3000);
    const end = aura(3000, LogEvent.SPELL_AURA_REMOVED);
    const batch = Array.from({ length: 6 }, (_, i) =>
      aura(3000, LogEvent.SPELL_AURA_APPLIED, String(i + 1)));
    const penance = spend("47540", 4114);
    const grant = aura(4114);
    const u = makeUnit(actor, {
      spec: CombatUnitSpec.Priest_Discipline,
      class: CombatUnitClass.Priest,
      info: { talents: [{ id1: 82593, id2: 103722, count: 1 }], pvpTalents: [] },
      spellCastEvents: withTrigger ? [cast, penance] : [cast],
      auraEvents: [end, ...batch, grant],
    });
    const combat = { startTime: start, endTime: start + 20000, units: { [actor]: u } } as unknown as AtomicArenaCombat;
    const read = (id = "17") => buildIdentityProbe(combat,u)(id,start+14021,undefined,"press-identity",start,{
      state: "ready-modeled", pressMs: start + 3000, readyMs: null,
    });
    return { read, u, grant, end, penance, cast, combat };
  }
  const good = sample();
  expect(good.read()).toMatchObject({
    state: "restricted", code: "override-active",
    refs: expect.arrayContaining([good.end,good.penance,good.grant].map(e => "L"+e.logLine.lineIndex)),
  });
  expect(good.read("1253593")?.code).not.toBe("override-active");
  expect(sample(false).read()?.code).not.toBe("override-active");
  const repeated = sample();
  repeated.u.auraEvents.push(aura(5000, LogEvent.SPELL_AURA_REFRESH, "1253593") as typeof repeated.u.auraEvents[number]);
  expect(repeated.read()?.code).not.toBe("override-active");
  for (const event of [LogEvent.SPELL_AURA_REFRESH, LogEvent.SPELL_AURA_APPLIED]) {
    const again = sample();
    again.u.auraEvents.push(aura(4500,event) as typeof again.u.auraEvents[number]);
    expect(again.read()?.code).not.toBe("override-active");
  }
  const secondBatch = sample();
  for (let i=0; i<6; ++i) {
    secondBatch.u.auraEvents.push(aura(4114, LogEvent.SPELL_AURA_APPLIED, String(i+10)) as typeof secondBatch.u.auraEvents[number]);
  }
  expect(secondBatch.read()?.code).not.toBe("override-active");
  const delivered = sample();
  delivered.combat.units[ally] = makeUnit(ally, {
    auraEvents: [aura(4300, LogEvent.SPELL_AURA_APPLIED, "1253593", ally)],
  });
  expect(delivered.read()?.code).not.toBe("override-active");
  const duplicate = sample();
  duplicate.u.spellCastEvents.splice(1, 0, duplicate.cast as typeof duplicate.u.spellCastEvents[number]);
  expect(duplicate.read()?.code).not.toBe("override-active");
  const reversed = sample();
  reversed.end.logLine.lineIndex = reversed.cast.logLine.lineIndex - 1;
  expect(reversed.read()?.code).not.toBe("override-active");
  const expired = sample();
  const distant = { ...expired.combat, endTime: start + 45000 };
  expect(buildIdentityProbe(distant,expired.u)("17",start+34114,undefined,"press-identity",start,{
    state:"ready-modeled", pressMs:start+3000, readyMs:null,
  })?.code).not.toBe("override-active");
  const foreign = sample();
  foreign.end.srcUnitId = ally;
  expect(foreign.read()?.code).not.toBe("override-active");
});

it("共享消费已确认，两层新授权只在账本恢复后允许条件施放", () => {
  const prior = spend("17", 11000);
  const gain = aura(14500);
  const top = { ...aura(15600, LogEvent.SPELL_AURA_APPLIED_DOSE), amount: 2 };
  const run = (rows: Aura[], effects: Aura[] = [], ms = 22000) =>
    probe(rows, effects, "1253593", [prior])(ms, 0, "1253593", 11000);
  expect(run([gain,top])).toMatchObject({state:"supported",code:"identity-replay"});
  expect(run([top])?.state).not.toBe("supported");
  expect(run([gain,top],[],15602)?.state).not.toBe("supported");
  expect(run([gain,top],[],45000)?.state).not.toBe("supported");
  expect(run([gain,top,aura(22000,LogEvent.SPELL_AURA_REMOVED)])?.state).not.toBe("supported");
  expect(run([gain,top],[aura(15900,LogEvent.SPELL_AURA_APPLIED,"1253593",ally)])?.state).not.toBe("supported");
});

it("普通盾读取上一笔虚空盾，估算恢复后重新核验，不能用急速模型硬挡", () => {
  const base = spend("17",3000), upgraded = spend("1253593",11000);
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Priest_Discipline, class: CombatUnitClass.Priest,
    info: {talents:[{id1:82593,id2:103722,count:1}],pvpTalents:[]},
    spellCastEvents:[base,upgraded],
  });
  const combat = {startTime:start,endTime:start+60000,units:{[actor]:u}} as unknown as AtomicArenaCombat;
  const read = buildActionCooldown(combat,u,()=>start);
  const at = start+15000;
  expect(read("17",at,undefined,u.spellCastEvents[0])).toMatchObject({state:"unknown",code:"early-return-unverified",
    refs:expect.arrayContaining(["shared:17",actor+"@"+(start+11000)+"/1253593","L"+upgraded.logLine.lineIndex])});
  const ready = read.expandedReadyMs("17",at);
  expect(ready).toBeGreaterThan(at);
  expect(read("17",ready!,undefined,u.spellCastEvents[0])).toMatchObject({state:"supported",code:"identity-replay"});
  expect(buildActionCooldown(combat,u,()=>start+12000)("17",at,undefined,u.spellCastEvents[0]).code).toBe("press-identity");
});

it("共享恢复引用只写实际消费形态，未来恢复不伪装成成功事件", () => {
  const base = spend("17",3000), upgraded = spend("1253593",11000);
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Priest_Discipline, class: CombatUnitClass.Priest,
    info: {talents:[{id1:82593,id2:103722,count:1}],pvpTalents:[]},
    spellCastEvents:[base,upgraded],
  });
  const combat = {startTime:start,endTime:start+60000,units:{[actor]:u}} as unknown as AtomicArenaCombat;
  const read = buildActionCooldown(combat,u,()=>start);
  const ready = read.expandedReadyMs("17",start+15000)!;
  for (const ms of [start+15000,ready]) {
    const {refs} = read("17",ms,undefined,u.spellCastEvents[0]);
    expect(refs).toContain(actor+"@"+(start+11000)+"/1253593");
    expect(refs).not.toContain(actor+"@"+(start+11000)+"/17");
    if (ms < ready) expect(refs).not.toContain(actor+"@"+ready+"/17");
  }
});

it("掠食者尾迹的消费能排除尚在固定计时中的恶魔追击，压缩或缺行时不继承", () => {
  const spec = CombatUnitSpec.DemonHunter_Havoc;
  const node = Number(Object.keys(nodeMaps[Number(spec)]!.classNodeMap!)[0]);
  const base = spend("1246167",3000), alternate = spend("1259431",330000);
  const u = makeUnit(actor, {
    spec,info:{talents:[{id1:node,id2:0,count:1}],pvpTalents:[]},
    spellCastEvents:[base,alternate],
  });
  const combat = { startTime:start,endTime:start+370000,units:{[actor]:u} } as unknown as AtomicArenaCombat;
  const read = () => buildActionCooldown(combat,u,()=>start)("1246167",start+331000,undefined,u.spellCastEvents[0]);
  expect(read()).toMatchObject({code:"fixed-recharge",state:"restricted",
    refs:expect.arrayContaining([actor+"@"+(start+330000)+"/1259431"])});
  expect(buildIdentityProbe(combat,u,()=>true).sharedSpend("1246167",start+331000,start+330000,start)).toBeUndefined();
  delete u.spellCastEvents[1].logLine.lineIndex;
  expect(read().code).toBe("press-identity");
});

it("计时已恢复但在读条中可能出现新形态时，不能直接放行升级盾", () => {
  const trigger = spend("8092",21900);
  trigger.logLine.event = LogEvent.SPELL_CAST_START;
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Priest_Discipline, class: CombatUnitClass.Priest,
    info: {talents:[{id1:82593,id2:103722,count:1}],pvpTalents:[]},
    spellCastEvents:[spend("1253593",3000),spend("17",11000)],
    castStartEvents:[trigger],
  });
  const combat = {startTime:start,endTime:start+60000,units:{[actor]:u}} as unknown as AtomicArenaCombat;
  const result = buildActionCooldown(combat,u,()=>start)("1253593",start+22000,undefined,u.spellCastEvents[0]);
  expect(result).toMatchObject({state:"unknown",code:"shared-form-unverified"});
});

it("直接传入的主账本也不能把掠食者尾迹成功写成原技能成功", () => {
  const spec = CombatUnitSpec.DemonHunter_Havoc;
  const node = Number(Object.keys(nodeMaps[Number(spec)]!.classNodeMap!)[0]);
  const u = makeUnit(actor, {
    spec,info:{talents:[{id1:node,id2:0,count:1}],pvpTalents:[]},
    spellCastEvents:[spend("1246167",3000),spend("1259431",130000)],
  });
  const combat = {startTime:start,endTime:start+370000,units:{[actor]:u}} as unknown as AtomicArenaCombat;
  const query = buildActionCooldown(combat,u,()=>start);
  const result = query("1246167",start+140000,{
    id:"1246167",name:"test",kind:"other",state:"on-cooldown-modeled",basis:"modeled",
    pressMs:start+130000,readyMs:start+220000,
  },u.spellCastEvents[0]);
  expect(result.state).toBe("restricted");
  expect(result.refs).toContain(actor+"@"+(start+130000)+"/1259431");
  expect(result.refs).not.toContain(actor+"@"+(start+130000)+"/1246167");
  expect(result.refs).toContain("modeled-ready:"+(start+220000));
});
