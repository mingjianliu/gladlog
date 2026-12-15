/**
 * Pipeline T538 (GH #248): Ethereal Blink (Mage PvP talent 410939) takes 1 s
 * off Blink / Shimmer per enemy blinked through, up to 5 — read as the
 * mage's Slow rising on other units beside the Blink / Shimmer row. And a
 * teammate's Lead the Charge reaches a Subtlety rogue's Sprint.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  ALLY_CAST_COOLDOWN_REDUCTIONS,
  castAppliedAuraTargetUses,
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionsFor,
  eventTriggersFor,
} from "../src/data/talentScriptedCooldowns";
import {
  cdChargesAvailableAt,
  cooldownViewBefore,
} from "../src/utils/cooldowns";

const T0 = 1_000_000;
const row = (
  event: LogEvent,
  spellId: string,
  ms: number,
  destUnitId = "mage",
) => ({
  logLine: { event, timestamp: T0 + ms },
  timestamp: T0 + ms,
  spellId,
  srcUnitId: "mage",
  destUnitId,
});
const mage = (casts: unknown[], out: unknown[]) =>
  ({
    id: "mage",
    spec: CombatUnitSpec.Mage_Frost,
    spellCastEvents: casts,
    actionOut: out,
    damageOut: [],
    missesOut: [],
  }) as never;
const T = EVENT_COOLDOWN_REDUCTIONS["410939"]!.triggerCastAppliedAuraTargets!;
const slow = (ms: number, dest: string, ev = LogEvent.SPELL_AURA_APPLIED) =>
  row(ev, "31589", ms, dest);
const blink = (ms: number, id = "1953") =>
  row(LogEvent.SPELL_CAST_SUCCESS, id, ms);

describe("T538 虚灵闪现:每穿过一个敌人减 1 秒", () => {
  it("闪现旁边升起的减速,每个单位算一次,刷新也算", () => {
    const u = mage(
      [blink(1000)],
      [
        slow(1010, "e1"),
        slow(1010, "e2", LogEvent.SPELL_AURA_REFRESH),
        slow(1020, "e1", LogEvent.SPELL_AURA_REFRESH),
      ],
    );
    // dated at each unit's first row, earned by the cast
    expect(castAppliedAuraTargetUses(u, T)).toEqual([
      { atMs: T0 + 1010, earnedAtMs: T0 + 1000 },
      { atMs: T0 + 1010, earnedAtMs: T0 + 1000 },
    ]);
    expect(
      eventTriggersFor(u, [EVENT_COOLDOWN_REDUCTIONS["410939"]!]).map(
        (g) => g.seconds,
      ),
    ).toEqual([1, 1]);
  });

  it("一次最多 5 个;窗口外的、落在自己身上的不算", () => {
    const u = mage(
      [blink(1000, "212653")],
      [
        ...["a", "b", "c", "d", "e", "f"].map((d) => slow(1005, d)),
        slow(1005, "mage"),
        slow(1400, "g"),
      ],
    );
    expect(castAppliedAuraTargetUses(u, T)).toHaveLength(5);
    expect(
      castAppliedAuraTargetUses(mage([blink(1000)], [slow(1400, "g")]), T),
    ).toEqual([]);
  });

  it("窗口里有自己按的减速:那些行是减速自己的,不算", () => {
    const u = mage(
      [blink(1000), row(LogEvent.SPELL_CAST_SUCCESS, "31589", 1100)],
      [slow(1100, "e1")],
    );
    expect(castAppliedAuraTargetUses(u, T)).toEqual([]);
  });

  it("两次闪现各读各的行;同一次按键记两行只算一次", () => {
    const u = mage(
      [blink(1000, "212653"), blink(1200, "212653")],
      [slow(1010, "e1"), slow(1210, "e1"), slow(1210, "e2")],
    );
    expect(castAppliedAuraTargetUses(u, T).map((x) => x.earnedAtMs)).toEqual([
      T0 + 1000,
      T0 + 1200,
      T0 + 1200,
    ]);
    const twice = mage([blink(1000), blink(1001)], [slow(1010, "e1")]);
    expect(castAppliedAuraTargetUses(twice, T)).toEqual([
      { atMs: T0 + 1010, earnedAtMs: T0 + 1000 },
    ]);
    // the aura rose between the two rows of one press
    const split = mage([blink(1000), blink(1030)], [slow(1020, "e1")]);
    expect(castAppliedAuraTargetUses(split, T)).toEqual([
      { atMs: T0 + 1020, earnedAtMs: T0 + 1000 },
    ]);
  });

  it("重复行之后 70 毫秒的真按键:从留下的上一行量,不被中间的重复行挡住", () => {
    // codex 85-tk-L13-T538-2 #3
    const u = mage(
      [blink(1000, "212653"), blink(1030, "212653"), blink(1070, "212653")],
      [slow(1020, "e1"), slow(1080, "e1")],
    );
    expect(castAppliedAuraTargetUses(u, T)).toEqual([
      { atMs: T0 + 1020, earnedAtMs: T0 + 1000 },
      { atMs: T0 + 1080, earnedAtMs: T0 + 1070 },
    ]);
  });

  it("触发带着挣到它的按键是哪些技能", () => {
    // round 2 #2: only a press of the ledger's own spell takes its
    // give-back with it out of a view (`cooldownViewBefore`)
    const u = mage([blink(1000)], [slow(1010, "e1")]);
    expect(
      eventTriggersFor(
        u,
        eventReductionsFor("1953", (t) => t === "410939"),
      ).filter((g) => g.earnedAtMs !== undefined),
    ).toEqual([
      {
        atMs: T0 + 1010,
        earnedAtMs: T0 + 1000,
        earnedByCastIds: ["1953", "212653"],
        seconds: 1,
      },
    ]);
  });

  it("减速和按键同一毫秒:仍排在按键之后", () => {
    const u = mage([blink(1000)], [slow(1000, "e1")]);
    expect(castAppliedAuraTargetUses(u, T)).toEqual([
      { atMs: T0 + 1001, earnedAtMs: T0 + 1000 },
    ]);
  });

  it("只有带这个 PvP 天赋的法师读这一行", () => {
    const has = (held: string[]) =>
      eventReductionsFor("1953", (t) => held.includes(t)).some(
        (r) => r.triggerCastAppliedAuraTargets !== undefined,
      );
    expect(has(["410939"])).toBe(true);
    expect(has([])).toBe(false);
    expect(
      eventReductionsFor("212653", (t) => t === "410939").length,
    ).toBeGreaterThan(0);
  });
});

describe("T538 按键前的快照不带这次按键自己挣来的减冷却", () => {
  const entry = {
    casts: [{ timeSeconds: 60.449 }, { timeSeconds: 86.215 }],
    cooldownSeconds: 28.5,
    charges: 2,
    chargeEffects: {
      reductions: [
        { atSeconds: 60.47, seconds: 1, earnedAtSeconds: 60.449 },
        { atSeconds: 86.24, seconds: 1, earnedAtSeconds: 86.215 },
        // another source's give-back in the same instant stays
        { atSeconds: 86.24, seconds: 1 },
      ],
    },
  };
  it("留下更早按键挣来的,去掉被略去的那次按键挣来的", () => {
    const view = cooldownViewBefore(entry, 86.215);
    expect(view.casts).toEqual([{ timeSeconds: 60.449 }]);
    expect(view.chargeEffects.reductions).toEqual([
      { atSeconds: 60.47, seconds: 1, earnedAtSeconds: 60.449 },
      { atSeconds: 86.24, seconds: 1 },
    ]);
  });
  it("没有略去任何按键:原样", () => {
    expect(cooldownViewBefore(entry, 200).chargeEffects).toBe(
      entry.chargeEffects,
    );
  });
  it("满层时按下:减冷却落在这次按键开始的充能上", () => {
    // 7a404f6a r0: both charges in hand, pressed 60.449 s, one unit slowed
    expect(
      cdChargesAvailableAt(
        {
          cooldownSeconds: 28.5,
          charges: 2,
          chargeEffects: { reductions: [entry.chargeEffects.reductions[0]!] },
        },
        [60.449, 61],
        87.96,
      ),
    ).toBe(1);
    // dated at the press itself it met a full pool and was lost
    expect(
      cdChargesAvailableAt(
        {
          cooldownSeconds: 28.5,
          charges: 2,
          chargeEffects: { reductions: [{ atSeconds: 60.449, seconds: 1 }] },
        },
        [60.449, 61],
        87.96,
      ),
    ).toBe(0);
  });
});

describe("T538 Lead the Charge 也减敏锐的疾跑", () => {
  it("刺杀、敏锐与狂徒(T665,裁决 R236)都在表里", () => {
    const by = ALLY_CAST_COOLDOWN_REDUCTIONS["469780"]!.targetsBySpec!;
    expect(by[CombatUnitSpec.Rogue_Subtlety]).toEqual(["2983"]);
    expect(by[CombatUnitSpec.Rogue_Assassination]).toEqual(["2983"]);
    expect(by[CombatUnitSpec.Rogue_Outlaw]).toEqual(["2983"]);
  });
});
