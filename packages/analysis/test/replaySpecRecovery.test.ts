import { type AtomicArenaCombat, CombatUnitClass, CombatUnitPowerType, CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { chargeHistoryAt } from "../src/utils/cooldowns";
import { makeReplayCooldown, type RechargeTrace } from "../src/utils/replayCooldown";
import { indexRecharge, recoveryEffects } from "../src/utils/replayRecharge";
import { makeAuraEvent, makeDamageEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const start = Date.UTC(2026, 11, 13);
const owner = "Player-1";
const enemy = "Player-2";

function unitFor(spec: CombatUnitSpec, cls: CombatUnitClass, node: number, entry: number) {
  return makeUnit(owner, {
    class: cls, spec,
    info: {
      talents: [{ id1: node, id2: entry, count: 1 }],
      equipment: [],
      pvpTalents: [],
      specId: Number(spec),
    },
  });
}

it.each([
  { spec: CombatUnitSpec.Hunter_Survival, cls: CombatUnitClass.Hunter,
    talent: "460198", node: 102268, entry: 126328, trigger: "259489",
    target: "259495", kind: "talent", seconds: 1, reduced: 10.5, charges: 0 },
  { spec: CombatUnitSpec.DeathKnight_Frost, cls: CombatUnitClass.DeathKnight,
    talent: "1249658", node: 76093, entry: 96222, trigger: "1249658",
    target: "47568", kind: "refund", seconds: undefined, reduced: 11.5, charges: 1 },
])("$trigger 的真实施放只改变相应专精的 $target 普通回充", (row) => {
  const unit = unitFor(row.spec, row.cls, row.node, row.entry);
  const cast = makeSpellCastEvent(row.trigger, start + 5000, enemy, "enemy", owner) as typeof unit.spellCastEvents[number];
  cast.logLine.lineIndex = 10;
  const activity = [cast];
  const spends = [start + 1500, start + 3000];
  const at = (end = 5006, beforeLine?: number, opening = unit) =>
    indexRecharge(unit, opening, activity, start)(row.target)?.(spends, start + end, 2, [], [], 10, beforeLine)
      .evidence.filter(e => e.source === row.talent) ?? [];
  expect(at(5005)).toEqual([]);
  expect(at(5006, 10)).toEqual([]);
  const seen = at(5006, 11);
  expect(seen).toMatchObject([{ kind: row.kind, source: row.talent, lines: [10] }]);
  expect(seen[0]?.seconds).toBe(row.seconds);
  const revised = chargeHistoryAt([1.5, 3], 10, 2, 5.006, { reductions: recoveryEffects(seen, start) });
  expect(revised).toMatchObject({ charges: row.charges, nextRecharge: row.reduced });

  cast.logLine.event = LogEvent.SPELL_CAST_START;
  expect(at()).toEqual([]);
  cast.logLine.event = LogEvent.SPELL_CAST_SUCCESS;
  cast.srcUnitId = "Pet-0-1";
  expect(at()).toEqual([]);
  cast.srcUnitId = owner;
  expect(at(5006, 11, { ...unit, info: { ...unit.info!, talents: [] } })).toEqual([]);
});

it("收割者增益独立返还一次灵魂收割，刷新和异源没有返还", () => {
  const unit = unitFor(CombatUnitSpec.DeathKnight_Unholy, CombatUnitClass.DeathKnight, 109392, 133517);
  const aura = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "1242654", start + 5000, owner, owner, "BUFF") as typeof unit.auraEvents[number];
  aura.logLine.lineIndex = 20;
  unit.auraEvents = [aura];
  const at = (beforeLine?: number) => indexRecharge(unit, unit, [], start)("343294")?.(
    [start + 1500], start + 5006, 1, [], [], 10, beforeLine,
  ).evidence ?? [];
  expect(at(20)).toEqual([]);
  expect(at(21)).toMatchObject([{ kind: "refund", source: "377514", lines: [20] }]);
  aura.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  expect(at()).toEqual([]);
  aura.logLine.event = LogEvent.SPELL_AURA_APPLIED;
  aura.srcUnitId = enemy;
  expect(at()).toEqual([]);
});

it("奥术碎片按可见命中缩短奥术宝珠，同毫秒的副本不给第二次", () => {
  const unit = unitFor(CombatUnitSpec.Mage_Arcane, CombatUnitClass.Mage, 94655, 117258);
  const hit = (line: number, t: number, source = owner, id = "443763") => {
    const hit = makeDamageEvent(start + t, 100, enemy) as typeof unit.damageOut[number];
    hit.srcUnitId = source;
    hit.spellId = id;
    hit.logLine.lineIndex = line;
    return hit;
  };
  unit.damageOut = [hit(11, 5000), hit(10, 5000), hit(12, 5001, enemy),
    hit(13, 5002, owner, "443722"), hit(14, 5003)];
  const at = (end: number, beforeLine?: number, opening = unit) => indexRecharge(unit, opening, [], start)("153626")?.(
    [start + 1500], start + end, 1, [], [], 20, beforeLine,
  ).evidence ?? [];
  expect(at(5005)).toEqual([]);
  expect(at(5006, 10)).toEqual([]);
  expect(at(5006, 11)).toMatchObject([{ kind: "talent", source: "444986", seconds: 0.3, lines: [10] }]);
  expect(at(5010)).toMatchObject([
    { kind: "talent", source: "444986", seconds: 0.3, lines: [10] },
    { kind: "talent", source: "444986", seconds: 0.3, lines: [14] },
  ]);
  expect(at(5010, 20, { ...unit, info: { ...unit.info!, talents: [] } })).toEqual([]);
});

it.each(["84714", "198149"])("冰霜宝珠 %s 仅计本人已见的冰霜碎片实中或完全吸收", (id) => {
  const unit = unitFor(CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage, 94655, 117258);
  const hit = (line: number, t: number, source = owner, spellId = "443722") => {
    const row = makeDamageEvent(start + t, 100, enemy) as typeof unit.damageOut[number];
    row.srcUnitId = source;
    row.spellId = spellId;
    row.logLine.lineIndex = line;
    return row;
  };
  const absorbed = hit(16, 5004);
  const immune = hit(17, 5005);
  absorbed.logLine.event = LogEvent.SPELL_MISSED;
  immune.logLine.event = LogEvent.SPELL_MISSED;
  unit.damageOut = [hit(11, 5000), hit(10, 5000), hit(12, 5001, enemy), hit(13, 5002, owner, "443763")];
  unit.missesOut = [
    { ...absorbed, missType: "ABSORB" },
    { ...immune, missType: "IMMUNE" },
  ] as NonNullable<typeof unit.missesOut>;
  const at = (end: number, beforeLine?: number, opening = unit) =>
    indexRecharge(unit, opening, [], start)(id)?.(
      [start + 1500], start + end, 1, [], [], 60, beforeLine,
    ).evidence ?? [];
  expect(at(5005)).toEqual([]);
  expect(at(5011, 10)).toEqual([]);
  expect(at(5011, 16)).toMatchObject([{ kind: "talent", source: "444986", seconds: 0.3, lines: [10] }]);
  expect(at(5011)).toMatchObject([
    { kind: "talent", source: "444986", seconds: 0.3, lines: [10] },
    { kind: "talent", source: "444986", seconds: 0.3, lines: [16] },
  ]);
  expect(at(5011, 20, { ...unit, info: { ...unit.info!, talents: [] } })).toEqual([]);
});

it.each([
  { spec: CombatUnitSpec.DeathKnight_Frost, node: 109258, entry: 133362,
    talent: "1238680", target: "47568", buff: "59052", trigger: "49184", seconds: 6,
    type: CombatUnitPowerType.RunicPower, cost: 0, stacked: false },
  { spec: CombatUnitSpec.DeathKnight_Unholy, node: 76178, entry: 96313,
    talent: "276023", target: "1247378", buff: "1254252", trigger: "433895", seconds: 2.5,
    type: CombatUnitPowerType.Runes, cost: 1, stacked: true },
])("$trigger 的减时要等 $buff 本人实际消耗，仅上身或有效期届满不计", (row) => {
  const unit = unitFor(row.spec, CombatUnitClass.DeathKnight, row.node, row.entry);
  const aura = (at: number, line: number, event: LogEvent, amount?: number) => {
    const aura = makeAuraEvent(event, row.buff, start + at, owner, owner, "BUFF") as typeof unit.auraEvents[number];
    aura.logLine.lineIndex = line;
    aura.amount = amount;
    return aura;
  };
  const gain = aura(3000, 10, LogEvent.SPELL_AURA_APPLIED);
  const prior = aura(4000, 11, LogEvent.SPELL_AURA_APPLIED_DOSE, 3);
  const drop = row.stacked ? aura(5040, 14, LogEvent.SPELL_AURA_REMOVED_DOSE, 2) : aura(5040, 14, LogEvent.SPELL_AURA_REMOVED);
  unit.auraEvents = row.stacked ? [gain, prior, drop] : [gain, drop];
  const press = makeSpellCastEvent(row.trigger, start + 5000, enemy, "enemy", owner) as typeof unit.spellCastEvents[number];
  press.logLine.lineIndex = 13;
  press.powerCosts = [{ type: row.type, cost: row.cost }];
  const at = (ms: number, cut?: number, rows = [press]) =>
    indexRecharge(unit, unit, rows, start)(row.target)?.([start + 2000], start + ms, 2, [], [], 30, cut)
      .evidence.filter(e => e.source === row.talent) ?? [];
  expect(at(5039)).toEqual([]);
  expect(at(5045)).toEqual([]);
  expect(at(5046, 14)).toEqual([]);
  expect(at(5046, 15)).toMatchObject([{ atMs: press.timestamp, seconds: row.seconds,
    lines: row.stacked ? [10, 11, 13, 14] : [10, 13, 14] }]);
  expect(at(5046, 15, [press, press])).toEqual([]);
  const suffix = { ...press, timestamp: drop.timestamp, logLine: {
    ...press.logLine, timestamp: drop.timestamp, lineIndex: 15,
  } };
  expect(at(5046, 15, [press, suffix])).toMatchObject([{ seconds: row.seconds }]);
  const original = unit.auraEvents;
  unit.auraEvents = [gain, aura(3100, 11, LogEvent.SPELL_AURA_APPLIED),
    aura(3200, 12, LogEvent.SPELL_AURA_APPLIED), ...original.slice(1)];
  expect(at(5046)).toEqual([]);
  unit.auraEvents = original;
  press.powerCosts = [{ type: row.type, cost: row.cost + 1 }];
  expect(at(5046)).toEqual([]);
  press.powerCosts = [{ type: row.type, cost: row.cost }];
  drop.srcUnitId = enemy;
  expect(at(5046)).toEqual([]);
  drop.srcUnitId = owner;
  if (row.stacked) {
    drop.amount = 1;
    expect(at(5046)).toEqual([]);
  }
  gain.timestamp = gain.logLine.timestamp = start + 1001;
  prior.timestamp = prior.logLine.timestamp = start + 1200;
  press.timestamp = press.logLine.timestamp = start + 31090;
  drop.timestamp = drop.logLine.timestamp = start + 31100;
  drop.amount = row.stacked ? 2 : undefined;
  expect(at(31106)).toEqual([]);
});

it("腐化按可归属的枯萎凋零不同受害者减时，重叠地面和重复命中保持未知", () => {
  const unit = unitFor(CombatUnitSpec.DeathKnight_Unholy, CombatUnitClass.DeathKnight, 76155, 96289);
  const first = makeSpellCastEvent("43265", start + 4000, enemy, "enemy", owner) as typeof unit.spellCastEvents[number];
  first.logLine.lineIndex = 10;
  const next = makeSpellCastEvent("43265", start + 7000, enemy, "enemy", owner) as typeof unit.spellCastEvents[number];
  next.logLine.lineIndex = 14;
  const landed = (at: number, line: number, id: string, source = owner) => {
    const aim = makeDamageEvent(start + at, 100, id) as typeof unit.damageOut[number];
    aim.logLine.lineIndex = line;
    aim.srcUnitId = source;
    aim.spellId = "52212";
    return aim;
  };
  unit.damageOut = [
    landed(5000, 11, enemy), landed(6000, 12, enemy), landed(6500, 13, "Player-3"),
    landed(7100, 15, "Player-4"), landed(13500, 16, "Player-5", "Pet-0-1"),
    landed(18000, 17, "Player-6"),
  ];
  const at = (ms: number, cut?: number, casts = [first, next]) =>
    indexRecharge(unit, unit, casts, start)("1247378")?.([start + 2500], start + ms, 2, [], [], 30, cut)
      .evidence.filter(e => e.source === "1290864") ?? [];
  expect(at(5006, 11)).toEqual([]);
  expect(at(5006, 12)).toMatchObject([{ seconds: 0.3, lines: [10, 11] }]);
  expect(at(18006)).toMatchObject([{ seconds: 0.3, lines: [10, 11] },
    { seconds: 0.3, lines: [10, 13] }]);
  expect(at(18006, 50, [])).toEqual([]);
  const uncertain = { ...first, logLine: { ...first.logLine, lineIndex: undefined } };
  expect(at(5006, 12, [first, uncertain])).toEqual([]);
});

it.each(["432459", "432472"])("防骑共享武装 %s 的回充仅凭已见闪耀之光实耗减时", (id) => {
  const unit = unitFor(CombatUnitSpec.Paladin_Protection, CombatUnitClass.Paladin, 95229, 117874);
  const gain = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "327510", start + 3000, owner, owner, "BUFF") as typeof unit.auraEvents[number];
  const dose = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED_DOSE, "327510", start + 3200, owner, owner, "BUFF") as typeof unit.auraEvents[number];
  const drop = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED_DOSE, "327510", start + 5003, owner, owner, "BUFF") as typeof unit.auraEvents[number];
  gain.logLine.lineIndex = 20;
  dose.logLine.lineIndex = 21;
  dose.amount = 2;
  drop.logLine.lineIndex = 24;
  drop.amount = 1;
  unit.auraEvents = [gain, dose, drop];
  const cast = makeSpellCastEvent("85673", start + 5000, owner, "owner", owner) as typeof unit.spellCastEvents[number];
  cast.logLine.lineIndex = 23;
  cast.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: 0 }];
  const at = (end: number, beforeLine?: number, opening = unit) =>
    indexRecharge(unit, opening, [cast], start)(id)?.(
      [start + 2000, start + 2500], start + end, 2, [], [], 60, beforeLine,
    ).evidence ?? [];
  expect(at(5008)).toEqual([]);
  expect(at(5009, 24)).toEqual([]);
  const seen = at(5009, 25);
  expect(seen).toMatchObject([{ kind: "talent", source: "432919", seconds: 3, lines: [20, 21, 23, 24] }]);
  expect(chargeHistoryAt([2, 2.5], 60, 2, 5.009, { reductions: recoveryEffects(seen, start) }))
    .toMatchObject({ charges: 0, nextRecharge: 59 });
  expect(at(5009, 25, { ...unit, info: { ...unit.info!, talents: [] } })).toEqual([]);
  cast.powerCosts[0]!.cost = 50000;
  expect(at(5009)).toEqual([]);
  cast.powerCosts[0]!.cost = 0;
  drop.srcUnitId = enemy;
  expect(at(5009)).toEqual([]);
  drop.srcUnitId = owner;
  drop.amount = 2;
  expect(at(5009)).toEqual([]);
});

