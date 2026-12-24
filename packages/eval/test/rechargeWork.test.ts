import { ensureAnalysisData } from "@gladlog/analysis";
import { unitCooldownOf } from "@gladlog/analysis/src/utils/cooldowns";
import { percentageWindows } from "@gladlog/analysis/src/utils/rechargeHaste";
import type { RechargeTrace } from "@gladlog/analysis/src/utils/replayCooldown";
import { type AtomicArenaCombat, CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { buildActionTiming } from "../scripts/roundState/actionTiming";
import { ratingDeltaPct, ratingWindows, runeRating } from "../scripts/roundState/ratingWindows";
import { cycleWork, dynamicWork, rechargeWork } from "../scripts/roundState/rechargeWork";

beforeAll(async () => {
  await ensureAnalysisData();
});

it("急速分段相乘，过期不外推，同效果重叠不叠乘", () => {
  const a = { id: "a", from: 0, to: 3000, pct: 10, lines: [1] };
  const b = { id: "b", from: 2000, to: 6000, pct: 20, lines: [2] };
  const projected = rechargeWork(1000, 5000, 6000, [a, b]);
  expect(projected?.remainingWorkMs).toBe(1180);
  expect(projected?.segments.map((s) => s.ids)).toEqual([["a"], ["a", "b"], ["b"]]);
  expect(rechargeWork(1000, 5000, 6000, [a, a])).toBeUndefined();
  expect(rechargeWork(1000, 1000, 6000, [a])).toBeUndefined();
});

function setup(rank = 2, elapsed = 4500, removed = 2000, capacity = 1, since = 0, variant = "") {
  const start = 1796097478343,
    press = start + (variant === "batch" ? 74 : 30000),
    actor = "Player-one";
  const stamp = "11/30/2026 19:57:58.343-8";
  const stats = Array<number>(22).fill(0);
  stats[13] = stats[14] = stats[15] = 1118;
  const aura = (ms: number, event: LogEvent, lineIndex: number) => ({
    srcUnitId: variant === "ally" ? "Player-other" : actor,
    destUnitId: actor,
    timestamp: press + ms,
    auraType: "BUFF",
    spellId: variant === "ally" ? "10060" : "390692",
    logLine: { timestamp: press + ms, event, lineIndex },
  });
  const warrior = variant === "warrior" || variant === "collision" || /^\d+$/.test(variant);
  const spell = warrior ? "12294" : variant === "multi" ? "47540" : "17";
  const u = {
    id: actor,
    spec: warrior ? "71" : "256",
    logClockOffsetMs: 0,
    spellCastEvents: [],
    castStartEvents: [],
    actionIn: [],
    healOut: [],
    deathRecords: [],
    info: {
      teamId: "0",
      statValues: stats,
      talents: [
        { id1: 109020, id2: 134859, count: 1 },
        ...(variant === "multi" ? [{ id1: 94683, id2: 117286, count: 1 }] : []),
        { id1: 82572, id2: 103697, count: rank },
      ],
      pvpTalents: [],
    },
    auraEvents: warrior
      ? [
          { ...aura(0, LogEvent.SPELL_AURA_APPLIED, 5), spellId: /^\d+$/.test(variant) ? variant : "204361" },
          ...(variant === "collision"
            ? [{ ...aura(100, LogEvent.SPELL_AURA_APPLIED, 6), spellId: "357650" }]
            : []),
        ]
      : [
          aura(0, LogEvent.SPELL_AURA_APPLIED, 5),
          aura(removed, variant === "refresh" ? LogEvent.SPELL_AURA_REFRESH : LogEvent.SPELL_AURA_REMOVED, 6),
        ],
  } as unknown as ICombatUnit;
  if (variant.startsWith("gap")) {
    u.auraEvents.splice(
      0,
      2,
      {
        ...aura(variant === "gap-old" ? -29000 : -1000, LogEvent.SPELL_AURA_APPLIED, 3),
        spellId: "31884",
      } as (typeof u.auraEvents)[number],
      ...(variant === "gap-closed"
        ? [
            {
              ...aura(-10, LogEvent.SPELL_AURA_REMOVED, 4),
              spellId: "31884",
            } as (typeof u.auraEvents)[number],
          ]
        : []),
    );
  }
  if (variant === "orphan") u.auraEvents.shift();
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [actor]: u },
    rawLines: [
      stamp + "  ARENA_MATCH_START,572,42,3v3,0",
      stamp +
        "  COMBATANT_INFO," +
        actor +
        ",0," +
        stats.join(",") +
        "," +
        (warrior ? "71" : "256") +
        ",[(109020,134859,1),(82572,103697," +
        rank +
        (variant === "multi" ? "),(94683,117286,1)],(),[],[],0,0" : ")],(),[],[],0,0"),
    ],
  } as unknown as AtomicArenaCombat;
  const trace = {
    id: spell,
    atMs: press + elapsed,
    startMs: start,
    history:
      variant === "multi"
        ? [
            {
              kind: "spend",
              atSeconds: 30,
              nextSeconds: 30 + unitCooldownOf(u, spell)!.cooldownSeconds,
              charges: 1,
            },
          ]
        : [],
    spendsMs: variant === "multi" ? [press, press + 1000] : [press],
    resetsMs: [],
    credits: [],
    capacity,
    recoverySeconds: unitCooldownOf(u, spell)!.cooldownSeconds + (variant === "wrong" ? 1 : 0),
  } as unknown as RechargeTrace;
  return { combat, u, trace, since: start + since, press };
}

