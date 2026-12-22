import { ensureAnalysisData } from "@gladlog/analysis";
import { type CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { refusalControl, refusalSuccesses, siblingPress } from "../scripts/roundState/refusalChecks";

beforeAll(async () => {
  await ensureAnalysisData();
});

it("锁系要匹配技能、同一次打断及拒绝前后两个时点", () => {
  const u = makeUnit("actor", {});
  const lock = {
    id: "147362",
    line: 11812,
    school: "Nature",
    schoolMask: 8,
    from: 101,
    to: 3101,
    interruptedSpellId: "198898",
  };
  const at = { controls: [], dr: {}, casting: null, locks: [lock] };
  expect(refusalControl(u, "467307", at, at).locks).toEqual([lock]);
  expect(refusalControl(u, "115294", at, at).locks).toEqual([]);
  expect(refusalControl(u, "467307", at, { ...at, locks: [] }).locks).toEqual([]);
  expect(refusalControl(u, "467307", at, { ...at, locks: [{ ...lock, line: 11813 }] }).locks).toEqual(
    [],
  );
});

it("同充能池的其他按钮只记前序上下文，保留专精例外与行序", () => {
  const actor = (id: string, spec: string) => {
    const unit = makeUnit("actor", {
      spec: spec as CombatUnitSpec,
      spellCastEvents: [makeSpellCastEvent(id, 5000, "actor", "actor", "actor")],
    });
    return { unit, presses: unit.spellCastEvents };
  };
  const a = actor("1241413", "65");
  expect(siblingPress(a, "275773", 5200, 3500, 6)).toMatchObject({ id: "1241413", ms: 5000 });
  expect(siblingPress(a, "275773", 5200, 3500, 6, 0)).toBeUndefined();
  expect(siblingPress(a, "275773", 4999, 3500, 6)).toBeUndefined();
  expect(siblingPress(a, "275773", 5200, 5000, 6)).toBeUndefined();
  expect(siblingPress(a, "275773", 11000, 3500, 6)).toBeUndefined();
  expect(siblingPress(actor("467307", "269"), "107428", 5200, 3500, 6)).toBeUndefined();
  expect(siblingPress(actor("467307", "270"), "107428", 5200, 3500, 6)).toBeDefined();
});

function rapidCase(id = "589", aura = id) {
  const src = "Player-1",
    x = "Player-2",
    y = "Player-3";
  const cast = (target: string, t: number, line: number) => {
    const e = makeSpellCastEvent(id, t, target, "target", src);
    e.logLine.lineIndex = line;
    e.powerCosts = [{ type: 0, cost: 10 }];
    return e;
  };
  const a = cast(x, 1000, 1),
    b = cast(y, 2036, 4);
  const one = makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, aura, 1100, src, x);
  const two = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, aura, 2036, src, y);
  one.logLine.lineIndex = 2;
  two.logLine.lineIndex = 5;
  const unit = makeUnit(src, { spellCastEvents: [a, b] });
  const target = makeUnit(y, { auraEvents: [two] });
  const combat = {
    startTime: 0,
    rawLines: Array<string>(13).fill(""),
    units: { [src]: unit, [x]: makeUnit(x, { auraEvents: [one] }), [y]: target },
  };
  const read = (gap = 168, spellId = Number(id), index: number | null = 12) =>
    refusalSuccesses(combat, {
      unit,
      recorded: unit.spellCastEvents.slice(0, 1),
      presses: unit.spellCastEvents.slice(0, 1),
    })(
      {
        unitGuid: src,
        spellId,
        reason: "尚未恢复",
        spellName: "test",
        tSeconds: (2036 + gap) / 1000,
      },
      2036 + gap,
      index ?? undefined,
    );
  return { a, b, one, two, unit, target, read, raw: combat.rawLines };
}

it("双付费跨目标成功只补拒绝附近证据，沿用 300ms 界线，不归因其他技能", () => {
  const { read } = rapidCase("445468", "445474");
  expect(read(300)).toMatchObject({
    repeat: true,
    nearby: expect.arrayContaining([
      expect.objectContaining({
        kind: "rapid-success",
        lineIndex: 4,
        rapid: {
          firstLineIndex: 1,
          firstMs: 1000,
          firstTarget: "Player-2",
          secondTarget: "Player-3",
          auraId: "445474",
          firstAuraLineIndex: 2,
          firstAuraMs: 1100,
          secondAuraLineIndex: 5,
          secondAuraMs: 2036,
        },
      }),
    ]),
  });
  expect(read(301).repeat).toBe(false);
  expect(read(168, 17962).repeat).toBe(false);
  expect(read(168, 17962).nearby.at(-1)?.kind).toBe("rapid-success");
  expect(rapidCase().read().repeat).toBe(true);
});

