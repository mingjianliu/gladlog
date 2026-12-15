/**
 * Pipeline T675 (user ruling R235, 2026-12-12), shaped on 1215 820bc81e r6
 * 01:20:06.411: a monk's Fortifying Brew dispelled a warlock's Unstable
 * Affliction off the monk, the copy went up on the warlock (warlock →
 * warlock) and ticked there. Top sources read `Unstable Affliction (own)`;
 * the ruled entry names who sent it back: `Unstable Affliction (returned by
 * <dispeller>)`. The dispel backlash stays its own entry.
 */
import {
  CombatUnitReaction,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { getTopDamageSourcesInWindow } from "../src/context/timelineHelpers";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  DISPEL_RETURN_PAIR_MS,
  dispelReturnedRuns,
} from "../src/utils/dispelReturn";

const T0 = 1_000_000;
const LOCK = "Player-1-LOCK";
const MONK = "Player-2-MONK";
const OTHER = "Player-3-PRIEST";
const UA = "1259790";
const LOCK_FLAGS = 0x511;
const MONK_FLAGS = 0x548;

beforeAll(async () => {
  await ensureAnalysisData();
});

const auraRow = (event: LogEvent, src: string, dest: string, atMs: number) => ({
  spellId: UA,
  spellName: "Unstable Affliction",
  auraType: "DEBUFF",
  srcUnitId: src,
  destUnitId: dest,
  logLine: { event, timestamp: T0 + atMs },
});
const tick = (atS: number, amount: number) => ({
  spellId: UA,
  spellName: "Unstable Affliction",
  srcUnitId: LOCK,
  srcUnitName: "Lock-Realm",
  srcUnitFlags: LOCK_FLAGS,
  destUnitId: LOCK,
  destUnitFlags: LOCK_FLAGS,
  effectiveAmount: -amount,
  logLine: {
    event: LogEvent.SPELL_PERIODIC_DAMAGE,
    timestamp: T0 + atS * 1000,
  },
});
const dispelRow = (dispeller: string, from: string, atMs: number) => ({
  spellId: "115203",
  spellName: "Fortifying Brew",
  extraSpellId: UA,
  srcUnitId: dispeller,
  srcUnitName: dispeller === MONK ? "Monk-Realm" : "Priest-Realm",
  srcUnitFlags: MONK_FLAGS,
  destUnitId: from,
  logLine: { event: LogEvent.SPELL_DISPEL, timestamp: T0 + atMs },
});

function round(o: {
  selfAppliedAtMs?: number;
  dispelAtMs?: number;
  removedSrc?: string;
  removedAtMs?: number;
  restatedAtMs?: number;
}) {
  const selfAt = o.selfAppliedAtMs ?? 10_000;
  const dispelAt = o.dispelAtMs ?? 10_000;
  const lock = {
    id: LOCK,
    name: "Lock-Realm",
    reaction: CombatUnitReaction.Hostile,
    missesOut: [],
    actionOut: [],
    auraEvents: [
      auraRow(LogEvent.SPELL_AURA_APPLIED, LOCK, LOCK, selfAt),
      ...(o.restatedAtMs === undefined
        ? []
        : [auraRow(LogEvent.SPELL_AURA_APPLIED, LOCK, LOCK, o.restatedAtMs)]),
      auraRow(LogEvent.SPELL_AURA_REMOVED, LOCK, LOCK, 25_000),
    ],
    damageIn: [11, 12, 13, 24].map((s) => tick(s, 10_000)),
  } as unknown as ICombatUnit;
  const monk = {
    id: MONK,
    name: "Monk-Realm",
    reaction: CombatUnitReaction.Friendly,
    actionOut: [dispelRow(MONK, MONK, dispelAt)],
    auraEvents: [
      auraRow(LogEvent.SPELL_AURA_APPLIED, LOCK, MONK, 2_000),
      auraRow(
        LogEvent.SPELL_AURA_REMOVED,
        o.removedSrc ?? LOCK,
        MONK,
        o.removedAtMs ?? dispelAt,
      ),
    ],
    damageIn: [],
  } as unknown as ICombatUnit;
  return { lock, units: [lock, monk] };
}

const top = (lock: ICombatUnit, units: ICombatUnit[]) =>
  getTopDamageSourcesInWindow(
    lock,
    T0 + 30_000,
    30_000,
    3,
    new Map([["Monk-Realm", 6]]),
    new Map([["Lock-Realm", 2]]),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    dispelReturnedRuns(units),
  );

