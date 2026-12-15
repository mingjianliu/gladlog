/**
 * Pipeline T318 — Lead the Charge (Paladin 469780): a teammate's Divine
 * Steed within 12 yd takes 3 s off the unit's major movement ability
 * (`ALLY_CAST_COOLDOWN_REDUCTIONS`). c96dcb74 r1: Shimmer 11.78 / 19.99 s,
 * the Holy Paladin's Divine Steed 15.58 / 21.97 s, Shimmer again 34.27 s
 * against `back 0:40`.
 */
import {
  AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  ALLY_CAST_COOLDOWN_REDUCTIONS,
  ALLY_CAST_SAME_PRESS_MS,
  allyCastTriggersFor,
  TIME_SPIRAL_FREE_PRESSES,
} from "../src/data/talentScriptedCooldowns";
import {
  allyCooldownTriggersOf,
  cdAvailableAt,
  chargeSpendTimesOf,
  cooldownViewBefore,
  pressReadyAgainAtSeconds,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { extractOffListPresses } from "../src/utils/offListPress";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const LEAD_THE_CHARGE = "469780";
const STEED = "190784";
const SHIMMER = "212653";
const SPRINT = "2983";
const ROLL = "109132";
const SPIRIT_WALK = "58875";
const TELEPORT = "48020";
const ROW = ALLY_CAST_COOLDOWN_REDUCTIONS[LEAD_THE_CHARGE]!;

/** a unit standing at (x, 0) for the whole round, a sample every second
 * (a position further than `INTERP_MAX_GAP_MS` from a sample is unknown) */
const standingAt = (x: number) =>
  Array.from({ length: 301 }, (_, s) =>
    makeAdvancedAction(T0 + s * 1000, x, 0),
  );

const mage = (pressS: number[], x = 0) =>
  makeUnit("mage-1", {
    class: CombatUnitClass.Mage,
    spec: CombatUnitSpec.Mage_Fire,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: pressS.map((s) =>
      makeSpellCastEvent(SHIMMER, T0 + s * 1000, ""),
    ),
    advancedActions: standingAt(x),
  });
/** a paladin; the fixture holds the talent as a PvP talent id — the one
 * holder path that needs no talent tree */
const paladin = (
  steedS: number[],
  x: number,
  o: { holds?: boolean; id?: string; enemy?: boolean } = {},
) =>
  makeUnit(o.id ?? "paladin-1", {
    class: CombatUnitClass.Paladin,
    spec: CombatUnitSpec.Paladin_Holy,
    reaction: o.enemy
      ? CombatUnitReaction.Hostile
      : CombatUnitReaction.Friendly,
    info: {
      talents: [],
      pvpTalents: o.holds === false ? [] : [LEAD_THE_CHARGE],
    },
    spellCastEvents: steedS.map((s) =>
      makeSpellCastEvent(STEED, T0 + s * 1000, ""),
    ),
    advancedActions: standingAt(x),
  });
const combatOf = (...units: Array<ReturnType<typeof makeUnit>>) =>
  ({
    startTime: T0,
    endTime: T0 + 300_000,
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  }) as unknown as AtomicArenaCombat;

const shaman = (presses: number[], freeAt?: number) =>
  makeUnit("shaman-1", {
    class: CombatUnitClass.Shaman,
    spec: CombatUnitSpec.Shaman_Restoration,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: presses.map((s) =>
      makeSpellCastEvent(SPIRIT_WALK, T0 + Math.round(s * 1000), ""),
    ),
    advancedActions: standingAt(0),
    auraEvents:
      freeAt === undefined
        ? []
        : [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "375256",
              T0 + freeAt * 1000 - 1000,
              "evoker-1",
              "shaman-1",
              "BUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "375256",
              T0 + freeAt * 1000 + 5,
              "evoker-1",
              "shaman-1",
              "BUFF",
            ),
          ],
  });

