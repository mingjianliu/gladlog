import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { type AtomicArenaCombat, CombatUnitSpec } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { makeUnit } from "../../analysis/test/ported/testHelpers";
import { refusalPetContext } from "../scripts/roundState/refusalPet";

const owner = "Player-1";
const target = "Player-2";
const pet = "Pet-1";
const stamp = (ms: number) =>
  `12/6/2026 17:00:${(ms / 1000).toFixed(3).padStart(6, "0")}-6`;
const start = parseRawTimestamp(stamp(0))!;
const row = (at: number, body: string): [number, string] => [
  at,
  stamp(at) + "  " + body,
];
const cast = (
  at: number,
  source: string,
  id: string,
  dst = target,
  rawOwner = owner,
  rawActor = source,
) => row(at,
  `SPELL_CAST_SUCCESS,${source},"src",0x511,0x0,${dst},"dst",0x511,0x0,${id},"Spell Lock",0x20,${rawActor},${rawOwner},10000,10000,0,0,0,0,0,0,0,0,0,0,1000.0,1000.0,0,1.0,0`,
);

function sample(
  events = [cast(5000, owner, "119910"), cast(5030, pet, "19647")],
  query = 15000,
  spell = "119910",
) {
  const roster = row(0,
    `COMBATANT_INFO,${owner},0,${"0,".repeat(25)}265,[],(),[],[],0,0`,
  );
  const rawLines = [
    row(0, "ARENA_MATCH_START,572,42,3v3,0")[1],
    roster[1],
    ...[
      ...events,
      ...Array.from({ length: Math.ceil(query / 4000) - 1 }, (_, i) =>
        row(4000 * (i + 1), "SWING_DAMAGE")),
    ].sort(([a], [b]) => a - b).map(([, text]) => text),
    row(query,
      `SPELL_CAST_FAILED,${owner},"src",0x511,0x0,nil,nil,0,0,${spell},"Spell Lock",0x20,"尚未恢复"`,
    )[1],
  ];
  const player = makeUnit(owner, { spec: CombatUnitSpec.Warlock_Affliction, info: { teamId: "0" } });
  const companion = makeUnit(pet, { ownerId: owner });
  const combat = {
    startTime: start,
    endTime: start + query + 1000,
    rawLines,
    units: { [owner]: player, [pet]: companion },
  } as unknown as AtomicArenaCombat;
  const failureIndex = rawLines.length - 1;
  return {
    rawLines,
    companion,
    read: (index = failureIndex) =>
      refusalPetContext(combat, player, spell, start + query, index),
  };
}

it("以同一原始行的高级块确认宠物执行，独立记录双向唯一的主人命令", () => {
  const proof = sample().read()!;
  expect(proof).toMatchObject({
    owner, commandSpell: "119910", rosterLineIndex: 1, windowMs: 23500,
    execution: { source: pet, target, spell: "19647", ms: start + 5030, lineIndex: 4 },
    command: { source: owner, target, spell: "119910", ms: start + 5000, lineIndex: 3 },
  });
  const early = sample([cast(4999, pet, "19647"), cast(5000, owner, "119910")]).read()!;
  expect(early.command?.lineIndex).toBe(4);
  expect(early.execution.lineIndex).toBe(3);
});

it("同目标多命令、不同目标、未闭合窗口均保留普通执行而不强配命令", () => {
  const execution = cast(5030, pet, "19647");
  const command = cast(5000, owner, "119910");
  for (const s of [
    sample([execution]),
    sample([cast(4810, owner, "119910"), command, execution]),
    sample([cast(5000, owner, "119910", "Player-3"), execution]),
    sample([cast(5000, owner, "132409"), execution]),
    sample([command, execution], 5500),
  ]) {
    expect(s.read()?.execution.source).toBe(pet);
    expect(s.read()?.command).toBeUndefined();
  }
});

it("真实执行缺失、所有权不明、本人施放、宠物切换或死亡时保留未知", () => {
  const command = cast(5000, owner, "119910");
  const execution = cast(5030, pet, "19647");
  for (const s of [
    sample([command]),
    sample([command, cast(5030, owner, "19647")]),
    sample([command, cast(5030, pet, "19647", target, "")]),
    sample([command, cast(5030, pet, "19647", target, owner, "Pet-3")]),
    sample([command, cast(5030, pet, "19647", target, "Player-3")]),
    sample([command, execution], 15000, "132409"),
    sample([command, execution], 5330),
    sample([command, execution], 28530),
    sample([command, execution, cast(6000, pet, "19647")]),
    sample([command, execution, cast(7000, "Pet-3", "3110")]),
    sample([command, execution, cast(7000, pet, "3110", target, "Player-3")]),
    sample([command, execution, row(7000, `UNIT_DIED,nil,nil,0,0,${pet},"dst",0x511,0x0`)]),
    sample([command, execution, row(7000, `SPELL_SUMMON,${owner},"src",0x511,0x0,Pet-3,"dst",0x511,0x0,691,"Summon",0x20`)]),
  ]) expect(s.read()).toBeUndefined();
  const unrelated = sample([command, execution, row(7000, "UNIT_DIED,nil,nil,0,0,Pet-9,dst,0,0")]);
  expect(unrelated.read()?.execution.source).toBe(pet);
});

