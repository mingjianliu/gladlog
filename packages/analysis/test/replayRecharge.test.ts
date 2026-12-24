import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { recoveryRules } from "../src/data/replayRechargeRules";
import { chargeHistoryAt } from "../src/utils/cooldowns";
import { makeReplayCooldown, type RechargeTrace } from "../src/utils/replayCooldown";
import {
  causalityEvidence,
  grantEvidence,
  indexRecharge,
  recoveryEffects,
  restoredChargeBounds,
  setEvidence,
  talentEvidence,
} from "../src/utils/replayRecharge";
import { makeAuraEvent, makeDamageEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});
const start = Date.UTC(2026, 11, 13),
  who = "Player-1";
function cast(id: string, t: number) {
  return makeSpellCastEvent(id, start + t, who, who, who);
}
function aura(id: string, t: number, applied: boolean, source = who) {
  return makeAuraEvent(
    applied ? LogEvent.SPELL_AURA_APPLIED : LogEvent.SPELL_AURA_REMOVED,
    id,
    start + t,
    source,
    who,
    "BUFF",
  );
}
function hero(
  spec: string,
  items: string[],
  events: ReturnType<typeof cast>[],
  auras: ReturnType<typeof aura>[],
) {
  return makeUnit(who, {
    spec: spec as CombatUnitSpec,
    class: spec === "270" ? CombatUnitClass.Monk : CombatUnitClass.Priest,
    info: {
      equipment: items.map((id) => ({ id })),
      talents: [],
      pvpTalents: [],
      statValues: Array(22).fill(0),
      specId: Number(spec),
    },
    spellCastEvents: events,
    auraEvents: auras,
  });
}
const gear = ["271517", "271518", "271519", "271520"];
function setup(items = gear) {
  const first = cast("467307", 5000),
    gain = aura("1296687", 5500, true),
    next = cast("467307", 6500),
    drop = aura("1296687", 6518, false);
  const unit = hero("270", items, [first, next], [gain, drop]);
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [who]: unit },
    rawLines: [],
    startInfo: {},
  } as unknown as AtomicArenaCombat;
  const read = makeReplayCooldown(combat, unit, (id) => id === "467307");
  return (ms: number) => {
    let trace: RechargeTrace | undefined;
    read(start + ms, "live", {
      id: "467307",
      record: (t) => {
        trace = t;
      },
    });
    return trace;
  };
}
it("织雾四件套的回执到达后再更正消费，保留真实按键", () => {
  const at = setup();
  expect(at(6517)?.history.filter((e) => e.kind === "spend" || e.kind === "reanchor")).toHaveLength(2);
  const t = at(6518);
  expect(t?.spendsMs).toEqual([start + 5000, start + 6500]);
  expect(t?.paidMs).toEqual([start + 5000]);
  expect(t?.restored).toEqual({ refunded: 0, reset: 0, min: 0, max: 0 });
  expect(t?.adjustments?.[0]).toMatchObject({ source: "1296687", kind: "grant", atMs: start + 6518 });
  expect(at(6517)?.adjustments).toBeUndefined();
  expect(setup(gear.slice(0, 3))(6518)?.paidMs).toBeUndefined();
});
it.each([
  ["414556", "33076"],
  ["375981", "8092"],
  ["1262830", "187874"],
  ["1296687", "467307"],
])("临时授权 %s 必须同人、在期限内唯一配对", (buff, spell) => {
  const gain = aura(buff, 3000, true),
    press = cast(spell, 4500),
    drop = aura(buff, 4500, false);
  const unit = hero("257", [], [press], [gain, drop]);
  const pair = () => grantEvidence(unit, unit.spellCastEvents, unit.auraEvents, [spell], start);
  expect(pair()).toHaveLength(1);
  unit.spellCastEvents.push({ ...unit.spellCastEvents[0]! });
  expect(pair()).toHaveLength(0);
  unit.spellCastEvents.pop();
  unit.auraEvents[0]!.srcUnitId = "other";
  expect(pair()).toHaveLength(0);
  unit.auraEvents.shift();
  expect(pair()).toHaveLength(0);
});
it("戒律套装要求不同装备，苦修只为稍早的心灵震爆减秒", () => {
  const u = hero("256", ["271553", "271554"], [cast("8092", 6000), cast("47540", 7100)], []);
  const adjust = indexRecharge(u, u, u.spellCastEvents, start)("8092")!;
  expect(adjust([start + 6000], start + 7099, 1, [], []).evidence).toEqual([]);
  expect(adjust([start + 6000], start + 7100, 1, [], []).evidence).toMatchObject([
    { kind: "set", source: "1296577", seconds: 1 },
  ]);
  expect(adjust([start + 7100], start + 8000, 1, [], []).evidence).toEqual([]);
  const duplicate = hero("256", ["271553", "271553"], u.spellCastEvents, []);
  expect(setEvidence(duplicate, duplicate.spellCastEvents, "8092", start)).toEqual([]);
});
it("雷光聚神茶只缩短消耗它的那一次踢", () => {
  const gain = aura("116680", 3000, true),
    press = cast("467307", 4500),
    drop = aura("116680", 4550, false);
  const unit = hero("270", [], [press], [gain, drop]);
  const f = indexRecharge(unit, unit, unit.spellCastEvents, start)("467307")!;
  expect(f([start + 4500], start + 4549, 1, [], []).evidence).toEqual([]);
  expect(f([start + 4500], start + 4550, 1, [], []).evidence).toMatchObject([{ kind: "tea", seconds: 9 }]);
});
it("织雾上身仅证明暂时多一层上限，按键后到回执前不重复发放", () => {
  const at = setup();
  expect(at(5505)?.temporaryCapacity).toBeUndefined();
  expect(at(5506)).toMatchObject({
    capacity: 1, modeledCharges: 0, temporaryCapacity: { id: "1296687", extra: 1 },
  });
  expect(at(5506)?.heldGrant).toBeUndefined();
  expect(at(6500)?.temporaryCapacity).toBeUndefined();
  expect(at(6518)?.temporaryCapacity).toBeUndefined();
});
it("火焰新星需增强四件，爆炸射击同毫秒多目标只算一次", () => {
  const s = hero("263", ["271481", "271482", "271483", "271484"], [cast("333974", 4000)], []);
  expect(setEvidence(s, s.spellCastEvents, "187874", start)).toMatchObject([
    { source: "1296628", seconds: 1 },
  ]);
  const h = hero("254", ["271490", "271491", "271492", "271493"], [], []);
  const hit = cast("212680", 5000);
  hit.logLine.event = LogEvent.SPELL_DAMAGE;
  h.damageOut = [hit, { ...hit, destUnitId: "other" }] as typeof h.damageOut;
  for (const id of ["19434", "257044"])
    expect(setEvidence(h, [], id, start)).toMatchObject([{ source: "1296634", seconds: 0.25 }]);
  expect(setEvidence(h, [], "212431", start)).toEqual([]);
});

function explosiveShotSetFixture() {
  const hunter = hero("254", ["271490", "271491", "271492", "271493"], [], []);
  const damage = (id: string, t: number, target: string, periodic = false) => ({
    ...makeDamageEvent(start + t, 100, target),
    srcUnitId: who,
    spellId: id,
    logLine: { ...cast(id, t).logLine, event: periodic ? LogEvent.SPELL_PERIODIC_DAMAGE : LogEvent.SPELL_DAMAGE },
  }) as ICombatUnit["damageOut"][number];
  const miss = (id: string, t: number, target: string, periodic = false, missType = "ABSORB") => ({
    ...cast(id, t),
    destUnitId: target,
    missType,
    amount: 100,
    logLine: { ...cast(id, t).logLine, event: periodic ? LogEvent.SPELL_PERIODIC_MISSED : LogEvent.SPELL_MISSED },
  }) as NonNullable<ICombatUnit["missesOut"]>[number];
  return { hunter, damage, miss };
}

it("爆炸射击四件：真实主周期归并跨毫秒溅射，保留首条实伤的时间", () => {
  const { hunter, damage } = explosiveShotSetFixture();
  const tick = damage("212431", 4000, "primary", true);
  const first = damage("212680", 4028, "other1");
  const second = damage("212680", 4029, "other2");
  hunter.damageOut = [tick, first, second];
  for (const id of ["19434", "257044"])
    expect(setEvidence(hunter, [], id, start)).toMatchObject([
      { atMs: start + 4028, seconds: 0.25, lines: [first.logLine.lineIndex] },
    ]);
});

it("爆炸射击四件：已落地的全吸收主周期与次目标全吸收共属一次，等候证据窗读完", () => {
  const { hunter, miss } = explosiveShotSetFixture();
  const tick = miss("212431", 4000, "primary", true);
  const first = miss("212680", 4020, "other1");
  hunter.missesOut = [tick, first, miss("212680", 4021, "other2")];
  const read = indexRecharge(hunter, hunter, [], start)("19434")!;
  expect(read([start + 3500], start + 4100, 1, [], []).evidence).toEqual([]);
  expect(read([start + 3500], start + 4101, 1, [], []).evidence).toMatchObject([
    { atMs: start + 4020, visibleAtMs: start + 4101, seconds: 0.25,
      lines: [tick.logLine.lineIndex, first.logLine.lineIndex] },
  ]);
  expect(read([start + 3500], start + 4101, 1, [], [], 0, first.logLine.lineIndex).evidence).toEqual([]);
});

it("爆炸射击四件：拒绝相邻主周期竞争、反序行、其他来源和空次目标", () => {
  const { hunter, miss } = explosiveShotSetFixture();
  const precedingLine = miss("212680", 4020, "other");
  const tick = miss("212431", 4000, "primary", true);
  const secondTick = miss("212431", 3980, "second-primary", true);
  const nextTick = miss("212431", 4041, "next-primary", true);
  const validMiss = miss("212680", 4020, "other");
  for (const rows of [
    [tick],
    [tick, { ...validMiss, destUnitId: "" }],
    [tick, { ...validMiss, destUnitId: "primary" }],
    [tick, { ...validMiss, srcUnitId: "other-hunter" }],
    [tick, { ...validMiss, missType: "IMMUNE" }],
    [tick, validMiss, miss("212680", 4030, "")],
    [tick, precedingLine],
    [tick, secondTick, validMiss],
    [tick, validMiss, nextTick],
    [tick, miss("212680", 4101, "other")],
  ]) {
    hunter.missesOut = rows;
    expect(setEvidence(hunter, [], "19434", start)).toEqual([]);
  }
});

it("爆炸射击四件：实伤加全吸收只有一次，随后有独立主周期时才再计", () => {
  const { hunter, damage, miss } = explosiveShotSetFixture();
  const firstTick = damage("212431", 4000, "primary", true);
  const firstAbsorb = miss("212680", 4020, "other1");
  const firstDamage = damage("212680", 4021, "other2");
  const secondTick = miss("212431", 4240, "primary", true);
  const secondAbsorb = miss("212680", 4259, "other1");
  hunter.damageOut = [firstTick, firstDamage];
  hunter.missesOut = [firstAbsorb, secondTick, secondAbsorb];
  expect(setEvidence(hunter, [], "257044", start)).toMatchObject([
    { atMs: start + 4021, lines: [firstDamage.logLine.lineIndex] },
    { atMs: start + 4259, lines: [secondTick.logLine.lineIndex, secondAbsorb.logLine.lineIndex] },
  ]);
});

