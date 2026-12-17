/**
 * kick-eaten pressure facts (`kickPressureFor`) — triage 2026-09-29 F-K3 /
 * F-K9b, user rulings A31 and A33 (2026-09-30).
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { CHAIN_LEGENDS } from "../src/analysis/buildFindingsPrompt";
import { CRISIS_HP_PCT_RENDERED } from "../src/analysis/crisisDecisionPoints";
import {
  KICK_OUTCOME_S,
  kickIsHarmless,
  kickPressureFor,
} from "../src/analysis/kickPressure";
import { ensureAnalysisData } from "../src/data/ensure";
import { gridHpPct, isTickBelowTrough } from "../src/utils/cooldowns";
import {
  FULL_IMMUNITY_IDS,
  SCHOOL_LIMITED_IMMUNITY_IDS,
} from "../src/utils/enemyDefensives";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

it("打断图例区分锁止内的低点与锁止后五秒内的死亡", () => {
  const legend = CHAIN_LEGENDS["kick-eaten"]!;
  expect(legend).toContain(
    `from the kick through ${KICK_OUTCOME_S} s after the lockout ended`,
  );
  expect(legend).not.toContain(
    "These facts say what was going on while the school was locked",
  );
});

const T0 = 1_000_000;
const combat = { startTime: T0, endTime: T0 + 200_000 } as never;

/** HP (% of a 100-HP pool) at every whole second 0..120, held between points. */
function hpWalk(points: Record<number, number>) {
  const out = [];
  let cur = points[0] ?? 100;
  for (let s = 0; s <= 120; s++) {
    if (points[s] !== undefined) cur = points[s]!;
    out.push(makeAdvancedAction(T0 + s * 1000, 0, 0, 100, cur));
  }
  return out;
}

const AVENGING_WRATH = "31884";
const ICE_BLOCK = "45438";

function enemyRet(castSeconds: number[]) {
  return makeUnit("e1", {
    name: "Ret",
    spec: CombatUnitSpec.Paladin_Retribution,
    reaction: CombatUnitReaction.Hostile,
    info: {},
    advancedActions: hpWalk({ 0: 100 }),
    spellCastEvents: castSeconds.map((s) =>
      makeSpellCastEvent(
        AVENGING_WRATH,
        T0 + s * 1000,
        "e1",
        "Ret",
        "e1",
        "Ret",
        0,
        "Avenging Wrath",
      ),
    ),
  });
}

function friendlyMage(
  points: Record<number, number>,
  iceBlock?: [number, number],
  auraId = ICE_BLOCK,
) {
  return makeUnit("f2", {
    name: "Mage",
    spec: CombatUnitSpec.Mage_Frost,
    reaction: CombatUnitReaction.Friendly,
    info: {},
    advancedActions: hpWalk(points),
    auraEvents: iceBlock
      ? [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            auraId,
            T0 + iceBlock[0] * 1000,
            "f2",
            "f2",
            "BUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            auraId,
            T0 + iceBlock[1] * 1000,
            "f2",
            "f2",
            "BUFF",
          ),
        ]
      : [],
  });
}

const owner = makeUnit("f1", {
  name: "Owner",
  spec: CombatUnitSpec.Priest_Discipline,
  reaction: CombatUnitReaction.Friendly,
  info: {},
  advancedActions: hpWalk({ 0: 100 }),
});

const pressure = (
  mate: ReturnType<typeof friendlyMage>,
  enemy: ReturnType<typeof enemyRet>,
) =>
  kickPressureFor({
    combat,
    owner,
    friends: [owner, mate],
    enemies: [enemy],
  });