it.each(["357210", "433874"])("湮灭 %s 的本人冲流回执仅补一层悬空", (id) => {
  const unit = unitFor(CombatUnitSpec.Evoker_Devastation, CombatUnitClass.Evoker, 94943, 120123);
  const press = makeSpellCastEvent(id, start + 5000, enemy, "enemy", owner) as typeof unit.spellCastEvents[number];
  press.logLine.lineIndex = 20;
  const at = (end: number, beforeLine?: number, opening = unit) =>
    indexRecharge(unit, opening, [press], start)("358267")?.(
      [start + 1500, start + 3000], start + end, 2, [], [], 30, beforeLine,
    ).evidence.filter(e => e.source === "441257") ?? [];
  expect(at(5005)).toEqual([]);
  expect(at(5006, 20)).toEqual([]);
  const seen = at(5006, 21);
  expect(seen).toMatchObject([{ kind: "refund", source: "441257", lines: [20] }]);
  expect(chargeHistoryAt([1.5, 3], 30, 2, 5.006, { reductions: recoveryEffects(seen, start) }))
    .toMatchObject({ charges: 1, nextRecharge: 31.5 });
  expect(at(5006, 21, { ...unit, info: { ...unit.info!, talents: [] } })).toEqual([]);
  press.srcUnitId = enemy;
  expect(at(5006)).toEqual([]);
  press.srcUnitId = owner;
  press.logLine.event = LogEvent.SPELL_CAST_START;
  expect(at(5006)).toEqual([]);
  press.logLine.event = LogEvent.SPELL_CAST_SUCCESS;
  press.spellId = "442204";
  expect(at(5006)).toEqual([]);
});