it("爆炸射击四件：后到的竞争主周期不能改写较早或截行的读数", () => {
  const { hunter, damage } = explosiveShotSetFixture();
  const tick = damage("212431", 4000, "primary", true);
  const first = damage("212680", 4028, "other1");
  const second = damage("212680", 4029, "other2");
  const competing = damage("212431", 4045, "late-primary", true);
  hunter.damageOut = [tick, first, second, competing];
  const read = indexRecharge(hunter, hunter, [], start)("19434")!;
  const setAt = (t: number, line?: number) =>
    read([start + 3500], start + t, 1, [], [], 0, line).evidence
      .filter(e => e.source === "1296634").map(e => e.atMs - start);
  expect(setAt(4028)).toEqual([4028]);
  expect(setAt(4030)).toEqual([4028]);
  expect(setAt(4120, competing.logLine.lineIndex)).toEqual([4028]);
  expect(setAt(4120, competing.logLine.lineIndex! + 1)).toEqual([4028, 4029]);
});
it.each(["19434", "257044"])("爆炸射击四件在 %s 的时间和行号截止前不读取后续重报", id => {
  const { hunter, damage } = explosiveShotSetFixture();
  hunter.damageOut = [damage("212431", 4000, "primary", true),
    damage("212680", 4001, "other1"), damage("212680", 4002, "other2")];
  const firstLine = hunter.damageOut[2]!.logLine.lineIndex! + 1;
  hunter.auraEvents = Array.from({ length: 6 }, (_, i) => {
    const row = aura(String(70000 + i), 4005, true);
    row.logLine.lineIndex = firstLine + i;
    return row;
  }) as ICombatUnit["auraEvents"];
  const read = indexRecharge(hunter, hunter, [], start)(id)!;
  const credit = (t: number, line?: number) =>
    read([start + 3500], start + t, 1, [], [], 0, line).evidence
      .filter(e => e.source === "1296634").map(e => e.atMs - start);
  expect(credit(4003)).toEqual([4001]);
  expect(credit(4005, firstLine + 5)).toEqual([4001]);
  expect(credit(4005, firstLine + 6)).toEqual([4001, 4002]);
  expect(credit(4005)).toEqual([4001, 4002]);
});
it("毁灭闪电四件估算只认闭合的本人火焰新星回执，不增扣次", () => {
  const gear = ["271481", "271482", "271483", "271484"];
  const press = cast("187874", 3000);
  const circuit = (t: number) => aura("1299991", t, true) as unknown as ICombatUnit["auraEvents"][number];
  const explosion = (t: number, target: string) => ({
    ...makeDamageEvent(start + t, 100, target), spellId: "333977", srcUnitId: who,
  }) as ICombatUnit["damageOut"][number];
  const gain = circuit(4000);
  const hit = explosion(4000, "enemy-1");
  const otherHit = explosion(4000, "enemy-2");
  const unit = hero("263", gear, [press], [gain]);
  unit.damageOut = [hit, otherHit];
  const read = (end: number, beforeLine?: number, opening = unit) =>
    indexRecharge(unit, opening, unit.spellCastEvents, start)("187874")?.(
      [press.timestamp], start + end, 1, [], [], 10, beforeLine,
    );
  expect(read(4005)?.evidence ?? []).toEqual([]);
  const hitLine = hit.logLine.lineIndex!;
  expect(read(4006, hitLine)?.evidence ?? []).toEqual([]);
  expect(read(4006, hitLine + 1)).toMatchObject({
    paid: [press.timestamp],
    evidence: [{ source: "1296628", seconds: 1, lines: [gain.logLine.lineIndex, hit.logLine.lineIndex] }],
  });
  expect(read(4006, undefined, hero("263", gear.slice(0, 3), [press], [gain]))?.evidence ?? []).toEqual([]);

  unit.auraEvents = [gain, circuit(6000)];
  unit.damageOut.push(explosion(6000, "enemy-1"));
  expect(read(6006)?.evidence).toHaveLength(1);
  const relisted = Array.from({ length: 5 }, (_, i) => aura(String(i + 1), 4004, true));
  unit.auraEvents = [gain, ...relisted] as ICombatUnit["auraEvents"];
  expect(read(4006)?.evidence ?? []).toEqual([]);
  unit.auraEvents = [{ ...gain, logLine: { ...gain.logLine, event: LogEvent.SPELL_AURA_REFRESH } }];
  expect(read(4006)?.evidence ?? []).toEqual([]);
  unit.auraEvents = [gain];
  unit.damageOut = [{ ...hit, srcUnitId: "other" }];
  expect(read(4006)?.evidence ?? []).toEqual([]);
  unit.damageOut = [hit];
  unit.spellCastEvents.push(cast("333974", 4003) as unknown as ICombatUnit["spellCastEvents"][number]);
  expect(read(4006)?.evidence).toHaveLength(1);
});
it("瞄准射击在百发百中内只按实际覆盖加速，开场重报不抹掉后续周期", () => {
  const u = hero("254", [], [], [aura("288613", 12000, true), aura("288613", 13000, false)]);
  const adjust = indexRecharge(u, u, [], start)("19434")!;
  const read = (t: number) => adjust([start + 100, start + 11000], start + t, 2, [], [], 4).evidence;
  expect(read(12000)).toHaveLength(0);
  expect(read(12500)[0]?.seconds).toBeCloseTo(0.2);
  expect(read(14500)[0]?.seconds).toBeCloseTo(0.4);
});
it("单充能按施放时快照，不向后追溯也不减第二层", () => {
  const u = hero("73", [], [], [aura("107574", 3000, true), aura("107574", 4000, false)]);
  const adjust = indexRecharge(u, u, [], start)("6343")!;
  expect(adjust([start + 3500], start + 6000, 1, [], [], 6).evidence).toMatchObject([
    { kind: "snapshot", seconds: 3 },
  ]);
  expect(adjust([start + 2500], start + 6000, 1, [], [], 6).evidence).toEqual([]);
  expect(adjust([start + 3500], start + 6000, 2, [], [], 6).evidence).toEqual([]);
});

it("修正后的过零保留为未知，显示按普通时钟给出截止点与半秒宽限", () => {
  const first = cast("467307", 5000),
    gain = aura("1296687", 5500, true),
    second = cast("467307", 8000),
    drop = aura("1296687", 8018, false);
  const u = hero("270", gear, [first, second], [gain, drop]);
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [who]: u },
    rawLines: [],
    startInfo: {},
  } as unknown as AtomicArenaCombat;
  const read = makeReplayCooldown(combat, u, (id) => id === "467307");
  let trace: RechargeTrace | undefined;
  read(start + 8500, "live", {
    id: "467307",
    record: (t) => {
      trace = t;
    },
  });
  const due = start + 8000 + Math.round(trace!.recoverySeconds * 1000);
  const at = (t: number) => read(t, "live").find((x) => x.id === "467307");
  expect(at(due - 501)?.state).toEqual("unknown");
  expect(at(due - 500)).toMatchObject({ state: "ready-modeled", readyMs: due, returnWithinSlack: true });
  expect(at(due)).toMatchObject({ state: "ready-modeled", readyMs: null, returnWithinSlack: false });
});

it("两层耗尽，免费、返一层、全重置和跨层减秒分别保留正确进度", () => {
  const state = (kind: "grant" | "refund" | "reset" | "talent", seconds?: number) =>
    chargeHistoryAt([1, 2], 10, 2, 5, {
      reductions: recoveryEffects([{ kind, source: "test", lines: [1], atMs: start + 5000, seconds }], start),
    });
  expect(state("grant")).toMatchObject({ charges: 0, nextRecharge: 11 });
  expect(state("refund")).toMatchObject({ charges: 1, nextRecharge: 11 });
  expect(state("reset")).toMatchObject({ charges: 2, nextRecharge: Infinity });
  expect(state("talent", 7)).toMatchObject({ charges: 1, nextRecharge: 14 });
});
it("确证自燃返还一层，不因重复记录回满，也不颠倒同毫秒先后", () => {
  const c = cast("190319", 5000);
  const h = hero("63", [], [c, c], []);
  h.info!.talents = [{ id1: 109412, id2: 135622, count: 1 }];
  const read = indexRecharge(h, h, h.spellCastEvents, start)("108853")!;
  const at = (end: number, press = 2000) =>
    read([start + 1500, start + press], start + end, 3, [], [], 12).evidence;
  expect(at(4999)).toEqual([]);
  expect(at(5000)).toMatchObject([{ kind: "refund", source: "451875" }]);
  expect(at(5001, 5000)).toEqual([]);
  const other = hero("63", [], [c], []);
  expect(
    indexRecharge(other, other, [c] as typeof other.spellCastEvents, start)("108853")?.(
      [start + 2000],
      start + 6000,
      2,
      [],
      [],
      12,
    ).evidence ?? [],
  ).toEqual([]);
});
it("触发授权只在本人真实获得后计算，拒绝重报、重复刷新和无来源叠层", () => {
  const gain = aura("1257350", 4000, true);
  const dose = aura("1257350", 4100, true);
  dose.amount = 2;
  dose.logLine.event = LogEvent.SPELL_AURA_APPLIED_DOSE;
  const refresh = aura("1257350", 4100, true);
  refresh.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  const h = hero("63", [], [], [gain, dose, refresh]);
  h.info!.talents = [{ id1: 110423, id2: 137036, count: 1 }];
  const read = indexRecharge(h, h, [], start)("108853")!;
  const at = (ms: number) => read([start + 2000], start + ms, 3, [], [], 12).evidence;
  expect(at(4005)).toEqual([]);
  expect(at(4105)).toHaveLength(1);
  expect(at(4106)).toMatchObject([{ seconds: 2.5 }, { seconds: 2.5 }]);
  const rules = recoveryRules.filter((r) => r.source === "1257349");
  expect(talentEvidence(hero("63", [], [], [dose]), [], rules, start)).toEqual([]);
  expect(
    talentEvidence(
      hero("63", [], [], [gain, ...Array.from({ length: 5 }, (_, i) => aura(String(i), 4004, true)), dose]),
      [],
      rules,
      start,
    ),
  ).toEqual([]);
  expect(
    talentEvidence(hero("63", [], [], [aura("1257350", 4000, true, "other")]), [], rules, start),
  ).toEqual([]);
});
it("每次直伤只抵一次，不从周期伤害、他人或错目标推断", () => {
  const c = cast("11366", 4000),
    hit = cast("11366", 4200);
  hit.logLine.event = LogEvent.SPELL_DAMAGE;
  const h = hero("63", [], [c], []);
  const run = (events: (typeof hit)[]) =>
    talentEvidence(
      { ...h, damageOut: events as typeof h.damageOut },
      h.spellCastEvents,
      recoveryRules.filter((r) => r.source === "342344"),
      start,
    );
  expect(run([hit, hit])).toMatchObject([{ seconds: 0.5 }]);
  expect(
    run([
      { ...hit, destUnitId: "other" },
      { ...hit, srcUnitId: "other" },
    ]),
  ).toEqual([]);
  hit.logLine.event = LogEvent.SPELL_PERIODIC_DAMAGE;
  expect(run([hit])).toEqual([]);
});
it("织雾茶重置与复苏之雾减秒独立，武僧不同专精不互借", () => {
  const h = hero("270", [], [cast("116680", 3500), cast("115151", 4000)], []);
  h.info!.talents = [
    { id1: 101125, id2: 124909, count: 1 },
    { id1: 101127, id2: 125932, count: 1 },
  ];
  const read = indexRecharge(h, h, h.spellCastEvents, start)("467307")!;
  expect(read([start + 2000], start + 4100, 1, [], [], 12).evidence).toMatchObject([
    { kind: "talent", seconds: 1 },
    { kind: "reset" },
  ]);
});
it("因果律只按引导目标实际跳数结算，四件套按不同装备计数", () => {
  const c = cast("356995", 4000),
    hit = cast("356995", 4500);
  hit.logLine.event = LogEvent.SPELL_PERIODIC_DAMAGE;
  const run = (items: string[]) => {
    const h = hero("1467", items, [c], []);
    h.damageOut = [hit, { ...hit, destUnitId: "other" }] as typeof h.damageOut;
    return causalityEvidence(h, h.spellCastEvents, start);
  };
  const items = ["271499", "271500", "271501"];
  expect(run([...items, "271501"])).toMatchObject([{ kind: "talent", seconds: 0.5 }]);
  expect(run([...items, "271502"])).toMatchObject([{ kind: "set", seconds: 0.55 }]);
});

it.each([
  ["70", 81523, 102493, "184575", "406086"],
  ["64", 62179, 80244, "44614", "190446"],
  ["1480", 107770, 133106, "1226019", "1238495"],
] as const)(
  "专精 %s 只凭本人首次触发返一层，不把重复应用、刷新或他人的光环算作回满",
  (spec, id1, id2, spell, buff) => {
    const again = aura(buff, 4300, true);
    again.logLine.event = LogEvent.SPELL_AURA_REFRESH;
    const u = hero(
      spec,
      [],
      [],
      [aura(buff, 3000, true, "other"), aura(buff, 4000, true), aura(buff, 4100, true), again],
    );
    u.info!.talents = [{ id1, id2, count: 1 }];
    const at = indexRecharge(u, u, [], start)(spell)!;
    expect(at([start + 1100, start + 2100], start + 4005, 2, [], [], 10).evidence).toEqual([]);
    const q = at([start + 1100, start + 2100], start + 4500, 2, [], [], 10);
    expect(q.evidence).toMatchObject([{ kind: "refund", atMs: start + 4000 }]);
    expect(
      chargeHistoryAt([1.1, 2.1], 10, 2, 4.5, { reductions: recoveryEffects(q.evidence, start) }),
    ).toMatchObject({ charges: 1, nextRecharge: 11.1 });
  },
);
it("同一复仇回避按键只为已学无拘强袭的浩劫返还邪能之刃", () => {
  const c = cast("198793", 3000);
  for (const spec of ["577", "581"]) {
    const u = hero(spec, [], [c], []);
    u.info!.talents = [{ id1: 94911, id2: 123047, count: 1 }];
    const a = indexRecharge(u, u, u.spellCastEvents, start)("232893")?.(
      [start + 1300],
      start + 3500,
      1,
      [],
      [],
      10,
    );
    expect(a?.evidence ?? []).toMatchObject(spec === "577" ? [{ kind: "reset", source: "444931" }] : []);
  }
});

