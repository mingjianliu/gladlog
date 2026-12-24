import { ensureAnalysisData } from "@gladlog/analysis";
import routes from "@gladlog/analysis/src/actionWindows/actionAreaReceipts.json";
import { allyTargetKind } from "@gladlog/analysis/src/data/spellAllyTargetKind";
import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, CombatUnitPowerType, CombatUnitSpec, type IAuraEvent, type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { type AreaPress, areaReceipt } from "../scripts/roundState/actionAreaReceipt";
import { observedPress } from "../scripts/roundState/alternatives";
import { traceSummary, traceView } from "../scripts/roundState/mechanismReviewTrace";

const p = { actorId: "a", spellId: "64843", atMs: 1000, line: 10 };
const heal = {
  srcUnitId: "a", destUnitId: "b", timestamp: 1100, spellId: "64844",
  logLine: { lineIndex: 11, event: LogEvent.SPELL_HEAL },
};
const read = (r = heal, until = 1101, duplicate = false) =>
  areaReceipt(p.spellId, {
    id: "a", healOut: [r], spellCastEvents: duplicate ? [{
      srcUnitId: "a", spellId: p.spellId, timestamp: 1050, logLine: { lineIndex: 12 },
    }] : [],
  } as unknown as ICombatUnit, { id: "b" } as ICombatUnit, [p], until, []);

it("requires a single matching source, child spell and actual ally before the deadline", () => {
  expect(read()).toEqual({
    pressLine: 10, line: 11, atMs: 1100, spellId: "64844", event: "SPELL_HEAL",
  });
  expect(read(heal, 1100)).toBeUndefined();
  expect(read(heal, 1200, true)).toBeUndefined();
  for (const change of [
    { srcUnitId: "x" }, { destUnitId: "x" }, { timestamp: 999 },
    { timestamp: 1101 }, { spellId: "64843" },
    { logLine: { lineIndex: 10, event: LogEvent.SPELL_HEAL } },
    { logLine: { lineIndex: 11, event: LogEvent.SPELL_PERIODIC_HEAL } },
  ]) expect(read({ ...heal, ...change }, 1200)).toBeUndefined();
});

it("accepts a new team buff and excludes a refresh or any unsupported selector", () => {
  const actor = { id: "a", spellCastEvents: [] } as unknown as ICombatUnit;
  const use = (event: LogEvent, spellId = "97462") =>
    areaReceipt(spellId, actor, {
      id: "b", auraEvents: [{ ...heal, spellId: "97463", logLine: { event, lineIndex: 0 } }],
    } as unknown as ICombatUnit, [{ ...p, spellId }], 1101, []);
  expect(use(LogEvent.SPELL_AURA_APPLIED)?.line).toBe(0);
  expect(use(LogEvent.SPELL_AURA_REFRESH)).toBeUndefined();
  expect(use(LogEvent.SPELL_AURA_APPLIED, "2061")).toBeUndefined();
});