describe("kickPressureFor", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  const calm = friendlyMage({ 0: 100 });

  it("keeps a calm kick unlisted when only the Holy paladin has Avenging Wrath ready (#226)", () => {
    const wings = enemyRet([120]);
    const kick = { atSeconds: 113.9, lockoutDurationSeconds: 3 };
    const withPaladin = (spec: CombatUnitSpec) =>
      kickPressureFor({
        combat,
        owner,
        friends: [
          owner,
          { ...wings, spec, reaction: CombatUnitReaction.Friendly },
        ],
        enemies: [],
      })(kick);

    const holy = withPaladin(CombatUnitSpec.Paladin_Holy);
    expect(holy.burstReady).toEqual([]);
    expect(kickIsHarmless(holy)).toBe(true);
    expect(withPaladin(CombatUnitSpec.Paladin_Retribution).burstReady).toEqual([
      "Ret: Avenging Wrath",
    ]);
  });

  it("excludes a Restoration shaman's Blood Fury while retaining the damage dealer's burst (#226)", () => {
    const shaman = makeUnit("f3", {
      name: "Shaman",
      spec: CombatUnitSpec.Shaman_Restoration,
      reaction: CombatUnitReaction.Friendly,
      info: {},
      advancedActions: hpWalk({ 0: 100 }),
      spellCastEvents: [
        makeSpellCastEvent("20572", T0 + 120_000, "f3", "Shaman", "f3", "Shaman"),
      ],
    });
    const ret = { ...enemyRet([120]), reaction: CombatUnitReaction.Friendly };
    const result = kickPressureFor({
      combat,
      owner,
      friends: [owner, shaman, ret],
      enemies: [],
    })({ atSeconds: 10.6, lockoutDurationSeconds: 3 });

    expect(result.burstReady).toEqual(["Ret: Avenging Wrath"]);
    expect(kickIsHarmless(result)).toBe(false);
  });

  it("the low is read inside the lockout only: a tick after the lock's last second is not (work order 2026-10-14b Part 2, user 10-14)", () => {
    // kick 72.5, 3 s lock → its seconds are 72..75; the mage is at 30 % only
    // on the 76 tick (1bad0a5c's shape: the post-lock tick was the only ≤ 40)
    const late = friendlyMage({ 0: 100, 76: 30, 77: 100 });
    const p = pressure(
      late,
      enemyRet([]),
    )({
      atSeconds: 72.5,
      lockoutDurationSeconds: 3,
    });
    expect(p.ours.low).toBeUndefined();
    // the same dip one second earlier is inside the lock
    const inside = friendlyMage({ 0: 100, 75: 30, 76: 100 });
    expect(
      pressure(
        inside,
        enemyRet([]),
      )({ atSeconds: 72.5, lockoutDurationSeconds: 3 }).ours.low,
    ).toMatchObject({ unit: "Mage", pct: 30, atSec: 75 });
  });

  it("the lock ends where the text reads it: a dip after the locked school went out again is not inside it (work order 2026-10-14c Part 2 G3)", () => {
    // kick 72.5, modelled 3 s lock, but a Nature cast went out 1.0 s in →
    // the lock's seconds are 72..73; the mage is at 30 % on the 75 tick
    const dip = friendlyMage({ 0: 100, 75: 30, 76: 100 });
    const read = (lockEndedBySuccessS: number | null | undefined) =>
      pressure(
        dip,
        enemyRet([]),
      )({ atSeconds: 72.5, lockoutDurationSeconds: 3, lockEndedBySuccessS })
        .ours.low;
    expect(read(1.0)).toBeUndefined();
    // no cut, or a cut after the modelled end: the full lock
    expect(read(null)).toMatchObject({ pct: 30, atSec: 75 });
    expect(read(undefined)).toMatchObject({ pct: 30, atSec: 75 });
    expect(read(5)).toMatchObject({ pct: 30, atSec: 75 });
  });

  it("names an enemy cooldown that was already running when the kick landed", () => {
    const p = pressure(
      calm,
      enemyRet([70]),
    )({
      atSeconds: 72.5,
      lockoutDurationSeconds: 3,
    });
    expect(p.ours.burstAgainst).toEqual(["Avenging Wrath"]);
    expect(p.ours.burstSources).toEqual([
      { spell: "Avenging Wrath", spellId: AVENGING_WRATH, source: "opponent" },
    ]);
    expect(kickIsHarmless(p)).toBe(false);
  });

  it("does not name a cooldown pressed after the kick, inside the lockout (ruling A31, 141470d0 @60.4)", () => {
    // pressed 2.8 s after the kick, 0.2 s before the 3 s lock ends
    const p = pressure(
      calm,
      enemyRet([75.3]),
    )({
      atSeconds: 72.5,
      lockoutDurationSeconds: 3,
    });
    expect(p.ours.burstAgainst).toEqual([]);
    // nothing else was going on and no burst of ours was ready: not listed
    expect(kickIsHarmless(p)).toBe(true);
  });

  it("a cooldown pressed in the kick's own millisecond counts as running", () => {
    const p = pressure(
      calm,
      enemyRet([72.5]),
    )({
      atSeconds: 72.5,
      lockoutDurationSeconds: 3,
    });
    expect(p.ours.burstAgainst).toEqual(["Avenging Wrath"]);
  });

  it("a teammate at the crisis line during the lockout is our side's low", () => {
    const low = CRISIS_HP_PCT_RENDERED;
    const p = pressure(
      friendlyMage({ 0: 100, 72: low, 76: 80 }),
      enemyRet([]),
    )({ atSeconds: 72.5, lockoutDurationSeconds: 3 });
    expect(p.ours.low).toEqual({ unit: "Mage", pct: low, atSec: 73 });
  });

  it("the same teammate inside Ice Block is not our side's low (ruling A33, 0068182d @72.5)", () => {
    expect(FULL_IMMUNITY_IDS.has(ICE_BLOCK)).toBe(true);
    const low = CRISIS_HP_PCT_RENDERED;
    // Ice Block 69.6 → 75.9: the ticks at 72..75 are skipped, the tick at 76
    // (after it) reads 80 %
    const p = pressure(
      friendlyMage({ 0: 100, 72: low, 76: 80 }, [69.559, 75.865]),
      enemyRet([]),
    )({ atSeconds: 72.5, lockoutDurationSeconds: 3 });
    expect(p.ours.low).toBeUndefined();
  });

  it.each([
    { batch: true, observedClose: false, exposesLow: true },
    { batch: false, observedClose: false, exposesLow: false },
    { batch: true, observedClose: true, exposesLow: false },
  ])("only a proved relisting shortens an inferred immunity at a kick ($batch, $observedClose)", ({
    batch,
    observedClose,
    exposesLow,
  }) => {
    const block = "642";
    const mage = friendlyMage({ 0: 100, 72: 30, 76: 80 });
    const aura = (id: string, sec: number, event = LogEvent.SPELL_AURA_APPLIED) =>
      makeAuraEvent(event, id, T0 + sec * 1000, mage.id, mage.id, "BUFF");
    const mate = makeUnit(mage.id, {
      ...mage,
      spellCastEvents: [
        makeSpellCastEvent(block, T0 + 63_000, mage.id, mage.name, mage.id),
      ],
      auraEvents: [
        aura(block, 67),
        ...(batch
          ? Array.from({ length: 6 }, (_, i) => aura(String(900000 + i), 67))
          : []),
        ...(observedClose ? [aura(block, 75, LogEvent.SPELL_AURA_REMOVED)] : []),
      ],
    });
    const params = {
      combat,
      owner,
      friends: [owner, mate],
      enemies: [enemyRet([])],
    };
    const kick = { atSeconds: 72.5, lockoutDurationSeconds: 2 };
    const current = kickPressureFor(params)(kick).ours.low;
    if (exposesLow) expect(current).toEqual({ unit: "Mage", pct: 30, atSec: 73 });
    else expect(current).toBeUndefined();
  });

  it("a teammate under a school-limited immunity is still our side's low (ruling F-K9b-B: Cloak of Shadows, Blessing of Protection, Blessing of Spellwarding)", () => {
    const low = CRISIS_HP_PCT_RENDERED;
    for (const id of ["31224", "1022", "204018"]) {
      expect(SCHOOL_LIMITED_IMMUNITY_IDS.has(id)).toBe(true);
      const p = pressure(
        friendlyMage({ 0: 100, 72: low, 76: 80 }, [69.559, 75.865], id),
        enemyRet([]),
      )({ atSeconds: 72.5, lockoutDurationSeconds: 3 });
      expect(p.ours.low).toEqual({ unit: "Mage", pct: low, atSec: 73 });
    }
    // and every full immunity skips, Divine Shield like Ice Block (Aspect of
    // the Turtle left the set 2026-10-21: DoTs land under it)
    for (const id of ["642"]) {
      expect(FULL_IMMUNITY_IDS.has(id)).toBe(true);
      const p = pressure(
        friendlyMage({ 0: 100, 72: low, 76: 80 }, [69.559, 75.865], id),
        enemyRet([]),
      )({ atSeconds: 72.5, lockoutDurationSeconds: 3 });
      expect(p.ours.low).toBeUndefined();
    }
  });

  // FT-T03 (user ruling 2026-10-10, D7): whether the side HAS a low is the
  // grid's question; what the fact prints is the trough inside the lockout.
  describe("the low is a trough — the decision stays on the [STATE] grid (FT-T03)", () => {
    const at = (s: number, pct: number) =>
      makeAdvancedAction(T0 + s * 1000, 0, 0, 100, pct);
    const mageWith = (
      points: Record<number, number>,
      between: Array<[number, number]>,
    ) => {
      const m = friendlyMage(points);
      return makeUnit("f2", {
        name: "Mage",
        spec: CombatUnitSpec.Mage_Frost,
        reaction: CombatUnitReaction.Friendly,
        info: {},
        advancedActions: [
          ...m.advancedActions,
          ...between.map(([s, pct]) => at(s, pct)),
        ].sort((a, b) => a.timestamp - b.timestamp),
      });
    };
    const kick = { atSeconds: 72.5, lockoutDurationSeconds: 3 };

    it("a dip between two ticks is the printed low, at the second it happened", () => {
      // ticks: 72 → 38, 73 → 38, 74 → 80; the mage reads 9 % at 73.4
      const mate = mageWith({ 0: 100, 72: 38, 74: 80 }, [[73.4, 9]]);
      const p = pressure(mate, enemyRet([]))(kick);
      expect(p.ours.low).toEqual({ unit: "Mage", pct: 9, atSec: 73 });
      // the [STATE] tick of that second is untouched
      expect(gridHpPct(mate, T0 + 73_000)).toBe(38);
      // …and the trough is never above a tick of the window
      for (let s = 72; s <= 76; s++)
        expect(isTickBelowTrough(gridHpPct(mate, T0 + s * 1000)!, 9)).toBe(
          false,
        );
    });

    it("a dip under the crisis line that no tick shows does NOT create a low: the kick stays unlisted", () => {
      // every tick reads 80; 20 % at 73.4 only
      const mate = mageWith({ 0: 80 }, [[73.4, 20]]);
      const p = pressure(mate, enemyRet([]))(kick);
      expect(p.ours.low).toBeUndefined();
      expect(kickIsHarmless(p)).toBe(true);
    });

    it("the lockout bounds the samples: a dip in the kick's second BEFORE the kick, or after the lock ended, is not its low", () => {
      // 72.2 s is before the kick (72.5); 75.8 s is after the lock ended (75.5)
      const mate = mageWith({ 0: 100, 72: 38, 74: 80 }, [
        [72.2, 5],
        [75.8, 4],
      ]);
      const p = pressure(mate, enemyRet([]))(kick);
      expect(p.ours.low).toEqual({ unit: "Mage", pct: 38, atSec: 73 });
    });

    it("a full-immunity second's samples are left out like its tick (ruling A33)", () => {
      // Ice Block 69.6 → 75.9 covers seconds 70..75: the 9 % at 73.4 is
      // inside it, and the tick at 76 reads 80
      const base = mageWith({ 0: 100, 72: 38, 76: 80 }, [[73.4, 9]]);
      const blocked = makeUnit("f2", {
        name: "Mage",
        spec: CombatUnitSpec.Mage_Frost,
        reaction: CombatUnitReaction.Friendly,
        info: {},
        advancedActions: base.advancedActions,
        auraEvents: friendlyMage({ 0: 100 }, [69.559, 75.865]).auraEvents,
      });
      expect(pressure(blocked, enemyRet([]))(kick).ours.low).toBeUndefined();
    });
  });

  it("a tick after the immunity ended still counts", () => {
    const low = CRISIS_HP_PCT_RENDERED;
    // Ice Block ends at 73.2: the tick at 74 is read again
    const p = pressure(
      friendlyMage({ 0: 100, 72: low }, [69.559, 73.2]),
      enemyRet([]),
    )({ atSeconds: 72.5, lockoutDurationSeconds: 3 });
    expect(p.ours.low).toEqual({ unit: "Mage", pct: low, atSec: 74 });
  });
});