it.each([1, 2])("两个火法天赋按开场实际等级 %i 返还层数和减秒，满层丢弃溢出", (count) => {
  const c = cast("190319", 4000);
  const h = hero("63", [], [c], [aura("1257350", 6000, true)]);
  h.info!.talents = [
    { id1: 109412, id2: 135622, count },
    { id1: 110423, id2: 137036, count },
  ];
  const read = indexRecharge(h, h, h.spellCastEvents, start)("108853")!;
  const events = read([start + 1200, start + 2200, start + 3200], start + 6100, 3, [], [], 12).evidence;
  expect(events.find((e) => e.source === "1257349")?.seconds).toBe(2.5 * count);
  const reductions = recoveryEffects(events, start);
  const state = chargeHistoryAt([1.2, 2.2, 3.2], 12, 3, 5, { reductions });
  expect(state.charges).toBe(count);
  expect(state.nextRecharge).toBeCloseTo(13.2);
  expect(chargeHistoryAt([1.2, 5], 12, 3, 5, { reductions })).toMatchObject({ charges: 2, nextRecharge: 17 });
});

it.each([
  ["71", 109679, 135933, "12294", "386631"],
  ["269", 108946, 134543, "107428", "1250554"],
] as const)("专精 %s 的确证光环重置，保留原始实扣", (spec, id1, id2, spell, buff) => {
  const u = hero(spec, [], [], [aura(buff, 4000, true)]);
  u.info!.talents = [{ id1, id2, count: 1 }];
  const read = indexRecharge(u, u, [], start)(spell)!;
  const q = read([start + 1500], start + 4100, 1, [], [], 10);
  expect(q.evidence).toMatchObject([{ kind: "reset", atMs: start + 4000 }]);
  expect(q.paid).toEqual([start + 1500]);
  expect(read([start + 1500, start + 4000], start + 4100, 1, [], [], 10).evidence).toEqual([]);
});
it("同一次眼镜蛇射击独立作用于两个池，未选尖刺鳞片时只减杀戮命令", () => {
  for (const picked of [false, true]) {
    const u = hero("253", [], [cast("193455", 3500)], []);
    u.info!.talents = [
      { id1: 102354, id2: 126416, count: 1 },
      ...(picked ? [{ id1: 102353, id2: 126415, count: 1 }] : []),
    ];
    const read = indexRecharge(u, u, u.spellCastEvents, start);
    const events = (id: string) => read(id)?.([start + 1500], start + 4000, 2, [], [], 12).evidence ?? [];
    expect(events("34026")).toMatchObject([{ kind: "talent", seconds: 1 }]);
    expect(events("217200")).toMatchObject(picked ? [{ kind: "talent", seconds: 2 }] : []);
  }
});

it("同池返还与存量并存时只记录上下界，不假定消费顺序", () => {
  const at = (spent: number[], end: number) =>
    restoredChargeBounds(
      2,
      chargeHistoryAt(spent, 10, 2, end, {
        reductions: [2, 3].map((atSeconds) => ({
          atSeconds,
          seconds: Infinity,
          oneCharge: true as const,
        })),
      }).history,
    );
  expect(at([1], 3)).toEqual({ refunded: 1, reset: 0, min: 1, max: 1 });
  expect(at([1, 4], 5)).toEqual({ refunded: 1, reset: 0, min: 0, max: 1 });
  expect(at([1, 4], 15)).toMatchObject({ min: 0, max: 1 });
  expect(at([1, 4, 5], 6)).toMatchObject({ min: 0, max: 0 });
  expect(at([1, 4, 5, 6], 7)).toMatchObject({ min: 0, max: 0 });
  expect(at([1, 1.5, 4], 5)).toEqual({ refunded: 2, reset: 0, min: 1, max: 1 });
});

it("重置只补缺层，跨层减秒和自然回充不计为返还", () => {
  const { history } = chargeHistoryAt([1, 2, 5], 10, 2, 6, {
    reductions: [
      { atSeconds: 3, seconds: 10 },
      { atSeconds: 4, seconds: Infinity },
    ],
  });
  expect(restoredChargeBounds(2, history)).toEqual({
    refunded: 0,
    reset: 1,
    min: 0,
    max: 1,
  });
});

it("按开场天赋选择区分倒刺的减秒与狂野怒火的单层返还", () => {
  const b = cast("217200", 3000),
    w = cast("19574", 4000);
  const unit = hero("253", [], [b, w], []);
  const read = (id: string) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start)(id)?.([start + 1500], start + 4100, 2, [], [], 10)
      ?.evidence ?? [];
  expect(read("34026")).toEqual([]);
  const selected = hero("253", [], [b, w], []);
  selected.info!.talents = [
    { id1: 102343, id2: 126405, count: 1 },
    { id1: 102342, id2: 126404, count: 1 },
  ];
  const replay = indexRecharge(selected, selected, selected.spellCastEvents, start);
  expect(replay("34026")!([start + 1500], start + 4100, 2, [], [], 10).evidence).toMatchObject([
    { source: "393933", kind: "talent", seconds: 3 },
  ]);
  expect(replay("217200")!([start + 1500, start + 3000], start + 4100, 2, [], [], 10).evidence).toMatchObject(
    [{ source: "193532", kind: "refund" }],
  );
});

it("荷枪实弹只按新获得补一层，刷新与未获得的攻击不补", () => {
  const rule = recoveryRules.filter((r) => r.source === "194595");
  const gain = aura("194594", 3000, true),
    refresh = aura("194594", 4500, true);
  refresh.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  expect(talentEvidence(hero("254", [], [], [gain, refresh]), [], rule, start)).toMatchObject([
    { kind: "refund", atMs: start + 3000 },
  ]);
  expect(talentEvidence(hero("254", [], [], [refresh]), [], rule, start)).toEqual([]);
});

it("射击猎人的稳固射击仅在完成可见后减正在进行的瞄准射击回充", () => {
  const first = cast("19434", 2500);
  const second = cast("19434", 3980);
  const steady = cast("56641", 6000);
  const unit = hero("254", [], [first, second, steady, steady], []);
  unit.class = CombatUnitClass.Hunter;
  const at = (ms: number, beforeLine?: number) => liveTrace(unit, "19434", ms, beforeLine)!;
  const ordinary = at(5999);
  expect(ordinary.modeledCharges).toBe(0);
  expect(at(6005).adjustments?.some(e => e.source === "56641")).toBeFalsy();
  expect(at(6006, steady.logLine.lineIndex).adjustments?.some(e => e.source === "56641")).toBeFalsy();
  const reduced = at(6006, steady.logLine.lineIndex + 1);
  expect(reduced.adjustments?.filter(e => e.source === "56641")).toMatchObject([
    { atMs: steady.timestamp, seconds: 2, lines: [steady.logLine.lineIndex] },
  ]);
  expect(reduced.modeledNextMs).toBe(ordinary.modeledNextMs! - 2000);
  expect(reduced.modeledCharges).toBe(0);
  expect(reduced.restored).toEqual({ refunded: 0, reset: 0, min: 0, max: 0 });
  expect(reduced.spendsMs).toEqual([first.timestamp, second.timestamp]);

  steady.logLine.event = LogEvent.SPELL_CAST_START;
  expect(at(6006).adjustments?.some(e => e.source === "56641")).toBeFalsy();
  steady.logLine.event = LogEvent.SPELL_CAST_SUCCESS;
  steady.srcUnitId = "Player-2";
  expect(at(6006).adjustments?.some(e => e.source === "56641")).toBeFalsy();
  steady.srcUnitId = unit.id;
  unit.spec = "253" as CombatUnitSpec;
  expect(at(6006)?.adjustments?.some(e => e.source === "56641")).toBeFalsy();
});

it("自动致死打击保留原始交付，重报观察结束后才排除独立扣次", () => {
  const check = (end: number, mode = "") => {
    const blade = cast("446035", 2000),
      gain = aura("446035", 2000, true),
      loss = aura("446035", 2400, false),
      strike = cast("12294", 2500);
    strike.powerCosts = [{ type: CombatUnitPowerType.Rage, cost: mode === "paid" ? 30 : 0 }];
    if (mode === "wrong") gain.srcUnitId = "other";
    const h = hero(
      "71",
      [],
      [blade, strike, ...(mode === "duplicate" ? [cast("12294", 2500)] : [])],
      [gain, ...(mode === "removed" ? [loss] : [])],
    );
    if (mode !== "missing") h.info!.talents = [{ id1: 109815, id2: 136074, count: 1 }];
    return indexRecharge(h, h, h.spellCastEvents, start)("12294")?.(
      [start + 1500, start + 2500],
      start + end,
      1,
      [],
      [],
      5,
    );
  };
  expect(check(2506)).toMatchObject({
    paid: [start + 1500],
    evidence: [{ kind: "automatic", source: "386628" }],
  });
  expect(check(2505)?.paid).toHaveLength(2);
  for (const mode of ["wrong", "removed", "paid", "duplicate", "missing"])
    expect(check(2600, mode)?.paid ?? [1, 2]).toHaveLength(2);
});
it("逐发减秒须关联唯一引导、同一目标与实伤，重复或分裂命中不叠加", () => {
  const press = cast("257044", 2000);
  const hit = (t: number) => {
    const e = cast("257045", t);
    e.logLine.event = LogEvent.SPELL_DAMAGE;
    return e;
  };
  const h = hero("254", [], [press], []);
  h.damageOut = [
    hit(1999),
    hit(2100),
    hit(2100),
    { ...hit(2200), destUnitId: "other" },
    hit(2300),
    hit(4001),
  ] as typeof h.damageOut;
  const read = (casts: typeof h.spellCastEvents) =>
    talentEvidence(
      h,
      casts,
      recoveryRules.filter((r) => r.source === "1273132"),
      start,
    );
  expect(read(h.spellCastEvents).map((r) => [r.atMs - start, r.seconds])).toEqual([
    [2100, 0.5],
    [2300, 0.5],
  ]);
  expect(read([])).toEqual([]);
  expect(read([...h.spellCastEvents, ...h.spellCastEvents])).toEqual([]);
});

it("随机回充须有同人双回执和唯一原按钮，不跨共享池复制", () => {
  const check = (mode = "", end = 2200, button = "85288") => {
    const p = cast(button, 2000),
      companion = aura("1265560", 2125, true),
      gain = aura("280270", 2125, true);
    if (mode === "foreign") companion.srcUnitId = "other";
    if (mode === "refresh") companion.logLine.event = LogEvent.SPELL_AURA_REFRESH;
    const h = hero(
      "72",
      [],
      [p, ...(mode === "ambiguous" ? [cast("335097", 2050)] : [])],
      [...(mode === "missing" ? [] : [companion]), gain],
    );
    h.info!.talents = [
      { id1: 90390, id2: 112259, count: 1 },
      ...(mode === "noTalent" ? [] : [{ id1: 109964, id2: 136449, count: 1 }]),
    ];
    const read = indexRecharge(h, h, h.spellCastEvents, start);
    return (
      read(mode === "sibling" ? "335097" : button)?.([start + 2000], start + end, 2, [], [], 8).evidence ?? []
    );
  };
  expect(check()).toMatchObject([{ kind: "refund", spender: "85288", atMs: start + 2125 }]);
  expect(check("refresh", 2131, "335097")).toMatchObject([{ kind: "refund", spender: "335097" }]);
  expect(check("", 2130)).toEqual([]);
  for (const mode of ["missing", "ambiguous", "foreign", "noTalent", "sibling"])
    expect(check(mode)).toEqual([]);
});

function liveTrace(u: ReturnType<typeof hero>, id: string, t: number, beforeLine?: number) {
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [who]: u },
    rawLines: [],
    startInfo: {},
  } as unknown as AtomicArenaCombat;
  const read = makeReplayCooldown(combat, u, (x) => x === id);
  let trace: RechargeTrace | undefined;
  read(start + t, "live", {
    id,
    beforeLine,
    record: (r) => {
      trace = r;
    },
  });
  return trace;
}