function read(...args: Parameters<typeof setup>) {
  const { combat, u, trace, since } = setup(...args);
  return dynamicWork(combat, u, trace, since);
}

it("只算当时可见的本人光环，天赋按实际等级，忽略未来移除", () => {
  expect(read()?.boosts.map((b) => b.pct)).toEqual([3, 10]);
  expect(read(1)?.boosts.map((b) => b.pct)).toEqual([3, 5]);
  expect(read()?.boosts[1].lines).toEqual([5, 6]);
  expect(read(2, 1500)?.boosts[1].lines).toEqual([5]);
  expect(read(2, 1500)).toEqual(read(2, 1500, 3000));
  expect(read(2, 4500, 5000)?.segments.at(-1)?.ids).toEqual(["1250835"]);
  expect(read(2, 4500, 2000, 2)).toBeUndefined();
  expect(read(2, 4500, 2000, 1, 30001)).toBeUndefined();
});

it("开场压缩和计时不一致不估算，外部灌注按实际区间计入", () => {
  const sample = (kind: string) => read(2, 4500, 2000, 1, 0, kind);
  expect(sample("wrong")).toBeUndefined();
  expect(sample("refresh")?.boosts[1]?.lines).toEqual([5, 6]);
  expect(sample("ally")?.boosts.map((b) => b.pct)).toEqual([3, 20]);
  expect(sample("batch")).toBeUndefined();
});

it.each([
  ["407065", "70", 10000, 3000],
  ["266030", "267", 8000, 0],
  ["391876", "103", 6000, 0],
  ["390692", "256", 4000, 0],
] as const)("仅本人连续刷新能延续同一段急速，不重复叠加 %s", (id, spec, cap, carry) => {
  const { u, press } = setup(2, 4500, 2000, 1, 0, "refresh");
  const holder = { ...u, spec, auraEvents: u.auraEvents.map(a => ({ ...a, spellId: id })) } as ICombatUnit;
  const expiry = press + 2000 + cap + carry;
  const price = (start = press, end = expiry, line?: number) =>
    percentageWindows(holder, press - 30000, start, end, 0, 2, true, undefined, line);
  expect(price()?.boosts).toMatchObject([{ from: press, to: expiry, lines: [5, 6] }]);
  expect(price(expiry - 100, expiry + 1)?.boosts).toMatchObject([{ from: expiry - 100, to: expiry }]);
  expect(price(press, press + 1900)?.boosts[0]?.lines).toEqual([5]);
  expect(price(press, expiry, 6)?.boosts[0]?.to ?? press).toBeLessThan(expiry);
  const fresh = holder.auraEvents[1]!;
  fresh.logLine.lineIndex = 4;
  expect(price()).toBeUndefined();
  fresh.logLine.lineIndex = 6;
  fresh.srcUnitId = "Player-other";
  expect(price()).toBeUndefined();
  fresh.srcUnitId = holder.id;
  fresh.timestamp = fresh.logLine.timestamp = press + cap;
  expect(price()).toBeUndefined();
  holder.auraEvents.shift();
  expect(price()).toBeUndefined();
});

