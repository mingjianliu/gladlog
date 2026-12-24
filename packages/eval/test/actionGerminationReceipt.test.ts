import { ensureAnalysisData } from "@gladlog/analysis";
import { parseLine } from "@gladlog/parser";
import { CombatUnitSpec, type ICombatUnit } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeUnit } from "../../analysis/test/ported/testHelpers";
import { areaReceipt } from "../scripts/roundState/actionAreaReceipt";
import { traceSummary, traceView } from "../scripts/roundState/mechanismReviewTrace";

beforeAll(async () => { await ensureAnalysisData(); });

const actor = "Player-1", target = "Player-2", selected = "Player-3";
const success = "SPELL_CAST_SUCCESS", applied = "SPELL_AURA_APPLIED";
const line = (ms: number, event: string, dest: string, spell: string, cost = 0, src = actor) =>
  `1/1/1970 00:00:0${(ms / 1000).toFixed(3)}+0  ${event},${src},A,0,0,${dest},B,0,0,${spell},X,8,` +
  (event === success ? `${src},0000000000000000,500,600,351,4258,1031,2920,0,0,0,8000,10000,${cost},-2038.41,6666.87,0,1.1882,344` : "BUFF");

function batch(old = selected) {
  return [
    line(500, success, target, "18562", 3500),
    line(600, applied, actor, "114108"),
    line(1999, success, old, "155777"),
    line(2000, "SPELL_AURA_REMOVED", actor, "114108"),
    line(2000, success, target, "155777"),
    line(2001, success, target, "774", 4725),
    line(2001, applied, old, "155777"),
    line(2099, applied, target, "155777"),
  ];
}

function fixture(rawLines = batch(), until = 2101, old = selected, talents = true) {
  const rows = rawLines.map((text, lineIndex) => {
    const p = parseLine(text)!;
    return { spellId: p.params[8], srcUnitId: p.params[0], destUnitId: p.params[4], timestamp: p.timestamp,
      auraType: "BUFF", logLine: { lineIndex, event: p.eventName, timestamp: p.timestamp },
      powerCosts: p.castCosts?.map(c => ({ type: c.powerType, cost: c.cost })) };
  });
  const team = [actor, target, selected].map(id => ({
    ...makeUnit(id), spec: CombatUnitSpec.Druid_Restoration,
    info: { talents: [{ id1: 82065, id2: 103121, count: 1 },
      ...(talents ? [{ id1: 82059, id2: 103113, count: 1 }] : [])] },
    spellCastEvents: rows.filter(r => r.srcUnitId === id && r.logLine.event === success),
    auraEvents: rows.filter(r => r.destUnitId === id && r.logLine.event.startsWith("SPELL_AURA")),
  }) as unknown as ICombatUnit);
  const evidence = { level: "observed", source: "spell-cast-success", reason: "logged", refs: ["L2"] };
  const press = { actorId: actor, spellId: "155777", line: 2, atMs: 1999, selectedTargetId: old, evidence };
  const read = (actual = [press]) => areaReceipt(press.spellId, team[0], team[1], actual, until, team, rawLines);
  return { press, evidence, team, read, until, rawLines };
}

it("only records the delivered buff, preserving the retained target and time", () => {
  for (const old of [selected, "Pet-0-1-2-3-417-001"]) {
    const { press, read, team, rawLines } = fixture(batch(old), 2100, old);
    expect(read()).toMatchObject({ pressLine: 2, atMs: 2099, line: 7, spellId: "155777",
      germination: { selected: old, recipient: target, originLine: 0, grantLine: 1, spentLine: 3,
        castLine: 4, companionLine: 5, selectedAuraLine: 6 } });
    expect(press.selectedTargetId).toBe(old);
    expect(read([])).toBeUndefined();
    expect(read([press, press])).toBeUndefined();
    expect(read([{ ...press, selectedTargetId: target }])).toBeUndefined();
    expect(areaReceipt("774", team[0], team[1], [press], 2100, team, rawLines)).toBeUndefined();
    expect(areaReceipt("155777", team[0], team[1], [press], 2100, team)).toBeUndefined();
  }
  expect(fixture(batch(), 2099).read()).toBeUndefined();
  const same = batch();
  same[5] = line(2000, success, target, "774", 4725);
  same[6] = line(2000, applied, selected, "155777");
  same[7] = line(2000, applied, target, "155777");
  expect(fixture(same).read()?.line).toBe(7);
  [same[5], same[7]] = [same[7], same[5]];
  expect(fixture(same).read()).toBeUndefined();
  expect(fixture(batch(), 2101, selected, false).read()).toBeUndefined();
});

