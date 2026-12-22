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
  return { a, b, one, two, unit, target, read };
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
  unit.spellCastEvents.push(trigger as typeof unit.spellCastEvents[number]);
  expect(read(300).nearby.find((e) => e.lineIndex === 4)?.kind).toBe("copy-or-duplicate");
});

it("附带光环不遮住两次唯一同技能回执，仍排除同编号重复", () => {
  const { unit, target, read } = rapidCase("116095");
  const extra = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "116706", 2037, unit.id, target.id);
  extra.logLine.lineIndex = 6;
  target.auraEvents.push(extra as typeof target.auraEvents[number]);
  expect(read().nearby.at(-1)?.rapid?.auraId).toBe("116095");
  expect(read().repeat).toBe(true);
  target.auraEvents.push(target.auraEvents[0]);
  expect(read().repeat).toBe(false);
});
