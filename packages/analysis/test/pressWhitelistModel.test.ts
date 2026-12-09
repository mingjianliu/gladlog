/**
 * GH #183: the cooldown and duration model behind the [PRESS] whitelist's
 * buttons under 45 s — an empower hold never released, Causality's
 * Disintegrate ticks, Impish Instincts' Physical hits, Cycle of Hatred's
 * stacks, Temporal Burst's per-stack rate, Burn to Ash's crit extension.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type IMissEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { gcdLockedUntilS } from "../src/analysis/candidates/shared";
import { wearsSetBonus } from "../src/data/classSetBonuses";
import { ensureAnalysisData } from "../src/data/ensure";
import { isWeaponClassAttackRow } from "../src/data/spellDamageClass";
import {
  castDoseTriggerTimesMs,
  castTargetTickTriggers,
  EVENT_COOLDOWN_REDUCTIONS,
  hostileTakenTriggers,
  ownStacksBefore,
  PER_PRESS_STACK_COOLDOWNS,
} from "../src/data/talentScriptedCooldowns";
import { buffFullDurationForCaster } from "../src/utils/buffDuration";
import {
  cdAvailableAt,
  cdChargeStateAt,
  cdSecondsUntilReady,
  chargeSpendTimesOf,
  cooldownViewBefore,
  pressReadyAgainAtSeconds,
  unitCooldownEntry,
  unreleasedHoldMs,
} from "../src/utils/cooldowns";
import { extractOffListPresses } from "../src/utils/offListPress";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const PID = "player-1";
const T0 = 1_000_000;
const combatOf = (u: any) =>
  ({
    startTime: T0,
    endTime: T0 + 300_000,
    units: { [PID]: u },
  }) as unknown as AtomicArenaCombat;
const row = (
  event: LogEvent,
  spellId: string,
  ms: number,
  extra: Record<string, unknown> = {},
): any => ({
  logLine: { event, timestamp: T0 + ms },
  timestamp: T0 + ms,
  spellId,
  srcUnitId: PID,
  destUnitId: PID,
  ...extra,
});
const empower = (spellId: string, ms: number, level = 1): any => ({
  spellId,
  timestamp: T0 + ms,
  logLine: { timestamp: T0 + ms },
  level,
});

describe("an empower hold never released starts no cooldown", () => {
  const FIRE_BREATH = "357208";
  // makeUnit takes no empower rows: set them on the unit
  const evoker = () =>
    Object.assign(
      makeUnit(PID, {
        class: CombatUnitClass.Evoker,
        spec: CombatUnitSpec.Evoker_Devastation,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: [10, 40, 43].map((s) =>
          makeSpellCastEvent(FIRE_BREATH, T0 + s * 1000, ""),
        ),
      }),
      {
        empowerStarts: [10, 40, 43].map((s) => empower(FIRE_BREATH, s * 1000)),
        empowerEnds: [
          empower(FIRE_BREATH, 11_500, 2),
          empower(FIRE_BREATH, 44_500, 3),
        ],
        empowerInterrupts: [empower(FIRE_BREATH, 40_600, 0)],
      },
    ) as any;

  it("the cut hold is a no-spend press on the earlier press's cooldown", () => {
    const u = evoker();
    const entry = unitCooldownEntry(u, combatOf(u), FIRE_BREATH)!;
    expect(entry.casts.map((c) => [c.timeSeconds, !!c.unreleased])).toEqual([
      [10, false],
      [40, true],
      [43, false],
    ]);
    expect(chargeSpendTimesOf(entry)).toEqual([10, 43]);
    expect(pressReadyAgainAtSeconds(entry, 43)).toBeCloseTo(
      43 + entry.cooldownSeconds,
      6,
    );
  });

  it("a cast row logged a few ms after its START is still the cut hold's (T269)", () => {
    // 12.1.5 recorders write the SUCCESS 2–50 ms behind the START (1215:
    // 183 of 4,153 holds); the row is the one inside the hold
    const lagged = (lagMs: number) =>
      Object.assign(
        makeUnit(PID, {
          class: CombatUnitClass.Evoker,
          spec: CombatUnitSpec.Evoker_Devastation,
          info: { talents: [], pvpTalents: [] },
          spellCastEvents: [10, 40, 43].map((s) =>
            makeSpellCastEvent(FIRE_BREATH, T0 + s * 1000 + lagMs, ""),
          ),
        }),
        {
          empowerStarts: [10, 40, 43].map((s) =>
            empower(FIRE_BREATH, s * 1000),
          ),
          empowerEnds: [
            empower(FIRE_BREATH, 11_500, 2),
            empower(FIRE_BREATH, 44_500, 3),
          ],
          empowerInterrupts: [empower(FIRE_BREATH, 40_600, 0)],
        },
      ) as any;
    for (const lag of [3, 50]) {
      const u = lagged(lag);
      const entry = unitCooldownEntry(u, combatOf(u), FIRE_BREATH)!;
      expect(chargeSpendTimesOf(entry)).toEqual([
        10 + lag / 1000,
        43 + lag / 1000,
      ]);
      expect(
        unreleasedHoldMs(u, FIRE_BREATH, [
          T0 + 10_000 + lag,
          T0 + 40_000 + lag,
          T0 + 43_000 + lag,
        ]),
      ).toEqual([T0 + 40_000 + lag]);
    }
  });

  it("a retry 1 ms after a cut hold's lagged row spends (T269, codex 85-tk-L5-T269-1 #1)", () => {
    // START 35.000, its SUCCESS and INTERRUPT 35.019; the retry's START and
    // SUCCESS 35.020, released at level 2: the found row is matched on its
    // own millisecond, not ±1
    const at = (line: number, row: any) => (
      (row.logLine.lineIndex = line),
      row
    );
    const u = Object.assign(
      makeUnit(PID, {
        class: CombatUnitClass.Evoker,
        spec: CombatUnitSpec.Evoker_Devastation,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: [
          at(2, makeSpellCastEvent(FIRE_BREATH, T0 + 35_019, "")),
          at(5, makeSpellCastEvent(FIRE_BREATH, T0 + 35_020, "")),
        ],
      }),
      {
        empowerStarts: [
          at(1, empower(FIRE_BREATH, 35_000)),
          at(4, empower(FIRE_BREATH, 35_020)),
        ],
        empowerInterrupts: [at(3, empower(FIRE_BREATH, 35_019, 0))],
        empowerEnds: [at(6, empower(FIRE_BREATH, 37_000, 2))],
      },
    ) as any;
    const entry = unitCooldownEntry(u, combatOf(u), FIRE_BREATH)!;
    expect(chargeSpendTimesOf(entry)).toEqual([35.02]);
    expect(
      unreleasedHoldMs(u, FIRE_BREATH, [T0 + 35_019, T0 + 35_020]),
    ).toEqual([T0 + 35_019]);
  });

  it("an unclosed hold's row shares the retry START's millisecond (T269, codex 85-tk-L5-T269-1 #3)", () => {
    // START 35.000 never closed; its SUCCESS 35.020, the retry's START on
    // the next line at 35.020, its SUCCESS 35.024, released at level 2
    const at = (line: number, row: any) => (
      (row.logLine.lineIndex = line),
      row
    );
    const u = Object.assign(
      makeUnit(PID, {
        class: CombatUnitClass.Evoker,
        spec: CombatUnitSpec.Evoker_Devastation,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: [
          at(2, makeSpellCastEvent(FIRE_BREATH, T0 + 35_020, "")),
          at(4, makeSpellCastEvent(FIRE_BREATH, T0 + 35_024, "")),
        ],
      }),
      {
        empowerStarts: [
          at(1, empower(FIRE_BREATH, 35_000)),
          at(3, empower(FIRE_BREATH, 35_020)),
        ],
        empowerEnds: [at(5, empower(FIRE_BREATH, 37_000, 2))],
      },
    ) as any;
    const entry = unitCooldownEntry(u, combatOf(u), FIRE_BREATH)!;
    expect(chargeSpendTimesOf(entry)).toEqual([35.024]);
    expect(
      unreleasedHoldMs(u, FIRE_BREATH, [T0 + 35_020, T0 + 35_024]),
    ).toEqual([T0 + 35_020]);
  });

  it("a retry right after a cut hold is a press that spends (codex review #1)", () => {
    const u = Object.assign(
      makeUnit(PID, {
        class: CombatUnitClass.Evoker,
        spec: CombatUnitSpec.Evoker_Devastation,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: [10, 11.5].map((s) =>
          makeSpellCastEvent(FIRE_BREATH, T0 + s * 1000, ""),
        ),
      }),
      {
        empowerStarts: [10_000, 11_500].map((ms) => empower(FIRE_BREATH, ms)),
        empowerEnds: [empower(FIRE_BREATH, 13_000, 2)],
        empowerInterrupts: [empower(FIRE_BREATH, 10_300, 0)],
      },
    ) as any;
    const entry = unitCooldownEntry(u, combatOf(u), FIRE_BREATH)!;
    expect(chargeSpendTimesOf(entry)).toEqual([11.5]);
    expect(pressReadyAgainAtSeconds(entry, 11.5)).toBeCloseTo(
      11.5 + entry.cooldownSeconds,
      6,
    );
  });

  it("another spell pressed on the cut hold's millisecond still spends (codex review #2)", () => {
    const SCALES = "363916";
    const u = Object.assign(
      makeUnit(PID, {
        class: CombatUnitClass.Evoker,
        spec: CombatUnitSpec.Evoker_Devastation,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: [
          makeSpellCastEvent(SCALES, T0 + 40_000, ""),
          makeSpellCastEvent(FIRE_BREATH, T0 + 40_000, ""),
        ],
      }),
      {
        empowerStarts: [empower(FIRE_BREATH, 40_000)],
        empowerInterrupts: [empower(FIRE_BREATH, 40_600, 0)],
      },
    ) as any;
    const entry = unitCooldownEntry(u, combatOf(u), SCALES)!;
    expect(entry.casts.some((c) => c.unreleased)).toBe(false);
    expect(chargeSpendTimesOf(entry)).toEqual([40]);
  });

  it("the [PRESS] line states the presses that went out, not the cut hold", () => {
    const u = evoker();
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(presses.map((p) => [p.timeSeconds, p.free ?? false])).toEqual([
      [10, false],
      [43, false],
    ]);
  });

  it("a cut row the ledger's dedup folded away still prints no line (codex review round 4)", () => {
    // SUCCESS rows 20 ms apart, the second one the cut hold: the ledger keeps
    // the first, unmarked; the row itself is what decides (`unreleasedHoldMs`)
    const u = Object.assign(
      makeUnit(PID, {
        class: CombatUnitClass.Evoker,
        spec: CombatUnitSpec.Evoker_Devastation,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: [35_000, 35_020].map((ms) =>
          makeSpellCastEvent(FIRE_BREATH, T0 + ms, ""),
        ),
      }),
      {
        empowerStarts: [empower(FIRE_BREATH, 35_020)],
        empowerInterrupts: [empower(FIRE_BREATH, 35_030, 0)],
      },
    ) as any;
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(presses.map((p) => p.timeSeconds)).toEqual([35]);
  });

  it("a retry 20 ms after a cut hold spends and prints its own cooldown (codex review round 5)", () => {
    const u = Object.assign(
      makeUnit(PID, {
        class: CombatUnitClass.Evoker,
        spec: CombatUnitSpec.Evoker_Devastation,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: [35_000, 35_020].map((ms) =>
          makeSpellCastEvent(FIRE_BREATH, T0 + ms, ""),
        ),
      }),
      {
        empowerStarts: [35_000, 35_020].map((ms) => empower(FIRE_BREATH, ms)),
        empowerInterrupts: [empower(FIRE_BREATH, 35_010, 0)],
        empowerEnds: [empower(FIRE_BREATH, 35_720, 2)],
      },
    ) as any;
    const entry = unitCooldownEntry(u, combatOf(u), FIRE_BREATH)!;
    expect(chargeSpendTimesOf(entry)).toEqual([35.02]);
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(
      presses.map((p) => [p.timeSeconds, p.free ?? false, p.cooldownSeconds]),
    ).toEqual([[35.02, false, entry.cooldownSeconds]]);
    expect(presses[0]!.readyAgainAtSeconds).toBeCloseTo(
      35.02 + entry.cooldownSeconds,
      6,
    );
  });
});

describe("Causality — the cast target's Disintegrate ticks", () => {
  const r = EVENT_COOLDOWN_REDUCTIONS["375777"]!;
  const tick = (ms: number, dest: string, miss = false): any => ({
    spellId: "356995",
    destUnitId: dest,
    logLine: {
      event: miss
        ? LogEvent.SPELL_PERIODIC_MISSED
        : LogEvent.SPELL_PERIODIC_DAMAGE,
      timestamp: T0 + ms,
    },
  });
  it("one per tick on the target, absorbed ones too; another unit's row and a tick past the next cast are not", () => {
    const unit: any = {
      spellCastEvents: [
        makeSpellCastEvent("356995", T0 + 1_000, "enemy-1"),
        makeSpellCastEvent("356995", T0 + 5_000, "enemy-2"),
      ],
      damageOut: [
        tick(1_800, "enemy-1"),
        tick(1_800, "enemy-3"), // Mass Disintegrate's other target
        tick(2_600, "enemy-1"),
        tick(5_500, "enemy-1"), // after the next cast, on the old target
        tick(5_800, "enemy-2"),
      ],
      missesOut: [tick(3_400, "enemy-1", true)],
    };
    const gs = castTargetTickTriggers(unit, r, "1467");
    expect(gs.map((g) => g.atMs - T0)).toEqual([1_800, 2_600, 3_400, 5_800]);
    // a tick on the cast's own millisecond is its first (codex review #4)
    unit.damageOut.push(tick(5_000, "enemy-2"), tick(1_000, "enemy-1"));
    expect(
      castTargetTickTriggers(unit, r, "1467").map((g) => g.atMs - T0),
    ).toEqual([1_000, 1_800, 2_600, 3_400, 5_000, 5_800]);
    expect(gs.every((g) => g.seconds === 0.5)).toBe(true);
  });
});

describe("Causality — a shared millisecond goes by log order (codex review round 2)", () => {
  it("the old channel's last tick logged before the new cast row is the old one's", () => {
    const r = EVENT_COOLDOWN_REDUCTIONS["375777"]!;
    const at = (ms: number, lineIndex: number) => ({
      timestamp: T0 + ms,
      lineIndex,
    });
    const cast = (ms: number, lineIndex: number, dest: string): any => ({
      spellId: "356995",
      destUnitId: dest,
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, ...at(ms, lineIndex) },
    });
    const tick = (ms: number, lineIndex: number, dest: string): any => ({
      spellId: "356995",
      destUnitId: dest,
      logLine: {
        event: LogEvent.SPELL_PERIODIC_DAMAGE,
        ...at(ms, lineIndex),
      },
    });
    const unit: any = {
      spellCastEvents: [cast(1_000, 1, "A"), cast(5_000, 11, "B")],
      damageOut: [tick(5_000, 10, "A"), tick(5_000, 12, "B")],
      missesOut: [],
    };
    expect(castTargetTickTriggers(unit, r, "1467")).toHaveLength(2);
  });
});

describe("Impish Instincts — weapon-class hits of any school (pipeline T266)", () => {
  const r = EVENT_COOLDOWN_REDUCTIONS["409835"]!;
  const hit = (
    event: LogEvent,
    ms: number,
    spellId: string,
    school: string,
  ): any => ({
    spellId,
    srcUnitId: "enemy-1",
    spellSchoolId: school,
    logLine: { event, timestamp: T0 + ms },
  });
  it("DB2 classes: Final Verdict is melee, Arcane Shot ranged, Flurry Strikes and Death Coil neither", () => {
    expect(isWeaponClassAttackRow("SPELL_DAMAGE", "383328")).toBe(true);
    expect(isWeaponClassAttackRow("SPELL_DAMAGE", "185358")).toBe(true);
    expect(isWeaponClassAttackRow("SPELL_DAMAGE", "450617")).toBe(false);
    expect(isWeaponClassAttackRow("SPELL_DAMAGE", "47632")).toBe(false);
    expect(isWeaponClassAttackRow("SWING_MISSED", undefined)).toBe(true);
    expect(isWeaponClassAttackRow("SPELL_DAMAGE", undefined)).toBe(false);
  });
  it("a Holy melee-class hit and a Physical magic-class one both count; a Shadow magic-class one does not", () => {
    const unit: any = {
      id: PID,
      damageIn: [
        hit(LogEvent.SPELL_DAMAGE, 1_000, "47632", "0x20"), // Death Coil
        hit(LogEvent.SPELL_DAMAGE, 2_000, "383328", "0x2"), // Final Verdict
        hit(LogEvent.SPELL_DAMAGE, 9_000, "450617", "0x1"), // Flurry Strikes
      ],
      missesIn: [
        {
          ...hit(LogEvent.SPELL_MISSED, 15_000, "383328", "0x2"),
          missType: "ABSORB",
        },
        {
          ...hit(LogEvent.SPELL_MISSED, 21_000, "383328", "0x2"),
          missType: "PARRY",
        },
      ],
      auraEvents: [],
    };
    expect(hostileTakenTriggers(unit, r).map((g) => g.atMs - T0)).toEqual([
      2_000, 9_000, 15_000,
    ]);
  });
  it("a hit of a Suppress Target Procs spell procs nothing (Divine Storm 224239)", () => {
    const unit: any = {
      id: PID,
      damageIn: [
        hit(LogEvent.SPELL_DAMAGE, 2_000, "224239", "0x2"), // Divine Storm
        hit(LogEvent.SPELL_DAMAGE, 9_000, "383328", "0x2"), // Final Verdict
      ],
      missesIn: [],
      auraEvents: [],
    };
    expect(hostileTakenTriggers(unit, r).map((g) => g.atMs - T0)).toEqual([
      9_000,
    ]);
    // a school-only trigger reads it too (a Holy mask)
    expect(
      hostileTakenTriggers(unit, {
        seconds: 3,
        triggerHostileTaken: { internalCooldownMs: 5000, damageSchoolMask: 2 },
      }).map((g) => g.atMs - T0),
    ).toEqual([9_000]);
  });
  it("the class alone (no school mask) drops the Physical magic-class hit", () => {
    const unit: any = {
      id: PID,
      damageIn: [
        hit(LogEvent.SPELL_DAMAGE, 2_000, "450617", "0x1"),
        hit(LogEvent.SPELL_DAMAGE, 9_000, "383328", "0x2"),
      ],
      missesIn: [],
      auraEvents: [
        {
          ...hit(LogEvent.SPELL_AURA_APPLIED, 20_000, "1", "0x1"),
          auraType: "DEBUFF",
        },
      ],
    };
    expect(
      hostileTakenTriggers(unit, {
        seconds: 3,
        triggerHostileTaken: {
          internalCooldownMs: 5000,
          weaponClassAttacks: true,
        },
      }).map((g) => g.atMs - T0),
    ).toEqual([9_000]);
  });
});

describe("Impish Instincts — direct Physical hits taken", () => {
  const r = EVENT_COOLDOWN_REDUCTIONS["409835"]!;
  it("swings, Physical spell rows and whole absorbs count once per 5 s; magic, periodic, dodges and debuffs do not", () => {
    const hit = (event: LogEvent, ms: number, school?: string): any => ({
      spellId: "1",
      srcUnitId: "enemy-1",
      ...(school ? { spellSchoolId: school } : {}),
      logLine: { event, timestamp: T0 + ms },
    });
    const unit: any = {
      id: PID,
      damageIn: [
        hit(LogEvent.SPELL_DAMAGE, 1_000, "0x20"), // Shadow
        hit(LogEvent.SWING_DAMAGE, 2_000),
        hit(LogEvent.SWING_DAMAGE, 4_000), // inside the 5 s lockout
        hit(LogEvent.SPELL_PERIODIC_DAMAGE, 8_000, "0x1"),
        hit(LogEvent.SPELL_DAMAGE, 12_000, "0x1"),
      ],
      missesIn: [
        { ...hit(LogEvent.SWING_MISSED, 7_500), missType: "DODGE" },
        { ...hit(LogEvent.SWING_MISSED, 18_000), missType: "ABSORB" },
      ],
      auraEvents: [
        {
          ...hit(LogEvent.SPELL_AURA_APPLIED, 24_000),
          auraType: "DEBUFF",
        },
      ],
    };
    expect(hostileTakenTriggers(unit, r).map((g) => g.atMs - T0)).toEqual([
      2_000, 12_000, 18_000,
    ]);
  });
});

describe("Cycle of Hatred — Eye Beam's own cooldown by the stacks before it", () => {
  const EYE_BEAM = "198013";
  const STACKS = "1214887";
  it("a restated APPLIED keeps the count", () => {
    const u: any = {
      id: PID,
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, STACKS, 1_000),
        row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, 2_000, { amount: 3 }),
        row(LogEvent.SPELL_AURA_APPLIED, STACKS, 3_000), // restated
      ],
    };
    expect(ownStacksBefore(u, STACKS, T0 + 1_000)).toBe(0);
    expect(ownStacksBefore(u, STACKS, T0 + 2_500)).toBe(3);
    expect(ownStacksBefore(u, STACKS, T0 + 3_500)).toBe(3);
    u.auraEvents.push(row(LogEvent.SPELL_AURA_REMOVED, STACKS, 4_000));
    u.auraEvents.push(row(LogEvent.SPELL_AURA_APPLIED, STACKS, 5_000));
    expect(ownStacksBefore(u, STACKS, T0 + 5_500)).toBe(1);
  });

  it("a holder's press with 2 stacks up comes back 5 s sooner", () => {
    const u = makeUnit(PID, {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: {
        talents: [{ id1: 91032, id2: 112955, count: 1 }],
        pvpTalents: [],
      },
      spellCastEvents: [10, 60].map((s) =>
        makeSpellCastEvent(EYE_BEAM, T0 + s * 1000, ""),
      ),
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, STACKS, 5_000),
        row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, 10_000, { amount: 2 }),
        row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, 60_000, { amount: 3 }),
      ],
    } as any);
    const entry = unitCooldownEntry(u, combatOf(u), EYE_BEAM)!;
    const cd = entry.cooldownSeconds;
    // 1 stack before the first press (its own dose lands on its ms)
    expect(pressReadyAgainAtSeconds(entry, 10)).toBeCloseTo(10 + cd - 2.5, 6);
    expect(pressReadyAgainAtSeconds(entry, 60)).toBeCloseTo(60 + cd - 5, 6);
    // seconds left read the press's own base too (codex review #3)
    expect(cdSecondsUntilReady(entry, 70)).toBeCloseTo(60 + cd - 5 - 70, 6);
  });
});

describe("Havoc 4pc — Essence Break counts the press's own Cycle of Hatred dose (fact12 D4)", () => {
  const ESSENCE_BREAK = "258860";
  const STACKS = "1214887";
  const havoc = (doseAtMs: number) =>
    makeUnit(PID, {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: {
        talents: [{ id1: 91032, id2: 112955, count: 1 }],
        pvpTalents: [],
        equipment: ["271535", "271536", "271537", "271538"].map((id) => ({
          id,
        })),
      },
      spellCastEvents: [makeSpellCastEvent(ESSENCE_BREAK, T0 + 10_000, "")],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, STACKS, 5_000),
        row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, doseAtMs, { amount: 2 }),
      ],
    } as any);
  it("1d26a991 r0 0:17: 1 stack up, its own dose 9 ms later — 2 stacks, 35 s", () => {
    const entry = unitCooldownEntry(
      havoc(10_009),
      combatOf(havoc(10_009)),
      ESSENCE_BREAK,
    )!;
    expect(entry.cooldownSeconds).toBe(40);
    expect(pressReadyAgainAtSeconds(entry, 10)).toBeCloseTo(10 + 35, 6);
  });
  it("a dose a second later is no part of the press", () => {
    const u = havoc(11_000);
    const entry = unitCooldownEntry(u, combatOf(u), ESSENCE_BREAK)!;
    expect(pressReadyAgainAtSeconds(entry, 10)).toBeCloseTo(10 + 37.5, 6);
  });
  it("the 4pc row goes through the one set-bonus gate: Havoc only (B33 #3)", () => {
    // Off-spec units never reach this gate in a match (Cycle of Hatred only
    // resolves in the Havoc tree); the row's own spec keeps the gate whole
    const gate = PER_PRESS_STACK_COOLDOWNS[ESSENCE_BREAK]!.requiresSet!;
    const gear = {
      equipment: ["271535", "271536", "271537", "271538"].map((id) => ({ id })),
    };
    expect(wearsSetBonus({ spec: "577", info: gear }, gate)).toBe(true);
    expect(wearsSetBonus({ spec: "581", info: gear }, gate)).toBe(false);
    expect(
      wearsSetBonus(
        { spec: "577", info: { equipment: gear.equipment.slice(1) } },
        gate,
      ),
    ).toBe(false);
  });
});

describe("Havoc 4pc — an Essence Break's Cycle of Hatred stack inside Eye Beam's cooldown (T264)", () => {
  const EYE_BEAM = "198013";
  const ESSENCE_BREAK = "258860";
  const STACKS = "1214887";
  const SET = ["271535", "271536", "271537", "271538"];
  // Eye Beam at 13 s with `before` stacks up (its own dose 10 ms later),
  // Essence Break at 20 s adding one more unless the buff is full
  const havoc = (
    before: number,
    pieces = 4,
    ebDoses = true,
    ebDoseDelayMs = 10,
  ) => {
    const own = Math.min(4, before + 1);
    const afterEb = Math.min(4, own + 1);
    return makeUnit(PID, {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: {
        talents: [{ id1: 91032, id2: 112955, count: 1 }],
        pvpTalents: [],
        equipment: SET.slice(0, pieces).map((id) => ({ id })),
      },
      spellCastEvents: [
        makeSpellCastEvent(EYE_BEAM, T0 + 13_000, ""),
        makeSpellCastEvent(ESSENCE_BREAK, T0 + 20_000, ""),
      ],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, STACKS, 5_000),
        ...(before > 1
          ? [
              row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, 6_000, {
                amount: before,
              }),
            ]
          : []),
        ...(own > before
          ? [
              row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, 13_010, {
                amount: own,
              }),
            ]
          : []),
        ...(ebDoses && afterEb > own
          ? [
              row(
                LogEvent.SPELL_AURA_APPLIED_DOSE,
                STACKS,
                20_000 + ebDoseDelayMs,
                {
                  amount: afterEb,
                },
              ),
            ]
          : []),
      ],
    } as any);
  };
  const backAt = (u: ReturnType<typeof havoc>) => {
    const entry = unitCooldownEntry(u, combatOf(u), EYE_BEAM)!;
    return pressReadyAgainAtSeconds(entry, 13)! - 13 - entry.cooldownSeconds;
  };
  it("the trigger is the cast whose own dose raised the count to 2–4 stacks", () => {
    const t = EVENT_COOLDOWN_REDUCTIONS["1296612"]!.triggerCastDose!;
    const at = (u: ReturnType<typeof havoc>) =>
      castDoseTriggerTimesMs(u, t).map((ms) => ms - T0);
    expect(at(havoc(1))).toEqual([20_000]); // 2 → 3
    expect(at(havoc(2))).toEqual([20_000]); // 3 → 4
    expect(at(havoc(3))).toEqual([]); // full, no dose
    expect(at(havoc(1, 4, false))).toEqual([]); // no dose logged
  });
  it("c964b67e r5 0:31: the dose comes with the hit, 117 ms after the cast — still that cast's; a row 160 ms after is not", () => {
    const t = EVENT_COOLDOWN_REDUCTIONS["1296612"]!.triggerCastDose!;
    expect(castDoseTriggerTimesMs(havoc(1, 4, true, 117), t)).toEqual([
      T0 + 20_000,
    ]);
    expect(castDoseTriggerTimesMs(havoc(1, 4, true, 160), t)).toEqual([]);
  });
  it("a first application (0 → 1) is no trigger (389530da r2 0:21)", () => {
    const t = EVENT_COOLDOWN_REDUCTIONS["1296612"]!.triggerCastDose!;
    const u = makeUnit(PID, {
      spellCastEvents: [makeSpellCastEvent(ESSENCE_BREAK, T0 + 21_568, "")],
      auraEvents: [row(LogEvent.SPELL_AURA_APPLIED, STACKS, 21_577)],
    } as any);
    expect(castDoseTriggerTimesMs(u, t)).toEqual([]);
  });
  it("一条命的第一行是层数行时不算获得层数:REMOVED_DOSE 剩 2 层不触发,Eye Beam 仍在 43 s 回来 (codex 80-WSL-BW57-12 #3)", () => {
    const t = EVENT_COOLDOWN_REDUCTIONS["1296612"]!.triggerCastDose!;
    const unit = (ev: LogEvent, amount: number) =>
      makeUnit(PID, {
        class: CombatUnitClass.DemonHunter,
        spec: CombatUnitSpec.DemonHunter_Havoc,
        info: {
          talents: [{ id1: 91032, id2: 112955, count: 1 }],
          pvpTalents: [],
          equipment: SET.map((id) => ({ id })),
        },
        spellCastEvents: [
          makeSpellCastEvent(EYE_BEAM, T0 + 13_000, ""),
          makeSpellCastEvent(ESSENCE_BREAK, T0 + 20_000, ""),
        ],
        auraEvents: [row(ev, STACKS, 20_010, { amount })],
      } as any);
    const readyAt = (u: ReturnType<typeof unit>) =>
      pressReadyAgainAtSeconds(
        unitCooldownEntry(u, combatOf(u), EYE_BEAM)!,
        13,
      );
    const lost = unit(LogEvent.SPELL_AURA_REMOVED_DOSE, 2);
    expect(castDoseTriggerTimesMs(lost, t)).toEqual([]);
    expect(readyAt(lost)).toBe(43);
    // a first-seen APPLIED_DOSE states a count too: the stack before it is
    // not in the log
    const first = unit(LogEvent.SPELL_AURA_APPLIED_DOSE, 2);
    expect(castDoseTriggerTimesMs(first, t)).toEqual([]);
    expect(readyAt(first)).toBe(43);
    // a REMOVED_DOSE after a seen count is a loss, whatever follows it in
    // the press's window
    const u = havoc(1);
    (u.auraEvents as any[]).push(
      row(LogEvent.SPELL_AURA_REMOVED_DOSE, STACKS, 20_020, { amount: 2 }),
    );
    expect(castDoseTriggerTimesMs(u, t)).toEqual([]);
  });
  it("一次按键记成两条 SUCCESS 行:一层只记给第一条,Eye Beam 只早回 2.5 s (codex 80-WSL-BW57-13 #3)", () => {
    const t = EVENT_COOLDOWN_REDUCTIONS["1296612"]!.triggerCastDose!;
    const single = havoc(1);
    const twice = havoc(1);
    (twice.spellCastEvents as any[]).push(
      makeSpellCastEvent(ESSENCE_BREAK, T0 + 20_001, ""),
    );
    expect(castDoseTriggerTimesMs(twice, t)).toEqual([T0 + 20_000]);
    expect(backAt(twice)).toBeCloseTo(backAt(single), 6);
    // two presses, a dose each: both count
    const two = havoc(1);
    (two.spellCastEvents as any[]).push(
      makeSpellCastEvent(ESSENCE_BREAK, T0 + 20_200, ""),
    );
    (two.auraEvents as any[]).pop();
    (two.auraEvents as any[]).push(
      row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, 20_010, { amount: 3 }),
      row(LogEvent.SPELL_AURA_REMOVED_DOSE, STACKS, 20_160, { amount: 2 }),
      row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, 20_210, { amount: 3 }),
    );
    expect(castDoseTriggerTimesMs(two, t)).toEqual([T0 + 20_000, T0 + 20_200]);
  });
  it("776c428b r589 0:13: 1 stack before, Essence Break to 3 — 25 s, not 27.5", () => {
    expect(backAt(havoc(1))).toBeCloseTo(-5, 6);
  });
  it("004c79d3 r3: Essence Break fills the fourth stack and brings Eye Beam back 2.5 s earlier (#226)", () => {
    expect(backAt(havoc(2))).toBeCloseTo(-7.5, 6);
  });
  it("a restated fourth stack grants no reduction", () => {
    const full = havoc(3);
    (full.auraEvents as any[]).push(
      row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, 20_010, { amount: 4 }),
    );
    expect(backAt(full)).toBeCloseTo(-7.5, 6);
  });
  it("fewer than 4 pieces: the dose row alone takes nothing off", () => {
    expect(backAt(havoc(1, 3))).toBeCloseTo(-2.5, 6);
    expect(backAt(havoc(2, 3))).toBeCloseTo(-5, 6);
  });
});

describe("Chaotic Transformation — active Metamorphosis resets Blade Dance and Death Sweep (#226)", () => {
  const havoc = (activeMeta: boolean, danceId = "210152") =>
    makeUnit(PID, {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: { talents: [{ id1: 91024, id2: 112947, count: 1 }], pvpTalents: [] },
      spellCastEvents: [
        makeSpellCastEvent(danceId, T0 + 16_591, ""),
        makeSpellCastEvent("198013", T0 + 21_043, ""),
        ...(activeMeta
          ? [makeSpellCastEvent("200166", T0 + 21_961, "")]
          : []),
        makeSpellCastEvent("210152", T0 + 22_204, ""),
      ],
      auraEvents: [row(LogEvent.SPELL_AURA_APPLIED, "162264", 21_043)],
    });

  it("96ada059 r1: the active landing returns both buttons; Demonic alone does not", () => {
    const active = havoc(true);
    for (const danceId of ["210152", "188499"]) {
      const unit = havoc(true, danceId);
      const entry = unitCooldownEntry(unit, combatOf(unit), danceId)!;
      expect(pressReadyAgainAtSeconds(entry, 16.591)).toBeCloseTo(21.961, 6);
      const passive = havoc(false, danceId);
      const demonicOnly = unitCooldownEntry(passive, combatOf(passive), danceId)!;
      expect(pressReadyAgainAtSeconds(demonicOnly, 16.591)).toBeGreaterThan(
        22.204,
      );
    }
    const sweep = unitCooldownEntry(active, combatOf(active), "210152")!;
    expect(chargeSpendTimesOf(sweep)).toEqual([16.591, 22.204]);
    const beam = unitCooldownEntry(active, combatOf(active), "198013")!;
    expect(pressReadyAgainAtSeconds(beam, 21.043)).toBeCloseTo(21.961, 6);
    expect(beam.casts[0]?.reductions).toEqual([
      { atSeconds: 21.961, seconds: Number.POSITIVE_INFINITY },
    ]);
  });
});

describe("Righteous Cause — an observed proc returns one Blade of Justice charge (#226)", () => {
  const paladin = (twoCharges: boolean, holdsCause = true) =>
    makeUnit(PID, {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Retribution,
      info: {
        talents: [
          { id1: 81526, id2: 102498, count: 1 },
          ...(holdsCause ? [{ id1: 81523, id2: 102494, count: 1 }] : []),
          ...(twoCharges ? [{ id1: 92838, id2: 115023, count: 1 }] : []),
        ],
        pvpTalents: [],
      },
      spellCastEvents: (twoCharges
        ? [125_000, 130_589, 134_000]
        : [130_589, 141_218]
      ).map((ms) => makeSpellCastEvent("184575", T0 + ms, "enemy")),
      actionOut: [131_813, 135_000].map((ms) =>
        row(LogEvent.SPELL_AURA_APPLIED, "402916", ms),
      ),
    });
  const blade = (u: ReturnType<typeof paladin>) =>
    unitCooldownEntry(u, combatOf(u), "184575")!;

  it("2202981c r4: the single charge is back when the observed aura starts", () => {
    expect(pressReadyAgainAtSeconds(blade(paladin(false)), 130.589)).toBeCloseTo(
      131.813,
      6,
    );
    expect(
      pressReadyAgainAtSeconds(blade(paladin(false, false)), 130.589),
    ).toBeGreaterThan(131.813);
  });

  it("returns one of two spent charges and a restatement does not refund again", () => {
    const entry = blade(paladin(true));
    expect(entry.charges).toBe(2);
    const spends = chargeSpendTimesOf(entry);
    const beforeProc = cdChargeStateAt(entry, spends, 131.8);
    expect(beforeProc.charges).toBe(0);
    expect(cdChargeStateAt(entry, spends, 131.9)).toEqual({
      charges: 1,
      nextRecharge: beforeProc.nextRecharge,
    });
    expect(cdChargeStateAt(entry, spends, 135.1).charges).toBe(0);
  });
});

describe("Grand Crusader — Avenger's Shield recovery (GH #219)", () => {
  const shield = "31935";
  const grandCrusader = "85416";
  const hammer = "204019";
  const start = Date.UTC(2026, 7, 15);
  const cast = (ms: number, id = shield) =>
    makeSpellCastEvent(id, start + ms, "enemy");
  const proc = (event: LogEvent, ms: number, source = PID, target = PID) =>
    makeAuraEvent(event, grandCrusader, start + ms, source, target, "BUFF");
  const ledger = (
    actionOut: ReturnType<typeof proc>[],
    {
      casts = [cast(32_505)],
      holdsTalent = true,
      rating = 966,
      missesIn = [] as IMissEvent[],
    } = {},
  ) => {
    const statValues = Array<number>(22).fill(0);
    statValues[15] = rating;
    const u = makeUnit(PID, {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Protection,
      info: {
        statValues,
        talents: holdsTalent ? [{ id1: 81487, id2: 102453, count: 1 }] : [],
        pvpTalents: [],
      },
      spellCastEvents: casts,
      actionOut,
    });
    u.missesIn = missesIn;
    const combat = {
      ...combatOf(u),
      startTime: start,
      endTime: start + 90_000,
    };
    return unitCooldownEntry(u, combat, shield)!;
  };

  it("5bc54887 r0: the first observed self proc returns the shield at 33.322 s", () => {
    const entry = ledger([proc(LogEvent.SPELL_AURA_APPLIED, 33_322)], {
      casts: [cast(32_505), cast(38_613)],
    });
    expect(entry.cooldownSeconds).toBeCloseTo(12.299665, 6);
    expect(pressReadyAgainAtSeconds(entry, 32.505)).toBeCloseTo(33.322, 6);
    expect(cdAvailableAt(cooldownViewBefore(entry, 38.613), 38.613)).toBe(true);
    expect(pressReadyAgainAtSeconds(entry, 38.613)).toBeCloseTo(50.912665, 6);
  });

  it("a restatement and refresh cannot reset again, but a new application can", () => {
    const entry = ledger(
      [
        proc(LogEvent.SPELL_AURA_APPLIED, 33_322),
        proc(LogEvent.SPELL_AURA_APPLIED, 39_000),
        proc(LogEvent.SPELL_AURA_REFRESH, 39_500),
        proc(LogEvent.SPELL_AURA_REMOVED, 40_000),
        proc(LogEvent.SPELL_AURA_APPLIED, 42_500),
      ],
      { casts: [cast(32_505), cast(38_613)] },
    );
    expect(pressReadyAgainAtSeconds(entry, 38.613)).toBeCloseTo(42.5, 6);
  });

  it("a self proc without the talent does not return the shield", () => {
    const entry = ledger([proc(LogEvent.SPELL_AURA_APPLIED, 33_322)], {
      holdsTalent: false,
    });
    expect(pressReadyAgainAtSeconds(entry, 32.505)).toBeCloseTo(44.804665, 6);
  });

  it("a refresh, removal, non-self aura, hammer and avoidance do not trigger a reset", () => {
    const timestamp = start + 27_100;
    const dodge: IMissEvent = {
      logLine: { event: LogEvent.SWING_MISSED, timestamp, parameters: [] },
      timestamp,
      spellId: "0",
      spellName: "",
      srcUnitId: "enemy",
      srcUnitName: "Enemy",
      srcUnitFlags: 0,
      destUnitId: PID,
      destUnitName: "Paladin",
      destUnitFlags: 0,
      missType: "DODGE",
      amount: 0,
    };
    const entry = ledger(
      [
        proc(LogEvent.SPELL_AURA_REMOVED, 19_093),
        proc(LogEvent.SPELL_AURA_REFRESH, 24_000),
        proc(LogEvent.SPELL_AURA_APPLIED, 25_000, PID, "ally"),
        proc(LogEvent.SPELL_AURA_APPLIED, 26_000, "ally"),
      ],
      { casts: [cast(19_092), cast(27_000, hammer)], rating: 270, missesIn: [dodge] },
    );
    // 3942e462 r0: the old aura came off between 19.092 and 32.118 s.
    expect(pressReadyAgainAtSeconds(entry, 19.092)).toBeCloseTo(33.224762, 6);
    expect(cdAvailableAt(entry, 32.118)).toBe(false);
  });

  it("3942e462 r0: the proc returns the shield during Blessed Hammer's GCD", () => {
    const entry = ledger([proc(LogEvent.SPELL_AURA_APPLIED, 17_743)], {
      casts: [cast(12_209), cast(17_743, hammer)],
    });
    expect(cdAvailableAt(entry, 18.517)).toBe(true);
    expect(gcdLockedUntilS([12.209, 17.743], 18.517)).toBeCloseTo(19.243, 6);
  });
});

describe("Felblade spends around Vengeful Retreat (GH #219)", () => {
  const felblade = "232893";
  const companion = "213243";
  const retreat = "198793";
  const start = Date.UTC(2026, 7, 15);
  const cast = (id: string, ms: number, source = PID, target = "enemy") =>
    makeSpellCastEvent(id, start + ms, target, target, source);
  const ledger = (
    casts: ReturnType<typeof cast>[],
    talent = 123047,
    rating = 274,
  ) => {
    const statValues = Array<number>(22).fill(0);
    statValues[15] = rating;
    const unit = makeUnit(PID, {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: {
        statValues,
        talents: [{ id1: 94911, id2: talent, count: 1 }],
        pvpTalents: [],
      },
      spellCastEvents: casts,
    });
    return unitCooldownEntry(
      unit,
      { ...combatOf(unit), startTime: start, endTime: start + 90_000 },
      felblade,
    )!;
  };
  const spends = (entry: ReturnType<typeof ledger>) =>
    chargeSpendTimesOf(entry);

  it("cecd30b1 r0: the second press starts recovery at 41.836 s after its own companion", () => {
    const hit = cast(companion, 41_835);
    const second = cast(felblade, 41_836);
    const entry = ledger([
      cast(companion, 39_843),
      cast(felblade, 39_845),
      cast(retreat, 41_146, PID, ""),
      hit,
      second,
      { ...hit },
      { ...second },
    ]);
    expect(spends(entry)).toEqual([39.845, 41.836]);
    expect(pressReadyAgainAtSeconds(entry, 41.836)).toBeCloseTo(53.132534, 6);
    for (const refusal of [49.697, 49.873, 50.032, 50.191])
      expect(cdAvailableAt(cooldownViewBefore(entry, refusal), refusal)).toBe(false);
  });

  it.each([
    "no talent",
    "unknown choice",
    "no retreat",
    "other caster",
    "late retreat",
    "missing first hit",
    "missing second hit",
    "wrong hit target",
  ])(
    "keeps the normal fold with %s",
    (shape) => {
      const firstHit = cast(companion, 39_843);
      const secondHit = cast(
        companion, 41_835, PID, shape === "wrong hit target" ? "other-enemy" : "enemy",
      );
      const first = cast(felblade, 39_845);
      const second = cast(felblade, 41_836);
      const moves = shape === "no retreat" ? [] : [
        cast(
          retreat,
          shape === "late retreat" ? 41_836 : 41_146,
          shape === "other caster" ? "ally" : PID,
          "",
        ),
      ];
      const entry = ledger([
        ...(shape === "missing first hit" ? [] : [firstHit]),
        first,
        ...moves,
        ...(shape === "missing second hit" ? [] : [secondHit]),
        second,
      ], shape === "no talent" ? 117508 : shape === "unknown choice" ? 0 : 123047);
      expect(spends(entry)).toEqual([39.845]);
    },
  );

  it("3160606f r0: retreat alone gives no predicted return at +0.603 s", () => {
    const entry = ledger([
      cast(companion, 67_442),
      cast(felblade, 67_442),
      cast(retreat, 72_587, PID, ""),
      cast(companion, 73_381),
      cast(felblade, 73_381),
    ], 123047, 589);
    expect(cdAvailableAt(cooldownViewBefore(entry, 73.190), 73.190)).toBe(false);
    expect(spends(entry)).toEqual([67.442, 73.381]);
  });
});

describe("Havoc 4pc — Eye Beam credits Essence Break's running cooldown (#217.3)", () => {
  const ESSENCE_BREAK = "258860";
  const EYE_BEAM = "198013";
  const ABYSSAL_GAZE = "452497";
  const STACKS = "1214887";

  function havoc({
    beamId = EYE_BEAM,
    beamAt = 24_174,
    beamEvent = LogEvent.SPELL_CAST_SUCCESS,
    beforeEssence = 1,
    beamDose = beforeEssence + 2,
    pieces = 4,
    hasTalent = true,
    recastAt,
  }: {
    beamId?: string;
    beamAt?: number;
    beamEvent?: LogEvent;
    beforeEssence?: number;
    beamDose?: number | null;
    pieces?: number;
    hasTalent?: boolean;
    recastAt?: number;
  } = {}) {
    const beam = makeSpellCastEvent(beamId, T0 + beamAt, "");
    beam.logLine.event = beamEvent;
    const dose = (at: number, amount: number) =>
      row(
        amount === 1
          ? LogEvent.SPELL_AURA_APPLIED
          : LogEvent.SPELL_AURA_APPLIED_DOSE,
        STACKS,
        at,
        { amount },
      );
    return makeUnit(PID, {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: {
        talents: hasTalent ? [{ id1: 91032, id2: 112955, count: 1 }] : [],
        pvpTalents: [],
        equipment: ["271535", "271536", "271537", "271538"]
          .slice(0, pieces)
          .map((id) => ({ id })),
      },
      spellCastEvents: [
        makeSpellCastEvent(ESSENCE_BREAK, T0 + 20_000, ""),
        beam,
        ...(recastAt === undefined
          ? []
          : [makeSpellCastEvent(ESSENCE_BREAK, T0 + recastAt, "")]),
      ],
      auraEvents: [
        ...(beforeEssence > 0 ? [dose(5_000, 1)] : []),
        ...(beforeEssence > 1 ? [dose(6_000, beforeEssence)] : []),
        dose(20_009, beforeEssence + 1),
        ...(beamDose === null ? [] : [dose(beamAt + 22, beamDose)]),
      ],
    });
  }

  function returns(u: ReturnType<typeof havoc>, endAt = 300_000) {
    const combat = { ...combatOf(u), endTime: T0 + endAt };
    return extractOffListPresses([u], combat, combat.endTime)
      .filter((press) => press.spellId === ESSENCE_BREAK)
      .map((press) => press.readyAgainAtSeconds);
  }

  it("e7264a66 r3: an Eye Beam dose to 3 brings the return from 55 to 52.5", () => {
    expect(returns(havoc())).toEqual([52.5]);
  });

  it("Abyssal Gaze also credits a confirmed dose to 2", () => {
    expect(returns(havoc({ beamId: ABYSSAL_GAZE, beforeEssence: 0 }))).toEqual([
      55,
    ]);
  });

  it("6e3bcedf r3: the fourth stack keeps the 32.5 s return", () => {
    expect(returns(havoc({ beforeEssence: 2, beamAt: 36_131 }))).toEqual([52.5]);
  });

  it("the cast must succeed and add a stack; repeated counts and missing doses give no credit", () => {
    expect(returns(havoc({ beamEvent: LogEvent.SPELL_CAST_START }))).toEqual([
      55,
    ]);
    expect(returns(havoc({ beamDose: 2 }))).toEqual([55]);
    expect(returns(havoc({ beamDose: null }))).toEqual([55]);
    const firstApplication = havoc({ beamDose: 1 });
    firstApplication.auraEvents!.splice(
      2,
      0,
      row(LogEvent.SPELL_AURA_REMOVED, STACKS, 22_000),
    );
    expect(returns(firstApplication)).toEqual([55]);
  });

  it("a first-seen dose has no logged previous stack to credit", () => {
    const u = havoc();
    u.auraEvents!.splice(0, 2);
    expect(returns(u)).toEqual([60]);
  });

  it("requires both the four-piece bonus and Cycle of Hatred", () => {
    expect(returns(havoc({ pieces: 3 }))).toEqual([60]);
    expect(returns(havoc({ hasTalent: false }))).toEqual([60]);
  });

  it("a dose near the return cannot backdate it; unused credit never reaches the next press", () => {
    expect(returns(havoc({ beamAt: 54_000, recastAt: 57_000 }))).toEqual([
      54, 89.5,
    ]);
    expect(returns(havoc({ beamAt: 56_000, recastAt: 57_000 }))).toEqual([
      55, 89.5,
    ]);
  });

  it("a cast after the playable end cannot shorten an in-round press", () => {
    expect(returns(havoc(), 23_000)).toEqual([55]);
  });
});

describe("Cycle of Hatred under a Metamorphosis reset (codex review #3)", () => {
  it("seconds left before the reset read the press's own base", () => {
    const EYE_BEAM = "198013";
    const STACKS = "1214887";
    const u = makeUnit(PID, {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: {
        talents: [
          { id1: 91032, id2: 112955, count: 1 }, // Cycle of Hatred
          { id1: 91024, id2: 112947, count: 1 }, // Chaotic Transformation
        ],
        pvpTalents: [],
      },
      spellCastEvents: [
        makeSpellCastEvent(EYE_BEAM, T0 + 60_000, ""),
        makeSpellCastEvent("200166", T0 + 75_000, ""),
      ],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, STACKS, 5_000),
        row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, 10_000, { amount: 2 }),
      ],
    } as any);
    const entry = unitCooldownEntry(u, combatOf(u), EYE_BEAM)!;
    const cd = entry.cooldownSeconds;
    expect(cdSecondsUntilReady(entry, 70)).toBeCloseTo(60 + cd - 5 - 70, 6);
    expect(pressReadyAgainAtSeconds(entry, 60)).toBeCloseTo(75, 6);
  });
});

describe("Cycle of Hatred — the [PRESS] line prints the press's own cooldown (codex review round 2)", () => {
  it("4 stacks: 20 s, back 20 s later", () => {
    const EYE_BEAM = "198013";
    const STACKS = "1214887";
    const u = makeUnit(PID, {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: {
        talents: [{ id1: 91032, id2: 112955, count: 1 }],
        pvpTalents: [],
      },
      spellCastEvents: [makeSpellCastEvent(EYE_BEAM, T0 + 60_000, "")],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, STACKS, 5_000),
        row(LogEvent.SPELL_AURA_APPLIED_DOSE, STACKS, 10_000, { amount: 4 }),
      ],
    } as any);
    const entry = unitCooldownEntry(u, combatOf(u), EYE_BEAM)!;
    const [p] = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(p!.cooldownSeconds).toBeCloseTo(entry.cooldownSeconds - 10, 6);
    expect(p!.readyAgainAtSeconds).toBeCloseTo(
      60 + entry.cooldownSeconds - 10,
      6,
    );
  });
});

describe("Temporal Burst — the recovery speeds up per stack", () => {
  it("cuts the buff into one rate window per stack count", () => {
    const DREAM_BREATH = "355936";
    const BURST = "431698";
    const u = makeUnit(PID, {
      class: CombatUnitClass.Evoker,
      spec: CombatUnitSpec.Evoker_Preservation,
      info: { talents: [], pvpTalents: [] },
      spellCastEvents: [makeSpellCastEvent(DREAM_BREATH, T0 + 10_000, "")],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, BURST, 20_000, { auraType: "BUFF" }),
        row(LogEvent.SPELL_AURA_REMOVED_DOSE, BURST, 21_000, {
          amount: 29,
          auraType: "BUFF",
        }),
        row(LogEvent.SPELL_AURA_REMOVED, BURST, 22_000, { auraType: "BUFF" }),
      ],
    } as any);
    const entry = unitCooldownEntry(u, combatOf(u), DREAM_BREATH)!;
    const burst = (entry.rateWindows ?? []).filter(
      (w) => w.fromSeconds >= 20 && w.toSeconds <= 22,
    );
    expect(burst.map((w) => [w.fromSeconds, w.toSeconds, w.mult])).toEqual([
      [20, 21, 1.15],
      [21, 22, 1.145],
    ]);
  });

  it("a dose that opens the interval sets its count (codex review #5)", () => {
    const DREAM_BREATH = "355936";
    const BURST = "431698";
    const u = makeUnit(PID, {
      class: CombatUnitClass.Evoker,
      spec: CombatUnitSpec.Evoker_Preservation,
      info: { talents: [], pvpTalents: [] },
      spellCastEvents: [makeSpellCastEvent(DREAM_BREATH, T0 + 10_000, "")],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED_DOSE, BURST, 20_000, {
          amount: 10,
          auraType: "BUFF",
        }),
        row(LogEvent.SPELL_AURA_REMOVED_DOSE, BURST, 21_000, {
          amount: 9,
          auraType: "BUFF",
        }),
        row(LogEvent.SPELL_AURA_REMOVED, BURST, 22_000, { auraType: "BUFF" }),
      ],
    } as any);
    const entry = unitCooldownEntry(u, combatOf(u), DREAM_BREATH)!;
    const burst = (entry.rateWindows ?? []).filter(
      (w) => w.fromSeconds >= 20 && w.toSeconds <= 22,
    );
    expect(burst.map((w) => w.mult)).toEqual([1.05, 1.045]);
  });
});

describe("Burn to Ash — Truth's Wake grows by its own crit ticks", () => {
  const TRUTHS_WAKE = "403695";
  const ret = (damageOut: any[], missesOut: any[] = []) =>
    Object.assign(
      makeUnit(PID, {
        class: CombatUnitClass.Paladin,
        spec: CombatUnitSpec.Paladin_Retribution,
        info: {
          talents: [{ id1: 92686, id2: 114824, count: 1 }],
          pvpTalents: [],
        },
        damageOut,
      }),
      { missesOut },
    ) as any;
  const tick = (ms: number, crit: boolean, dest = "enemy-1"): any => ({
    spellId: TRUTHS_WAKE,
    destUnitId: dest,
    ...(crit ? { crit: true } : {}),
    logLine: { event: LogEvent.SPELL_PERIODIC_DAMAGE, timestamp: T0 + ms },
  });
  it("+2 s per crit tick on that unit inside the growing duration, absorbed crits too", () => {
    const u = ret(
      [
        tick(1_000, true),
        tick(2_000, false),
        tick(3_000, true, "enemy-2"), // another copy's
        tick(10_500, true), // inside 9 + 2 s only because of the first crit
        tick(20_000, true), // past the end
      ],
      [
        {
          ...tick(4_000, false),
          missType: "ABSORB",
          crit: true,
          logLine: {
            event: LogEvent.SPELL_PERIODIC_MISSED,
            timestamp: T0 + 4_000,
          },
        },
      ],
    );
    expect(
      buffFullDurationForCaster(TRUTHS_WAKE, u, T0, {
        pressed: true,
        onUnitId: "enemy-1",
      }),
    ).toBe(15);
    // no unit named: the base
    expect(buffFullDurationForCaster(TRUTHS_WAKE, u, T0)).toBe(9);
  });
});

describe("a press that did nothing spends no cooldown (GH #179 batch 3b)", () => {
  const SURGE = "359073";
  const SURGE_HIT = "359077";
  // pressed at 10 s and 20 s, released 2 s in; `hits` are the releases
  // (s) that landed a 359077 row
  const surger = (hits: number[], missed: number[] = []) =>
    Object.assign(
      makeUnit(PID, {
        class: CombatUnitClass.Evoker,
        spec: CombatUnitSpec.Evoker_Devastation,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: [10, 20].map((s) =>
          makeSpellCastEvent(SURGE, T0 + s * 1000, ""),
        ),
        damageOut: hits.map((s) =>
          row(LogEvent.SPELL_DAMAGE, SURGE_HIT, s * 1000 + 300, {
            destUnitId: "enemy",
          }),
        ),
      }),
      {
        empowerStarts: [10, 20].map((s) => empower(SURGE, s * 1000)),
        empowerEnds: [12, 22].map((s) => empower(SURGE, s * 1000, 2)),
        missesOut: missed.map((s) =>
          row(LogEvent.SPELL_MISSED, SURGE_HIT, s * 1000 + 300, {
            destUnitId: "enemy",
          }),
        ),
      },
    ) as any;

  it("an Eternity Surge released with no hit is no spend; the retry is", () => {
    const u = surger([22]);
    const entry = unitCooldownEntry(u, combatOf(u), SURGE)!;
    expect(chargeSpendTimesOf(entry)).toEqual([20]);
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(presses.map((p) => p.timeSeconds)).toEqual([20]);
  });

  it("a release whose hit was immune or absorbed (SPELL_MISSED) did spend", () => {
    const u = surger([22], [12]);
    expect(
      chargeSpendTimesOf(unitCooldownEntry(u, combatOf(u), SURGE)!),
    ).toEqual([10, 20]);
  });

  it("a hit a shield ate whole (SPELL_ABSORBED, keyed by the shield) did spend", () => {
    const u = surger([22]);
    u.damageOut.push(
      row(LogEvent.SPELL_ABSORBED, "17", 12_300, {
        destUnitId: "enemy",
        attackSpellId: SURGE_HIT,
      }),
    );
    expect(
      chargeSpendTimesOf(unitCooldownEntry(u, combatOf(u), SURGE)!),
    ).toEqual([10, 20]);
  });

  it("a hit logged after the window does not count", () => {
    // hit at 12 + 1.6 s
    const u = surger([22]);
    u.damageOut.push(
      row(LogEvent.SPELL_DAMAGE, SURGE_HIT, 13_600, { destUnitId: "enemy" }),
    );
    expect(
      chargeSpendTimesOf(unitCooldownEntry(u, combatOf(u), SURGE)!),
    ).toEqual([20]);
  });

  const CAUTERIZE = "374251";
  const preserver = (dispelAt: number[]) =>
    makeUnit(PID, {
      class: CombatUnitClass.Evoker,
      spec: CombatUnitSpec.Evoker_Preservation,
      info: { talents: [], pvpTalents: [] },
      spellCastEvents: [10, 15].map((s) =>
        makeSpellCastEvent(CAUTERIZE, T0 + s * 1000, "ally"),
      ),
      actionOut: dispelAt.map((s) =>
        row(LogEvent.SPELL_DISPEL, CAUTERIZE, s * 1000, {
          destUnitId: "ally",
          extraSpellId: "703",
        }),
      ),
    }) as any;

  it("a Cauterizing Flame that removed nothing is no spend", () => {
    const u = preserver([15]);
    const entry = unitCooldownEntry(u, combatOf(u), CAUTERIZE)!;
    expect(chargeSpendTimesOf(entry)).toEqual([15]);
  });

  it("one that dispelled spends its cooldown", () => {
    const u = preserver([10, 15]);
    const entry = unitCooldownEntry(u, combatOf(u), CAUTERIZE)!;
    expect(chargeSpendTimesOf(entry)).toEqual([10, 15]);
  });
});