it("binds direct Radiance splash and the immediate Ascendance split only to real casts", () => {
  function receipt(button: string, effect: string, opts: {
    offset?: number;
    other?: string;
    noAura?: boolean;
    noPress?: boolean;
    extraAura?: boolean;
    refreshOnly?: boolean;
    recipient?: string;
  } = {}) {
    const press = { ...p, spellId: button };
    const cast = {
      srcUnitId: "a", destUnitId: "c", spellId: button, timestamp: p.atMs,
      logLine: { lineIndex: p.line, event: LogEvent.SPELL_CAST_SUCCESS },
    };
    const applied = {
      ...cast, destUnitId: "a", auraType: "BUFF",
      logLine: { lineIndex: 8, event: opts.refreshOnly ? LogEvent.SPELL_AURA_REFRESH : LogEvent.SPELL_AURA_APPLIED },
    };
    return areaReceipt(button, {
      id: "a",
      spellCastEvents: [
        cast, ...(opts.other ? [{ ...cast, spellId: opts.other, logLine: { ...cast.logLine, lineIndex: 7 } }] : []),
      ],
      auraEvents: [
        ...(opts.noAura ? [] : [applied]),
        ...(opts.extraAura ? [{ ...applied, timestamp: 999 }] : []),
      ],
      healOut: [{ ...heal, spellId: effect, timestamp: p.atMs + (opts.offset ?? 0) }],
    } as unknown as ICombatUnit, { id: opts.recipient ?? "b" } as ICombatUnit,
    opts.noPress ? [] : [press], 1200, []);
  }
  for (const [button, effect] of [["194509", "194509"], ["114052", "294020"], ["1237885", "1238467"]] as const) {
    expect(receipt(button, effect)).toMatchObject({ pressLine: 10, line: 11, atMs: 1000 });
    expect(receipt(button, effect, { offset: 100 })?.atMs).toBe(1100);
    for (const opts of [
      { offset: -1 }, { offset: 101 }, { other: button }, { noPress: true },
      { recipient: "c" }, { recipient: "a" },
    ]) expect(receipt(button, effect, opts)).toBeUndefined();
  }
  expect(receipt("194509", "194509", { other: "472433" })).toBeUndefined();
  expect(receipt("114052", "294020", { noAura: true })).toBeUndefined();
  expect(receipt("114052", "294020", { extraAura: true })).toBeUndefined();
  expect(receipt("114052", "294020", { refreshOnly: true })).toBeUndefined();
  expect(receipt("114052", "114083")).toBeUndefined();
});

it("does not count a secondary Serenity heal as a direct cast on that ally", () => {
  const press = { ...p, spellId: "2050", selectedTargetId: "c" };
  const cast = {
    ...heal, spellId: press.spellId, destUnitId: "c", timestamp: p.atMs,
    logLine: { lineIndex: press.line, event: LogEvent.SPELL_CAST_SUCCESS },
  };
  const main = {
    ...heal, spellId: press.spellId, destUnitId: "c",
    logLine: { lineIndex: 12, event: LogEvent.SPELL_HEAL },
  };
  const option = { actorId: "a", targetId: "b", kind: "heal" as const, spellId: "2050" };
  expect(observedPress({ ...option, targetId: "c" }, [press])).toBe(press);
  expect(observedPress(option, [press])).toBeUndefined();
  expect(areaReceipt(press.spellId, {
    id: "a", spellCastEvents: [cast],
    healOut: [{ ...heal, spellId: "1250581" }, main],
  } as unknown as ICombatUnit, { id: "b" } as ICombatUnit, [press], 1101, [])).toBeUndefined();
});

it("requires the same spell for a unit button with a reviewed group effect", () => {
  for (const [button, [effect]] of Object.entries(routes))
    if (allyTargetKind(button) === "unit") expect(effect).toBe(button);
});

const owner = "Player-1", friend = "Player-2", other = "Player-3";
const totem = "Creature-0-4220-572-5837-53006-0000138A68";
const linkRow = (time: string, event: string, src: string, dest: string, id: string) =>
  `1/1/1970 00:00:0${time}+0  ${event},${src},"src",0x511,0x0,${dest},"dst",0x10,0x0,${id},"spell",8,BUFF`;

beforeAll(ensureAnalysisData);

function wildGrowth() {
  const id = "48438", nil = "0000000000000000";
  const prior = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, 2000, owner, friend, "BUFF") as IAuraEvent;
  const applied = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, 3001, owner, other, "BUFF") as IAuraEvent;
  const hit = makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, id, 3001, owner, friend, "BUFF") as IAuraEvent;
  const start = makeSpellCastEvent(id, 3000, nil, "", owner) as ISpellEvent;
  const input = makeSpellCastEvent(id, 3000, nil, "", owner) as ISpellEvent;
  start.logLine.event = LogEvent.SPELL_CAST_START;
  input.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: 10925 }];
  [prior, start, input, applied, hit].forEach((r, i) => { r.logLine.lineIndex = i; });
  const a = makeUnit(owner,{ spec: CombatUnitSpec.Druid_Restoration, auraEvents: [], spellCastEvents: [input], castStartEvents: [start] });
  const b = makeUnit(friend,{ auraEvents: [prior,hit] });
  const c = makeUnit(other,{ auraEvents: [applied] });
  const rows = [
    linkRow("2.000", "SPELL_AURA_APPLIED", owner, friend, id),
    linkRow("3.000", "SPELL_CAST_START", owner, nil, id),
    linkRow("3.000", "SPELL_CAST_SUCCESS", owner, nil, id).replace(/,BUFF$/, "") +
      `,${owner},${nil},1000,1000,0,0,0,0,0,0,0,262500,262500,10925,1.0,-1.0,0,1.0,70`,
    linkRow("3.001", "SPELL_AURA_APPLIED", owner, other, id),
    linkRow("3.001", "SPELL_AURA_REFRESH", owner, friend, id),
  ];
  const press: AreaPress = { actorId: owner, spellId: id, atMs: 3000, line: 2, selectedTargetId: null };
  const combat = { rawLines: rows, startTime: 1000, endTime: 4000, units: { [owner]: a,[friend]: b,[other]: c } } as unknown as AtomicArenaCombat;
  return { rows, a, b, c, combat, press, hit, prior, input,
    read: (until = 3200, review = true) =>
      areaReceipt(id, a, b, [press], until, [a,b,c], rows, review ? combat : undefined) };
}