it("只使用截点前原始记录，排除时钟回拨及宠物光环重报", () => {
  const s = sample();
  s.rawLines.push(cast(5010, owner, "119910")[1]);
  expect(s.read()?.command?.ms).toBe(start + 5000);
  const wrongClock = sample();
  wrongClock.rawLines.splice(wrongClock.rawLines.length - 1, 0,
    row(15000, "SWING_DAMAGE")[1], row(14999, "SWING_DAMAGE")[1]);
  expect(wrongClock.read(wrongClock.rawLines.length - 1)).toBeUndefined();

  const refreshed = sample([cast(5000, owner, "119910"), cast(5030, pet, "19647"), ...restatement(5030)]);
  expect(refreshed.read()).toBeUndefined();

  const futureOnly = sample([cast(5000, owner, "119910")]);
  futureOnly.rawLines.push(cast(5030, pet, "19647")[1]);
  expect(futureOnly.read()).toBeUndefined();
});

it("截断高级字段不能作宠物归属证据", () => {
  const execution = cast(5030, pet, "19647");
  execution[1] = execution[1].split(",").slice(0, 14).join(",");
  expect(sample([cast(5000, owner, "119910"), execution]).read()).toBeUndefined();
});

it("命令和执行中间补出宠物召唤时，只保留实际执行", () => {
  const summoned = row(5010,
    `SPELL_SUMMON,${owner},"src",0x511,0x0,${pet},"dst",0x511,0x0,691,"Summon",0x20`,
  );
  const result = sample([cast(5000, owner, "119910"), summoned, cast(5030, pet, "19647")]).read();
  expect(result?.execution.source).toBe(pet);
  expect(result?.command).toBeUndefined();
});

it("常驻宠物召唤、解散和牺牲的本人成功行会切断此前证据", () => {
  const command = cast(5000, owner, "119910");
  const execution = cast(5030, pet, "19647");
  for (const transition of ["688", "691", "2641", "108503"]) {
    expect(sample([command, execution, cast(7000, owner, transition, "nil")]).read()).toBeUndefined();
    const between = sample([command, cast(5010, owner, transition, "nil"), execution]).read();
    expect(between?.execution.source).toBe(pet);
    expect(between?.command).toBeUndefined();
  }
});

it("只接受完整高级块，其他事件载荷中的字符串不能成为命令或执行", () => {
  const command = cast(5000, owner, "119910");
  const truncated = cast(5030, pet, "19647");
  truncated[1] = truncated[1].split(",").slice(0, 16).join(",");
  const malformed = cast(5030, pet, "19647");
  malformed[1] = malformed[1].replace("10000,10000", "10000,10000junk");
  const fake = cast(5030, pet, "19647");
  fake[1] = fake[1].replace("  SPELL_CAST_SUCCESS,", "  SPELL_DAMAGE,")
    .replace('"src"', '"  SPELL_CAST_SUCCESS,"');
  for (const candidate of [truncated, malformed, fake])
    expect(sample([command, candidate]).read()).toBeUndefined();

  const fakeCommand = cast(5000, owner, "119910");
  fakeCommand[1] = fakeCommand[1].replace("  SPELL_CAST_SUCCESS,", "  SPELL_CAST_START,")
    .replace('"src"', '"  SPELL_CAST_SUCCESS,"');
  expect(sample([fakeCommand, cast(5030, pet, "19647")]).read()?.command).toBeUndefined();
});

const restatement = (at: number) => Array.from({ length: 6 }, (_, i) =>
  row(at, `SPELL_AURA_APPLIED,${owner},"src",0x511,0x0,${pet},"dst",0x511,0x0,${1000 + i},"buff",0x1,BUFF`));

it("拒绝前同毫秒的重报使执行未知，配对中段重报只否决命令", () => {
  const command = cast(5000, owner, "119910");
  const execution = cast(5200, pet, "19647");
  const onRefusal = sample([command, execution, ...restatement(15000)]);
  expect(onRefusal.read()).toBeUndefined();

  const between = sample([command, ...restatement(5100), execution]).read();
  expect(between?.execution.source).toBe(pet);
  expect(between?.command).toBeUndefined();

  const future = sample([command, execution]);
  future.rawLines.push(...restatement(15000).map(([, text]) => text));
  expect(future.read()?.command).toBeDefined();
});

it("同一宠物已经死亡的原始行即使在同毫秒更早也会否决", () => {
  const death = row(5030, `UNIT_DIED,nil,nil,0,0,${pet},"dst",0x511,0x0`);
  expect(sample([cast(5000, owner, "119910"), death, cast(5030, pet, "19647")]).read()).toBeUndefined();
});