/**
 * The burst span has no 10 s floor (ruling A14, G16): what that does to the
 * pressure facts for a cooldown with no tracked buff. Soul Fire 6353 is the
 * one admitted offensive cooldown with no duration.
 */
describe("kickPressureFor with a zero-length cooldown (Soul Fire)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const SOUL_FIRE = "6353";
  const lock = (
    id: string,
    reaction: CombatUnitReaction,
    castSeconds: number[],
  ) =>
    makeUnit(id, {
      name: "Lock",
      spec: CombatUnitSpec.Warlock_Destruction,
      reaction,
      info: {},
      advancedActions: hpWalk({ 0: 100 }),
      spellCastEvents: castSeconds.map((s) =>
        makeSpellCastEvent(
          SOUL_FIRE,
          T0 + s * 1000,
          id,
          "Lock",
          id,
          "Lock",
          0,
          "Soul Fire",
        ),
      ),
    });
  const kick = { atSeconds: 60.9, lockoutDurationSeconds: 3 };

  it("is never 'running': an enemy Soul Fire in the kick's own millisecond is no enemyBurst", () => {
    const p = kickPressureFor({
      combat,
      owner,
      friends: [owner],
      enemies: [lock("e9", CombatUnitReaction.Hostile, [60.9])],
    })(kick);
    expect(p.ours.burstAgainst).toEqual([]);
  });

  it("a teammate's Soul Fire that was up is 'ready'; one pressed 0.7 s before the kick, in the kick's own second, is spent — not ready (pre-review of the batch)", () => {
    const ready = kickPressureFor({
      combat,
      owner,
      friends: [owner, lock("f9", CombatUnitReaction.Friendly, [10])],
      enemies: [enemyRet([])],
    })(kick);
    expect(ready.burstReady).toEqual(["Lock: Soul Fire"]);
    const spent = kickPressureFor({
      combat,
      owner,
      friends: [owner, lock("f9", CombatUnitReaction.Friendly, [10, 60.2])],
      enemies: [enemyRet([])],
    })(kick);
    expect(spent.burstReady).toEqual([]);
    expect(kickIsHarmless(spent)).toBe(true);
  });
});
