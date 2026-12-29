/**
 * `[DMG SPIKE]` trough annotation (2026-09-15, first Opus 5 baseline).
 *
 * The line used to summarise a window by its two endpoints only: `81% -> 87%
 * HP — healed through` while the target's own `[STATE]` tick inside the
 * window read 37% (73/309 prompts). The minimum now comes from the `[STATE]`
 * tick's sampler (`gridHpMinInWindow` = `gridHpPct` at every whole second)
 * and "worth printing" from `isHpTroughWorthPrinting` — the eval gate
 * `checkHealedThroughConsistency` re-asks both of the rendered ticks, so the
 * two sides are pinned here through the SAME exported sampler.
 *
 * 2026-10-01 (user ruling A′14, triage hp-state F-N5): "worth printing" is a
 * low at least `HP_TROUGH_MIN_DROP_PTS` (10) under BOTH endpoints — the
 * 09-15 crisis-line rule (≤ 40 %) hid 19 of 32 "healed through" dips of the
 * 60 triage rounds and printed 1-point dips under a falling window.
 *
 * 2026-10-10 (user ruling D7, FT-T03): the low is a TROUGH — the true minimum
 * of every sample inside the displayed seconds (`hpTroughInWindow`), printed
 * at the second it occurred. The `[STATE]` readings (`gridHpPct`, the two
 * endpoints) do not move; the invariant the gate keeps is "no tick of the
 * window reads below the low" (`isTickBelowTrough`).
 */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { CRISIS_HP_PCT_RENDERED } from "../analysis/crisisDecisionPoints";
import {
  gridHpMinInWindow,
  gridHpPct,
  HP_TROUGH_MIN_DROP_PTS,
  hpTroughInWindow,
  isHpTroughWorthPrinting,
  isTickBelowTrough,
  roundClippedTroughSpan,
  secondsPastRoundEnd,
} from "../utils/cooldowns";
import { emitDmgSpikeEntries, fmtHpRatePerSec } from "./matchTimelineSections";

const T0 = 1_000_000;
const hp = (tSec: number, cur: number, actorId = "F1") => ({
  timestamp: T0 + tSec * 1000,
  logLine: { timestamp: T0 + tSec * 1000 },
  advancedActorId: actorId,
  advancedActorCurrentHp: cur,
  advancedActorMaxHp: 100,
  advancedActorPositionX: 0,
  advancedActorPositionY: 0,
});

/** HP at each whole second 0..30 from a sparse `{sec: hp}` walk (held). */
function walk(points: Record<number, number>) {
  const out = [];
  let cur = points[0] ?? 100;
  for (let s = 0; s <= 30; s++) {
    if (points[s] !== undefined) cur = points[s]!;
    out.push(hp(s, cur));
  }
  return out;
}

function friend(
  points: Record<number, number>,
  deaths: number[] = [],
  /** extra samples between the whole seconds: `[second, hp]` */
  between: Array<[number, number]> = [],
) {
  const actions = [...walk(points), ...between.map(([t, v]) => hp(t, v))].sort(
    (a, b) => a.timestamp - b.timestamp,
  );
  return {
    id: "F1",
    name: "Victim-Realm",
    reaction: CombatUnitReaction.Friendly,
    class: CombatUnitClass.Druid,
    spec: CombatUnitSpec.Druid_Restoration,
    info: { teamId: "0", specId: "105" },
    advancedActions: actions,
    damageIn: [],
    healIn: [],
    healOut: [],
    absorbsIn: [],
    spellCastEvents: [],
    auraEvents: [],
    actionIn: [],
    deathRecords: deaths.map((s) => ({ timestamp: T0 + s * 1000 })),
  };
}

/** The unit without its sample on whole second `sec` — that second's tick
 * then reads the nearest sample either side. */
function without(u: ReturnType<typeof friend>, sec: number) {
  return {
    ...u,
    advancedActions: u.advancedActions.filter(
      (a) => a.timestamp !== T0 + sec * 1000,
    ),
  };
}

const PW = {
  fromSeconds: 10,
  toSeconds: 20,
  totalDamage: 500_000,
  targetName: "Victim-Realm",
  targetSpec: "Restoration Druid",
};