it("神牧额外愈合祷言与已有回充进度独立，灌注只结算覆盖段一次", () => {
  const first = cast("33076", 5000);
  const haste = aura("10060", 7000, true, "Player-2");
  const grant = aura("414556", 7200, true);
  const extra = cast("33076", 8000);
  const drop = aura("414556", 8000, false);
  const hasteEnd = aura("10060", 9000, false, "Player-2");
  const unit = hero("257", [], [first, extra], [haste, grant, drop, hasteEnd]);
  unit.info!.talents = [{ id1: 82608, id2: 103740, count: 1 }];
  const at = (ms: number, beforeLine?: number) => liveTrace(unit, "33076", ms, beforeLine)!;
  const initial = at(6999);

  expect(initial.modeledCharges).toBe(0);
  expect(at(7999).heldGrant).toMatchObject({ id: "414556" });
  expect(at(8000, drop.logLine.lineIndex).adjustments?.some(e => e.kind === "grant")).toBeFalsy();
  const reconciled = at(9001);
  expect(reconciled.spendsMs).toEqual([first.timestamp, extra.timestamp]);
  expect(reconciled.paidMs).toEqual([first.timestamp]);
  expect(reconciled.resetsMs).toEqual([]);
  expect(reconciled.restored).toEqual({ refunded: 0, reset: 0, min: 0, max: 0 });
  expect(reconciled.adjustments?.filter(e => e.kind === "grant")).toMatchObject([
    { source: "414556", lines: [grant, extra, drop].map(e => e.logLine.lineIndex) },
  ]);
  expect(reconciled.adjustments?.filter(e => e.kind === "haste").reduce((sum, e) => sum + e.seconds!, 0)).toBeCloseTo(0.4);
  expect(reconciled.modeledNextMs).toBe(initial.modeledNextMs! - 400);
  unit.info!.talents = [];
  expect(at(9001).adjustments?.some(e => e.kind === "grant")).toBeFalsy();
});

it("完整回放将碾压之击的返还记入怒击的同一时钟，保留其原始编号", () => {
  const u = hero(
    "72",
    [],
    [cast("335097", 2000), cast("85288", 3500)],
    [aura("1265560", 2125, true), aura("280270", 2125, true)],
  );
  u.info!.talents = [
    { id1: 90390, id2: 112259, count: 1 },
    { id1: 109964, id2: 136449, count: 1 },
  ];
  expect(liveTrace(u, "85288", 2200)?.adjustments).toMatchObject([{ source: "383854", spender: "335097" }]);
  expect(liveTrace(u, "85288", 3700)?.spendsMs).toEqual([start + 2000, start + 3500]);
  expect(liveTrace(u, "85288", 3700)?.restored?.refunded).toBe(1);
});
it("完整回放保留自动攻击后紧接的真实支出，不能在100毫秒内一起去重", () => {
  const blade = cast("446035", 2000),
    gain = aura("446035", 2000, true),
    strike = cast("12294", 2500),
    loss = aura("446035", 2510, false),
    paid = cast("12294", 2550);
  strike.powerCosts = [{ type: CombatUnitPowerType.Rage, cost: 0 }];
  paid.powerCosts = [{ type: CombatUnitPowerType.Rage, cost: 30 }];
  const u = hero("71", [], [blade, strike, paid], [gain, loss]);
  u.info!.talents = [{ id1: 109815, id2: 136074, count: 1 }];
  expect(liveTrace(u, "12294", 2549)?.paidMs).toEqual([]);
  expect(liveTrace(u, "12294", 2600)?.paidMs).toEqual([start + 2550]);
});

it.each([
  { at: 2505, line: 30, count: 6, live: 2503, review: 2500 },
  { at: 2505, line: 30, count: 5, live: 2503, review: 2503 },
  { at: 2506, line: 30, count: 6, live: 2503, review: 2503 },
  { at: 2503, line: 30, count: 6, live: 2503, review: 2500 },
  { at: 2502, line: 30, count: 6, live: 2503, review: 2500 },
  { at: 2503, line: 13, count: 6, live: 2500, review: 2500 },
])("致死打击实付去重只读付款时已记录的重报 ($at / $line / $count)", ({
  at, line, count, live, review,
}) => {
  const blade = cast("446035", 2000),
    gain = aura("446035", 2000, true),
    strike = cast("12294", 2500),
    paid = cast("12294", 2503);
  blade.logLine.lineIndex = 10;
  gain.logLine.lineIndex = 11;
  strike.logLine.lineIndex = 12;
  paid.logLine.lineIndex = 21;
  strike.powerCosts = [{ type: CombatUnitPowerType.Rage, cost: 0 }];
  paid.powerCosts = [{ type: CombatUnitPowerType.Rage, cost: 30 }];
  const batch = Array.from({ length: count }, (_, i) => {
    const row = aura(String(70000 + i), at, true);
    row.logLine.lineIndex = line + i;
    return row;
  });
  const unit = hero("71", [], [blade, strike, paid], [gain, ...batch]);
  unit.info!.talents = [{ id1: 109815, id2: 136074, count: 1 }];
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [who]: unit },
    rawLines: [],
    startInfo: {},
  } as unknown as AtomicArenaCombat;
  const read = makeReplayCooldown(combat, unit, (id) => id === "12294");
  const atCut = (mode: "live" | "review", t = 2504) =>
    read(start + t, mode).find((s) => s.id === "12294");
  expect(atCut("review")).toMatchObject({ pressMs: start + review, readyMs: start + review + 6000 });
  expect(atCut("live")).toMatchObject({ pressMs: start + live, readyMs: start + live + 6000 });
  expect(atCut("live", 2502)?.pressMs).toBe(start + 2500);
  expect(atCut("live", 2700)?.pressMs).toBe(start + live);
  expect(liveTrace(unit, "12294", 2504)?.spendsMs).toEqual(
    live === 2503 ? [start + 2500, start + 2503] : [start + 2500],
  );
});

it("同毫秒的茶消费在本次扣次之后生效，不能提前到前一笔", () => {
  const gain = aura("116680", 3000, true),
    press = cast("467307", 4500),
    drop = aura("116680", 4500, false);
  Object.assign(gain.logLine, { lineIndex: 11 });
  Object.assign(press.logLine, { lineIndex: 13 });
  Object.assign(drop.logLine, { lineIndex: 14 });
  const unit = hero("270", [], [press], [gain, drop]);
  const at = () => indexRecharge(unit, unit, unit.spellCastEvents, start)("467307")!(
    [start + 4500], start + 4500, 1, [], [],
  ).evidence;
  const reductions = recoveryEffects(at(), start);
  const read = (time: number) => chargeHistoryAt([4.5], 10, 1, time, { reductions });
  expect(read(4.499).history).toEqual([]);
  expect(read(4.5).history.map((e) => e.kind)).toEqual(["spend", "reduce"]);
  expect(read(5.499).charges).toBe(0);
  expect(read(5.5).charges).toBe(1);
  const trace = liveTrace(unit, "467307", 4500)!;
  const due = start + 4500 + Math.ceil((trace.recoverySeconds - 9) * 1000);
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [who]: unit },
    rawLines: [],
    startInfo: {},
  } as unknown as AtomicArenaCombat;
  const live = makeReplayCooldown(combat, unit, (id) => id === "467307");
  expect(liveTrace(unit, "467307", due - start)?.modeledCharges).toBe(1);
  expect(live(due, "live").find((s) => s.id === "467307")).toMatchObject({
    state: "unknown", readyMs: null,
  });
  Object.assign(drop.logLine, { lineIndex: 12 });
  expect(at()).toEqual([]);
});

it("同刻原有重置先于扣次，明确属于本次的减秒后置，账本不移动时间", () => {
  const reductions = [
    { atSeconds: 2, seconds: 3, afterSpend: true as const },
    { atSeconds: 2, seconds: Infinity },
  ];
  const q = chargeHistoryAt([1, 2], 10, 1, 2, { reductions });
  expect(q.history.map((e) => [e.kind, e.atSeconds])).toEqual([
    ["spend", 1], ["reset", 2], ["spend", 2], ["reduce", 2],
  ]);
  expect(q.nextRecharge).toBe(9);
  expect(chargeHistoryAt([1, 2], 10, 1, 2, {
    reductions: [{ atSeconds: 2, seconds: 3 }],
  }).nextRecharge).toBe(12);
});

function shadowBar() {
  const bar = cast("8092", 3000);
  bar.logLine.event = LogEvent.SPELL_CAST_START;
  const gain = aura("375981", 3338, true);
  const first = cast("8092", 3976);
  const second = cast("8092", 4491);
  const drop = aura("375981", 4506, false);
  const unit = hero("258", [], [first, second], [gain, drop]);
  unit.info!.talents = [{ id1: 82669, id2: 103813, count: 1 }];
  unit.castStartEvents = [bar] as typeof unit.castStartEvents;
  const at = (ms: number) => {
    const combat = {
      startTime: start, endTime: start + 60000, units: { [who]: unit },
      rawLines: [], startInfo: {},
    } as unknown as AtomicArenaCombat;
    const read = makeReplayCooldown(combat, unit, (id) => id === "8092");
    return read(start + ms, "live").find((s) => s.id === "8092");
  };
  return { bar, gain, first, second, drop, unit, at };
}

it("读条途中获得暗影洞察，首发仍扣次，次发前不能断言冷却中", () => {
  const { unit, at } = shadowBar();
  expect(at(4490)).toMatchObject({ state: "unknown", readyMs: null, uncertainAdjustment: true });
  expect(liveTrace(unit, "8092", 4490)?.modeledCharges).toBe(0);
  expect(liveTrace(unit, "8092", 4506)?.paidMs).toEqual([start + 3976]);
});

it("回执窗口内外都只保留可能授权，次发即停止推断，未来移除不参与", () => {
  const { unit, bar, gain, first } = shadowBar();
  const trace = (ms: number) => liveTrace(unit, "8092", ms);
  expect(trace(3975)?.possibleGrant).toBeUndefined();
  const expected = {
    id: "375981", startLine: bar.logLine.lineIndex,
    gainLine: gain.logLine.lineIndex, successLine: first.logLine.lineIndex,
  };
  expect(trace(4076)?.possibleGrant).toEqual(expected);
  expect(trace(4077)?.possibleGrant).toEqual(expected);
  expect(trace(4490)?.heldGrant).toBeUndefined();
  expect(trace(4491)?.possibleGrant).toBeUndefined();
  unit.auraEvents.pop();
  unit.spellCastEvents.pop();
  expect(trace(4490)?.possibleGrant).toEqual(expected);
  expect(trace(13338)?.possibleGrant).toBeUndefined();
});

it("同技能中断、重开、缺起手、同刻获得或非本人都不能沿用旧起手", () => {
  const { unit, bar, gain } = shadowBar();
  const check = (ms?: number) => indexRecharge(
    unit, unit, unit.spellCastEvents, start, undefined,
    () => ms == null ? [] : [{
      unitGuid: who, tSeconds: ms / 1000, spellId: 8092, spellName: "心灵震爆", reason: "Interrupted",
    }],
  )("8092")!([start + 3976], start + 4490, 1, [], []).possibleGrant;
  expect(check(3100)).toBeUndefined();
  expect(check(3700)).toBeUndefined();
  expect(check(4700)).toBeDefined();
  const again = cast("8092", 3500);
  again.logLine.event = LogEvent.SPELL_CAST_START;
  unit.castStartEvents = [bar, again] as typeof unit.castStartEvents;
  expect(check()).toBeUndefined();
  unit.castStartEvents = [];
  expect(check()).toBeUndefined();
  unit.castStartEvents = [bar] as typeof unit.castStartEvents;
  bar.srcUnitId = "other";
  expect(check()).toBeUndefined();
  bar.srcUnitId = who;
  gain.timestamp = gain.logLine.timestamp = bar.timestamp;
  expect(check()).toBeUndefined();
});

it("原始失败流和注入的失败流都能否决被中断的旧起手", () => {
  const { unit } = shadowBar();
  const raw = '12/13/2026 00:00:03.100+0  SPELL_CAST_FAILED,Player-1,"A",0x511,0x0,nil,nil,0x0,0x0,8092,"心灵震爆",32,"被打断"';
  const read = (rawLines: string[], inject = false) => {
    const combat = { startTime: start, endTime: start + 60000, durationInSeconds: 60,
      units: { [who]: unit }, rawLines, startInfo: {} } as unknown as AtomicArenaCombat;
    const stream = inject ? [{ unitGuid: who, tSeconds: 3.1, spellId: 8092,
      spellName: "Mind Blast", reason: "Interrupted" }] : undefined;
    const live = makeReplayCooldown(combat, unit, (id) => id === "8092", stream);
    return live(start + 4490, "live").find((x) => x.id === "8092")?.state;
  };
  expect(read([raw])).toBe("on-cooldown-modeled");
  expect(read([], true)).toBe("on-cooldown-modeled");
  expect(read([raw.replace(who, "Player-2")])).toBe("unknown");
  expect(read([raw.replace("03.100", "05.100")])).toBe("unknown");
});