it("recognizes a historical Wild Growth refresh through the paid start and a separate allied application", () => {
  const f = wildGrowth();
  expect(f.read()).toEqual({
    pressLine: 2, line: 4, atMs: 3001, event: "SPELL_AURA_REFRESH", spellId: "48438",
    refresh: { priorLine: 0, priorMs: 2000, peerLine: 3, peerMs: 3001, peerId: other,
      anchorLine: 1, anchorMs: 3000, anchorEvent: "SPELL_CAST_START" },
  });
  expect(f.read(3200,false)).toBeUndefined();
  expect(f.press.selectedTargetId).toBeNull();
});

it("requires a closed review interval and rejects altered rows, ambiguous parents, prior refreshes and restatements", () => {
  expect(wildGrowth().read(3101)).toBeUndefined();
  for (const edit of [
    (f: ReturnType<typeof wildGrowth>) => { f.input.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: 0 }]; },
    (f: ReturnType<typeof wildGrowth>) => { f.press.selectedTargetId = other; },
    (f: ReturnType<typeof wildGrowth>) => { f.prior.logLine.event = LogEvent.SPELL_AURA_REFRESH; },
    (f: ReturnType<typeof wildGrowth>) => { f.rows[4] = f.rows[4]!.replace(friend,other); },
    (f: ReturnType<typeof wildGrowth>) => { f.c.auraEvents.length = 0; },
    (f: ReturnType<typeof wildGrowth>) => { f.a.spellCastEvents.push({ ...f.input, spellId: "33786",
      logLine: { ...f.input.logLine, lineIndex: 19 } }); },
    (f: ReturnType<typeof wildGrowth>) => { f.b.auraEvents.push(...Array.from({length:6},(_, i) =>
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED,String(100+i),3002,owner,friend,"BUFF") as IAuraEvent)); },
    (f: ReturnType<typeof wildGrowth>) => { f.b.auraEvents.push({ ...f.hit,logLine: { ...f.hit.logLine,lineIndex: 26 } }); },
  ]) {
    const f = wildGrowth();
    edit(f);
    expect(f.read()).toBeUndefined();
  }
});

it("closes the full receipt batch across duplicates, reversed time and life transitions", () => {
  const f = wildGrowth();
  f.hit.timestamp = f.hit.logLine.timestamp = 3100;
  f.c.auraEvents[0]!.timestamp = f.c.auraEvents[0]!.logLine.timestamp = 3100;
  f.rows[3] = linkRow("3.100", "SPELL_AURA_APPLIED", owner, other, "48438");
  f.rows[4] = linkRow("3.100", "SPELL_AURA_REFRESH", owner, friend, "48438");
  expect(f.read(3300)?.line).toBe(4);
  f.rows.push(linkRow("3.101", "SPELL_AURA_REFRESH", owner, friend, "48438"));
  expect(f.read(3300)).toBeUndefined();

  const peer = wildGrowth();
  peer.rows.push(linkRow("3.003", "SPELL_AURA_REMOVED", owner, other, "48438"));
  expect(peer.read()).toBeUndefined();

  const backwards = wildGrowth();
  backwards.c.auraEvents[0]!.timestamp = backwards.c.auraEvents[0]!.logLine.timestamp = 3002;
  backwards.rows[3] = linkRow("3.002", "SPELL_AURA_APPLIED", owner, other, "48438");
  expect(backwards.read()).toBeUndefined();

  for (const [subject, event] of [[friend, "UNIT_DIED"], [owner, "UNIT_DESTROYED"], [other, "SPELL_RESURRECT"]]) {
    const life = wildGrowth();
    // The boundary is in the raw batch even when absent from aura rows.
    life.rows.push(linkRow("3.001", event!, owner, subject!, "0"));
    expect(life.read()).toBeUndefined();
  }
});