it("rejects a fee alone, competing parents, refresh, replay, late or foreign evidence", () => {
  for (const edit of [
    (r: string[]) => { r[7] = line(2100, applied, target, "155777"); },
    (r: string[]) => { r[7] = line(2002, "SPELL_AURA_REFRESH", target, "155777"); },
    (r: string[]) => { r[7] = line(2002, applied, target, "155777", 0, selected); },
    (r: string[]) => { r[7] = line(2002, applied, target, "774"); },
    (r: string[]) => { r[6] = line(2001, applied, actor, "155777"); },
    (r: string[]) => { r[4] = line(2000, success, actor, "155777"); },
    (r: string[]) => { r[5] = line(2001, success, actor, "774", 4725); },
    (r: string[]) => { r[5] = line(2001, success, target, "774"); },
    (r: string[]) => { r[5] = line(2006, success, target, "774", 4725); },
    (r: string[]) => { r[3] = line(2000, "SPELL_AURA_REMOVED", actor, "1301989"); },
    (r: string[]) => { r.splice(6, 0, line(2001, "SPELL_AURA_REMOVED", actor, "1301989")); },
    (r: string[]) => { r.splice(6, 0, line(2001, "UNIT_DIED", target, "0")); },
    (r: string[]) => { r.splice(6, 0, line(2000, applied, actor, "1")); },
    (r: string[]) => { r.splice(6, 0, r[5]); },
    (r: string[]) => { r.push(r[7]); },
    (r: string[]) => { r.push(line(2099, applied, target, "774")); },
    (r: string[]) => { for (let i = 1; i <= 5; i++) r.push(line(2099, applied, target, String(i))); },
  ]) {
    const rows = batch();
    edit(rows);
    expect(fixture(rows).read(), String(edit)).toBeUndefined();
  }
});

it("rebuilds the batch from the original team and detects a changed companion line", () => {
  const { read, press, evidence, until, rawLines, team } = fixture();
  const receipt = read()!;
  expect(receipt).toBeDefined();
  const option = { actorId: actor, targetId: target, spellId: "155777", kind: "heal",
    status: "observed", snapshotMs: null, constraints: [], firstEvidenceMs: 1999,
    firstObservedMs: 1999, evidence, areaReceipt: receipt };
  const view = { start: 0, key: "test", identity: "test", owner: actor, samples: [], observations: [], findings: [],
    alternatives: { startMs: 0, endMs: until, windows: [{ fromMs: 1999, anchorMs: 2000, toMs: until,
      cause: "crisis", targetId: target, evidence: { refs: [] }, actual: [press], options: [option] }] },
  } as unknown as Parameters<typeof traceView>[0];
  function run(friends: ICombatUnit[]) {
    const summary = traceSummary();
    traceView(view, { rawLines, units: Object.fromEntries(team.map(u => [u.id, u])),
      end: until, teams: { friends, enemies: [] } }, summary);
    return summary.failures;
  }
  expect(run(team)).toEqual({});
  expect(run(team.slice(1))["area-binding"]).toBe(1);
  const options = view.alternatives.windows[0].options;
  options.push(options[0]);
  expect(run(team)["germination-batch"]).toBe(1);
  options.pop();
  Object.assign(receipt.germination!, { companionLine: 4 });
  expect(run(team)["area-binding"]).toBe(1);
});