it.each(["kick", "death", "control", "press", "refresh"] as const)(
  "读条内有不相容事件或只有刷新时，不能认定授权跨越读条 %s",
  (kind) => {
    const { unit, gain } = shadowBar();
    if (kind === "kick") {
      const kick = cast("6552", 3500);
      kick.logLine.event = LogEvent.SPELL_INTERRUPT;
      kick.srcUnitId = "enemy";
      unit.actionIn = [kick] as typeof unit.actionIn;
    }
    if (kind === "control") {
      const cc = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "408", start + 3500, "enemy", who, "DEBUFF");
      unit.auraEvents.splice(1, 0, cc as (typeof unit.auraEvents)[number]);
    }
    if (kind === "death") unit.deathRecords = [{ timestamp: start + 3500 }] as typeof unit.deathRecords;
    if (kind === "press") unit.spellCastEvents.unshift(cast("17", 3500) as (typeof unit.spellCastEvents)[number]);
    if (kind === "refresh") gain.logLine.event = LogEvent.SPELL_AURA_REFRESH;
    expect(liveTrace(unit, "8092", 4490)?.possibleGrant).toBeUndefined();
  },
);

it.each(["335467", "10060"])("同毫秒其他技能 %s 的行序只能在完成前否决旧读条", (id) => {
  const { unit, first } = shadowBar();
  const extra = cast(id, 3976);
  Object.assign(first.logLine, { lineIndex: extra.logLine.lineIndex - 1 });
  unit.spellCastEvents.splice(1, 0, extra as (typeof unit.spellCastEvents)[number]);
  const check = () => liveTrace(unit, "8092", 4490)?.possibleGrant;
  expect(check()).toBeDefined();
  extra.logLine.lineIndex = first.logLine.lineIndex - 1;
  expect(check()).toBeUndefined();
  delete extra.logLine.lineIndex;
  expect(check()).toBeUndefined();
});

it("同池替代按钮必须等真实回执，两个不同按钮争抢同一回执时不豁免", () => {
  const { unit, second } = shadowBar();
  second.spellId = "450983";
  expect(liveTrace(unit, "8092", 4505)?.possibleGrant).toBeUndefined();
  const settled = liveTrace(unit, "8092", 4506)!;
  expect(settled.spendsMs).toEqual([start + 3976, start + 4491]);
  expect(settled.paidMs).toEqual([start + 3976]);
  expect(settled.adjustments).toContainEqual(expect.objectContaining({
    kind: "grant", source: "375981", spender: "450983", pressAtMs: start + 4491,
  }));
  unit.spellCastEvents.push(cast("8092", 4500) as (typeof unit.spellCastEvents)[number]);
  expect(liveTrace(unit, "8092", 4506)?.adjustments?.some((e) => e.kind === "grant")).toBeFalsy();
});

it("仅同编号归并、没有同池替代关系，不能借用授权", () => {
  const { unit, second } = shadowBar();
  second.spellId = "17";
  const read = indexRecharge(unit, unit, unit.spellCastEvents, start, () => "8092")("8092")!;
  expect(read([start + 3976, start + 4491], start + 4506, 1, [], []).paid)
    .toEqual([start + 3976, start + 4491]);
});

it.each([1, 58, 1904])("替代读条后 %i 毫秒切回原按钮，回执未定只能撤销冷却否决", (gap) => {
  const { unit, first, bar, second, drop } = shadowBar();
  const heal = cast("2061", 3000);
  heal.logLine.lineIndex = bar.logLine.lineIndex - 1;
  unit.spellCastEvents.unshift(heal as (typeof unit.spellCastEvents)[number]);
  first.spellId = bar.spellId = "450983";
  second.timestamp = second.logLine.timestamp = first.timestamp + gap;
  drop.timestamp = drop.logLine.timestamp = second.timestamp + 6;
  const at = 3976 + gap - 1;
  const trace = liveTrace(unit, "8092", at)!;
  expect(trace.possibleGrant?.successLine).toBe(first.logLine.lineIndex);
  expect(trace.heldGrant).toBeUndefined();
  expect(trace.modeledCharges).toBe(0);
  expect(trace.paidMs).toEqual([first.timestamp]);
  expect(liveTrace(unit, "8092", at + 1)?.possibleGrant).toBeUndefined();
  if (gap < 100)
    expect(liveTrace(unit, "8092", at + 7)?.adjustments?.some((e) => e.kind === "grant")).toBeFalsy();
  heal.logLine.lineIndex = bar.logLine.lineIndex + 1;
  expect(liveTrace(unit, "8092", at)?.possibleGrant).toBeUndefined();
});

it("虚空赋能可独立提供暗影洞察，双来源只结算一次，缺来源或增益不结算", () => {
  const { unit, second } = shadowBar();
  second.spellId = "450983";
  const classic = unit.info!.talents[0]!;
  const heroTalent = { id1: 94695, id2: 125821, count: 1 };
  const credited = () => liveTrace(unit, "8092", 4506)?.adjustments?.filter(e => e.kind === "grant").length ?? 0;
  unit.info!.talents = [];
  expect(credited()).toBe(0);
  unit.info!.talents = [heroTalent];
  expect(liveTrace(unit, "8092", 4506)?.paidMs).toEqual([start + 3976]);
  expect(credited()).toBe(1);
  unit.info!.talents = [classic, heroTalent];
  expect(credited()).toBe(1);
  unit.auraEvents = [];
  expect(credited()).toBe(0);
});

it("读条完成同毫秒随后获得授权，只撤销确定冷却，不倒推本次免扣", () => {
  const { unit, first, gain } = shadowBar();
  gain.timestamp = gain.logLine.timestamp = first.timestamp;
  const line = first.logLine.lineIndex!;
  for (const row of [unit.spellCastEvents[1]!, unit.auraEvents[1]!]) row.logLine.lineIndex! += 1;
  const trace = () => liveTrace(unit, "8092", 4490);
  Reflect.deleteProperty(gain.logLine, "lineIndex");
  expect(trace()?.possibleGrant).toBeUndefined();
  gain.logLine.lineIndex = line - 1;
  expect(trace()?.possibleGrant).toBeUndefined();
  gain.logLine.lineIndex = line;
  expect(trace()?.possibleGrant).toBeUndefined();
  gain.logLine.lineIndex = line + 1;
  expect(trace()?.possibleGrant?.gainLine).toBe(line + 1);
  expect(trace()?.heldGrant).toBeUndefined();
  expect(trace()?.paidMs).toEqual([start + 3976]);
  unit.castStartEvents = [];
  expect(trace()?.possibleGrant).toBeUndefined();
});

it("兽群消费只有两档都归零才能撤回冷却否决，不能授予充能", () => {
  const gain = aura("472325", 2000, true);
  const first = cast("217200", 3000), command = cast("34026", 4406);
  const drop = aura("472325", 4410, false);
  const unit = hero("253", [], [first, command, cast("217200", 5820)], [gain, drop]);
  unit.class = CombatUnitClass.Hunter;
  unit.info!.talents = [{ id1: 94985, id2: 117582, count: 1 }];
  unit.info!.teamId = "0";
  const rawLines = ["ARENA_MATCH_START,572,42,3v3,0",
    "COMBATANT_INFO," + who + ",0," + Array(22).fill(0).join(",") + ",253,[(94985,117582,1)],(),[],[],0,0",
  ].map(row => "12/13/2026 00:00:00.000+0  " + row);
  for (const s of [4, 8, 12, 16, 20, 24])
    rawLines.push("12/13/2026 00:00:" + String(s).padStart(2, "0") + ".000+0  SPELL_CAST_SUCCESS,0");
  const combat = { startTime: start, endTime: start + 60000, units: { [who]: unit },
    rawLines, startInfo: {} } as unknown as AtomicArenaCombat;
  const make = (c: AtomicArenaCombat) => makeReplayCooldown(c, unit, id => id === "217200");
  const base = make({ ...combat, rawLines: [] });
  const read = make(combat);
  const at = (fn: typeof read, ms: number) => fn(ms, "live").find(r => r.id === "217200");
  const due = at(base, start + 7000)!.readyMs!;
  expect(due).toBeGreaterThan(start + 10000);
  expect(at(read, due - 4001)?.state).toBe("on-cooldown-modeled");
  expect(at(base, due - 4000)?.state).toBe("on-cooldown-modeled");
  expect(at(read, due - 4000)).toMatchObject({ state: "unknown", readyMs: null, uncertainAdjustment: true });
  expect(at(read, due)).toEqual(at(base, due));
});

function grantAndTea(items = gear) {
  const tea = aura("116680", 3000, true);
  const grant = aura("1296687", 4000, true);
  const kick = cast("467307", 5000);
  const drop = aura("116680", 5011, false);
  const unit = hero("270", items, [kick], [tea, grant, drop]);
  const combat = {
    startTime: start, endTime: start + 60000,
    units: { [who]: unit }, rawLines: [], startInfo: {},
  } as unknown as AtomicArenaCombat;
  function query(ms = 5100, beforeLine?: number) {
    const read = makeReplayCooldown(combat, unit, (id) => id === kick.spellId);
    let trace: RechargeTrace | undefined;
    const rows = read(start + ms, "live", {
      id: kick.spellId, beforeLine, record: (t) => { trace = t; },
    });
    return { rows, trace };
  }
  return { tea, grant, kick, drop, query, unit };
}

it("喝茶既不补层也不重置，两个同刻回执只对一个普通回充时钟结算", () => {
  const first = cast("467307", 2500);
  const tea = aura("116680", 3000, true);
  const drink = cast("116680", 3000);
  const grant = aura("1296687", 4000, true);
  const kick = cast("467307", 5000);
  const teaDrop = aura("116680", 5000, false);
  const grantDrop = aura("1296687", 5000, false);
  const unit = hero("270", gear, [first, drink, kick], [tea, grant, teaDrop, grantDrop]);
  const at = (ms: number, beforeLine?: number) => liveTrace(unit, "467307", ms, beforeLine)!;
  const original = at(2999);
  expect(original.modeledCharges).toBe(0);
  expect(at(4006)).toMatchObject({
    modeledCharges: 0, modeledNextMs: original.modeledNextMs,
    temporaryCapacity: { id: "1296687", extra: 1 },
  });
  expect(at(4999).adjustments).toEqual([]);

  const unconfirmed = at(5000, teaDrop.logLine.lineIndex);
  expect(unconfirmed.paidMs ?? unconfirmed.spendsMs).toEqual([first.timestamp, kick.timestamp]);
  expect(unconfirmed.adjustments).toBeUndefined();
  const teaOnly = at(5000, grantDrop.logLine.lineIndex);
  expect(teaOnly.paidMs).toEqual([first.timestamp, kick.timestamp]);
  expect(teaOnly.adjustments).toMatchObject([{ kind: "tea", seconds: 9 }]);
  const reconciled = at(5000, grantDrop.logLine.lineIndex + 1);
  expect(reconciled.paidMs).toEqual([first.timestamp]);
  expect(reconciled.adjustments).toMatchObject([{ kind: "grant", source: "1296687" }]);
  expect(reconciled.modeledNextMs).toBe(original.modeledNextMs);
  expect(reconciled.restored).toEqual({ refunded: 0, reset: 0, min: 0, max: 0 });
});

it("只读追踪四件套上身后耗茶的一脚，原有计时、付款和可用性不变", () => {
  const { tea, grant, kick, drop, query } = grantAndTea();
  const cut = drop.logLine.lineIndex + 1;
  const base = query(5011);
  const audited = query(5011, cut);
  expect(audited.trace?.grantContext).toMatchObject({
    source: grant.spellId, gainedAtMs: grant.timestamp, gainLine: grant.logLine.lineIndex,
    expiresAtMs: grant.timestamp + 20000, atMs: drop.timestamp, spender: kick.spellId,
    consumption: { kind: "tea", source: tea.spellId, atMs: drop.timestamp, pressAtMs: kick.timestamp,
      lines: [tea, kick, drop].map(e => e.logLine.lineIndex) },
  });
  expect(audited.trace?.heldGrant).toBeUndefined();
  expect(audited.trace?.temporaryCapacity).toEqual({
    id: grant.spellId, line: grant.logLine.lineIndex, extra: 1, afterConsumption: true,
  });
  expect(audited.trace?.paidMs).toEqual([kick.timestamp]);
  expect(audited.rows).toEqual(base.rows);
  const { grantContext, temporaryCapacity, ...rest } = audited.trace!;
  expect(grantContext).toBeDefined();
  expect(temporaryCapacity).toBeDefined();
  expect(rest).toEqual(base.trace);
  expect(query(5010, cut).trace?.grantContext).toBeUndefined();
  expect(query(5011, cut - 1).trace?.grantContext).toBeUndefined();
  expect(query(24000, cut).trace?.grantContext).toBeUndefined();
});