it("缺付费、非独立施放、异源、异目标、不同光环、错序和迟到均不补证", () => {
  for (const mutate of [
    ({ a }) => {
      a.powerCosts = [];
    },
    ({ b }) => {
      b.powerCosts[0].cost = 0;
    },
    ({ a, b }) => {
      b.destUnitId = a.destUnitId;
    },
    ({ b }) => {
      b.destUnitId = "Pet-2";
    },
    ({ unit }) => {
      unit.spec = "263" as CombatUnitSpec;
    },
    ({ one }) => {
      one.srcUnitId = "Player-4";
    },
    ({ two }) => {
      two.destUnitId = "Player-2";
    },
    ({ two }) => {
      two.spellId = "17";
    },
    ({ two }) => {
      two.logLine.event = LogEvent.SPELL_AURA_REMOVED;
    },
    ({ one }) => {
      one.logLine.lineIndex = 4;
    },
    ({ two }) => {
      two.logLine.lineIndex = 3;
    },
    ({ two }) => {
      two.logLine.lineIndex = 13;
    },
    ({ b }) => {
      b.logLine.timestamp++;
    },
    ({ one }) => {
      one.timestamp = one.logLine.timestamp = 1101;
    },
    ({ two }) => {
      two.timestamp = two.logLine.timestamp = 2035;
    },
    ({ target }) => {
      target.auraEvents.push(target.auraEvents[0]);
    },
  ] as ((c: ReturnType<typeof rapidCase>) => void)[]) {
    const c = rapidCase();
    mutate(c);
    expect(c.read().repeat, String(mutate)).toBe(false);
    expect(c.read().nearby.at(-1)?.kind).toBe("copy-or-duplicate");
  }
  expect(rapidCase("47540").read().repeat).toBe(false);
  const { read } = rapidCase();
  expect(read(0).repeat).toBe(false);
  expect(read(168, 589, null).repeat).toBe(false);
  expect(read(168, 589, 5).repeat).toBe(false);
});

it("重报只核到拒绝之前，后文不回改", () => {
  const { target, read } = rapidCase();
  for (let i = 0; i < 5; i++) {
    const extra = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      String(100 + i),
      2037,
      "Player-4",
      target.id,
    );
    extra.logLine.lineIndex = 6 + i;
    target.auraEvents.push(extra as (typeof target.auraEvents)[number]);
  }
  expect(read().repeat).toBe(false);
  expect(read(1).repeat).toBe(false);
  expect(read(168, 589, 6).repeat).toBe(true);
});

it("伴生行可先于触发按钮，不能用跨目标付费和光环确认独立成功", () => {
  const { unit, read } = rapidCase("452487");
  expect(read(100).repeat).toBe(false);
  const trigger = makeSpellCastEvent("456640", 2037, "Player-3", "target", unit.id);
  trigger.logLine.lineIndex = 6;
  unit.spellCastEvents.push(trigger as (typeof unit.spellCastEvents)[number]);
  expect(read(300).nearby.find((e) => e.lineIndex === 4)?.kind).toBe("copy-or-duplicate");
});

it("附带光环不遮住两次唯一同技能回执，仍排除同编号重复", () => {
  const { unit, target, read } = rapidCase("116095");
  const extra = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "116706", 2037, unit.id, target.id);
  extra.logLine.lineIndex = 6;
  target.auraEvents.push(extra as (typeof target.auraEvents)[number]);
  expect(read().nearby.at(-1)?.rapid).toMatchObject({ auraId: "116095" });
  expect(read().repeat).toBe(true);
  target.auraEvents.push(target.auraEvents[0]);
  expect(read().repeat).toBe(false);
});

function directCase(id = "589", first = "SPELL_MISSED", second = "SPELL_DAMAGE") {
  const c = rapidCase(id);
  c.target.auraEvents.length = 0;
  const line = (event: string, dest: string, time: string, spell = id, source = c.unit.id) =>
    `1/1/1970 00:00:0${time}+0  ${event},${source},"src",0x511,0x0,${dest},"dst",0x10,0x0,${spell},"spell",0x20,IMMUNE`;
  c.raw[1] = line("SPELL_CAST_SUCCESS", "Player-2", "1.000");
  c.raw[2] = line(first, "Player-2", "1.100");
  c.raw[4] = line("SPELL_CAST_SUCCESS", "Player-3", "2.036");
  c.raw[5] = line(second, "Player-3", "2.037");
  return { ...c, line };
}