it("急速刷新逐次按剩余时间结转，重入或中间移除不能续旧段", () => {
  const { u, press } = setup();
  const mk = (ms: number, lineIndex: number, event: LogEvent) => ({
    ...u.auraEvents[0]!, spellId: "407065", timestamp: press + ms,
    logLine: { ...u.auraEvents[0]!.logLine, timestamp: press + ms, lineIndex, event },
  });
  const gain = mk(0, 1, LogEvent.SPELL_AURA_APPLIED);
  const refresh = mk(9500, 10, LogEvent.SPELL_AURA_REFRESH);
  const again = mk(19000, 11, LogEvent.SPELL_AURA_REFRESH);
  const price = (rows: ICombatUnit["auraEvents"], end = 30000) =>
    percentageWindows({ ...u, spec: CombatUnitSpec.Paladin_Retribution, auraEvents: rows }, press - 30000, press + 19500, press + end, 0, 0);
  expect(price([gain, refresh, again])?.boosts).toMatchObject([
    { from: press + 19500, to: press + 30000, lines: [1, 10, 11] },
  ]);
  const remove = mk(21000, 12, LogEvent.SPELL_AURA_REMOVED);
  expect(price([gain, refresh, again, remove])?.boosts).toMatchObject([
    { to: press + 21000, lines: [1, 10, 11, 12] },
  ]);
  expect(price([gain, mk(3000, 3, LogEvent.SPELL_AURA_REMOVED), refresh, again])).toBeUndefined();
  const batch = Array.from({ length: 6 }, (_, i) =>
    ({ ...mk(5000, i + 2, LogEvent.SPELL_AURA_APPLIED), spellId: String(i + 1) }));
  expect(price([gain, ...batch, refresh, again])).toBeUndefined();
  expect(price([gain, refresh, again, remove], 20000)).toEqual(price([gain, refresh, again], 20000));
});

it("回拨到查询时间前的后续行不能改写先前增益，也不能凭空构成重报", () => {
  const { u, press } = setup(2, 4500, 2000, 1, 0, "refresh");
  const [gain, refresh] = u.auraEvents;
  const price = (auras: ICombatUnit["auraEvents"], cut: number, withIndex = false) =>
    percentageWindows({ ...u, auraEvents: auras }, press - 30000, press, press + 3500, 0, 2, true,
      withIndex ? new Map([["390692", auras.filter(a => a.spellId === "390692")]]) : undefined, cut);
  const future = Array.from({ length: 6 }, (_, i) => ({
    ...gain!, spellId: String(i + 1), logLine: { ...gain!.logLine, lineIndex: 7 + i },
  }));
  const rows = [gain!, refresh!, ...future];
  for (const indexed of [false, true]) {
    expect(price(rows, 6, indexed)).toEqual(price([gain!], 6));
    expect(price(rows, 7, indexed)).toEqual(price([gain!, refresh!], 7));
    expect(price(rows, 13, indexed)).toBeUndefined();
  }
});

it("武器战致死打击按本专精的急速表读取，嗜血同类冲突放弃", () => {
  expect(read(2, 4500, 2000, 1, 0, "warrior")?.boosts.map((b) => b.id)).toEqual(["204361"]);
  expect(read(2, 4500, 2000, 1, 0, "collision")).toBeUndefined();
});
it("充能顺序恢复，第二次按键不重启计时，空闲期不累计", () => {
  const pi = [{ id: "10060", from: 0, to: 2000, pct: 20, lines: [1] }];
  expect(cycleWork([0, 1000], 3000, 5000, 2, pi)?.remainingWorkMs).toBe(1600);
  expect(cycleWork([0, 7000, 8000], 9000, 5000, 2, pi)?.remainingWorkMs).toBe(3000);
  expect(cycleWork([0, 1000, 2000], 3000, 5000, 2, pi)).toBeUndefined();
  expect(cycleWork([0, 0], 3000, 5000, 2, pi)).toBeUndefined();
});
it("先合计急速等级再做递减，不重复计算原属性", () => {
  expect(runeRating).toBeCloseTo(78.2);
  expect(ratingDeltaPct(440, 44)).toBeCloseTo(1 / 1.1);
  expect(ratingDeltaPct(1320, 88)).toBeLessThan(2 / 1.3);
});
it("符文按独立十秒到期，减层后的刷新不重新授予，缺层或错来源放弃", () => {
  const row = (timestamp: number, event: LogEvent, lineIndex: number, amount?: number) => ({
    timestamp,
    srcUnitId: "A",
    destUnitId: "A",
    spellId: "1287774",
    amount,
    logLine: { timestamp, event, lineIndex },
  });
  const gain = row(100, LogEvent.SPELL_AURA_APPLIED, 1);
  const two = row(6100, LogEvent.SPELL_AURA_APPLIED_DOSE, 2, 2);
  const dec = row(10100, LogEvent.SPELL_AURA_REMOVED_DOSE, 3, 1);
  const refresh = row(10100, LogEvent.SPELL_AURA_REFRESH, 4);
  const read = (events: (typeof gain)[], end = 17000) =>
    ratingWindows({ id: "A", auraEvents: events } as unknown as ICombatUnit, 0, 1000, end);
  expect(read([gain, two, dec, refresh])?.map((x) => [x.from, x.to, x.lines])).toEqual([
    [1000, 6100, [1]],
    [6100, 10100, [1, 2]],
    [10100, 16100, [2]],
  ]);
  expect(read([gain, two, dec], 9000)).toEqual(read([gain, two], 9000));
  expect(read([two])).toBeUndefined();
  expect(read([{ ...gain, srcUnitId: "B" }])).toBeUndefined();
  expect(read([gain, { ...two, amount: 3 }])).toBeUndefined();
});