it("消耗减层同毫秒按行配对，收到套装移除或第二脚后不再显示前缀", () => {
  const { kick, drop, unit, query } = grantAndTea();
  drop.timestamp = drop.logLine.timestamp = kick.timestamp;
  drop.logLine.event = LogEvent.SPELL_AURA_REMOVED_DOSE;
  const next = cast("107428", 6000);
  unit.spellCastEvents.push(next as typeof unit.spellCastEvents[number]);
  const cut = next.logLine.lineIndex + 1;
  expect(query(5000, cut).trace?.grantContext).toBeDefined();
  expect(query(6000, cut).trace?.grantContext).toBeUndefined();
  const removed = aura("1296687", 5050, false);
  unit.auraEvents.push(removed as typeof unit.auraEvents[number]);
  expect(query(5049, cut).trace?.grantContext).toBeDefined();
  expect(query(5050, removed.logLine.lineIndex).trace?.temporaryCapacity).toMatchObject({ afterConsumption: true });
  expect(query(5050, removed.logLine.lineIndex + 1).trace?.temporaryCapacity).toBeUndefined();
  expect(query(5050, removed.logLine.lineIndex + 1).trace?.grantContext).toBeUndefined();
});

it("不采信刷新、重报、异源、无行序、同池冲突或装备不足", () => {
  for (const change of [
    ({ grant }) => { grant.logLine.event = LogEvent.SPELL_AURA_REFRESH; },
    ({ tea }) => { tea.logLine.event = LogEvent.SPELL_AURA_REFRESH; },
    ({ grant }) => { grant.srcUnitId = "Player-2"; },
    ({ drop }) => { drop.destUnitId = "Player-2"; },
    ({ grant }) => { grant.logLine.lineIndex = undefined; },
    ({ kick, grant }) => { kick.logLine.lineIndex = grant.logLine.lineIndex; },
    ({ unit }) => { unit.spellCastEvents.push(cast("107428", 5000) as typeof unit.spellCastEvents[number]); },
    ({ unit }) => {
      for (let i = 0; i < 5; i++)
        unit.auraEvents.push(aura(String(400+i), 4000, true) as typeof unit.auraEvents[number]);
    },
  ] as ((c: ReturnType<typeof grantAndTea>) => void)[]) {
    const c = grantAndTea();
    change(c);
    expect(c.query(5100, Number.MAX_SAFE_INTEGER).trace?.grantContext, String(change)).toBeUndefined();
  }
  expect(grantAndTea(gear.slice(1)).query(5100, 100000).trace?.grantContext).toBeUndefined();
});

it("四件套历史不接未闭合的重复上身或同毫秒重复耗茶", () => {
  const dup = grantAndTea();
  const earlier = aura("1296687", 3500, true);
  earlier.logLine.lineIndex = dup.tea.logLine.lineIndex - 1;
  dup.unit.auraEvents.unshift(earlier as typeof dup.unit.auraEvents[number]);
  expect(dup.query(5100, 100000).trace?.grantContext).toBeUndefined();
  const repeated = grantAndTea();
  repeated.unit.auraEvents.push(aura("116680", 5011, false) as typeof repeated.unit.auraEvents[number]);
  expect(repeated.query(5100, 100000).trace?.grantContext).toBeUndefined();
});

it("四件套旁证按原始行排除同毫秒先于上身的按键，行序不明则不接", () => {
  const { grant, tea, unit, query, drop } = grantAndTea();
  const earlier = cast("467307", 4000);
  tea.logLine.lineIndex = grant.logLine.lineIndex - 2;
  earlier.logLine.lineIndex = grant.logLine.lineIndex - 1;
  unit.spellCastEvents.unshift(earlier as typeof unit.spellCastEvents[number]);
  const cut = drop.logLine.lineIndex + 1;
  expect(query(4006, cut).trace?.temporaryCapacity).toMatchObject({ id: "1296687", extra: 1 });
  expect(query(5099, cut).trace?.grantContext).toBeDefined();
  earlier.logLine.lineIndex = grant.logLine.lineIndex;
  expect(query(4006, cut).trace?.temporaryCapacity).toBeUndefined();
  expect(query(5099, cut).trace?.grantContext).toBeUndefined();
  earlier.logLine.lineIndex++;
  expect(query(5099, cut).trace?.grantContext).toBeUndefined();
});

it("四件套容量查询不会看到同毫秒在截点之后的成功或移除", () => {
  const { grant, kick, drop, unit, query } = grantAndTea();
  const first = cast("467307", 2500);
  first.logLine.lineIndex = grant.logLine.lineIndex - 2;
  unit.spellCastEvents.unshift(first as typeof unit.spellCastEvents[number]);
  const removed = aura("1296687", 5000, false);
  removed.logLine.lineIndex = drop.logLine.lineIndex + 1;
  unit.auraEvents.splice(2, 0, removed as typeof unit.auraEvents[number]);
  expect(query(5000, kick.logLine.lineIndex).trace?.temporaryCapacity).toEqual({
    id: grant.spellId, line: grant.logLine.lineIndex, extra: 1,
  });
  expect(query(5000, kick.logLine.lineIndex + 1).trace?.temporaryCapacity).toBeUndefined();
  const unsettled = query(5000, removed.logLine.lineIndex).trace!;
  expect(unsettled.adjustments?.some(e => e.kind === "grant")).toBeFalsy();
  expect(query(5000, removed.logLine.lineIndex + 1).trace?.temporaryCapacity).toBeUndefined();
});

function ascendCase(mode = "") {
  const spent = cast("51505", 2000);
  spent.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: mode === "free" ? 0 : 1250 }];
  const gain = aura("1219480", 3000, true, mode === "foreign" ? "Other" : who);
  if (mode === "refresh") gain.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  const press = cast("114050", mode === "late" ? 3008 : 3001);
  press.powerCosts = [{ type: CombatUnitPowerType.Maelstrom, cost: 0 }];
  if (mode === "anonymous") press.powerCosts = undefined;
  if (mode === "wrong") press.srcUnitId = "Other";
  if (mode === "collision") press.logLine.lineIndex = gain.logLine.lineIndex;
  const casts = [spent, press];
  if (mode === "duplicate") casts.push(cast("114050", 3001));
  if (mode === "parallel") casts.push(cast("51505", 3003));
  const buffs = [gain];
  if (mode === "surge") buffs.push(aura("77762", 3002, true));
  if (mode === "restate") buffs.push(aura("1219480", 3004, true));
  if (mode === "pulse") buffs.push(aura("1219480", 3150, false));
  if (mode === "active") buffs.unshift(aura("1219480", 2700, true));
  if (mode === "resync") for (let i = 0; i < 5; i++) buffs.push(aura(String(i), 3003, true));
  const unit = hero(mode === "resto" ? "264" : "262", [], mode === "passive" ? [spent] : casts, buffs);
  unit.class = CombatUnitClass.Shaman;
  if (mode === "bar") {
    const begin = cast("51505", 2880);
    begin.logLine.event = LogEvent.SPELL_CAST_START;
    unit.castStartEvents = [begin as NonNullable<typeof unit.castStartEvents>[number]];
  }
  const read = indexRecharge(unit, unit, unit.spellCastEvents, start)("51505");
  return { unit, gain, press, read: (ms = 3200, beforeLine?: number) =>
    read?.([start + 2000], start + ms, 3, [], [], 8, beforeLine)?.evidence ?? [] };
}

it("本人主动升腾与新获得均可见后仅估计返一层，保留充能进度和普通时钟", () => {
  const { gain, press, read, unit } = ascendCase();
  const lines = [unit.spellCastEvents[0]!.logLine.lineIndex!, gain.logLine.lineIndex!, press.logLine.lineIndex!];
  expect(read(3000)).toEqual([]);
  expect(read(3006)).toEqual([]);
  expect(read(3200, lines[2])).toEqual([]);
  const proof = read(3200, lines[2] + 1);
  expect(proof).toMatchObject([{ source: "114050", kind: "refund", lines, atMs: start+3001, estimateOnly: true }]);
  expect(recoveryEffects(proof, start)).toEqual([]);
  const credits = recoveryEffects(proof, start, true);
  expect(chargeHistoryAt([1, 1.5, 2], 8, 3, 3.2, { reductions: credits })).toMatchObject({
    charges: 1, nextRecharge: 9,
  });
  expect(chargeHistoryAt([1, 2], 8, 3, 3.2, { reductions: credits }).charges).toBe(2);
  expect(chargeHistoryAt([1, 2, 2.5, 3.1], 8, 3, 3.2, { reductions: credits }).charges).toBe(0);
  expect(ascendCase("pulse").read(3400)).toHaveLength(1);
  expect(liveTrace(unit, "51505", 3400)?.adjustments).toMatchObject([{ source: "114050", estimateOnly: true }]);
});

it("不叠算熔岩奔腾，不把重报、刷新、自动触发和读条中批次当主动升腾", () => {
  for (const mode of ["passive", "wrong", "foreign", "resto", "refresh", "duplicate", "collision",
    "late", "active", "parallel", "restate", "resync", "surge", "anonymous", "free", "bar"])
    expect(ascendCase(mode).read(), mode).toEqual([]);
});

function surgeCase(variant = "") {
  const first = cast("51505", 3000);
  const prior = aura("1219480", 3400, true);
  const bar = cast("51505", 3500);
  bar.logLine.event = LogEvent.SPELL_CAST_START;
  const gain = aura("77762", 4000, true, variant === "foreign" ? "Other" : who);
  const tick = cast("188389", 4001);
  tick.destUnitId = "Enemy";
  tick.logLine.event = LogEvent.SPELL_PERIODIC_DAMAGE;
  const next = cast("51505", 4600);
  const rows = [gain];
  if (variant === "refresh") gain.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  if (variant === "ascend") rows.unshift(prior);
  if (variant === "swift") rows.unshift({ ...prior, spellId: "443454" });
  if (variant === "removed") rows.push(aura("77762", 4100, false));
  if (variant === "resync") for (let i = 0; i < 5; i++) rows.push(aura(String(i), 4004, true));
  const unit = hero("262", [], [first, next], rows);
  unit.castStartEvents = variant === "casting" ? [bar as NonNullable<typeof unit.castStartEvents>[number]] : [];
  unit.damageOut = variant === "noTick" ? [] : [tick as typeof unit.damageOut[number]];
  const adjust = indexRecharge(unit, unit, unit.spellCastEvents, start)("51505");
  return (t: number, line?: number) => adjust?.([3000,4600].filter(x => x <= t).map(x => start+x),
    start+t, 2, [], [], 8, line);
}

it("奔腾在本人周期证据可见后只补一层，瞬发不免扣次", () => {
  const read = surgeCase();
  expect(read(4005)?.evidence ?? []).toEqual([]);
  const result = read(4100)!;
  expect(result.instantCast?.id).toBe("77762");
  expect(result.evidence).toMatchObject([{ kind: "refund", source: "77762", atMs: start+4000 }]);
  expect(read(4100, result.evidence[0]!.lines[1])?.evidence ?? []).toEqual([]);
  expect(read(4700)?.paid).toEqual([start+3000,start+4600]);
  expect(read(4700)?.instantCast).toBeUndefined();
  const reductions = recoveryEffects(result.evidence, start);
  expect(chargeHistoryAt([1,3],8,2,4.1,{ reductions })).toMatchObject({ charges: 1, nextRecharge: 9 });
  expect(chargeHistoryAt([3],8,2,4.1,{ reductions }).charges).toBe(2);
});
it("不猜读条中触发、升腾、刷新、重报或异源，先祖迅捷不证明奔腾被消耗", () => {
  for (const kind of ["casting","ascend","foreign","resync","refresh","noTick"])
    expect(surgeCase(kind)(4200)?.evidence ?? []).toEqual([]);
  expect(surgeCase("casting")(4200)?.instantCast).toBeUndefined();
  expect(surgeCase("swift")(4200)?.instantCast).toBeUndefined();
  expect(surgeCase("removed")(4200)?.instantCast).toBeUndefined();
  expect(surgeCase("noTick")(4200)?.instantCast?.id).toBe("77762");
});