it("binds an adjacent self application before the Wild Growth start only in physical and time order", () => {
  const f = wildGrowth();
  const aura = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "48438", 3000, owner, owner, "BUFF") as IAuraEvent;
  aura.logLine.lineIndex = 1;
  f.a.auraEvents.push(aura);
  f.a.castStartEvents![0]!.logLine.lineIndex = 2;
  f.input.logLine.lineIndex = 3;
  f.press.line = 3;
  f.hit.logLine.lineIndex = 5;
  f.c.auraEvents.length = 0;
  f.rows[3] = linkRow("3.001", "SPELL_PERIODIC_HEAL", owner, other, "48438");
  f.rows.splice(1, 0, linkRow("3.000", "SPELL_AURA_APPLIED", owner, owner, "48438"));
  expect(f.read()?.refresh).toMatchObject({ peerId: owner, peerLine: 1, anchorLine: 2 });
  const start = f.a.castStartEvents![0]!;
  start.timestamp = start.logLine.timestamp = 2999;
  f.rows[2] = linkRow("2.999", "SPELL_CAST_START", owner, "0000000000000000", "48438");
  expect(f.read()).toBeUndefined();
});

it("binds Void Shield only after its own carrier is consumed", () => {
  const id = "1253593", carrier = "1253591", nil = "0000000000000000";
  const stamp = "1/1/1970 00:00:01.000+0";
  const original = [
    stamp + "  ARENA_MATCH_START,572,42,3v3,0",
    stamp + "  COMBATANT_INFO," + owner + ",0,0",
    stamp + "  COMBATANT_INFO," + friend + ",0,0",
    stamp + "  COMBATANT_INFO," + other + ",0,0",
    linkRow("2.000", "SPELL_AURA_APPLIED", owner, friend, id),
    linkRow("3.000", "SPELL_AURA_APPLIED", owner, owner, carrier),
    linkRow("4.000", "SPELL_AURA_APPLIED", owner, owner, id),
    linkRow("4.000", "SPELL_CAST_SUCCESS", owner, nil, id).replace(/,BUFF$/, "") +
      `,${owner},${nil},1000,1000,0,0,0,0,0,0,0,262500,262500,6500,1.0,-1.0,0,1.0,70`,
    linkRow("4.000", "SPELL_AURA_REMOVED", owner, owner, carrier),
    linkRow("4.001", "SPELL_AURA_APPLIED", owner, other, id),
    linkRow("4.001", "SPELL_AURA_REFRESH", owner, friend, id),
  ];
  function bind(lines: string[], until = 4400) {
    const rows = lines.slice(4).map((text, i) => {
      const raw = parseLine(text)!;
      return {
        srcUnitId: raw.params[0], destUnitId: raw.params[4], spellId: raw.params[8],
        timestamp: raw.timestamp, auraType: "BUFF",
        logLine: { event: raw.eventName, timestamp: raw.timestamp, lineIndex: i + 4 },
        powerCosts: raw.castCosts?.map(c => ({ type: c.powerType, cost: c.cost })),
      };
    });
    const a = makeUnit(owner, {
      spec: CombatUnitSpec.Priest_Discipline,
      info: { teamId: "0", talents: [{ id1: 82593, id2: 103722, count: 1 }], pvpTalents: [] },
      spellCastEvents: [rows[3]!],
      auraEvents: rows.filter(r => r.destUnitId === owner),
    });
    const b = makeUnit(friend,{ info: { teamId: "0" }, auraEvents: rows.filter(r => r.destUnitId === friend) });
    const c = makeUnit(other,{ info: { teamId: "0" }, auraEvents: rows.filter(r => r.destUnitId === other) });
    const combat = { rawLines: lines, startTime: 1000, endTime: 5000,
      units: { [owner]: a, [friend]: b, [other]: c } } as unknown as AtomicArenaCombat;
    const press = { actorId: owner, atMs: 4000, spellId: id, line: 7, selectedTargetId: null };
    return areaReceipt(id,a,b,[press],until,[a,b,c],lines,combat);
  }
  expect(bind(original)?.refresh).toMatchObject({ anchorLine: 8, anchorEvent: "SPELL_AURA_REMOVED", peerLine: 9 });
  expect(bind(original,4150)).toBeUndefined();
  const early = [...original];
  early[8] = original[9]!.replace("4.001", "4.000");
  early[9] = original[8]!;
  expect(bind(early)).toBeUndefined();
  const restated = [...original];
  restated[8] = restated[8]!.replace("4.000", "4.005");
  restated[9] = restated[9]!.replace("4.001", "4.005");
  restated[10] = restated[10]!.replace("4.001", "4.005");
  for (let i = 0; i < 6; i++) restated.push(linkRow("4.006", "SPELL_AURA_APPLIED", owner, owner, String(100+i)));
  expect(bind(restated)).toBeUndefined();
});