it("冰霜射线只按同人同目标的真实冻结掉层和完整冰枪回执减时", () => {
  const unit = unitFor(CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage, 62184, 80250);
  unit.info!.talents.push({ id1: 109916, id2: 136183, count: 1 }, { id1: 109667, id2: 135918, count: 1 });
  const aura = (event: LogEvent, time: number, line: number, amount: number) => {
    const row = makeAuraEvent(event, "1221389", start + time, owner, enemy, "DEBUFF") as typeof unit.auraEvents[number];
    row.logLine.lineIndex = line;
    row.logLine.parameters = ["DEBUFF", amount];
    return row;
  };
  const hit = (id: string, line: number) => {
    const row = makeDamageEvent(start + 5000, 100, enemy) as typeof unit.damageOut[number];
    row.logLine.lineIndex = line;
    row.srcUnitId = owner;
    row.spellId = id;
    return row;
  };
  const gain = aura(LogEvent.SPELL_AURA_APPLIED_DOSE, 4100, 20, 9);
  const loss = aura(LogEvent.SPELL_AURA_REMOVED_DOSE, 5000, 22, 3);
  const shatter = hit("1246949", 23);
  const lance = hit("228598", 24);
  const act = (...rows: typeof unit.auraEvents) => {
    unit.actionOut = rows as unknown as typeof unit.actionOut;
  };
  const at = (end = 5006, line?: number, opening = unit) =>
    indexRecharge(unit, opening, [], start)("205021")?.(
      [start + 1500], start + end, 1, [], [], 60, line,
    ).evidence.filter(e => e.source === "1247798") ?? [];

  act(gain, loss);
  unit.damageOut = [shatter, lance];
  expect(at(5005)).toEqual([]);
  expect(at(5006, 24)).toEqual([]);
  const evidence = at(5006, 25);
  expect(evidence).toMatchObject([{ kind: "talent", atMs: start + 5000, lines: [20, 22, 23, 24] }]);
  expect(evidence[0]?.seconds).toBeCloseTo(0.6);
  expect(at(5006, 25, { ...unit, info: { ...unit.info!, talents: [] } })).toEqual([]);
  act(gain, aura(LogEvent.SPELL_AURA_REMOVED_DOSE, 5000, 22, 6));
  expect(at()).toEqual([]);
  act(aura(LogEvent.SPELL_AURA_APPLIED_DOSE, 4100, 20, 15), loss);
  expect(at()).toEqual([]);
  unit.info!.talents.push({ id1: 62182, id2: 80248, count: 1 });
  expect(at()[0]?.seconds).toBeCloseTo(1.2);
  unit.info!.talents.pop();
  act(gain, loss);

  unit.damageOut = [shatter];
  lance.logLine.event = LogEvent.SPELL_MISSED;
  unit.missesOut = [{ ...lance, missType: "REFLECT" }] as NonNullable<typeof unit.missesOut>;
  expect(at()).toEqual([]);
  unit.missesOut = [{ ...lance, missType: "ABSORB" }] as NonNullable<typeof unit.missesOut>;
  expect(at()).toHaveLength(1);
  unit.missesOut = [];
  lance.logLine.event = LogEvent.SPELL_DAMAGE;
  unit.damageOut = [shatter, { ...lance, destUnitId: "Player-3" }];
  expect(at()).toEqual([]);
  unit.damageOut = [shatter, lance, hit("228598", 25)];
  expect(at()).toEqual([]);
  expect(at(5006, 25)).toHaveLength(1);
  unit.damageOut = [shatter, lance];
  act(loss);
  expect(at()).toEqual([]);
  act(gain, { ...loss, logLine: { ...loss.logLine, event: LogEvent.SPELL_AURA_REMOVED } });
  expect(at()).toEqual([]);
  act(gain, { ...loss, logLine: { ...loss.logLine, lineIndex: 26 } });
  expect(at()).toEqual([]);
  act(gain, loss);
  unit.damageOut = [shatter, { ...lance, srcUnitId: "Player-3" }];
  expect(at()).toEqual([]);
});

