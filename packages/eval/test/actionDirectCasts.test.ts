import { historyClock } from "@gladlog/analysis/src/utils/openingHistory";
import { type ISpellEvent,LogEvent } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { makeHealEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { directHealRepeats } from "../scripts/roundState/actionDirectCasts";

const owner = "Player-1-000000AA";
const a = "Player-1-000000BB";
const b = "Player-1-000000CC";
const spellId = "8004";
const startRef = { line: 0, atMs: 1000 };
const secondStart = { line: 3, atMs: 2000 };

function fixture() {
  const refs = [
    [1000, LogEvent.SPELL_CAST_START, "0000000000000000"],
    [1970, LogEvent.SPELL_CAST_SUCCESS, a],
    [1971, LogEvent.SPELL_HEAL, a],
    [2000, LogEvent.SPELL_CAST_START, "0000000000000000"],
    [2960, LogEvent.SPELL_CAST_SUCCESS, b],
    [2962, LogEvent.SPELL_HEAL, b],
    [3070, LogEvent.SPELL_CAST_START, "0000000000000000"],
  ] as const;
  const rawLines = refs.map(([at, event, target]) => {
    const time = (at / 1000).toFixed(3);
    const tail = event === LogEvent.SPELL_HEAL
      ? ',' + target + ',0000000000000000,1000,1000,0,0,0,0,0,0,0,50,50,0,1.0,-1.0,0,1.0,70,200,200,50,0,nil'
      : "";
    return `1/1/1970 00:00:0${time}+0  ${event},${owner},"Healer",0x511,0x80000000,${target},"Ally",0x511,0x80000000,${spellId},"Healing Surge",0x8${tail}`;
  });
  const spell = (line: number): ISpellEvent => {
    const [at, event, target] = refs[line];
    const row: ISpellEvent = makeSpellCastEvent(spellId, at, target, "Ally", owner) as ISpellEvent;
    return { ...row, logLine: { timestamp: at, lineIndex: line, event, parameters: [] } };
  };
  const heal = (line: number) => ({
    ...makeHealEvent(refs[line][0], owner, 200), destUnitId: refs[line][2], spellId,
    logLine: { timestamp: refs[line][0], lineIndex: line, event: LogEvent.SPELL_HEAL, parameters: [] },
  });
  const rows = [spell(1), spell(4)];
  const unit = makeUnit(owner, {
    spellCastEvents: rows, castStartEvents: [spell(0), spell(3)], healOut: [heal(2), heal(5)],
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