it("增强元素节奏只按本人完整消费减秒，打击两形态和熔岩猛击共享同一回执", () => {
  function probe(mode = "", count = 10) {
    const gain = aura("344179", 1000, true);
    const rows = [gain];
    for (let n = 2; n <= count; n++) {
      const d = aura("344179", 1000 + n, true);
      d.amount = n;
      d.logLine.event = LogEvent.SPELL_AURA_APPLIED_DOSE;
      if (n !== 3 || mode !== "gap") rows.push(d);
    }
    if (mode === "relist") rows.push(aura("344179", 1200, true));
    if (mode === "batch") for (let i = 0; i < 5; i++) rows.push(aura(String(i), 1001, true));
    const t = mode === "expired" ? 32000 : 2000;
    const spend = cast(mode === "other" ? "60103" : "188196", t);
    const casts = [spend];
    if (mode === "double") casts.push(cast("188443", t));
    const drop = aura("344179", t + (mode === "late" ? 6 : 0), false, mode === "foreign" ? "other" : who);
    if (mode === "reverse") spend.logLine.lineIndex = drop.logLine.lineIndex + 1;
    rows.push(drop);
    if (mode === "duplicate") rows.push(aura("344179", t + 1, false));
    const u = hero("263", [], casts, rows);
    u.info!.talents = [
      { id1: 80961, id2: 101826, count: 1 },
      { id1: 80939, id2: 101802, count: 1 },
      { id1: 80938, id2: 101801, count: 1 },
    ].filter((x) => x.id1 !== ({ unowned: 80961, storage: 80939, limit: 80938 } as Record<string, number>)[mode]);
    const query = indexRecharge(u, u, u.spellCastEvents, start);
    return (id: string, delay = 6, clipped = false) =>
      query(id)?.([start + 500], start + t + delay, 2, [], [], 8,
        clipped ? drop.logLine.lineIndex : undefined).evidence.filter((e) => e.source === "1250364") ?? [];
  }
  const read = probe();
  for (const id of ["17364", "115356", "60103"]) {
    expect(read(id, 5)).toEqual([]);
    expect(read(id, 6, true)).toEqual([]);
    expect(read(id)).toMatchObject([{ kind: "talent", seconds: 3, atMs: start + 2000 }]);
  }
  expect(read("51505")).toEqual([]);
  expect(probe("limit", 5)("60103")).toMatchObject([{ seconds: 1.5 }]);
  for (const mode of ["unowned", "storage", "limit", "gap", "relist", "foreign", "batch",
    "expired", "other", "double", "late", "reverse", "duplicate"])
    expect(probe(mode)("60103", 20), mode).toEqual([]);
});

it("增强打击只在新汹涌与随后风暴轰击完整可见后估返一层", () => {
  function check(id: string, mode = "") {
    const earlier = aura("201846", 1200, true);
    const ended = aura("201846", 1400, false);
    const press = cast(id, 2000);
    const gain = aura("201846", 2050, true);
    const companion = aura("470466", mode === "late" ? 2076 : 2065, true);
    const rows = [gain, companion];
    if (mode === "foreign") companion.srcUnitId = "other";
    if (mode === "missing") rows.pop();
    if (mode === "relist") rows.unshift(earlier);
    if (mode === "renewed") rows.unshift(earlier, ended);
    if (mode === "reverse") companion.logLine.lineIndex = gain.logLine.lineIndex - 1;
    if (mode === "refresh") companion.logLine.event = LogEvent.SPELL_AURA_REFRESH;
    if (mode === "batch") for (let i = 0; i < 5; i++) rows.push(aura(String(i), 2065, true));
    if (mode === "double") rows.push(aura("470466", 2068, true));
    const casts = [press];
    if (mode === "competing") casts.push(cast("115356", 2010));
    const u = hero("263", [], casts, rows);
    if (mode !== "absent") u.info!.talents = [{ id1: 80960, id2: 101825, count: 1 }];
    const query = indexRecharge(u, u, u.spellCastEvents, start)(id);
    return (delay = 100, clip = false) => query?.([start + 2000], start + 2000 + delay, 2, [], [], 8,
      clip ? companion.logLine.lineIndex : undefined).evidence.filter(e => e.source === "319930") ?? [];
  }
  for (const id of ["17364", "115356"]) {
    const read = check(id);
    expect(read(64)).toEqual([]);
    expect(read(100, true)).toEqual([]);
    expect(read()).toMatchObject([{ kind: "refund", atMs: start + 2050, spender: id }]);
  }
  for (const mode of ["absent", "foreign", "missing", "relist", "reverse", "refresh", "batch", "double", "competing", "late"])
    expect(check("17364", mode)(), mode).toEqual([]);
  expect(check("17364", "renewed")()).toHaveLength(1);
  expect(check("60103")()).toEqual([]);
});

it("灰烬催化只认原目标已有本人烈焰震击且本次熔岩猛击确实命中", () => {
  function run(mode = "") {
    const old = aura("188389", 1500, true, mode === "foreign" ? "other" : who);
    const gone = aura("188389", 1800, false);
    const lash = cast("60103", 2000);
    lash.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: mode === "zero" ? 0 : 400 }];
    const drop = aura("188389", 2001, false);
    const gain = aura("188389", 2001, true);
    const hit = cast("60103", 2001);
    hit.logLine.event = mode === "miss" ? LogEvent.SPELL_MISSED : LogEvent.SPELL_DAMAGE;
    for (const e of [old, gone, lash, drop, gain, hit]) e.destUnitId = "enemy";
    if (mode === "spread") old.destUnitId = "another";
    if (mode === "target") hit.destUnitId = "another";
    if (mode === "reverse") hit.logLine.lineIndex = lash.logLine.lineIndex - 1;
    if (mode === "refresh") gain.logLine.event = LogEvent.SPELL_AURA_REFRESH;
    const u = hero("263", [], [lash], []);
    u.actionOut = [old, ...(mode === "ended" ? [gone] : []), lash,
      ...(mode === "refresh" ? [] : [drop]), gain, hit] as unknown as typeof u.actionOut;
    if (mode !== "absent") u.info!.talents = [{ id1: 80947, id2: 101811, count: 1 }];
    const query = indexRecharge(u, u, u.spellCastEvents, start)("60103");
    return (ms = 2010, clipped = false) => query?.([start + 2000], start + ms, 1, [], [], 10,
      clipped ? hit.logLine.lineIndex : undefined).evidence.filter(e => e.source === "390370") ?? [];
  }
  expect(run()(2000)).toEqual([]);
  expect(run()(2010, true)).toEqual([]);
  for (const m of ["", "refresh"])
    expect(run(m)()).toMatchObject([{ seconds: 2, pressAtMs: start + 2000, atMs: start + 2001 }]);
  for (const m of ["foreign", "ended", "spread", "target", "zero", "reverse", "absent", "miss"])
    expect(run(m)(), m).toEqual([]);
});

it("百发百中加速独立于急速属性，按已见覆盖推进急速射击，不能越过原始行截止", () => {
  const gain = aura("288613", 3000, true);
  const drop = aura("288613", 5000, false);
  const read = (rows: ReturnType<typeof aura>[], end = 6500, line?: number) => {
    const u = hero("254", [], [], rows);
    return indexRecharge(u, u, [], start)("257044")?.(
      [start + 2000], start + end, 1, [], [], 20, line,
    ).evidence ?? [];
  };
  const seconds = (rows: ReturnType<typeof aura>[], end?: number, line?: number) =>
    read(rows, end, line).reduce((total, e) => total + e.seconds!, 0);
  expect(seconds([gain, drop])).toBeCloseTo(1.2);
  expect(seconds([gain, drop], 4000)).toBeCloseTo(0.6);
  expect(seconds([gain, drop], 3005)).toBe(0);
  expect(seconds([gain, drop], 4000, gain.logLine.lineIndex)).toBe(0);
  expect(read([gain, drop], 4000)[0]).toMatchObject({
    source: "288613", kind: "rate", lines: [gain.logLine.lineIndex],
  });
  expect(seconds([gain, drop], 6500, drop.logLine.lineIndex)).toBeCloseTo(2.1);
  expect(seconds([gain, drop], 6500, drop.logLine.lineIndex + 1)).toBeCloseTo(1.2);
  expect(seconds([{ ...gain, destUnitId: "Player-other" }])).toBe(0);
  expect(seconds([{ ...gain, srcUnitId: "Player-other" }])).toBe(0);
  expect(seconds([{ ...gain, auraType: "DEBUFF" }])).toBe(0);
  expect(seconds([gain, ...Array.from({ length: 5 }, (_, i) => aura(String(i + 1), 3001, true))])).toBe(0);
  expect(seconds([drop])).toBe(0);
  expect(seconds([{ ...gain, logLine: { ...gain.logLine, event: LogEvent.SPELL_AURA_REFRESH } }])).toBe(0);
  expect(seconds([aura("288613", 500, true)])).toBe(0);
  const relist = Array.from({ length: 5 }, (_, i) => aura(String(100 + i), 3001, true));
  expect(seconds([gain, ...relist], 4000, relist[0]!.logLine.lineIndex)).toBeCloseTo(0.6);
  expect(seconds([gain], 30000)).toBeCloseTo(9);
});

it("固定时钟遇到反向速率保留不确定，按原行截止判断，同向重叠不连乘", () => {
  const seconds = (spec: string, id: string, rows: ReturnType<typeof aura>[], line?: number) => {
    const unit = hero(spec, [], [], rows);
    return indexRecharge(unit, unit, [], start)(id)?.(
      [start + 2000], start + 5000, 1, [], [], 20, line,
    ).evidence.reduce((total, e) => total + e.seconds!, 0) ?? 0;
  };
  const fast = aura("1259614", 3000, true);
  const slowdown = (at: number, src = "Player-other", remove = false) => makeAuraEvent(
    remove ? LogEvent.SPELL_AURA_REMOVED : LogEvent.SPELL_AURA_APPLIED,
    "233397", start + at, src, who, "DEBUFF",
  );
  const slow = slowdown(3100);
  expect(seconds("259", "2983", [fast])).toBeCloseTo(4);
  expect(seconds("259", "2983", [fast, slow])).toBe(0);
  expect(seconds("259", "2983", [fast, slow], slow.logLine.lineIndex)).toBeCloseTo(4);
  expect(seconds("259", "2983", [fast, slowdown(6000)])).toBeCloseTo(4);
  expect(seconds("259", "2983", [aura("233397", 1500, false), fast])).toBeCloseTo(4);
  const twoSources = [slowdown(1200), slowdown(1500, "Player-B"), slowdown(1800, "Player-other", true)];
  expect(seconds("259", "2983", [...twoSources, fast])).toBe(0);
  const secondEnd = slowdown(4500, "Player-B", true);
  expect(seconds("259", "2983", [...twoSources, fast, secondEnd], secondEnd.logLine.lineIndex)).toBe(0);
  expect(seconds("259", "2983", [...twoSources, fast, secondEnd])).toBe(0);
  expect(seconds("259", "2983", [...twoSources, slowdown(1900, "Player-B", true), fast])).toBeCloseTo(4);
  const one = aura("443421", 3000, true);
  const two = aura("443616", 3500, true);
  expect(seconds("270", "116849", [one])).toBeCloseTo(1.5);
  expect(seconds("270", "116849", [one, two])).toBeCloseTo(0.375);
});