it("直接回执分别保留未命中与伤害原名，不混用单条光环，沿用同技能连按界线", () => {
  const { read } = directCase();
  expect(read(300).repeat).toBe(true);
  expect(read().nearby.at(-1)?.rapid).toEqual({
    firstLineIndex: 1,
    firstMs: 1000,
    firstTarget: "Player-2",
    secondTarget: "Player-3",
    firstReceipt: { event: "SPELL_MISSED", lineIndex: 2, ms: 1100 },
    secondReceipt: { event: "SPELL_DAMAGE", lineIndex: 5, ms: 2037 },
  });
  expect(read(301).repeat).toBe(false);
  expect(read(1).repeat).toBe(false);
  expect(read(168, 589, 5).repeat).toBe(false);
  expect(read(168, 17962).repeat).toBe(false);
  expect(directCase("528", "SPELL_DISPEL", "SPELL_DISPEL").read().repeat).toBe(true);
  const { raw, read: multi } = directCase("527", "SPELL_DISPEL", "SPELL_DISPEL");
  raw[3] = raw[2];
  expect(multi().repeat).toBe(false);
});

it("直接回执只取严格原技能原目标的唯一原始事件，不借周期、挥击、后文或其他施放", () => {
  const { raw, line, read } = directCase();
  const valid = raw[5];
  for (const bad of [
    ...[
      "SWING_DAMAGE",
      "SPELL_PERIODIC_DAMAGE",
      "SPELL_PERIODIC_MISSED",
      "SPELL_DISPEL_FAILED",
      "SPELL_HEAL",
      "SPELL_INTERRUPT",
    ].map((event) => line(event, "Player-3", "2.037")),
    line("SPELL_DAMAGE", "Player-2", "2.037"),
    line("SPELL_DAMAGE", "Player-3", "2.037", "589", "Player-4"),
    ...["17", "589oops", "5.89e2", "0x24d"].map((spell) =>
      line("SPELL_DAMAGE", "Player-3", "2.037", spell),
    ),
    line("SPELL_DAMAGE", "Player-3", "2.035"),
    line("SPELL_DAMAGE", "Player-3", "2.137"),
    "",
  ]) {
    raw[5] = bad;
    expect(read().repeat, bad).toBe(false);
  }
  raw[5] = valid;
  raw[6] = valid;
  expect(read().repeat).toBe(false);
  expect(read(168, 589, 6).repeat).toBe(true);
  raw[6] = valid;
  raw[5] = line("SPELL_CAST_SUCCESS", "Player-3", "2.036");
  expect(read().repeat).toBe(false);
  raw[5] = line("SPELL_CAST_SUCCESS", "Player-3", "2.204");
  expect(read().repeat).toBe(false);
  raw[5] = "";
  raw[2] = line("SPELL_MISSED", "Player-2", "1.101");
  expect(read().repeat).toBe(false);
});

it("同目标前次施放可解释回执时不补证，完整双光环仍优先", () => {
  const { unit, raw, read, line, target, two } = directCase();
  raw[2] = line("SPELL_MISSED", "Player-2", "1.000");
  const prior = makeSpellCastEvent("589", 950, "Player-2", "target", unit.id);
  prior.logLine.lineIndex = 0;
  unit.spellCastEvents.unshift(prior as (typeof unit.spellCastEvents)[number]);
  expect(read().repeat).toBe(false);
  unit.spellCastEvents.shift();
  expect(read().repeat).toBe(true);
  target.auraEvents.push(two as (typeof target.auraEvents)[number]);
  expect(read().nearby.at(-1)?.rapid).toMatchObject({ auraId: "589" });
  expect(read().nearby.at(-1)?.rapid).not.toHaveProperty("firstReceipt");
});

function resourceCase() {
  const c = directCase("78674");
  c.b.destUnitId = c.a.destUnitId;
  const row = (time: string, value: number, event = "SPELL_HEAL", type = 0, max = 100) =>
    c.line(event, "Player-2", time).replace(",IMMUNE",
      `,Player-1,0000000000000000,500,600,351,4258,1031,2920,0,0,${type},${value},${max},10,-2038.41,6666.87,0,1.1882,344,191,191,0,0,nil`);
  c.raw[0] = row("0.990", 80);
  c.raw[1] = row("1.000", 80, "SPELL_CAST_SUCCESS");
  c.raw[2] = row("1.150", 74);
  c.raw[3] = row("1.500", 90, "SPELL_ENERGIZE");
  c.raw[4] = row("2.036", 90, "SPELL_CAST_SUCCESS");
  c.raw[5] = row("2.040", 81);
  c.raw[6] = c.line("SPELL_CAST_FAILED", "nil", "2.204");
  c.raw[7] = c.line("SPELL_CAST_FAILED", "nil", "2.305");
  const audit = (gap = 168, spell = 78674, line = 6) => c.read(gap, spell, line);
  return { ...c, row, audit };
}