it.each([
  [CombatUnitSpec.Mage_Arcane, "153626", "443763", "444720"],
  [CombatUnitSpec.Mage_Frost, "84714", "443722", "444487"],
  [CombatUnitSpec.Mage_Frost, "198149", "443722", "444487"],
])("%s %s 分开已证的碎片命中，保留原始截止行", (spec, target, splinter, splash) => {
  const unit = unitFor(spec, CombatUnitClass.Mage, 94655, 117258);
  const hit = (line: number, dest: string, health: number, id = splinter, shape = "ST", max = 2000) => {
    const row = makeDamageEvent(start + 5000, 100, dest) as typeof unit.damageOut[number];
    row.srcUnitId = owner;
    row.spellId = id;
    row.logLine.lineIndex = line;
    const fields = Array<string | number>(41).fill("nil");
    fields[0] = owner;
    fields[4] = dest;
    fields[8] = Number(id);
    fields[11] = dest;
    fields[13] = health;
    fields[14] = max;
    fields[30] = 100;
    fields[32] = -1;
    fields[40] = shape;
    row.logLine.parameters = fields;
    return row;
  };
  const absorb = (line: number, dest: string, type = "ABSORB") => {
    const row = hit(line, dest, 0);
    return { ...row, missType: type, logLine: { ...row.logLine, event: LogEvent.SPELL_MISSED,
      parameters: [...row.logLine.parameters.slice(0, 11), type, "nil", 100, 100, "nil", "ST"] } };
  };
  const a = hit(10, enemy, 1000);
  const b = hit(11, enemy, 900);
  const c = absorb(12, "Player-3");
  const project = (raw = true) => {
    const rawLines = Array<string>(30).fill("");
    const date = new Date(start + 5000);
    const wall = [date.getHours(), date.getMinutes(), date.getSeconds()]
      .map(value => String(value).padStart(2, "0")).join(":");
    const stamp = `${date.getMonth() + 1}/${date.getDate()}/${date.getFullYear()} ${wall}.00010`;
    for (const row of [...unit.damageOut, ...(unit.missesOut ?? [])]) {
      if (raw && row.logLine.parameters.length >= 11)
        rawLines[row.logLine.lineIndex!] =
          `${stamp}  ${row.logLine.event},${row.logLine.parameters.join(",")}`;
    }
    const slim = <T extends Pick<typeof a, "logLine">>(row: T): T => ({
      ...row, logLine: { ...row.logLine, parameters: Array<string>(13).fill("") },
    });
    const readUnit = { ...unit, damageOut: unit.damageOut.map(slim), missesOut: unit.missesOut?.map(slim) };
    return { readUnit, rawLines };
  };
  const at = (line?: number, ms = 5006, raw = true, rawMismatch = false) => {
    const { readUnit, rawLines } = project(raw);
    if (rawMismatch) rawLines[11] = rawLines[11]!.replace(".00010 ", ".00110 ");
    return indexRecharge(readUnit, unit, [], start, undefined, undefined, undefined, {
      startTime: start, endTime: start + 60000, durationInSeconds: 60, units: { [owner]: readUnit },
      startInfo: {}, rawLines, timezone: "local",
    } as unknown as AtomicArenaCombat)(target)?.(
      [start + 1500], start + ms, 1, [], [], 60, line,
    ).evidence.filter(e => e.source === "444986").map(e => e.lines) ?? [];
  };
  unit.damageOut = [b, a, hit(13, "Player-4", 800, splash)];
  unit.missesOut = [c];
  expect(at(undefined, 5005)).toEqual([]);
  expect(at(10)).toEqual([]);
  expect(at(11)).toEqual([[10]]);
  expect(at(12)).toEqual([[10], [10, 11]]);
  expect(at(13)).toEqual([[10], [10, 11], [10, 12]]);
  expect(at()).toEqual([[10], [10, 11], [10, 12]]);
  expect(at(undefined, 5006, false)).toEqual([[10]]);
  expect(at(undefined, 5006, true, true)).toEqual([[10], [10, 12]]);
  if (target === "84714") {
    const { readUnit, rawLines } = project();
    readUnit.spellCastEvents = [
      makeSpellCastEvent(target, start + 1500, enemy, "enemy", owner) as typeof readUnit.spellCastEvents[number],
    ];
    const combat = { startTime: start, endTime: start + 60000, durationInSeconds: 60,
      units: { [owner]: readUnit }, startInfo: {}, rawLines, timezone: "local" } as unknown as AtomicArenaCombat;
    const replay = makeReplayCooldown(combat, readUnit, id => id === target);
    let trace: RechargeTrace | undefined;
    replay(start + 5006, "live", { id: target, record: result => { trace = result; } });
    const splinters = trace?.adjustments?.filter(e => e.source === "444986");
    expect(splinters?.map(e => e.lines)).toEqual([[10], [10, 11], [10, 12]]);
    expect(splinters?.map(e => e.estimateOnly)).toEqual([undefined, true, true]);
    expect(recoveryEffects(splinters!, start)).toHaveLength(1);
    expect(recoveryEffects(splinters!, start, true)).toHaveLength(3);
  }

  unit.missesOut = [];
  for (const invalid of [
    hit(11, enemy, 1000),
    hit(11, enemy, 899),
    hit(11, enemy, 900, splinter, "ST", 2100),
    hit(14, enemy, 900),
    hit(11, "Player-3", 900, splinter, "AOE"),
    hit(11, owner, 900),
    { ...hit(11, "Player-3", 900), srcUnitId: "Player-different" },
    { ...hit(11, "Player-3", 900), logLine: { ...a.logLine, lineIndex: 11 } },
  ]) {
    unit.damageOut = [a, invalid];
    expect(at()).toEqual([[10]]);
  }
  unit.damageOut = [a, b, { ...hit(11, "Player-3", 800) }];
  expect(at()).toEqual([[10]]);
  unit.damageOut = [a, { ...hit(11, "Player-3", 900), logLine: { ...a.logLine, lineIndex: -1 } }];
  expect(at()).toEqual([[10]]);
  unit.damageOut = [a];
  unit.missesOut = [absorb(11, enemy), absorb(12, enemy), absorb(13, "Player-4", "REFLECT")];
  expect(at()).toEqual([[10]]);
  unit.missesOut = [c];
  unit.damageOut = [{ ...a, logLine: { ...a.logLine, parameters: [] } }];
  expect(at()).toEqual([[10]]);

  unit.damageOut = [a, b];
  unit.missesOut = [];
  unit.auraEvents = Array.from({ length: 6 }, (_, i) => {
    const row = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(2000 + i), start + 5005, owner, owner, "BUFF") as typeof unit.auraEvents[number];
    row.logLine.lineIndex = 15 + i;
    return row;
  });
  expect(at(15)).toEqual([[10], [10, 11]]);
  expect(at()).toEqual([]);
});