it("后续扣次须等重报观察期结束才读取，多层从满层消费起算", () => {
  expect(read(2, 1003, 2000, 2, 0, "multi")).toBeUndefined();
  expect(read(2, 1500, 2000, 2, 0, "multi")?.spends).toHaveLength(2);
});
it("同类百分比来源与条件未知分开记录", () => {
  for (const [id, pct] of [
    ["204362", 15],
    ["390386", 30],
    ["466904", 30],
    ["266030", 15],
  ] as const)
    expect(read(2, 4500, 2000, 1, 0, id)?.boosts[0].pct).toBe(pct);
  const wings = read(2, 4500, 2000, 1, 0, "31884");
  expect(wings?.boosts).toEqual([]);
  expect(wings?.unpricedAuraRows[0].id).toBe("31884");
});
it("跨断档符文和缺失起点的移除不能解释成零层", () => {
  const auraEvents = [LogEvent.SPELL_AURA_APPLIED, LogEvent.SPELL_AURA_REMOVED].map((event, i) => ({
    spellId: "1287774",
    srcUnitId: "A",
    destUnitId: "A",
    timestamp: i ? 8000 : 500,
    logLine: { timestamp: i ? 8000 : 500, event, lineIndex: i + 1 },
  }));
  for (const rows of [auraEvents, auraEvents.slice(1), auraEvents.slice(0, 1)])
    expect(
      ratingWindows({ id: "A", auraEvents: rows } as unknown as ICombatUnit, 1000, 1000, 9000),
    ).toBeUndefined();
});

it("只见移除、跨断点或超过名义时长的未闭合光环都要保留线索", () => {
  expect(read(2, 4500, 2000, 1, 0, "orphan")?.unpricedAuraRows.map((a) => a.line)).toEqual([6]);
  expect(read(2, 4500, 2000, 1, 29500, "gap")?.unpricedAuraRows.map((a) => a.line)).toEqual([3]);
  expect(read(2, 4500, 2000, 1, 0, "gap-old")?.unpricedAuraRows.map((a) => a.line)).toEqual([3]);
  expect(read(2, 4500, 2000, 1, 0, "gap-closed")?.unpricedAuraRows).toEqual([]);
  expect(read()?.unpricedAuraRows).toEqual([]);
});

it("普通读条复用冷却的开场天赋等级，争分夺秒和能量灌注在起手独立相乘", () => {
  const { combat, u, press } = setup(2);
  const t = press + 1200;
  const readBar = () => buildActionTiming(combat, u, () => combat.startTime)("2061", t, t + 2000);
  const time = (pct: number) => t + Math.ceil(1500 / ((1 + 1118 / 4400) * 1.03 * pct));
  expect(readBar().latestFinishMs).toBe(time(1.1));
  const aura = u.auraEvents[0]!;
  u.auraEvents.push({ ...aura, spellId: "10060", logLine: { ...aura.logLine, lineIndex: 7 } });
  expect(readBar()).toMatchObject({
    latestFinishMs: time(1.1 * 1.2),
    refs: expect.arrayContaining(["L5", "L7", "DB2:SpellEffect/1255095", "DB2:SpellEffect/1027700"]),
  });
  u.auraEvents.splice(1, 1);
  expect(readBar().latestFinishMs).toBe(time(1.1 * 1.2));
  aura.srcUnitId = "Player-other";
  expect(readBar().latestFinishMs).toBe(time(1.2));
});

