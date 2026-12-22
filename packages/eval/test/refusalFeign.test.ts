import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { feignContext } from "../scripts/roundState/refusalFeign";

beforeAll(async () => {
  await ensureAnalysisData();
});

const id = "Player-1";
const stamp = (ms: number) => "12/6/2026 17:00:" + (ms / 1000).toFixed(3).padStart(6, "0") + "-6";
const start = parseRawTimestamp(stamp(0))!;
function sample(delay = 76, rank = 2) {
  const aura = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "202748", start + 1000, id, id, "BUFF");
  aura.logLine.lineIndex = 2;
  const unit = makeUnit(id, {
    class: CombatUnitClass.Hunter,
    spec: CombatUnitSpec.Hunter_BeastMastery,
    info: {
      teamId: "0",
      specId: "253",
      talents: [{ id1: 109484, id2: 135706, count: rank }],
      pvpTalents: ["202746"],
      equipment: [],
    },
    auraEvents: [aura],
    unconsciousRecords: [],
  });
  const rawLines = [
    stamp(0) + "  ARENA_MATCH_START,572,42,3v3,0",
    stamp(0) +
      "  COMBATANT_INFO," +
      id +
      ",0," +
      "0,".repeat(25) +
      "253,[(109484,135706," +
      rank +
      ")],(202746),[],[],0,0",
    stamp(1000) +
      `  SPELL_AURA_APPLIED,${id},"src",0x511,0x0,${id},"dst",0x511,0x0,202748,"Survival Tactics",0x1,BUFF,100`,
  ];
  for (let t = 5000; t < 1000 + delay; t += 5000) rawLines.push(stamp(t) + "  SWING_DAMAGE");
  const ms = start + 1000 + delay;
  rawLines.push(
    stamp(1000 + delay) +
      `  SPELL_CAST_FAILED,${id},"src",0x511,0x0,nil,nil,0,0,5384,"Feign Death",0x1,"尚未恢复"`,
  );
  const combat = {
    startTime: start,
    endTime: ms + 1000,
    rawLines,
    units: { [unit.id]: unit },
  } as AtomicArenaCombat;
  const read = (spell = "5384", index: number | null = rawLines.length - 1) =>
    feignContext(combat, unit, spell, ms, index ?? undefined);
  return { unit, rawLines, aura, combat, read };
}

it("猎人假死只保留一次自身战术光环上下文，按天赋定时", () => {
  const { read, unit } = sample();
  const proof = {
    kind: "SPELL_AURA_APPLIED",
    spell: "5384",
    auraId: "202748",
    source: id,
    beneficiary: id,
    ms: start + 1000,
    lineIndex: 2,
    rosterLineIndex: 1,
    durationMs: 20000,
  };
  expect(read()).toEqual(proof);
  unit.unconsciousRecords!.push({
    event: LogEvent.UNIT_DIED,
    timestamp: start + 1011,
    lineIndex: 2,
    parameters: [],
  });
  expect(read()).toEqual(proof);
  expect(read("5385")).toBeUndefined();
  expect(read("5384", null)).toBeUndefined();
  expect(sample(19500, 1).read()?.durationMs).toBe(25000);
});

it("假死等重报窗口闭合，拒绝前最后半秒、过期及同毫秒均不采信", () => {
  for (const delay of [0, 5, 19500, 19629, 20000, 20541, 21769])
    expect(sample(delay).read(), String(delay)).toBeUndefined();
  for (const delay of [6, 19499]) expect(sample(delay).read(), String(delay)).toBeDefined();
});

it("缺边界、错序、死亡、异源、他人、刷新、缺失天赋均不补证", () => {
  for (const mutate of [
    ({ rawLines }) => {
      rawLines[0] = "";
    },
    ({ rawLines }) => {
      rawLines[1] = "";
    },
    ({ rawLines }) => {
      rawLines[2] = rawLines[2].replace("BUFF", "DEBUFF");
    },
    ({ rawLines }) => {
      rawLines.splice(3, 0, stamp(995) + "  SWING_DAMAGE");
    },
    ({ rawLines }) => {
      rawLines.splice(3, 0, stamp(1020) + "  ARENA_MATCH_END,1");
    },
    ({ aura }) => {
      aura.srcUnitId = "Player-2";
    },
    ({ aura }) => {
      aura.destUnitId = "Player-2";
    },
    ({ aura }) => {
      aura.logLine.event = LogEvent.SPELL_AURA_REFRESH;
    },
    ({ aura }) => {
      aura.logLine.lineIndex = 3;
    },
    ({ aura }) => {
      aura.logLine.timestamp++;
    },
    ({ unit }) => {
      unit.class = CombatUnitClass.None;
    },
    ({ unit }) => {
      unit.info!.talents = [];
    },
    ({ unit }) => {
      unit.info!.talents[0].count = 1;
    },
    ({ unit }) => {
      unit.deathRecords.push({
        event: LogEvent.UNIT_DIED,
        timestamp: start + 1050,
        lineIndex: 2,
        parameters: [],
      });
    },
  ] as ((s: ReturnType<typeof sample>) => void)[]) {
    const s = sample();
    mutate(s);
    expect(s.read(), String(mutate)).toBeUndefined();
  }
});

it("只用拒绝行之前的重报与死亡事实，未来激活不倒填", () => {
  const { unit, read, rawLines } = sample();
  for (let i = 0; i < 5; i++) {
    const extra = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(700 + i), start + 1001, id, id);
    extra.logLine.lineIndex = 3 + i;
    unit.auraEvents.push(extra as (typeof unit.auraEvents)[number]);
  }
  unit.deathRecords.push({
    event: LogEvent.UNIT_DIED,
    timestamp: start + 1002,
    lineIndex: 8,
    parameters: [],
  });
  expect(read()).toBeDefined();
  rawLines.splice(3, 0, ...Array(5).fill(stamp(1001) + "  SPELL_AURA_APPLIED"));
  expect(read()).toBeUndefined();
  const late = sample(21769);
  const next = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "202748", start + 23059, id, id, "BUFF");
  next.logLine.lineIndex = late.rawLines.length;
  late.unit.auraEvents.push(next as (typeof late.unit.auraEvents)[number]);
  expect(late.read()).toBeUndefined();
});

it("独立的假死标志或可见记录断档否决旧光环", () => {
  const first = sample(3000);
  first.unit.unconsciousRecords!.push({
    event: LogEvent.UNIT_DIED, timestamp: start + 3000, lineIndex: 2, parameters: [],
  });
  expect(first.read()).toBeUndefined();
  const gap = sample(12000);
  gap.rawLines.splice(3, 1);
  expect(gap.read()).toBeUndefined();
});