describe("T675 — a dispel-returned DoT ticking on its caster names who sent it back", () => {
  it("820bc81e r6 的形状:Unstable Affliction (returned by 6)", () => {
    const { lock, units } = round({});
    expect(top(lock, units)).toEqual([
      "Unstable Affliction (returned by 6) (40k)",
    ]);
  });

  it("自施在驱散前 24 ms(e34064e8 19:45:19.380 → .404)也认", () => {
    const { lock, units } = round({ selfAppliedAtMs: 9_976 });
    expect(top(lock, units)[0]).toMatch(/\(returned by 6\)/);
  });

  it("隔得比 DISPEL_RETURN_PAIR_MS 还远:不认,仍是 (own)", () => {
    const { lock, units } = round({
      selfAppliedAtMs: 10_000 - DISPEL_RETURN_PAIR_MS - 1,
    });
    expect(top(lock, units)[0]).toMatch(/^Unstable Affliction \(own\)/);
  });

  it("被驱散的那份不是这个术士的(REMOVED 的来源是别人):不认", () => {
    const { lock, units } = round({ removedSrc: OTHER });
    expect(top(lock, units)[0]).toMatch(/^Unstable Affliction \(own\)/);
  });

  it("驱散对象身上的 REMOVED 比驱散行晚 1 ms(605 a8816095 r4,codex -1 #1)也认", () => {
    const { lock, units } = round({ removedAtMs: 10_001 });
    expect(top(lock, units)[0]).toMatch(/\(returned by 6\)/);
  });

  it("运行中重新列出一次 APPLIED(没有新的驱散):运行接着算(codex -1 #3)", () => {
    const { lock, units } = round({ restatedAtMs: 11_500 });
    expect(top(lock, units)).toEqual([
      "Unstable Affliction (returned by 6) (40k)",
    ]);
  });

  it("同一个 units 数组里的行变了:重新读,不用旧答案(codex -1 #5)", () => {
    const { lock, units } = round({});
    expect(dispelReturnedRuns(units).get(LOCK)![0]!.toMs).toBe(T0 + 25_000);
    (lock.auraEvents as unknown[]).splice(1, 1);
    expect(dispelReturnedRuns(units).get(LOCK)![0]!.toMs).toBe(Infinity);
  });

  it("施法者刚被反射过(REFLECT 行在 1 s 内):这份是反射的,旁边的普通驱散不算送回(codex -1b #2,1215 2fbd5714 r1)", () => {
    const { lock, units } = round({});
    (lock as unknown as { missesOut: unknown[] }).missesOut = [
      {
        missType: "REFLECT",
        spellId: "449826",
        logLine: { event: LogEvent.SPELL_MISSED, timestamp: T0 + 9_945 },
      },
    ];
    expect(dispelReturnedRuns(units).get(LOCK)).toBeUndefined();
  });

  it("两条驱散都在窗口里:选自己 REMOVED 最近的那条(codex -1b #1)", () => {
    const { lock, units } = round({ dispelAtMs: 10_024 });
    const monk = units[1] as unknown as {
      actionOut: unknown[];
      auraEvents: unknown[];
    };
    // a priest's dispel of ANOTHER warlock's copy off the monk 2 ms after
    // the APPLIED; this warlock's copy comes off with the monk's own dispel
    monk.actionOut = [
      dispelRow(OTHER, MONK, 10_002),
      ...(monk.actionOut as unknown[]),
    ];
    monk.auraEvents.push(
      auraRow(LogEvent.SPELL_AURA_REMOVED, "Player-9-LOCK2", MONK, 10_002),
    );
    expect(dispelReturnedRuns(units).get(LOCK)![0]!.dispel.srcId).toBe(MONK);
    expect(top(lock, units)[0]).toMatch(/\(returned by 6\)/);
  });

  it("不传 dispelReturns:照旧 (own)", () => {
    const { lock } = round({});
    expect(
      getTopDamageSourcesInWindow(lock, T0 + 30_000, 30_000, 3)[0],
    ).toMatch(/^Unstable Affliction \(own\)/);
  });

  it("运行到自身的 REMOVED 为止(24 s 那一跳仍算)", () => {
    const { units } = round({});
    const runs = dispelReturnedRuns(units).get(LOCK)!;
    expect(runs).toHaveLength(1);
    expect(runs[0]!.toMs).toBe(T0 + 25_000);
    expect(runs[0]!.dispel.srcId).toBe(MONK);
  });
});
