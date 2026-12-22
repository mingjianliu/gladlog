import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { type AtomicArenaCombat, CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { refusalPoolHistory } from "../scripts/roundState/refusalPoolHistory";

beforeAll(ensureAnalysisData);

const who = "Player-1";
const target = "Player-2";
const date = (ms: number) =>
  "12/6/2026 17:00:" + (ms / 1000).toFixed(3).padStart(6, "0") + "-6";
const start = parseRawTimestamp(date(0))!;
const row = (ms: number, text: string) => date(ms) + "  " + text;
const success = (ms: number, spell: string, id = who) =>
  row(ms, `SPELL_CAST_SUCCESS,${id},"src",0x511,0x0,${target},"dst",0x511,0x0,${spell},"move",0x1`);
const failure = (ms: number, spell: string) =>
  row(ms, `SPELL_CAST_FAILED,${who},"src",0x511,0x0,nil,nil,0,0,${spell},"move",0x1,"尚未恢复"`);

function sample({
  spec = CombatUnitSpec.Rogue_Subtlety,
  nodes = [[90695, 112583], [90728, 112616]],
  spell = "36554",
  casts = [[2000, "36554"], [7000, "36554"]] as [number, string][],
  extras = [] as [number, string][],
  query = 11000,
  pvp = [] as string[],
} = {}) {
  const rawLines = [
    row(0, "ARENA_MATCH_START,572,42,3v3,0"),
    row(0, `COMBATANT_INFO,${who},0,${"0,".repeat(25)}${spec},[${nodes.map(([id1, id2]) => `(${id1},${id2},1)`).join(",")}],(${pvp.join(",")}),[],[],0,0`),
  ];
  for (const [, line] of [
    ...casts.map(([at, id]): [number, string] => [at, success(at, id)]),
    ...extras,
    ...Array.from({ length: Math.ceil(query / 4000) - 1 }, (_, i): [number, string] => [
      4000 * (i + 1), row(4000 * (i + 1), "SWING_DAMAGE"),
    ]),
  ].sort(([a], [b]) => a - b)) rawLines.push(line);
  rawLines.push(failure(query, spell));
  const unit = makeUnit(who, {
    spec,
    info: {
      teamId: "0",
      specId: spec,
      talents: nodes.map(([id1, id2]) => ({ id1, id2, count: 1 })),
      pvpTalents: pvp,
      equipment: [],
    },
    spellCastEvents: casts.map(([at, id]) => {
      const e = makeSpellCastEvent(id, start + at, target);
      e.srcUnitId = who;
      e.logLine.lineIndex = rawLines.indexOf(success(at, id));
      return e;
    }),
  });
  const combat = {
    startTime: start,
    endTime: start + query + 1000,
    rawLines,
    units: { [who]: unit },
  } as unknown as AtomicArenaCombat;
  const refusalIndex = rawLines.length - 1;
  return {
    unit,
    rawLines,
    read: (index = refusalIndex) =>
      refusalPoolHistory(combat, unit, spell, start + query, index),
  };
}

it("只记录静态回充周期内同一角色的直接成功行", () => {
  const s = sample();
  expect(s.read()).toEqual({
    actor: who,
    spell: "36554",
    categoryId: "1206",
    capacity: 2,
    rechargeMs: 24000,
    rosterLineIndex: 1,
    presses: [
      { lineIndex: 2, ms: start + 2000 },
      { lineIndex: 4, ms: start + 7000 },
    ],
  });
  s.rawLines.push(success(10999, "193549"));
  expect(s.read()?.presses).toHaveLength(2);
});

it("未知别名、同池替代、重置行、真实按键过密和已选动态脚本使签名不确定", () => {
  const rogue = [[90695, 112583], [90728, 112616]];
  const shaman = {
    spec: CombatUnitSpec.Shaman_Restoration,
    nodes: [[103590, 127863]],
    spell: "5394",
    casts: [[7000, "5394"]] as [number, string][],
  };
  expect(sample(shaman).read()?.presses).toHaveLength(1);
  for (const outcome of [
    sample({ extras: [[9000, success(9000, "193549")]] }),
    sample({ extras: [[9000, success(9000, "1258490")]] }),
    sample({ nodes: [...rogue, [95123, 117720]] }),
    sample({ spec: CombatUnitSpec.Rogue_Assassination, nodes: [[90695, 112583], [95130, 125140]] }),
    sample({ spec: CombatUnitSpec.Rogue_Assassination, nodes: [[90695, 112583], [109004, 134839]] }),
    sample({ casts: [[7000, "36554"], [7021, "36554"]] }),
    sample({ ...shaman, extras: [[9000, success(9000, "1267068")]] }),
    sample({ ...shaman, extras: [[9000, success(9000, "108285")]] }),
    sample({ ...shaman, extras: [[5000, row(5000,
      `SPELL_AURA_APPLIED,${who},"src",0x511,0x0,${who},"dst",0x511,0x0,1267089,"grant",0x1,BUFF`,
    )]] }),
  ]) expect(outcome.read()).toBeUndefined();
});

it("拒绝线之前须有完整的同轮开场、原始按键和有序时钟", () => {
  const missing = sample();
  missing.rawLines[2] = success(2000, "36554", "Player-3");
  expect(missing.read()).toBeUndefined();
  const death = sample();
  death.unit.deathRecords.push({
    event: LogEvent.UNIT_DIED, timestamp: start + 9000, lineIndex: 4, parameters: [],
  });
  expect(death.read()).toBeUndefined();
  const rollback = sample();
  rollback.rawLines.splice(rollback.rawLines.length - 1, 0,
    row(10002, "SWING_DAMAGE"), row(10001, "SWING_DAMAGE"));
  expect(rollback.read(rollback.rawLines.length - 1)).toBeUndefined();
  const partial = sample();
  partial.unit.info!.talents.length = 1;
  expect(partial.read()).toBeUndefined();
  expect(sample({ query: 7300 }).read()).toBeUndefined();
  expect(sample({ query: 25500 }).read()).toBeUndefined();
  expect(sample({ casts: [[2000, "36554"], [11000, "36554"]] }).read()).toBeUndefined();
});

it("读取开局 PvP 天赋对同池历史的影响", () => {
  expect(sample({ pvp: ["212182"] }).read()).toBeDefined();
  expect(sample({ pvp: ["197899", "212182"] }).read()).toBeUndefined();
});

it("拒绝同周期内的临时层与依赖授权的按钮", () => {
  const basic = {
    spec: CombatUnitSpec.Shaman_Restoration,
    nodes: [[103590, 127863]],
    spell: "5394",
    casts: [[7000, "5394"]] as [number, string][],
  };
  const gain = (ms: number): [number, string] => [ms, row(ms,
    `SPELL_AURA_APPLIED,${who},"src",0x511,0x0,${who},"dst",0x511,0x0,1267089,"grant",0x1,BUFF`,
  )];
  const drop = (ms: number): [number, string] => [ms, row(ms,
    `SPELL_AURA_REMOVED,${who},"src",0x511,0x0,${who},"dst",0x511,0x0,1267089,"grant",0x1,BUFF`,
  )];
  expect(sample({ ...basic, extras: [gain(5000), drop(6999)] }).read()).toBeUndefined();
  expect(sample({ ...basic, extras: [gain(1000), drop(3000)] }).read()).toBeUndefined();
  expect(sample({ ...basic, spell: "1267068", casts: [[7000, "1267068"]] }).read()).toBeUndefined();
});

it("拒绝同毫秒和首笔候选成功附近发生的时钟回拨", () => {
  const rejection = sample();
  rejection.rawLines.splice(rejection.rawLines.length - 1, 0,
    row(11000, "SWING_DAMAGE"), row(10999, "SWING_DAMAGE"));
  expect(rejection.read(rejection.rawLines.length - 1)).toBeUndefined();

  const first = sample();
  first.rawLines.splice(3, 0, row(1999, "SWING_DAMAGE"));
  first.unit.spellCastEvents[1].logLine.lineIndex!++;
  expect(first.read(first.rawLines.length - 1)).toBeUndefined();

  const earlier = sample();
  earlier.rawLines.splice(2, 0, row(1501, "SWING_DAMAGE"), row(1500, "SWING_DAMAGE"));
  for (const cast of earlier.unit.spellCastEvents) cast.logLine.lineIndex! += 2;
  expect(earlier.read(earlier.rawLines.length - 1)).toBeUndefined();
});

it("未知脚本天赋选择项不会被当作已知未选", () => {
  const subtlety = [[90695, 112583], [90728, 112616]];
  const assassin = {
    spec: CombatUnitSpec.Rogue_Assassination,
    nodes: [[90695, 112583]],
  };
  expect(sample({ nodes: [...subtlety, [95123, 126027]] }).read()).toBeDefined();
  expect(sample({ ...assassin, nodes: [...assassin.nodes, [109004, 134838]] }).read()).toBeDefined();
  expect(sample({ nodes: [...subtlety, [95123, 999999]] }).read()).toBeUndefined();
  expect(sample({ ...assassin, nodes: [...assassin.nodes, [109004, 999999]] }).read()).toBeUndefined();
});