function rogue(spec: CombatUnitSpec = CombatUnitSpec.Rogue_Assassination) {
  const id = "rogue-1";
  return makeUnit(id, {
    class: CombatUnitClass.Rogue,
    spec,
    info: {
      // Improved Sprint prices this loadout's 120 s DB2 cooldown at 60 s.
      talents: [{ id1: 90687, id2: 112575, count: 1 }],
      pvpTalents: [],
    },
    spellCastEvents: [961, 59_256].map((ms) =>
      makeSpellCastEvent(SPRINT, T0 + ms, id, id, id),
    ),
    auraEvents: [953, 59_254].map((ms) =>
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        SPRINT,
        T0 + ms,
        id,
        id,
        "BUFF",
      ),
    ),
    advancedActions: standingAt(0),
  });
}

describe("Lead the Charge — a teammate's Divine Steed on the movement cooldown", () => {
  it("the row: Divine Steed, 3 s, 12 yd, and only the classes it is established for", () => {
    expect(ROW.triggerCastIds).toEqual([STEED]);
    expect(ROW.seconds).toBe(3);
    expect(ROW.withinYards).toBe(12);
    expect(ROW.targets).toEqual(
      expect.arrayContaining([SHIMMER, "1953", STEED, "109132", "358267"]),
    );
    // every target is one of Time Spiral's movement spells
    const spiral = Object.values(TIME_SPIRAL_FREE_PRESSES).flatMap(
      (r) => r.spellIds,
    );
    for (const id of ROW.targets) expect(spiral).toContain(id);
    // Sprint is not a class-wide target. Heroic Leap is still unverified.
    expect(ROW.targets).not.toContain(SPRINT);
    expect(ROW.targets).not.toContain("6544");
  });

  it("a trigger needs a holder, a listed spell and a known distance inside the range", () => {
    const steed = paladin([15, 22], 0);
    const mate = (
      yards: number | undefined,
      holds = true,
    ): Parameters<typeof allyCastTriggersFor>[1][number] => ({
      unit: steed,
      holds: (t) => holds && t === LEAD_THE_CHARGE,
      yardsAt: () => yards,
    });
    expect(allyCastTriggersFor(SHIMMER, [mate(11)])).toEqual([
      { atMs: T0 + 15_000, seconds: 3 },
      { atMs: T0 + 22_000, seconds: 3 },
    ]);
    expect(allyCastTriggersFor(SHIMMER, [mate(12)])).toHaveLength(2);
    expect(allyCastTriggersFor(SHIMMER, [mate(12.1)])).toEqual([]);
    expect(allyCastTriggersFor(SHIMMER, [mate(undefined)])).toEqual([]);
    expect(allyCastTriggersFor(SHIMMER, [mate(5, false)])).toEqual([]);
    expect(allyCastTriggersFor(SPRINT, [mate(5)])).toEqual([]);
  });

  it("a cooldown running at the Steed comes back 3 s earlier per press (c96dcb74 r1: 28.5 − 6 s)", () => {
    const m = mage([11.778]);
    const plain = unitCooldownEntry(m, combatOf(m), SHIMMER)!;
    const cd = plain.cooldownSeconds;
    expect(pressReadyAgainAtSeconds(plain, 11.778)).toBeCloseTo(11.778 + cd, 6);

    const u = mage([11.778]);
    const p = paladin([15.583, 21.972], 9);
    const combat = combatOf(u, p);
    expect(
      allyCooldownTriggersOf(u, combat, SHIMMER).map((g) => g.atMs - T0),
    ).toEqual([15_583, 21_972]);
    const entry = unitCooldownEntry(u, combat, SHIMMER)!;
    expect(pressReadyAgainAtSeconds(entry, 11.778)).toBeCloseTo(
      11.778 + cd - 6,
      6,
    );
    expect(cdAvailableAt(entry, 11.778 + cd - 6 + 0.01)).toBe(true);
    expect(cdAvailableAt(plain, 11.778 + cd - 6 + 0.01)).toBe(false);
  });

  it("credits one nearby friendly Steed per press on Spirit Walk (GH #158)", () => {
    // Real sequence: 29.821 s Spirit Walk, 68.441 s Steed, 86.957 s Spirit Walk.
    const u = shaman([29.821, 86.957]);
    const nearby = paladin([68.441, 68.461], 9.361);
    const outOfRange = paladin([60], 23.575, { id: "far-paladin" });
    const noTalent = paladin([62], 5, { id: "no-talent", holds: false });
    const enemy = paladin([64], 5, { id: "enemy-paladin", enemy: true });
    const startOnly = paladin([66], 5, { id: "interrupted-paladin" });
    startOnly.spellCastEvents[0]!.logLine.event = LogEvent.SPELL_CAST_START;
    const combat = combatOf(u, nearby, outOfRange, noTalent, enemy, startOnly);
    const entry = unitCooldownEntry(u, combat, SPIRIT_WALK)!;
    const before = cooldownViewBefore(entry, 86.957);
    expect(allyCooldownTriggersOf(u, combat, SPIRIT_WALK)).toEqual([
      { atMs: T0 + 68_441, seconds: 3 },
    ]);
    expect(cdAvailableAt(before, 86)).toBe(false);
    expect(cdAvailableAt(before, 86.957)).toBe(true);
    expect(pressReadyAgainAtSeconds(entry, 29.821)).toBeCloseTo(86.821, 6);
  });

  it("Demonic Circle: Teleport comes back 3 s earlier after a nearby holder's Steed (GH #248)", () => {
    // Real sequence, a warlock without Impish Instincts: Teleport 121.288 s,
    // Steed 141.742 s, Teleport again 149.300 s against a 30 s cooldown.
    const warlock = (presses: number[]) =>
      makeUnit("warlock-1", {
        class: CombatUnitClass.Warlock,
        spec: CombatUnitSpec.Warlock_Affliction,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: presses.map((s) =>
          makeSpellCastEvent(TELEPORT, T0 + Math.round(s * 1000), ""),
        ),
        advancedActions: standingAt(0),
      });
    const u = warlock([121.288, 149.3]);
    const combat = combatOf(u, paladin([141.742], 5));
    const entry = unitCooldownEntry(u, combat, TELEPORT)!;
    expect(allyCooldownTriggersOf(u, combat, TELEPORT)).toEqual([
      { atMs: T0 + 141_742, seconds: 3 },
    ]);
    const before = cooldownViewBefore(entry, 149.3);
    expect(cdAvailableAt(before, 147)).toBe(false);
    expect(cdAvailableAt(before, 149.3)).toBe(true);
    expect(pressReadyAgainAtSeconds(entry, 121.288)).toBeCloseTo(148.288, 6);

    // no holder in range: the official 30 s stands
    const far = combatOf(u, paladin([141.742], 20));
    expect(allyCooldownTriggersOf(u, far, TELEPORT)).toEqual([]);
    expect(
      pressReadyAgainAtSeconds(unitCooldownEntry(u, far, TELEPORT)!, 121.288),
    ).toBeCloseTo(151.288, 6);
  });

  it("keeps Time Spiral free and does not carry idle Steed credit into Spirit Walk", () => {
    const u = shaman([10, 40, 67.1], 40);
    const entry = unitCooldownEntry(
      u,
      combatOf(u, paladin([5, 50, 130], 8)),
      SPIRIT_WALK,
    )!;
    expect(entry.casts[1]!.freeRecast).toBe(true);
    expect(chargeSpendTimesOf(entry)).toEqual([10, 67.1]);
    expect(pressReadyAgainAtSeconds(entry, 40)).toBeCloseTo(67, 6);
    expect(pressReadyAgainAtSeconds(entry, 67.1)).toBeCloseTo(127.1, 6);
  });

  it("Assassination Sprint gets one three-second reduction at the qualifying Steed (GH #220)", () => {
    // df1229fb r0: the same paladin cast Steed at 43.84 yd and then 8.39 yd.
    const u = rogue();
    const p = makeUnit("paladin-1", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Holy,
      info: {
        talents: [{ id1: 103867, id2: 128263, count: 1 }],
        pvpTalents: [],
      },
      spellCastEvents: [16_936, 46_957].map((ms) =>
        makeSpellCastEvent(STEED, T0 + ms, ""),
      ),
      advancedActions: [
        makeAdvancedAction(T0 + 16_936, 43.84, 0),
        makeAdvancedAction(T0 + 46_957, 8.39, 0),
      ],
    });
    const combat = combatOf(u, p);
    expect(allyCooldownTriggersOf(u, combat, SPRINT)).toEqual([
      { atMs: T0 + 46_957, seconds: 3 },
    ]);
    const entry = unitCooldownEntry(u, combat, SPRINT)!;
    const beforeSecondPress = cooldownViewBefore(entry, 59.256);
    expect(entry.cooldownSeconds).toBe(60);
    expect(entry.casts.map((cast) => cast.timeSeconds)).toEqual([
      0.961, 59.256,
    ]);
    expect(cdAvailableAt(beforeSecondPress, 50.553)).toBe(false);
    expect(cdAvailableAt(beforeSecondPress, 59.256)).toBe(true);
    expect(pressReadyAgainAtSeconds(entry, 0.961)).toBeCloseTo(57.961, 6);
    const firstPress = extractOffListPresses([u], combat, T0 + 300_000).find(
      (press) => press.spellId === SPRINT,
    );
    expect(firstPress?.readyAgainAtSeconds).toBeCloseTo(57.961, 6);
  });

  it("gives Assassination Sprint no reduction without a nearby friendly talent holder", () => {
    const u = rogue();
    const unknownDistance = paladin([40], 0, { id: "unplaced-paladin" });
    unknownDistance.advancedActions = [];
    const combat = combatOf(
      u,
      paladin([40], 12.1),
      paladin([40], 5, { id: "no-talent", holds: false }),
      paladin([40], 5, { id: "enemy-paladin", enemy: true }),
      unknownDistance,
    );
    expect(allyCooldownTriggersOf(u, combat, SPRINT)).toEqual([]);
    const entry = unitCooldownEntry(u, combat, SPRINT)!;
    expect(pressReadyAgainAtSeconds(entry, 0.961)).toBeCloseTo(60.961, 6);
  });

  it("T665 (ruling R236): an Outlaw rogue's Sprint takes it too", () => {
    const u = rogue(CombatUnitSpec.Rogue_Outlaw);
    const p = paladin([46.957], 8);
    expect(
      allyCooldownTriggersOf(u, combatOf(u, p), SPRINT).map((g) => g.seconds),
    ).toEqual([3]);
  });

  it("T538 (GH #248): a Subtlety rogue's Sprint takes it too", () => {
    const u = rogue(CombatUnitSpec.Rogue_Subtlety);
    const p = paladin([46.957], 8);
    expect(
      allyCooldownTriggersOf(u, combatOf(u, p), SPRINT).map((g) => g.seconds),
    ).toEqual([3]);
  });

  it("a charge spell: the give-back pulls in the charge recharging then (Roll)", () => {
    const monk = (pressS: number[]) =>
      makeUnit("monk-1", {
        class: CombatUnitClass.Monk,
        spec: CombatUnitSpec.Monk_Windwalker,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: pressS.map((s) =>
          makeSpellCastEvent(ROLL, T0 + s * 1000, ""),
        ),
        advancedActions: standingAt(0),
      });
    const m = monk([10, 12]);
    const plain = unitCooldownEntry(m, combatOf(m), ROLL)!;
    expect(plain.charges).toBeGreaterThan(1);
    const cd = plain.cooldownSeconds;
    // both charges spent at 12 s: the first is back `cd` after 10 s
    expect(cdAvailableAt(plain, 10 + cd - 1)).toBe(false);
    expect(cdAvailableAt(plain, 10 + cd + 0.01)).toBe(true);
    const u = monk([10, 12]);
    const entry = unitCooldownEntry(u, combatOf(u, paladin([15], 8)), ROLL)!;
    expect(cdAvailableAt(entry, 10 + cd - 3 - 1)).toBe(false);
    expect(cdAvailableAt(entry, 10 + cd - 3 + 0.01)).toBe(true);
    // a Steed while every charge is in hand gives nothing back
    const idle = monk([30, 32]);
    const late = unitCooldownEntry(
      idle,
      combatOf(idle, paladin([15], 8)),
      ROLL,
    )!;
    expect(cdAvailableAt(late, 30 + cd - 1)).toBe(false);
  });

  it("no give-back from a paladin out of range, without the talent, on the other side, or to the paladin's own Steed", () => {
    const ready = (...others: Array<ReturnType<typeof makeUnit>>) => {
      const u = mage([11.778]);
      const combat = combatOf(u, ...others);
      return pressReadyAgainAtSeconds(
        unitCooldownEntry(u, combat, SHIMMER)!,
        11.778,
      );
    };
    const base = ready();
    expect(ready(paladin([15.583], 30))).toBeCloseTo(base!, 6);
    expect(ready(paladin([15.583], 5, { holds: false }))).toBeCloseTo(base!, 6);
    expect(ready(paladin([15.583], 5, { enemy: true }))).toBeCloseTo(base!, 6);
    expect(ready(paladin([15.583], 5))).toBeCloseTo(base! - 3, 6);
    // a Steed before the press acts on nothing
    expect(ready(paladin([5], 5))).toBeCloseTo(base!, 6);
    // a holder's own Divine Steed: "nearby ally's", never its own
    const own = paladin([10, 20, 100], 0);
    expect(allyCooldownTriggersOf(own, combatOf(own), STEED)).toEqual([]);
    // two holders: each one's press reaches the other
    const a = paladin([10], 0, { id: "paladin-a" });
    const b = paladin([20], 5, { id: "paladin-b" });
    expect(
      allyCooldownTriggersOf(a, combatOf(a, b), STEED).map((g) => g.atMs - T0),
    ).toEqual([20_000]);
  });

  it("one press logged twice is one give-back; a Steed after the round's end is none", () => {
    const steed = paladin([15, 15.02, 22], 0);
    const mate: Parameters<typeof allyCastTriggersFor>[1][number] = {
      unit: steed,
      holds: (t) => t === LEAD_THE_CHARGE,
      yardsAt: () => 5,
    };
    expect(ALLY_CAST_SAME_PRESS_MS).toBe(50);
    expect(
      allyCastTriggersFor(SHIMMER, [mate]).map((g) => g.atMs - T0),
    ).toEqual([15_000, 22_000]);
    // the round ends at `endTime`: the 310 s Steed is the next round's
    const u = mage([11.778]);
    const p = paladin([15, 310], 5);
    expect(
      allyCooldownTriggersOf(u, combatOf(u, p), SHIMMER).map(
        (g) => g.atMs - T0,
      ),
    ).toEqual([15_000]);
  });

  it("an earlier teammate give-back sits before a later own reset in the press's stream (review 85-tk-L9-T318-1 #2)", () => {
    const u = mage([10]);
    const entry = unitCooldownEntry(
      u,
      combatOf(u, paladin([15, 20], 5)),
      SHIMMER,
    )!;
    const at = (entry.casts[0]!.reductions ?? []).map((r) => r.atSeconds);
    expect(at).toEqual([...at].sort((x, y) => x - y));
    expect(at).toEqual([15, 20]);
  });

  it("a unit the log places nowhere near the cast gets nothing", () => {
    const u = makeUnit("mage-1", {
      class: CombatUnitClass.Mage,
      spec: CombatUnitSpec.Mage_Fire,
      info: { talents: [], pvpTalents: [] },
      spellCastEvents: [makeSpellCastEvent(SHIMMER, T0 + 11_000, "")],
      advancedActions: [],
    });
    const p = paladin([15], 0);
    expect(allyCooldownTriggersOf(u, combatOf(u, p), SHIMMER)).toEqual([]);
  });
});