const mist = "SPELL_PERIODIC_HEAL";
const firstTick = (ms: number, dest: string, id: string) =>
  line(ms, mist, dest, id).replace(/,BUFF$/,
    `,${dest},0000000000000000,500,600,351,4258,1031,2920,0,0,0,8000,10000,0,-2038.41,6666.87,0,1.1882,344,1000,1000,0,0,nil`);
function mixedBatch() {
  return [
    line(500, success, selected, "18562", 3500),
    line(600, applied, actor, "114108"),
    line(1999, applied, actor, "155777"),
    firstTick(1999, actor, "155777"),
    line(1999, success, actor, "155777"),
    line(1999, "SPELL_AURA_REMOVED", actor, "114108"),
    line(2000, success, selected, "774", 4725),
    line(2000, applied, target, "774"),
    firstTick(2000, target, "774"),
    line(2000, applied, selected, "774"),
    firstTick(2000, selected, "774"),
    line(2101, success, target, "18562"),
  ];
}

function mixed(rows = mixedBatch(), until = 2101, talents = true) {
  const {team} = fixture(rows,until,selected,talents);
  const presses = [
    { actorId:actor,spellId:"155777",line:4,atMs:1999,selectedTargetId:actor },
    { actorId:actor,spellId:"774",line:6,atMs:2000,selectedTargetId:selected },
  ];
  return {presses,team, read:(p=presses)=>areaReceipt("774",team[0],team[1],p,until,team,rows)};
}

it("credits the extra Rejuvenation application in a split Archdruid batch, retaining both recorded targets",()=>{
  const {read,presses}=mixed();
  expect(read()).toEqual({pressLine:6,line:7,atMs:2000,spellId:"774",event:applied});
  expect(presses.map(p=>p.selectedTargetId)).toEqual([actor,selected]);
  expect(read(presses.slice(1))).toBeUndefined();
  expect(read([...presses, presses[1]])).toBeUndefined();
  expect(read([{ ...presses[0], selectedTargetId:target }, presses[1]])).toBeUndefined();
  expect(read([presses[0], { ...presses[1], selectedTargetId:target }])).toBeUndefined();
  expect(mixed(mixedBatch(),2000).read()).toBeUndefined();
  expect(mixed(mixedBatch(),2101,false).read()).toBeUndefined();
});

it("rejects old ticks, other sources, repeated grants, and competing copies in mixed batches",()=>{
  for(const change of [
    (rows:string[])=>{rows[7]=line(2000,applied,target,"155777")},
    (rows:string[])=>{rows[7]=line(2000,"SPELL_AURA_REFRESH",target,"774")},
    (rows:string[])=>{rows[7]=line(2000,applied,target,"774",0,selected)},
    (rows:string[])=>{rows[9]=line(2000,applied,target,"774")},
    (rows:string[])=>{rows[4]=line(1999,success,target,"155777")},
    (rows:string[])=>{rows[5]=line(1999,"SPELL_AURA_REMOVED",actor,"114108",0,target)},
    (rows:string[])=>{rows[6]=line(2000,success,selected,"774",0)},
    (rows:string[])=>{rows[8]=firstTick(2000,selected,"774")},
    (rows:string[])=>{rows[8]=line(2000,mist,target,"774")},
    (rows:string[])=>{rows[10]=firstTick(2001,selected,"774")},
    (rows:string[])=>{rows.splice(10,0,line(2000,success,actor,"8936"))},
    (rows:string[])=>{rows.splice(10,0,line(2000,applied,actor,"114108"))},
    (rows:string[])=>{rows.splice(10,0,line(2000,applied,actor,"1301989"))},
    (rows:string[])=>{rows.splice(10,0,line(2000,"UNIT_DIED",target,"0"))},
    (rows:string[])=>{rows.splice(10,0,line(2000,applied,target,"774"))},
    (rows:string[])=>{rows.splice(10,0,line(2000,success,target,"774",4725))},
  ]) {
    const rows=mixedBatch();
    change(rows);
    expect(mixed(rows).read()).toBeUndefined();
  }
});