it("rebuilds the refresh from raw rows and rejects a forged or duplicated delivery", () => {
  const f = wildGrowth();
  const receipt = f.read()!;
  const evidence = { level: "observed", source: "spell-cast-success", reason: "logged", refs: ["L2"] };
  const option = {
    actorId: owner, targetId: friend, spellId: "48438", kind: "heal", status: "observed",
    snapshotMs: null, constraints: [], firstEvidenceMs: 3000, firstObservedMs: 3000, evidence,
    areaReceipt: receipt,
  };
  const view = {
    start: 1000, key: "test", identity: "test", owner,
    samples: [], observations: [], findings: [],
    alternatives: { startMs: 1000, endMs: 3200, windows: [{
      fromMs: 2900, anchorMs: 3000, toMs: 3200, cause: "crisis", targetId: friend,
      evidence: { refs: [] }, actual: [{ ...f.press, evidence }], options: [option],
    }] },
  } as unknown as Parameters<typeof traceView>[0];
  function run() {
    const summary = traceSummary();
    traceView(view, { rawLines: f.rows, combat: f.combat, units: f.combat.units,
      end: 3200, teams: { friends: [f.a,f.b,f.c], enemies: [] } }, summary);
    return summary.failures;
  }
  expect(run()).toEqual({});
  view.alternatives.windows[0].options.push(view.alternatives.windows[0].options[0]);
  expect(run()["area-refresh-batch"]).toBe(1);
  view.alternatives.windows[0].options.pop();
  receipt.refresh!.peerLine = 1;
  expect(run()["area-binding"]).toBe(1);
});

function linkCase() {
  const press = { actorId: owner, spellId: "98008", atMs: 1000, line: 0, selectedTargetId: null };
  const summon = linkRow("1.000", "SPELL_SUMMON", owner, totem, "98008");
  const application = linkRow("1.100", "SPELL_AURA_APPLIED", totem, friend, "325174");
  const lines = [
    linkRow("1.000", "SPELL_CAST_SUCCESS", owner, "0000000000000000", "98008"),
    summon, linkRow("1.050", "SPELL_CAST_SUCCESS", totem, friend, "325174"), application,
  ];
  const aura = { srcUnitId: totem, destUnitId: friend, timestamp: 1100, spellId: "325174", auraType: "BUFF",
    logLine: { timestamp: 1100, lineIndex: 3, event: LogEvent.SPELL_AURA_APPLIED } };
  const caster = { id: owner, auraEvents: [] } as unknown as ICombatUnit;
  const ally = { id: friend, auraEvents: [aura] } as unknown as ICombatUnit;
  const team = [caster, ally];
  const read = (until = 1101) => areaReceipt("98008", caster, ally, [press], until, team, lines);
  return { press, summon, application, lines, aura, caster, ally, team, read };
}