function render(unit: ReturnType<typeof friend>) {
  const out: string[] = [];
  emitDmgSpikeEntries({
    pressureWindows: [PW] as never,
    friends: [unit] as never,
    matchStartMs: T0,
    pid: (n) => n.split("-")[0]!,
    addEntry: (_t, ...ls) => out.push(...ls),
  });
  return out.join("\n");
}

describe("[DMG SPIKE] trough — endpoints must not hide a dip of 10 points or more", () => {
  it("a deep dip inside the window prints `low N% @m:ss` and drops the word", () => {
    const u = friend({ 0: 81, 14: 37, 18: 87 });
    const line = render(u as never);
    expect(line).toContain("(81% -> 87% HP");
    expect(line).toContain(", low 37% @0:14)");
    expect(line).not.toContain("healed through");
    // a low that sits ON a whole second is the [STATE] sampler's reading,
    // as before the trough ruling
    const low = hpTroughInWindow(u as never, T0, 10, 20)!;
    expect(low).toEqual({ pct: 37, atSec: 14, atMs: T0 + 14_000 });
    expect(gridHpMinInWindow(u as never, T0, 10, 20)).toEqual({
      pct: 37,
      atSec: 14,
    });
    expect(gridHpPct(u as never, T0 + 14_000)).toBe(37);
    expect(isHpTroughWorthPrinting(81, 87, 37)).toBe(true);
  });

  // FT-T03 (D7) — 141470d0's shape: 33 % on the 4:15 tick, 6 % 0.4 s later,
  // 48 % on the next tick. The grid never sees the 6.
  it("a dip BETWEEN two ticks is the low, at the second it occurred; the ticks keep their own readings", () => {
    const u = friend({ 0: 80, 15: 33, 16: 48, 18: 57 }, [], [[15.4, 6]]);
    const line = render(u as never);
    expect(line).toContain("(80% -> 57% HP");
    expect(line).toContain(", low 6% @0:15)");
    // the [STATE] sampler is untouched: the tick of that second still reads 33
    expect(gridHpPct(u as never, T0 + 15_000)).toBe(33);
    expect(gridHpMinInWindow(u as never, T0, 10, 20)).toEqual({
      pct: 33,
      atSec: 15,
    });
    expect(hpTroughInWindow(u as never, T0, 10, 20)).toEqual({
      pct: 6,
      atSec: 15,
      atMs: T0 + 15_400,
    });
  });

  // 0e0663e6's shape: `82% -> 98% HP — healed through` over 65 % at 0:25.5
  it("a dip the grid cannot see at all takes the word away", () => {
    const u = friend({ 0: 82, 18: 98 }, [], [[15.5, 65]]);
    // every whole second has its own sample, so no tick reads the 15.5 s one
    expect(gridHpMinInWindow(u as never, T0, 10, 20)!.pct).toBe(82);
    const line = render(u as never);
    expect(line).toContain("(82% -> 98% HP, +2%/s, low 65% @0:15)");
    expect(line).not.toContain("healed through");
  });

  it("the gate's invariant holds by construction: no tick of the window reads below the trough", () => {
    for (const u of [
      friend({ 0: 80, 15: 33, 16: 48, 18: 57 }, [], [[15.4, 6]]),
      friend({ 0: 82, 18: 98 }, [], [[15.5, 65]]),
      // rising through the window: the lowest reading is the first tick's,
      // read from a sample BEFORE the window opened (9.8 s)
      without(friend({ 0: 90, 11: 60, 12: 70, 14: 90 }, [], [[9.8, 40]]), 10),
    ]) {
      const low = hpTroughInWindow(u as never, T0, 10, 20)!;
      for (let s = 10; s <= 20; s++) {
        const tick = gridHpPct(u as never, T0 + s * 1000)!;
        expect(isTickBelowTrough(tick, low.pct)).toBe(false);
      }
    }
  });

  // Advice repair 03 (C16): a rate under half a point a second printed a
  // signed zero (383f093b r0: `96% -> 92% HP, -0%/s`).
  it("变化不到每秒半个点时不印带符号的零:留一位小数,真零只印 0%/s", () => {
    const falling = render(friend({ 0: 96, 18: 93 }) as never);
    expect(falling).toContain("(96% -> 93% HP, -0.3%/s)");
    expect(falling).not.toContain("-0%/s");
    const rising = render(friend({ 0: 45, 18: 46 }) as never);
    expect(rising).toContain("(45% -> 46% HP, +0.1%/s");
    expect(rising).not.toContain("+0%/s");
    expect(render(friend({ 0: 81 }) as never)).toContain(
      "(81% -> 81% HP, 0%/s",
    );
    expect(fmtHpRatePerSec(-0.04)).toBe("0%/s");
    expect(fmtHpRatePerSec(0.04)).toBe("0%/s");
    expect(fmtHpRatePerSec(-1.4)).toBe("-1%/s");
    expect(fmtHpRatePerSec(2.6)).toBe("+3%/s");
  });

  it("no dip → the labelBias outcome word stays", () => {
    const line = render(friend({ 0: 81, 18: 87 }) as never);
    expect(line).toContain("(81% -> 87% HP, +1%/s — healed through)");
    expect(line).not.toContain("low ");
  });

  it("a dip above the crisis line is a trough too (A′14: no ≤ 40 % condition) — 0777a8e0's 82 → 82 over 43", () => {
    const dip = CRISIS_HP_PCT_RENDERED + 3;
    const line = render(friend({ 0: 82, 14: dip, 18: 82 }) as never);
    expect(line).toContain(`(82% -> 82% HP, 0%/s, low ${dip}% @0:14)`);
    expect(line).not.toContain("healed through");
    expect(isHpTroughWorthPrinting(82, 82, dip)).toBe(true);
  });

  it("the cut is 10 points under BOTH endpoints: 9 under the lower one is not a trough", () => {
    expect(HP_TROUGH_MIN_DROP_PTS).toBe(10);
    expect(isHpTroughWorthPrinting(81, 87, 71)).toBe(true);
    expect(isHpTroughWorthPrinting(81, 87, 72)).toBe(false);
    expect(isHpTroughWorthPrinting(87, 81, 72)).toBe(false);
    const line = render(friend({ 0: 81, 14: 72, 18: 87 }) as never);
    expect(line).toContain("— healed through");
    expect(line).not.toContain("low ");
  });

  it("a small dip under a falling window is no longer printed, even below the crisis line (121c7e15: 99 → 24, low 22)", () => {
    const line = render(friend({ 0: 99, 15: 22, 18: 24 }) as never);
    expect(line).toContain("(99% -> 24% HP");
    expect(line).not.toContain("low ");
    expect(line).not.toContain("healed through");
  });

  it("a window that ends at its own minimum has nothing hidden — no `low`, no word", () => {
    const line = render(friend({ 0: 81, 15: 60, 18: 30 }) as never);
    expect(line).toContain("(81% -> 30% HP");
    expect(line).not.toContain("low ");
    expect(line).not.toContain("healed through");
  });

  it("the trough scan stops at death — a `dead` tick is not a number", () => {
    // dies at 0:16; the window's HP pair itself is unavailable after death,
    // so only the sampler's contract is pinned here
    const u = friend({ 0: 81, 14: 40, 15: 5 }, [16]);
    expect(gridHpMinInWindow(u as never, T0, 10, 20)).toEqual({
      pct: 5,
      atSec: 15,
    });
  });
});

