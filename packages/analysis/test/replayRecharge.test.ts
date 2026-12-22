import { type AtomicArenaCombat, CombatUnitClass, CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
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
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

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
it("手上临时授权不抹掉冷却，按键后到回执前不重复发放", () => {
  const at = setup();
  expect(at(5505)?.heldGrant).toBeUndefined();
  expect(at(5506)?.heldGrant?.id).toBe("1296687");
  expect(at(6500)?.heldGrant).toBeUndefined();
  expect(at(6518)?.heldGrant).toBeUndefined();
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