it("急速不从同刻移除、重报、名册不符或不可见历史推断", () => {
  const { combat, u, press } = setup(1);
  const t = press + 1200;
  const readBar = (since = combat.startTime) =>
    buildActionTiming(combat, u, () => since)("2061", t, t + 2000);
  expect(readBar().latestFinishMs).toBe(t + Math.ceil(1500 / ((1 + 1118 / 4400) * 1.03 * 1.05)));
  expect(readBar(press + 1).refs).not.toContain("L5");
  const removed = u.auraEvents[1]!;
  removed.timestamp = removed.logLine.timestamp = t;
  expect(readBar().refs).not.toContain("L5");
  u.auraEvents.pop();
  u.auraEvents[0]!.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  expect(readBar().refs).not.toContain("L5");
  const bad = setup(2);
  bad.combat.rawLines![1] = bad.combat.rawLines![1]!.replace("103697,2", "103697,1");
  expect(buildActionTiming(bad.combat, bad.u, () => combat.startTime)("2061", t, t + 2000)
    .refs).not.toContain("L5");
});

function willSetup(rank = 2, percent = 76, age = 1, offset = 5000) {
  const { combat, u, press } = setup(2);
  const at = press + offset;
  u.info!.talents!.push({ id1: 82697, id2: 103847, count: rank });
  combat.rawLines![1] = combat.rawLines![1]!.replace(")],()", "),(82697,103847," + rank + ")],()");
  const hp = {
    advancedActorId: u.id, advancedActorCurrentHp: percent, advancedActorMaxHp: 100, timestamp: at - age,
    logLine: { timestamp: at - age, lineIndex: 8, event: LogEvent.SPELL_HEAL },
  } as unknown as ICombatUnit["advancedActions"][number];
  const unit = { ...u, advancedActions: [hp] };
  const read = (id = "2061", since: number | null = combat.startTime) =>
    buildActionTiming(combat, unit, () => since)(id, at, at + 1100);
  return { read, hp, unit, combat, at };
}

it("坚定意志仅在起手前本人生命严格高于75%时按开场等级缩短匹配读条", () => {
  const baseline = 1500 / ((1 + 1118 / 4400) * 1.03);
  for (const rank of [1, 2]) {
    const { read, at } = willSetup(rank);
    for (const id of ["2061", "186263"]) {
      expect(read(id)).toMatchObject({
        latestFinishMs: at + Math.ceil(baseline * (1 - rank * 0.05)),
        refs: expect.arrayContaining(["L8", "DB2:SpellEffect/998678", "DB2:SpellEffect/998679"]),
      });
    }
    expect(read("194509").refs).not.toContain("L8");
  }
});

it("坚定意志和争分夺秒、能量灌注同时生效，后续低血量不改变起手读条", () => {
  const { read, at, unit, hp } = willSetup(2, 76, 1, 1200);
  const aura = unit.auraEvents[0]!;
  unit.auraEvents.push({ ...aura, spellId: "10060", logLine: { ...aura.logLine, lineIndex: 7 } });
  unit.advancedActions.push({
    ...hp, advancedActorCurrentHp: 30, timestamp: at + 1,
    logLine: { ...hp.logLine, timestamp: at + 1, lineIndex: 9 },
  });
  const bar = read();
  expect(bar.latestFinishMs).toBe(at + Math.ceil(1350 / ((1 + 1118 / 4400) * 1.03 * 1.1 * 1.2)));
  expect(bar.refs).toEqual(expect.arrayContaining(["L5", "L7", "L8"]));
  expect(bar.refs).not.toContain("L9");
});

it("坚定意志不从过期生命、回顾修正、同刻冲突、不同角色或名册矛盾取得优惠", () => {
  for (const x of [willSetup(2, 75), willSetup(2, 76, 2), willSetup(2, 100, 0), willSetup(2, 101)])
    expect(x.read().refs).not.toContain("L8");
  const stale = willSetup();
  stale.hp.advancedActorLoggedMaxHp = 110;
  expect(stale.read().refs).not.toContain("L8");
  const other = willSetup();
  other.hp.advancedActorId = "Player-other";
  expect(other.read().refs).not.toContain("L8");
  const mismatch = willSetup();
  mismatch.combat.rawLines![1] = mismatch.combat.rawLines![1]!.replace("103847,2", "103847,1");
  expect(mismatch.read().refs).not.toContain("L8");
  const duplicate = willSetup();
  duplicate.unit.advancedActions.unshift({ ...duplicate.hp, advancedActorCurrentHp: 55 });
  expect(duplicate.read().refs).not.toContain("L8");
  const contested = willSetup();
  contested.unit.advancedActions.push({
    ...contested.hp, advancedActorCurrentHp: 30, timestamp: contested.at,
    logLine: { ...contested.hp.logLine, timestamp: contested.at, lineIndex: 9 },
  });
  expect(contested.read().refs).not.toContain("L8");
  expect(willSetup().read("2061", null).refs).not.toContain("L8");
});