describe("hpTroughInWindow — the true minimum, on the grid sampler's own validity rules (FT-T03, D7)", () => {
  it("reads the displayed seconds [from.000, (to+1).000): a sample in the last second counts, one after it does not", () => {
    const u = friend(
      { 0: 90 },
      [],
      [
        [20.9, 30],
        [21.2, 5],
      ],
    );
    expect(hpTroughInWindow(u as never, T0, 10, 20)).toEqual({
      pct: 30,
      atSec: 20,
      atMs: T0 + 20_900,
    });
  });

  it("a window's own tick is part of the minimum even when its sample lies outside the window", () => {
    // the 0:10 tick reads the 9.8 s sample (40 %); every sample inside the
    // window is higher. The trough is that tick — never above a [STATE] number.
    const u = without(
      friend({ 0: 90, 11: 60, 12: 70, 14: 90 }, [], [[9.8, 40]]),
      10,
    );
    expect(gridHpPct(u as never, T0 + 10_000)).toBe(40);
    expect(hpTroughInWindow(u as never, T0, 10, 20)).toEqual({
      pct: 40,
      atSec: 10,
      atMs: T0 + 9_800,
    });
  });

  it("several lines on one timestamp: every line counts — a same-ms dip IS a low (user ruling 2026-10-16, F15 R1; the point reading keeps GH #100's last line)", () => {
    // 121c7e15's shape: a hit to 22 % and a heal back to 37 % on one stamp
    const u = friend({ 0: 66 });
    u.advancedActions.push(hp(15.573, 22), hp(15.573, 37));
    u.advancedActions.sort((a, b) => a.timestamp - b.timestamp);
    expect(hpTroughInWindow(u as never, T0, 10, 20)).toEqual({
      pct: 22,
      atSec: 15,
      atMs: T0 + 15_573,
    });
  });

  it("a line that is not the unit's own reading, or has no max HP, gives no reading", () => {
    const u = friend({ 0: 66 });
    u.advancedActions.push(hp(15.2, 5, "PET"), {
      ...hp(15.6, 0),
      advancedActorMaxHp: 0,
    });
    u.advancedActions.sort((a, b) => a.timestamp - b.timestamp);
    expect(hpTroughInWindow(u as never, T0, 10, 20)!.pct).toBe(66);
  });

  it("the death second's live samples count, up to the death; the killing blow's 0 does not (user ruling 2026-10-20)", () => {
    // dies at 16.5: the 0:16 tick reads `dead`, but at 16.2 s the unit was
    // alive at 3 % — the true minimum (e49b7c3b: 3.3 % at 3:30.570, dead at
    // 3:30.827); the killing blow's own row reads 0 and is no live low
    const u = friend(
      { 0: 81, 14: 40 },
      [16.5],
      [
        [15.7, 12],
        [16.2, 3],
        [16.5, 0],
        [17.0, 50],
      ],
    );
    expect(hpTroughInWindow(u as never, T0, 10, 20)).toEqual({
      pct: 3,
      atSec: 16,
      atMs: T0 + 16_200,
    });
    // a window that ends before the death second reads none of it
    expect(hpTroughInWindow(u as never, T0, 10, 15)).toMatchObject({
      pct: 12,
      atSec: 15,
    });
  });

  it("a live row in the death's own millisecond counts (codex 20-F16-07 #1)", () => {
    // 3 % then the 0-HP killing blow, both at 16.5 — the death record's ms
    const u = friend(
      { 0: 81, 14: 40 },
      [16.5],
      [
        [15.7, 12],
        [16.5, 3],
        [16.5, 0],
      ],
    );
    expect(hpTroughInWindow(u as never, T0, 10, 20)).toEqual({
      pct: 3,
      atSec: 16,
      atMs: T0 + 16_500,
    });
  });

  it("`skipSec` leaves out a second's samples exactly as it leaves out its tick", () => {
    const u = friend({ 0: 90, 13: 50 }, [], [[12.5, 20]]);
    // second 12 skipped: neither its tick nor the 12.5 s sample is read
    expect(
      hpTroughInWindow(u as never, T0, 10, 20, (s) => s === 12),
    ).toMatchObject({ pct: 50, atSec: 13 });
    expect(hpTroughInWindow(u as never, T0, 10, 20)).toMatchObject({
      pct: 20,
      atSec: 12,
    });
  });

  it("equal values resolve to the earliest second; clamped at 100 like the tick", () => {
    const u = friend(
      { 0: 100 },
      [],
      [
        [12.3, 55],
        [17.3, 55],
      ],
    );
    expect(hpTroughInWindow(u as never, T0, 10, 20)).toMatchObject({
      pct: 55,
      atSec: 12,
    });
    const over = friend({ 0: 130 });
    expect(hpTroughInWindow(over as never, T0, 10, 20)!.pct).toBe(100);
  });

  it("`span`: only the samples of the event's own span are read — a tick counts only when the sample it read is inside the span (user ruling 2026-10-17)", () => {
    const u = friend(
      { 0: 90, 13: 50 },
      [],
      [
        [10.2, 5], // before the span opens (10.4)
        [12.5, 30],
        [20.7, 4], // after it closed (20.4)
      ],
    );
    const span = { fromMs: T0 + 10_400, toMs: T0 + 20_400 };
    expect(
      hpTroughInWindow(u as never, T0, 10, 20, undefined, span),
    ).toMatchObject({ pct: 30, atSec: 12 });
    // without it, the displayed seconds: both edge dips are inside
    expect(hpTroughInWindow(u as never, T0, 10, 20)!.pct).toBe(4);
    // a span with nothing lower than the ticks → the lowest tick whose
    // sample lies inside it (the 0:13 tick read 13.0 s, before 14.1 s)
    expect(
      hpTroughInWindow(u as never, T0, 10, 20, undefined, {
        fromMs: T0 + 14_100,
        toMs: T0 + 20_400,
      }),
    ).toMatchObject({ pct: 50, atSec: 15 });
  });

  it("`span` may open before the first tick: the fraction of a second before `fromSec` is read, its tick is not", () => {
    // STAYED IN's shape: window 10.4 → 20.4, first tick inside it is 0:11.
    // 10.0 s (5 %) is the 0:10 tick's sample and before the window; 10.6 s
    // (25 %) is inside the window, before the first tick.
    const u = friend({ 0: 90, 10: 5, 11: 90 }, [], [[10.6, 25]]);
    expect(
      hpTroughInWindow(u as never, T0, 11, 20, undefined, {
        fromMs: T0 + 10_400,
        toMs: T0 + 20_400,
      }),
    ).toEqual({ pct: 25, atSec: 10, atMs: T0 + 10_600 });
  });

  it("no sample in reach → null", () => {
    const u = { ...friend({ 0: 90 }), advancedActions: [] };
    expect(hpTroughInWindow(u as never, T0, 10, 20)).toBeNull();
  });
});

