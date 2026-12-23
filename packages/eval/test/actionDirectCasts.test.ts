import { ensureAnalysisData } from "@gladlog/analysis";
import { historyClock } from "@gladlog/analysis/src/utils/openingHistory";
import { CombatUnitClass, CombatUnitReaction, CombatUnitSpec, type IAdvancedAction, type IAuraEvent, type ISpellEvent,LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAdvancedAction, makeAuraEvent, makeHealEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { directHealRepeats } from "../scripts/roundState/actionDirectCasts";
import { analyzeAlternatives, reviewSeparateStarts } from "../scripts/roundState/alternatives";
import { traceSummary, traceView } from "../scripts/roundState/mechanismReviewTrace";
import type { IContext } from "../scripts/verify/rounds";
beforeAll(async () => { await ensureAnalysisData(); }, 60000);

const owner = "Player-1-000000AA";
const a = "Player-1-000000BB";
const b = "Player-1-000000CC";
const spellId = "8004";
const startRef = { line: 0, atMs: 1000 };
const secondStart = { line: 3, atMs: 2000 };

function fixture(id = spellId, abandon = false) {
  const refs = [
    [1000, LogEvent.SPELL_CAST_START, "0000000000000000"],
    [1970, LogEvent.SPELL_CAST_SUCCESS, a],
    [1971, LogEvent.SPELL_HEAL, a],
    [2000, LogEvent.SPELL_CAST_START, "0000000000000000"],
    ...(abandon ? [[2500, LogEvent.SPELL_CAST_START, "0000000000000000"]] as const : []),
    [2960, LogEvent.SPELL_CAST_SUCCESS, b],
    [2962, LogEvent.SPELL_HEAL, b],
    [3070, LogEvent.SPELL_CAST_START, "0000000000000000"],
  ] as const;
  const rawLines = refs.map(([at, event, target]) => {
    const time = (at / 1000).toFixed(3);
    const tail = event === LogEvent.SPELL_HEAL
      ? ',' + target + ',0000000000000000,1000,1000,0,0,0,0,0,0,0,50,50,0,1.0,-1.0,0,1.0,70,200,200,50,0,nil'
      : "";
    return `1/1/1970 00:00:0${time}+0  ${event},${owner},"Healer",0x511,0x80000000,${target},"Ally",0x511,0x80000000,${id},"Healing Surge",0x8${tail}`;
  });
  const spell = (line: number): ISpellEvent => {
    const [at, event, target] = refs[line];
    const row: ISpellEvent = makeSpellCastEvent(id, at, target, "Ally", owner) as ISpellEvent;
    return { ...row, logLine: { timestamp: at, lineIndex: line, event, parameters: [] } };
  };
  const heal = (line: number) => ({
    ...makeHealEvent(refs[line][0], owner, 200), destUnitId: refs[line][2], spellId: id,
    logLine: { timestamp: refs[line][0], lineIndex: line, event: LogEvent.SPELL_HEAL, parameters: [] },
  });
  const rows = [spell(1), spell(abandon ? 5 : 4)];
  const unit = makeUnit(owner, {
    info: {}, class: CombatUnitClass.Shaman, spec: CombatUnitSpec.Shaman_Restoration,
    spellCastEvents: rows, castStartEvents: [spell(0), spell(3), ...(abandon ? [spell(4)] : [])],
    healOut: [heal(2), heal(abandon ? 6 : 5)],
  });
  return {
    unit, team: [unit, makeUnit(a), makeUnit(b)], rows, recorded: rows.slice(0, 1),
    rawLines, clock: (ms: number) => historyClock(900, rawLines)(ms), roundStart: 900, fromMs: 1980, toMs: 3200,
  };
}

it("回顾中分别保留两段独立读条、完成和各自目标的直接治疗", () => {
  expect(directHealRepeats(fixture())).toEqual([{
    actorId: owner, spellId, confirmedThroughMs: 3065, closedBy: { line: 6, atMs: 3070 },
    first: { targetId: a, start: startRef, success: { line: 1, atMs: 1970 }, heal: { line: 2, atMs: 1971 } },
    second: { targetId: b, start: secondStart, success: { line: 4, atMs: 2960 }, heal: { line: 5, atMs: 2962 } },
  }]);
});

it("不从窗前起手、未完整可见的回执、或已经保留的按键追加证据", () => {
  const clipped = fixture();
  clipped.rawLines.pop();
  expect(directHealRepeats(clipped)).toEqual([]);
  for (const change of [
    { fromMs: 2001 }, { toMs: 2962 }, { toMs: 2963 },
    { recorded: fixture().rows },
  ]) {
    const sample = fixture();
    const review = { ...sample, ...change };
    if ("recorded" in change) review.recorded = sample.rows;
    expect(directHealRepeats(review)).toEqual([]);
  }
});

it("拒绝重复读条、错误目标、时钟回拨和凭同毫秒起手确认的独立性", () => {
  const sameStart = fixture();
  sameStart.unit.castStartEvents![1] = sameStart.unit.castStartEvents![0]!;
  expect(directHealRepeats(sameStart)).toEqual([]);
  const wrong = fixture();
  wrong.rawLines[5] = wrong.rawLines[5]!.replace(b, a);
  expect(directHealRepeats(wrong)).toEqual([]);
  const reversal = fixture();
  reversal.rawLines[2] = reversal.rawLines[2]!.replace("1.971", "2.004");
  expect(directHealRepeats(reversal)).toEqual([]);
  const instant = fixture();
  instant.rawLines[3] = instant.rawLines[3]!.replace("2.000", "2.960");
  instant.unit.castStartEvents![1] = {
    ...instant.unit.castStartEvents![1]!, timestamp: 2960,
    logLine: { ...instant.unit.castStartEvents![1]!.logLine, timestamp: 2960 },
  };
  expect(directHealRepeats(instant)).toEqual([]);
});

function auraAt(event: LogEvent, spell: string, at: number, line: number) {
  const aura = makeAuraEvent(event, spell, at, owner, owner, "BUFF") as IAuraEvent;
  aura.logLine.lineIndex = line;
  const raw = `1/1/1970 00:00:0${(at / 1000).toFixed(3)}+0  ${event},${owner},"Healer",0x511,0,${owner},"Healer",0x511,0,${spell},"Aura",1,BUFF`;
  return { aura, raw };
}

function relistsAt(line: number) {
  return Array.from({ length: 6 }, (_, index) =>
    auraAt(LogEvent.SPELL_AURA_APPLIED, String(201 + index), 2963, line + index));
}

it("拒绝自动与附带施法、静滞、重报、死亡及多义的直接治疗", () => {
  expect(directHealRepeats(fixture("408385"))).toEqual([]);
  const companion = fixture("194509");
  companion.rows.push({ ...companion.rows[1], spellId: "472433" });
  expect(directHealRepeats(companion)).toEqual([]);

  const stasis = fixture("361469");
  expect(directHealRepeats(stasis)).toHaveLength(1);
  const off = auraAt(LogEvent.SPELL_AURA_REMOVED, "370562", 2700, 4);
  stasis.rawLines.splice(4, 0, off.raw);
  stasis.rows[1].logLine.lineIndex = 5;
  stasis.unit.healOut[1].logLine.lineIndex = 6;
  stasis.unit.auraEvents.push(off.aura);
  expect(directHealRepeats(stasis)).toEqual([]);

  const death = fixture();
  death.unit.deathRecords.push({ event: LogEvent.UNIT_DIED, parameters: [], timestamp: 2410, lineIndex: 2 });
  expect(directHealRepeats(death)).toEqual([]);

  const relist = fixture();
  const batch = relistsAt(6);
  relist.rawLines.splice(6, 0, ...batch.map(a => a.raw));
  relist.unit.auraEvents.push(...batch.map(a => a.aura));
  expect(directHealRepeats(relist)).toEqual([]);

  const duplicate = fixture();
  duplicate.unit.healOut.push({ ...duplicate.unit.healOut[1] });
  expect(directHealRepeats(duplicate)).toEqual([]);
});

function arena(abandon: boolean) {
  const sample = fixture(spellId, abandon);
  const victim = sample.team[2];
  sample.rawLines.push(sample.rawLines.at(-1)!.replace("3.070", "3.100"));
  sample.rawLines.push(`1/1/1970 00:00:04.000+0  UNIT_DIED,nil,nil,0,0,${b},"Ally",0x511,0x80000000,0`);
  victim.info = {} as typeof victim.info;
  victim.class = CombatUnitClass.Druid;
  victim.spec = CombatUnitSpec.Druid_Feral;
  victim.advancedActions = [1900, 2500, 3700].map(at => ({
    ...makeAdvancedAction(at, 8, 9, 1000, 300) as IAdvancedAction, advancedActorId: b,
  }));
  victim.deathRecords.push({ event: LogEvent.UNIT_DIED, parameters: [],
    lineIndex: sample.rawLines.length - 1, timestamp: 4000 });
  const enemy = makeUnit("Player-2-000000FF", { info: {}, reaction: CombatUnitReaction.Hostile });
  sample.team[1].info = {} as typeof victim.info;
  const units = Object.fromEntries([...sample.team, enemy].map(u => [u.id, u]));
  const c = {
    start: sample.roundStart, roundEndAt: 4000, rawLines: sample.rawLines,
    rawStreams: () => ({ available: false, castFailed: [], manaSamples: [] }),
    legacy: { startTime: sample.roundStart, endTime: 4000, playerId: owner,
      startInfo: { bracket: "3v3", zoneId: 0 }, units },
  } as unknown as IContext;
  return { c, round: { rawLines: c.rawLines, units, end: 4000,
    teams: { friends: sample.team, enemies: [enemy] } } };
}

it("完整窗口只追加目标精确的回顾证据，既有选项、actual 和链均逐项相同", () => {
  const { c } = arena(false);
  const result = analyzeAlternatives(c);
  const repeats = result.windows.flatMap(w => w.directHealRepeats ?? []);
  expect(repeats).toHaveLength(1);
  expect(repeats[0]?.second.targetId).toBe(b);
  const withoutHeal = c.rawLines.slice();
  withoutHeal[5] = withoutHeal[5].replace(",200,200,50,0,nil", ",0,0,0,0,nil");
  const noProof = analyzeAlternatives({ ...c, rawLines: withoutHeal });
  expect({ ...result, windows: result.windows.map(({ directHealRepeats: _removed, ...w }) => w) })
    .toEqual(noProof);
});

it("追溯重算完整证据，拒绝放弃的起手、重报、封口后移及缺失字段", () => {
  const { c, round } = arena(true);
  const alternatives = analyzeAlternatives(c);
  const idx = alternatives.windows.findIndex(w => w.directHealRepeats?.length);
  expect(idx).toBeGreaterThanOrEqual(0);
  expect(alternatives.windows[idx]?.directHealRepeats?.[0].second.start.atMs).toBe(2500);
  const track = (alt: typeof alternatives, input = round) => {
    const summary = traceSummary();
    const payload = { start: c.start, owner, alternatives: alt, samples: [], observations: [] };
    traceView(payload as unknown as Parameters<typeof traceView>[0], input, summary);
    return summary;
  };
  expect(track(alternatives).failures["repeat-cast-replay"]).toBeUndefined();
  for (const alter of [
    (w: typeof alternatives.windows[number]) => { w.directHealRepeats![0].second.start = secondStart; },
    (w: typeof alternatives.windows[number]) => {
      const closed = w.directHealRepeats![0].closedBy;
      w.directHealRepeats![0].closedBy = { line: closed.line + 1, atMs: 3100 };
    },
    (w: typeof alternatives.windows[number]) => { delete w.directHealRepeats; },
  ]) {
    const changed = structuredClone(alternatives);
    alter(changed.windows[idx]!);
    expect(track(changed).failures["repeat-cast-replay"]).toBe(1);
  }
  const unit = round.units[owner]!;
  const line = alternatives.windows[idx]!.directHealRepeats![0].second.heal.line + 1;
  const batch = relistsAt(line);
  const rawLines = round.rawLines.slice();
  rawLines.splice(line, 0, ...batch.map(a => a.raw));
  const changed = { ...unit, auraEvents: batch.map(a => a.aura) };
  expect(track(alternatives, {
    ...round, rawLines, units: { ...round.units, [owner]: changed },
    teams: { ...round.teams, friends: [changed, ...round.teams.friends.slice(1)] },
  }).failures["repeat-cast-replay"]).toBe(1);
});

it("短间隔独立读条进入完成核验，未见直接治疗也不能抹掉起手", () => {
  const { c, round } = arena(false);
  const result = analyzeAlternatives(c);
  const starts = result.actionChecks?.separateStarts;
  expect(starts).toEqual([{
    actorId: owner, spellId, kind: "completed", previous: { line: 1, atMs: 1970 },
    start: secondStart, success: { line: 4, atMs: 2960 },
  }]);
  const summary = traceSummary();
  const payload = { start: c.start, owner, alternatives: result, samples: [], observations: [] };
  starts![0].start.line = 0;
  traceView(payload as unknown as Parameters<typeof traceView>[0], round, summary);
  expect(summary.failures["separate-starts"]).toBe(1);
  const changed = c.rawLines.slice();
  changed[3] = changed[3].replace(owner, a);
  expect(analyzeAlternatives({ ...c, rawLines: changed }).actionChecks?.separateStarts).toBeUndefined();
});

it.each(["SPELL_EMPOWER_INTERRUPT", "SPELL_EMPOWER_END"])("二次蓄力的 %s 必须属于同一人、同一起手且完整可见", event => {
  const id = "357208";
  const sample = fixture(id);
  const times = [1000, 1450, 1451, 1750];
  const raw = ["SPELL_CAST_SUCCESS", "SPELL_EMPOWER_START", "SPELL_CAST_SUCCESS", event]
    .map((name, i) => `1/1/1970 00:00:0${(times[i]! / 1000).toFixed(3)}+0  ${name},${owner},"Caster",0x511,0x80000000,0000000000000000,nil,0x0,0x0,${id},"Fire Breath",0x4,1`);
  const make = (line: number, name: string) => {
    const at = times[line]!;
    const e = makeSpellCastEvent(id, at, "0000000000000000", "nil", owner);
    return { ...e, level: 1, logLine: { ...e.logLine, event: name, lineIndex: line } } as
      NonNullable<typeof sample.unit.empowerEnds>[number];
  };
  const finish = make(3, event);
  const cut = event === "SPELL_EMPOWER_INTERRUPT";
  const unit = { ...sample.unit, castStartEvents: [], healOut: [],
    spellCastEvents: [make(0, "SPELL_CAST_SUCCESS"), make(2, "SPELL_CAST_SUCCESS")],
    empowerStarts: [make(1, "SPELL_EMPOWER_START")],
    empowerInterrupts: cut ? [finish] : [], empowerEnds: cut ? [] : [finish],
  };
  const review = (lines = raw, end = 1800) =>
    reviewSeparateStarts([{ unit }], 900, end, [], lines, historyClock(900, lines));
  expect(review()).toEqual([{ actorId: owner, spellId: id, kind: cut ? "interrupted" : "released",
    previous: { line: 0, atMs: 1000 }, start: { line: 1, atMs: 1450 },
    success: { line: 2, atMs: 1451 }, end: { line: 3, atMs: 1750 } }]);
  expect(review(raw, 1749)).toEqual([]);
  for (const i of [0, 1, 2, 3]) {
    const lines = raw.slice();
    lines[i] = lines[i]!.replace(owner, a);
    expect(review(lines)).toEqual([]);
  }
  unit.empowerEnds.push(make(3, "SPELL_EMPOWER_END"));
  expect(review()).toEqual([]);
});

it("独立起手核验排除竞争读条、缺行及同一成功的重复记录", () => {
  const { unit, rawLines, clock } = fixture();
  const review = () => reviewSeparateStarts([{ unit }], 900, 3200, [], rawLines, clock);
  expect(review()).toHaveLength(1);
  unit.spellCastEvents.push({ ...unit.spellCastEvents[1]! });
  expect(review()).toEqual([]);
  unit.spellCastEvents.pop();
  unit.castStartEvents!.push({ ...unit.castStartEvents![1]! });
  expect(review()).toEqual([]);
  unit.castStartEvents = [];
  expect(review()).toEqual([]);
});