it("同目标双净降分别关联多次拒绝，不改分类或连按，不拿标称费用替代实测", () => {
  const { audit, raw } = resourceCase();
  for (const [gap, index] of [[168, 6], [269, 7]] as const) {
    const result = audit(gap, 78674, index);
    expect(result.repeat).toBe(false);
    expect(result.nearby.at(-1)).toMatchObject({
      kind: "copy-or-duplicate",
      resourceDrops: {
        target: "Player-2", type: 0, max: 100,
        first: { lineIndex: 1, ms: 1000, sampleLineIndex: 2, sampleMs: 1150, before: 80, after: 74, net: 6 },
        second: { lineIndex: 4, ms: 2036, sampleLineIndex: 5, sampleMs: 2040, before: 90, after: 81, net: 9 },
      },
    });
  }
  const original = audit();
  raw[7] = raw[1];
  expect(audit()).toEqual(original);
  expect(audit(168, 589).nearby.at(-1)).not.toHaveProperty("resourceDrops");
  expect(audit(4).nearby.at(-1)).not.toHaveProperty("resourceDrops");
  expect(audit(168, 78674, 5).nearby.at(-1)).not.toHaveProperty("resourceDrops");
});

it("净降排除跨付款、重报、跨死亡、时钟异常、错误身份和迟到或冲突快照", () => {
  for (const change of [
    ({ raw, row }) => { raw[2] = row("1.151", 74); },
    ({ raw, row }) => { raw[2] = row("1.000", 74); },
    ({ raw, row }) => { raw[2] = row("1.100", 74, "SPELL_CAST_START"); },
    ({ raw, row }) => { raw[2] = row("1.100", 74, "SPELL_ENERGIZE").replace("Player-2", "Player-1"); },
    ({ raw, row }) => { raw[3] = row("1.100", 90); },
    ({ raw, row }) => { raw[3] = row("1.500", 90, "UNIT_DIED"); },
    ({ raw, row }) => { raw[3] = row("1.500", 70, "SPELL_HEAL", 0, 101); },
    ({ raw, row }) => { raw[3] = row("1.500", 70, "SPELL_CAST_SUCCESS"); },
    ({ raw, row }) => { raw[3] = row("1.500", 70, "SPELL_RESURRECT"); },
    ({ raw, row }) => { raw[3] = row("1.150", 70); },
    ({ raw, row }) => { raw[5] = row("2.040", 90); },
    ({ raw, row }) => { raw[5] = row("2.040", 81, "SPELL_HEAL", 0, 101); },
    ({ raw, row }) => { raw[5] = row("2.040", 81, "SPELL_HEAL", 3); },
    ({ raw }) => { raw[1] = raw[1].replace("Player-2", "Player-9"); },
    ({ raw }) => { raw[5] = raw[5].replace(",Player-1,000", ",Player-9,000"); },
    ({ raw }) => { raw[5] = raw[5].replace(",500,600", ",0,600"); },
    ({ raw }) => { raw[4] = raw[4].replace(",90,100,10", ",90,100,0"); },
    ({ raw, b }) => {
      b.timestamp = b.logLine.timestamp = 1700;
      raw[4] = raw[4].replace("2.036", "1.700");
      raw[5] = raw[5].replace("2.040", "1.710");
    },
    ({ unit }) => {
      for (let i = 0; i < 6; i++) {
        const aura = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(100 + i), 1500, unit.id, unit.id);
        aura.logLine.lineIndex = 3;
        unit.auraEvents.push(aura as typeof unit.auraEvents[number]);
      }
    },
  ] as ((c: ReturnType<typeof resourceCase>) => void)[]) {
    const c = resourceCase();
    change(c);
    expect(c.audit().nearby.at(-1), String(change)).not.toHaveProperty("resourceDrops");
  }
});

it("两次成功均排除同毫秒更早的收支和不同余额", () => {
  for (const [i, time, value] of [[0, "1.000", 80], [3, "2.036", 90]] as const) {
    const { raw, row, audit } = resourceCase();
    raw[i] = row(time, value);
    expect(audit().nearby.at(-1)).toHaveProperty("resourceDrops");
    raw[i] = row(time, value - 1);
    expect(audit().nearby.at(-1)).not.toHaveProperty("resourceDrops");
    raw[i] = row(time, value, "SPELL_CAST_START");
    expect(audit().nearby.at(-1)).not.toHaveProperty("resourceDrops");
  }
});

it("双净降在成功与后读时点检查两侧重报，同时保留起点前的批次上下文", () => {
  for (const [left, right] of [[994, 998], [996, 1002], [1146, 1154], [2032, 2040], [2036, 2044]]) {
    const { unit, audit } = resourceCase();
    for (let i = 0; i < 6; i++) {
      const t = i < 3 ? left : right;
      const e = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(500 + i), t, unit.id, unit.id);
      e.logLine.lineIndex = t < 1000 ? 0 : t < 1150 ? 1 : t < 2036 ? 3 : 5;
      unit.auraEvents.push(e as typeof unit.auraEvents[number]);
    }
    expect(audit().nearby.at(-1), String(left)).not.toHaveProperty("resourceDrops");
  }
});