describe("[DMG SPIKE] trough — not past the round's end (fact10 D30)", () => {
  // 6a545d58's shape: the round ends inside the window's last displayed
  // second (a Solo Shuffle's first death at 20.4 s); the hits after it took
  // the unit from 70 % to 40 % at 20.8 s — no reading of the round
  const u = friend({ 0: 90, 14: 75, 18: 70 }, [], [[20.8, 40]]);
  const renderAt = (roundEndAtMs?: number) => {
    const out: string[] = [];
    emitDmgSpikeEntries({
      pressureWindows: [PW] as never,
      friends: [u] as never,
      matchStartMs: T0,
      pid: (n) => n.split("-")[0]!,
      roundEndAtMs,
      addEntry: (_t, ...ls) => out.push(...ls),
    });
    return out.join("\n");
  };

  it("the samples after the round-ending instant are no part of the low", () => {
    expect(renderAt()).toContain("low 40% @0:20");
    expect(renderAt(T0 + 20_400)).not.toContain("low 40%");
    expect(
      hpTroughInWindow(
        u as never,
        T0,
        10,
        20,
        undefined,
        roundClippedTroughSpan(T0, 10, 20, T0 + 20_400),
      )!.pct,
    ).toBe(70);
  });

  it("a round that ends after the window's last second changes nothing", () => {
    expect(roundClippedTroughSpan(T0, 10, 20, T0 + 21_000)).toBeUndefined();
    expect(roundClippedTroughSpan(T0, 10, 20, undefined)).toBeUndefined();
    expect(renderAt(T0 + 21_000)).toBe(renderAt());
  });
});