it("binds an empty Link cast to the exact totem and one new ally buff, never the other shaman", () => {
  const { read, lines, press, caster, ally, team, summon } = linkCase();
  const expected = { pressLine: 0, line: 3, atMs: 1100, event: "SPELL_AURA_APPLIED", spellId: "325174",
    summon: { line: 1, atMs: 1000, owner, creature: totem, recipient: friend } };
  expect(read()).toEqual(expected);
  expect(read(1100)).toBeUndefined();
  expect(areaReceipt("98008", caster, ally, [press], 1101, team)).toBeUndefined();
  expect(areaReceipt("98008", caster, ally, [], 1101, team, lines)).toBeUndefined();
  expect(areaReceipt("98008", caster, ally, [press, press], 1101, team, lines)).toBeUndefined();
  expect(areaReceipt("98008", caster, ally, [{ ...press, selectedTargetId: friend }], 1101, team, lines)).toBeUndefined();
  lines[2] = summon.replace(owner, other).replace("8A68", "8A69");
  expect(read()).toEqual(expected);
  lines[2] = summon.replace(owner, other);
  expect(read()).toBeUndefined();
  lines[1] = summon.replace("8A68", "8A69");
  expect(read()).toBeUndefined();
});

it("rejects ambiguous ownership, replays, clock faults and invalid Link delivery", () => {
  for (const change of [
    ({ team }) => { team.pop(); },
    ({ lines }) => { lines[0] = lines[0].replace("0000000000000000", friend); },
    ({ lines }) => { lines[0] = lines[0].replace(owner, other); },
    ({ lines }) => { lines[1] = lines[1].replace("53006", "53007"); },
    ({ lines }) => { lines[1] = lines[1].replace("98008", "62618"); },
    ({ lines }) => { lines[1] = lines[1].replace("1.000", "1.060"); },
    ({ lines }) => { lines[2] = lines[0]; },
    ({ lines }) => { lines[2] = lines[1].replace("8A68", "8A69"); },
    ({ lines }) => { lines[2] = linkRow("1.010", "UNIT_DIED", "nil", totem, "0"); },
    ({ lines }) => { lines[2] = linkRow("1.010", "UNIT_DESTROYED", "nil", friend, "0"); },
    ({ lines }) => { lines[2] = linkRow("1.010", "SPELL_RESURRECT", other, owner, "0"); },
    ({ lines }) => { lines[3] = lines[3].replace("APPLIED", "REFRESH"); },
    ({ lines }) => { lines[3] = lines[3].replace("8A68", "8A69"); },
    ({ lines }) => { lines[3] = lines[3].replace(friend, other); },
    ({ lines }) => { lines.push(lines[3]); },
    ({ lines, aura }) => { lines[3] = lines[3].replace("1.100", "1.101"); aura.timestamp = aura.logLine.timestamp = 1101; },
    ({ ally, aura }) => {
      for (let i = 0; i < 5; i++)
        ally.auraEvents.push({ ...aura, spellId: String(i) } as typeof ally.auraEvents[number]);
    },
  ] as ((c: ReturnType<typeof linkCase>) => void)[]) {
    const c = linkCase();
    change(c);
    expect(c.read(1200), String(change)).toBeUndefined();
  }
});

it("requires distinct raw lines even when the Link chain shares one millisecond", () => {
  const { lines, aura, read, summon } = linkCase();
  lines[2] = lines[2].replace("1.050", "1.000");
  lines[3] = lines[3].replace("1.100", "1.000");
  aura.timestamp = aura.logLine.timestamp = 1000;
  expect(read(1001)?.line).toBe(3);
  lines[1] = lines[2];
  lines[2] = summon;
  expect(read(1001)).toBeUndefined();
});

it("does not credit a previous totem GUID or a second cast for the same buff", () => {
  const { lines, aura, press, summon, read } = linkCase();
  lines.unshift(summon.replace("1.000", "0.100"));
  press.line++;
  aura.logLine.lineIndex++;
  expect(read()).toBeUndefined();
  lines[0] = lines[1].replace("1.000", "0.950");
  expect(read()).toBeUndefined();
  lines[0] = lines[1].replace("1.000", "0.899");
  expect(read()?.line).toBe(4);
});