it("蓄力中断只有在本人的完整起手、成功与中断都可见后才撤销本次估算扣费", () => {
  const id = "357208";
  const row = (ms: number, line: number, event: string, source = who) => {
    const r = cast(id, ms);
    return { ...r, srcUnitId: source, level: 1, logLine: { ...r.logLine, lineIndex: line, event } } as
      NonNullable<ICombatUnit["empowerInterrupts"]>[number];
  };
  const gain = row(3000, 30, "SPELL_EMPOWER_START");
  const press = row(3020, 31, "SPELL_CAST_SUCCESS");
  const cut = row(4100, 34, "SPELL_EMPOWER_INTERRUPT");
  function read(edit = "", end = 4200, beforeLine?: number) {
    const u = hero("1467", [], [], []);
    u.empowerStarts = [gain];
    u.empowerInterrupts = [cut];
    u.empowerEnds = [];
    u.spellCastEvents = [press];
    if (edit === "missing") u.empowerStarts = undefined;
    if (edit === "open") u.empowerInterrupts = [];
    if (edit === "release" || edit === "conflict")
      u.empowerEnds = [row(edit === "release" ? 4000 : 4100, 33, "SPELL_EMPOWER_END")];
    if (edit === "foreign") u.empowerInterrupts = [row(4100, 34, "SPELL_EMPOWER_INTERRUPT", "Player-B")];
    if (edit === "duplicate") u.spellCastEvents.push(row(3070, 32, "SPELL_CAST_SUCCESS"));
    if (edit === "retry") u.spellCastEvents.push(row(4100, 36, "SPELL_CAST_SUCCESS"));
    if (edit === "order") u.empowerInterrupts = [row(4100, 29, "SPELL_EMPOWER_INTERRUPT")];
    if (edit === "bad") u.empowerInterrupts = [row(4100, -1, "SPELL_EMPOWER_INTERRUPT")];
    if (edit === "mismatch") u.empowerInterrupts = [{ ...cut, spellId: "355936" }];
    const observed = [start + 1500, start + 3020, ...(edit === "retry" ? [start + 4100] : [])];
    const r = indexRecharge(u, u, u.spellCastEvents, start)(id)?.(
      observed, start + end, 2, [], [], 25, beforeLine,
    );
    return { paid: r?.paid ?? observed, evidence: r?.evidence ?? [] };
  }
  expect(read().paid).toEqual([start + 1500]);
  expect(read().evidence).toMatchObject([{ kind: "unreleased", source: id,
    pressAtMs: start + 3020, atMs: start + 4100, lines: [30, 31, 34] }]);
  expect(read("", 4099).evidence).toEqual([]);
  expect(read("", 4100, 34).evidence).toEqual([]);
  expect(read("", 4100, 35).paid).toEqual([start + 1500]);
  const u = hero("1467", [], [press], []);
  u.class = CombatUnitClass.Evoker;
  u.empowerStarts = [gain];
  u.empowerInterrupts = [cut];
  u.empowerEnds = [];
  const combat = { startTime: start, endTime: start + 60000, units: { [who]: u },
    rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
  const replay = makeReplayCooldown(combat, u, name => name === id);
  for (const mode of ["live", "review"] as const) {
    let trace: RechargeTrace | undefined;
    const ledger = replay(start + 4200, mode, { id, record: e => { trace = e; } });
    if (mode === "live") {
      expect(trace?.spendsMs).toEqual([press.timestamp]);
      expect(trace?.paidMs).toEqual([]);
    }
    expect(ledger.find(c => c.id === id)?.state).toBe("unknown");
  }
  expect(read("retry").paid).toEqual([start + 1500, start + 4100]);
  for (const mode of ["missing", "open", "release", "conflict", "foreign", "duplicate", "order", "bad", "mismatch"])
    expect(read(mode).evidence, mode).toEqual([]);
});

it("防骑荣耀圣令实付第三槽法力仍见闪耀之光消费，只前移审计回充", () => {
  const gain = aura("327510", 4000, true);
  const drop = aura("327510", 5003, false);
  const word = cast("85673", 5000);
  const armaments = [cast("432459", 2000), cast("432459", 3500)];
  armaments[0]!.logLine.lineIndex = 2;
  armaments[1]!.logLine.lineIndex = 3;
  gain.logLine.lineIndex = 4;
  word.logLine.lineIndex = 5;
  drop.logLine.lineIndex = 6;
  word.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: 50000 }];
  const unit = makeUnit(who, {
    spec: CombatUnitSpec.Paladin_Protection,
    class: CombatUnitClass.Paladin,
    info: { teamId: "0", talents: [{ id1: 95229, id2: 117874, count: 1 }, { id1: 81489, id2: 102455, count: 1 }] },
    spellCastEvents: [...armaments, word],
    auraEvents: [gain, drop],
  });
  const timestamp = "12/12/2026 19:00:";
  const roster = (talents: string, pvp: string) =>
    timestamp + "00.000-5  COMBATANT_INFO," + who + ",0," + "0,".repeat(26) +
      "66," + talents + "," + pvp + ",[],[],2500,0";
  const selected = "[(95229,117874,1),(81489,102455,1)]";
  const raw = (time: string, event: string, id: string) => timestamp + time + "-5  " + event + "," +
    who + ",nil,0x511,0x0," + who + ",nil,0x511,0x0," + id + ",Spell,2,BUFF";
  const context = (rosterRow: string) => ({
    startTime: start, endTime: start + 75000, units: { [who]: unit },
    rawLines: [
      timestamp + "00.000-5  ARENA_MATCH_START,572,42,3v3,0", rosterRow,
      raw("02.000", "SPELL_CAST_SUCCESS", "432459"), raw("03.500", "SPELL_CAST_SUCCESS", "432459"),
      raw("04.000", "SPELL_AURA_APPLIED", "327510"), raw("05.000", "SPELL_CAST_SUCCESS", "85673"),
      raw("05.003", "SPELL_AURA_REMOVED", "327510"),
      ...[8, 13, 18, 23, 28, 33, 38, 43, 48, 53, 58].map(s =>
        raw(String(s).padStart(2, "0") + ".000", "SPELL_HEAL", "85673")),
    ],
  } as unknown as AtomicArenaCombat);
  const good = context(roster(selected, "()"));
  const reader = (combat?: AtomicArenaCombat, end = 5009, line?: number) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start, undefined, undefined, combat?.units, combat)("432459")?.(
      [start + 2000, start + 3500], start + end, 2, [], [], 60, line,
    ).evidence ?? [];
  const [estimate] = reader(good);
  expect(estimate).toMatchObject({ kind: "talent", source: "432919", estimateOnly: true,
    seconds: 3, lines: [1, 4, 5, 6] });
  expect(reader(good)).toHaveLength(1);
  expect(recoveryEffects([estimate!], start)).toEqual([]);
  expect(recoveryEffects([estimate!], start, true)).toMatchObject([{ atSeconds: 5, seconds: 3 }]);
  expect(reader(good, 5008)).toEqual([]);
  expect(reader(good, 5009, 6)).toEqual([]);
  expect(reader(good, 5009, 7)).toEqual([estimate]);
  expect(reader()).toEqual([]);
  for (const blocked of [
    context(roster(selected, "(468454)")), context(roster(selected, "(5664)")),
    context(roster("[(81489,102455,1)]", "()")),
    context(roster("[(95229,117874,1)]", "()")),
    context(roster("[(95229,117874,1),(95229,117874,1),(81489,102455,1)]", "()")),
  ]) expect(reader(blocked)).toEqual([]);

  const replay = makeReplayCooldown(good, unit, id => id === "432459");
  const noPaidProof = makeReplayCooldown(context(roster(selected, "(468454)")), unit, id => id === "432459");
  const probeMs = start + 60000;
  let record: RechargeTrace | undefined, other: RechargeTrace | undefined;
  const live = replay(probeMs, "live", { id: "432459", record: row => { record = row; } }).find(row => row.id === "432459");
  const baseline = noPaidProof(probeMs, "live", { id: "432459", record: row => { other = row; } }).find(row => row.id === "432459");
  expect(live).toBeDefined();
  expect(live).toEqual(baseline);
  expect(record?.credits).toEqual(other?.credits);
  expect(record?.modeledCharges).toBe(1);
  expect(other?.modeledCharges).toBe(0);

  const competing = aura("223819", 4500, true) as typeof unit.auraEvents[number];
  competing.logLine.lineIndex = 4;
  unit.auraEvents.push(competing);
  expect(reader(good)).toEqual([]);
  unit.auraEvents.pop();
  word.powerCosts.push({ type: CombatUnitPowerType.HolyPower, cost: 3 });
  expect(reader(good)).toEqual([]);
  word.powerCosts.pop();
  word.powerCosts[0]!.cost = 49999;
  expect(reader(good)).toEqual([]);
  word.powerCosts[0]!.cost = 0;
  expect(reader()).toEqual([expect.objectContaining({ source: "432919", seconds: 3 })]);
  expect(reader(good)).toEqual(reader());
});

it("连续加速在跨过返层点时入账，分段不能改变真实交点，也不能储存满层时间", () => {
  const rate = (from: number, to: number) => ({
    kind: "haste" as const, source: "10060", lines: [3],
    fromMs: start + from * 1000, atMs: start + to * 1000, seconds: (to - from) * 0.2,
  });
  for (const spans of [[rate(3, 24)], [rate(3, 12), rate(12, 24)]]) {
    const r = chargeHistoryAt([1, 2, 22], 10, 2, 24, { reductions: recoveryEffects(spans, start) });
    const returns = r.history.filter(e => e.kind === "recharge");
    expect(returns).toHaveLength(2);
    expect(returns[0]!.atSeconds).toBeCloseTo(3 + 8 / 1.2);
    expect(returns[1]!.atSeconds).toBeCloseTo(18);
    expect(r.charges).toBe(1);
    expect(r.nextRecharge).toBeCloseTo(31.6);
  }
});

it("加速段内遇到减秒，先按实际进度折算，结束同刻返层再按键", () => {
  const reductions = recoveryEffects([
    { kind: "rate", source: "test", lines: [1], atMs: start + 7000, fromMs: start + 1000, seconds: 3 },
  ], start);
  const r = chargeHistoryAt([1, 7], 10, 1, 8, {
    reductions: [...reductions, { atSeconds: 3, seconds: 1 }],
  });
  expect(r.history.filter(e => e.kind === "spend")).toHaveLength(2);
  expect(r.history.find(e => e.kind === "recharge")?.atSeconds).toBeCloseTo(7);
  expect(r.nextRecharge).toBe(17);
});

it("速率对照保留普通时钟的下一层，实际返层前后的拒绝不能混算", () => {
  const id = "33076";
  const gain = aura("10060", 6000, true, "Player-2");
  const u = hero("257", [], [cast(id, 5000)], [gain]);
  const at = (ms: number, line?: number) => liveTrace(u, id, ms, line)!;
  const baseline = at(5999).modeledNextMs!;
  const crossing = 6000 + (baseline - start - 6000) / 1.2;
  const probe = Math.ceil(crossing + 100);
  expect(at(Math.floor(crossing - 10)).rateStock).toBeUndefined();
  expect(at(probe)).toMatchObject({ rateStock: {
    kind: "recharge", sinceMs: start + Math.round(crossing), withoutRateReadyMs: baseline,
    capacity: 1, charges: 1, paidMs: start + 5000,
  } });
  expect(at(probe, gain.logLine.lineIndex).rateStock).toBeUndefined();
  expect(at(baseline - start + 1).rateStock).toBeUndefined();
});

it("未知叠加拒绝加速，区间结束晚于查询时不借用未来证据，独立减秒仍生效", () => {
  const a = { rateFromSeconds: 1, atSeconds: 6, seconds: 2 };
  const b = { rateFromSeconds: 5, atSeconds: 8, seconds: 1 };
  const credit = { atSeconds: 3, seconds: 1 };
  const read = (end: number) => chargeHistoryAt([1], 10, 1, end, { reductions: [b, a, credit] });
  expect(read(5).nextRecharge).toBe(10);
  expect(read(6).nextRecharge).toBeCloseTo(8, 10);
  expect(read(8).nextRecharge).toBe(10);
});

it("同刻自然返层先于额外赠送，下一笔不继承封顶前的空闲进度", () => {
  const r = chargeHistoryAt([1, 2, 9], 10, 2, 11, { reductions: [
    { atSeconds: 9, seconds: Infinity, oneCharge: true },
    { rateFromSeconds: 1, atSeconds: 9, seconds: 2 },
  ] });
  expect(r.history.filter(e => e.atSeconds === 9).map(e => e.kind)).toEqual(
    ["recharge", "reduce", "refund", "spend"],
  );
  expect(r.nextRecharge).toBe(19);
  expect(restoredChargeBounds(2, r.history)).toMatchObject({ refunded: 1, max: 1 });
});

it("十进制输入的同刻回充先结算，减秒正好补满时不伪造自然返层", () => {
  const settled = chargeHistoryAt([0.89, 0.89, 1.39], 0.5, 2, 1.39);
  expect(settled.history.map(r => r.kind)).toEqual(["spend", "spend", "recharge", "spend"]);
  expect(settled.history[2]!.atSeconds).toBe(1.39);
  const credit = chargeHistoryAt([0.1], 0.8, 1, 0.7, { reductions: [{ atSeconds: 0.7, seconds: 0.2 }] });
  expect(credit.history.map(r => r.kind)).toEqual(["spend", "reduce"]);
  expect(chargeHistoryAt([0.89, 0.89, 1.389999], 0.5, 2, 1.39).history[2]!.kind).toBe("reanchor");
});

it("返层时刻与查询终点无关，按同一毫秒前缀查询和从完整时间线读取一致", () => {
  const read = (end: number, accelerated: boolean) => {
    const to = Math.min(end, 120);
    return chargeHistoryAt([94.00000000000001], 18, 1, end, {
      reductions: accelerated ? [{ rateFromSeconds: 94, atSeconds: to, seconds: (to - 94) * 0.2 }] : [],
    });
  };
  for (const accelerated of [false, true]) {
    const t = accelerated ? 109 : 112;
    const whole = read(200, accelerated);
    expect(whole.flips.at(-1)).toEqual({ atSeconds: t, available: true });
    for (const q of [t - 0.000001, t, t + 0.000001]) {
      expect(read(q, accelerated).charges > 0).toBe(whole.flips.filter(e => e.atSeconds <= q).at(-1)?.available);
    }
  }
});