describe("a window printed past the round's end second — its ticks (GH #191)", () => {
  // cover set 31-3's shape: [BURST ANSWERED] / STAYED IN read their window's
  // ticks whatever instant they sampled (`ticksRegardless`), and the window
  // runs into second 21 — after a round over at 20.4 s. That second's tick
  // read 32 %, a hit after the round-ending death no [STATE] tick prints.
  const u = friend({ 0: 90, 14: 75, 18: 70, 21: 32 });
  const span = roundClippedTroughSpan(T0, 10, 21, T0 + 20_400)!;

  it("reads that tick without the skip, and not with it", () => {
    expect(span.ticksRegardless).toBe(true);
    expect(hpTroughInWindow(u as never, T0, 10, 21, undefined, span)!.pct).toBe(
      32,
    );
    expect(
      hpTroughInWindow(
        u as never,
        T0,
        10,
        21,
        secondsPastRoundEnd(T0, T0 + 20_400),
        span,
      ),
    ).toMatchObject({ pct: 70 });
  });

  it("only seconds that begin after the round's end are skipped", () => {
    const skip = secondsPastRoundEnd(T0, T0 + 20_400)!;
    expect(skip(20)).toBe(false);
    expect(skip(21)).toBe(true);
    expect(secondsPastRoundEnd(T0, undefined)).toBeUndefined();
  });
});
