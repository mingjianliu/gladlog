/**
 * Time Spiral (GH #176): the movement press that consumes the unit's Time
 * Spiral aura neither spends a charge nor restarts the cooldown — it stands
 * on the cooldown of the last press that started one.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitSpec,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  TIME_SPIRAL_ECHO_MS,
  TIME_SPIRAL_FREE_PRESSES,
  TIME_SPIRAL_PAIR_MS,
  timeSpiralEchoMs,
  timeSpiralFreePressMs,
  timeSpiralPressInstantMs,
} from "../src/data/talentScriptedCooldowns";
import {
  cdAvailableAt,
  chargeSpendTimesOf,
  cooldownViewBefore,
  pressReadyAgainAtSeconds,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { extractOffListPresses } from "../src/utils/offListPress";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const PID = "player-1";
const T0 = 1_000_000;
const SPRINT = "2983";
const ROGUE_SPIRAL = "375255";

const sprintRefresh = (atMs: number, source = PID, target = PID) =>
  makeAuraEvent(
    LogEvent.SPELL_AURA_REFRESH,
    SPRINT,
    T0 + atMs,
    source,
    target,
    "BUFF",
  );
const removed = (auraId: string, atMs: number): any => ({
  logLine: { event: LogEvent.SPELL_AURA_REMOVED, timestamp: T0 + atMs },
  timestamp: T0 + atMs,
  spellId: auraId,
  srcUnitId: "evoker-1",
  destUnitId: PID,
});
const rogue = (pressS: number[], auraEvents: any[]) =>
  makeUnit(PID, {
    class: CombatUnitClass.Rogue,
    spec: CombatUnitSpec.Rogue_Outlaw,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: pressS.map((s) =>
      makeSpellCastEvent(SPRINT, T0 + s * 1000, ""),
    ),
    auraEvents,
  } as any);
const combatOf = (u: any) =>
  ({
    startTime: T0,
    endTime: T0 + 300_000,
    units: { [PID]: u },
  }) as unknown as AtomicArenaCombat;

describe("Sprint under opening Blessing of the Bronze (#220)", () => {
  const bronze = "381754";
  const caster = "evoker-1";
  const restatedAt = 4_734;
  const applied = (id: string, at: number, source = PID) =>
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, T0 + at, source, PID, "BUFF");

  function sprintEntry({
    openingSource = caster,
    batch = true,
    interruption,
  }: {
    openingSource?: string | null;
    batch?: boolean;
    interruption?: LogEvent;
  } = {}) {
    // 3b9fc0bb r5: Sprint is first shown one millisecond before Bronze.
    const u = rogue(batch ? [51.488] : [4.733, 51.488], [
      ...(interruption === LogEvent.SPELL_AURA_REMOVED
        ? [removed(bronze, 1_000)]
        : []),
      applied(SPRINT, 4_733),
      applied(bronze, restatedAt, caster),
      ...(batch
        ? ["21562", "2383", "108211", "110310", "359082"].map((id) =>
            applied(id, restatedAt),
          )
        : []),
      removed(SPRINT, 12_141),
    ]);
    u.spec = CombatUnitSpec.Rogue_Assassination;
    u.info!.talents = [{ id1: 90687, id2: 112575, count: 1 }];
    if (openingSource)
      u.info!.interestingAurasJSON = JSON.stringify([openingSource, 381754, 1]);
    if (interruption === LogEvent.UNIT_DIED)
      u.deathRecords = [
        { event: interruption, timestamp: T0 + 1_000, parameters: [] },
      ];
    if (
      interruption === LogEvent.SPELL_DISPEL ||
      interruption === LogEvent.SPELL_STOLEN
    ) {
      u.actionIn.push({
        ...makeAuraEvent(interruption, "30449", T0 + 1_000, "enemy-1", PID),
        extraSpellId: bronze,
      } as ISpellEvent);
    }
    return unitCooldownEntry(u, combatOf(u), SPRINT)!;
  }

  it("prices the opener at 51 seconds and keeps its latest-only timestamp", () => {
    const entry = sprintEntry();
    expect(entry.cooldownSeconds).toBe(60);
    expect(entry.casts[0]).toMatchObject({
      timeSeconds: 4.733,
      timedAtLatest: true,
      baseCooldownSeconds: 51,
    });
    expect(entry.casts[1]?.timeSeconds).toBe(51.488);
  });

  it.each([
    ["no opening aura", { openingSource: null }],
    ["a different opening caster", { openingSource: "evoker-2" }],
    ["an ordinary application", { batch: false }],
    ["an earlier removal", { interruption: LogEvent.SPELL_AURA_REMOVED }],
    ["an earlier dispel", { interruption: LogEvent.SPELL_DISPEL }],
    ["an earlier steal", { interruption: LogEvent.SPELL_STOLEN }],
    ["an earlier death", { interruption: LogEvent.UNIT_DIED }],
  ] as const)("keeps the opener at 60 seconds after %s", (_reason, options) => {
    const entry = sprintEntry(options);
    expect(entry.casts[0]?.timeSeconds).toBe(4.733);
    expect(entry.casts[0]?.baseCooldownSeconds ?? entry.cooldownSeconds).toBe(60);
  });
});

describe("Time Spiral — the free movement press", () => {
  it("T424 (GH #241): Heroic Leap's row is written at the landing — the aura goes first, the row follows", () => {
    const LEAP = "6544";
    const WARRIOR_SPIRAL = "375258";
    const applied = (atMs: number): any => ({
      ...removed(WARRIOR_SPIRAL, atMs),
      logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: T0 + atMs },
    });
    // d90bd21f: up 49.183 s, gone 52.516 s, the 52174 row 53.137 s; the leap
    // before it 46.438 s
    const u = rogue([], [applied(49_183), removed(WARRIOR_SPIRAL, 52_516)]);
    const rows = [T0 + 46_438, T0 + 53_137, T0 + 60_000];
    expect(timeSpiralFreePressMs(u, LEAP, rows)).toEqual([T0 + 53_137]);
    // a row just before the REMOVED is not the consumer of a landing row
    expect(timeSpiralFreePressMs(u, LEAP, [T0 + 52_500])).toEqual([]);
    // past the window: a press of its own
    expect(timeSpiralFreePressMs(u, LEAP, [T0 + 53_800])).toEqual([]);
    // an aura that ran its 10 s was not consumed
    const out = rogue([], [applied(40_000), removed(WARRIOR_SPIRAL, 50_002)]);
    expect(timeSpiralFreePressMs(out, LEAP, [T0 + 50_600])).toEqual([]);
    // the other classes' rows keep the row-first pairing
    expect(TIME_SPIRAL_FREE_PRESSES[ROGUE_SPIRAL]!.rowAfterRemovedMs).toBe(
      undefined,
    );
    // pipeline T510: the landing row's press is the aura's REMOVED; a row
    // that is no free press has none
    expect(timeSpiralPressInstantMs(u, LEAP, rows, T0 + 53_137)).toBe(
      T0 + 52_516,
    );
    expect(timeSpiralPressInstantMs(u, LEAP, rows, T0 + 46_438)).toBe(
      undefined,
    );
  });
  it("each class aura lists its movement spell; the pairing is the REMOVED just after the row", () => {
    expect(TIME_SPIRAL_FREE_PRESSES[ROGUE_SPIRAL]!.spellIds).toContain(SPRINT);
    expect(TIME_SPIRAL_PAIR_MS).toBe(50);
    const u = rogue([], [removed(ROGUE_SPIRAL, 40_010)]);
    expect(timeSpiralFreePressMs(u, SPRINT, [T0 + 40_000])).toEqual([
      T0 + 40_000,
    ]);
    // a REMOVED before the row is an aura that ran out, not a consumed one
    expect(timeSpiralFreePressMs(u, SPRINT, [T0 + 40_100])).toEqual([]);
    // too late after the row
    expect(timeSpiralFreePressMs(u, SPRINT, [T0 + 39_900])).toEqual([]);
    // another class's aura does not free Sprint
    const v = rogue([], [removed("375238", 40_010)]);
    expect(timeSpiralFreePressMs(v, SPRINT, [T0 + 40_000])).toEqual([]);
  });

  it("the free press stands on the earlier press's cooldown", () => {
    const u = rogue([10, 40, 200], [removed(ROGUE_SPIRAL, 40_005)]);
    const entry = unitCooldownEntry(u, combatOf(u), SPRINT)!;
    const cd = entry.cooldownSeconds;
    expect(cd).toBeGreaterThan(30);
    expect(entry.casts.map((c) => c.timeSeconds)).toEqual([10, 40, 200]);
    expect(entry.casts[1]!.freeRecast).toBe(true);
    expect(pressReadyAgainAtSeconds(entry, 40)).toBeCloseTo(10 + cd, 6);
    expect(pressReadyAgainAtSeconds(entry, 10)).toBeCloseTo(10 + cd, 6);
    expect(chargeSpendTimesOf(entry)).toEqual([10, 200]);
    // the [PRESS] line reads it as a free press on the earlier cooldown
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(presses.map((p) => [p.timeSeconds, p.free ?? false])).toEqual([
      [10, false],
      [40, true],
      [200, false],
    ]);
    expect(presses[1]!.readyAgainAtSeconds).toBeCloseTo(10 + cd, 6);
  });

  it("under the rogue's Blessing of the Bronze (381754, −15 % on label 1381) the opener and its free press read 0.85 × the cooldown (fact10 D6)", () => {
    const botbRogue = (pressS: number[], auraEvents: any[]) => {
      const u = rogue(pressS, auraEvents);
      (u as any).info = {
        ...(u as any).info,
        interestingAurasJSON: JSON.stringify(["evoker-1", 381754, 1]),
      };
      return u;
    };
    const plain = unitCooldownEntry(
      rogue([10], []),
      combatOf(rogue([10], [])),
      SPRINT,
    )!.cooldownSeconds;
    const u = botbRogue([10, 40, 200], [removed(ROGUE_SPIRAL, 40_005)]);
    const entry = unitCooldownEntry(u, combatOf(u), SPRINT)!;
    expect(entry.casts[1]!.freeRecast).toBe(true);
    expect(pressReadyAgainAtSeconds(entry, 10)).toBeCloseTo(
      10 + plain * 0.85,
      6,
    );
    expect(pressReadyAgainAtSeconds(entry, 40)).toBeCloseTo(
      10 + plain * 0.85,
      6,
    );
  });

  it("Blessing of the Bronze's price is the base Restless Blades' give-back starts from (codex 20-F25-03 #2)", () => {
    const withBronze = (finisher: boolean) => {
      const u = rogue([10], []);
      (u as any).info = {
        ...(u as any).info,
        interestingAurasJSON: JSON.stringify(["evoker-1", 381754, 1]),
      };
      if (finisher)
        (u as any).spellCastEvents.push({
          ...makeSpellCastEvent("315341", T0 + 20_000, "enemy-1"),
          powerCosts: [
            { type: 3, cost: 25 },
            { type: 4, cost: 5 },
          ],
        });
      return unitCooldownEntry(u, combatOf(u), SPRINT)!;
    };
    const plain = unitCooldownEntry(
      rogue([10], []),
      combatOf(rogue([10], [])),
      SPRINT,
    )!.cooldownSeconds;
    expect(pressReadyAgainAtSeconds(withBronze(false), 10)).toBeCloseTo(
      10 + plain * 0.85,
      6,
    );
    // Between the Eyes at 20 s with 5 combo points: 4 s off the priced
    // cooldown (0.8 s a point, R119)
    expect(pressReadyAgainAtSeconds(withBronze(true), 10)).toBeCloseTo(
      10 + plain * 0.85 - 4,
      6,
    );
  });

  it("a row 0.26 s after a free press is its echo, not a press that restarts the cooldown", () => {
    // corpus shape (605 set, Subtlety Sprint / Marksmanship Cheetah): the
    // second row lands before the cooldown could be back and puts no aura up
    const u = rogue([10, 40, 40.258], [removed(ROGUE_SPIRAL, 40_005)]);
    const entry = unitCooldownEntry(u, combatOf(u), SPRINT)!;
    expect(
      entry.casts.map((c) => [c.timeSeconds, c.freeRecast ?? false]),
    ).toEqual([
      [10, false],
      [40, true],
    ]);
    expect(pressReadyAgainAtSeconds(entry, 40)).toBeCloseTo(
      10 + entry.cooldownSeconds,
      6,
    );
    expect(
      timeSpiralEchoMs(u, SPRINT, [T0 + 10_000, T0 + 40_000, T0 + 40_258]),
    ).toEqual([T0 + 40_258]);
    // the [PRESS] line prints no line for the echo
    expect(
      extractOffListPresses([u], combatOf(u), T0 + 300_000).map(
        (p) => p.timeSeconds,
      ),
    ).toEqual([10, 40]);
    // 0.94 s later (an Evoker's Hover charge on the corpus) is a press
    expect(TIME_SPIRAL_ECHO_MS).toBeLessThan(940);
  });

  it("GH #198: a second Outlaw Sprint with its own refresh starts a paid cooldown", () => {
    // 696cea08 r3: the free press consumes Time Spiral; the next press's
    // refresh is logged a millisecond before its success row.
    const u = rogue(
      [35.641, 35.874, 200],
      [removed(ROGUE_SPIRAL, 35_642), sprintRefresh(35_873)],
    );
    const finisher = makeSpellCastEvent(
      "315341",
      T0 + 43_000,
      "enemy-1",
    ) as unknown as ISpellEvent;
    finisher.powerCosts = [{ type: CombatUnitPowerType.ComboPoints, cost: 5 }];
    u.spellCastEvents.splice(2, 0, finisher);
    const entry = unitCooldownEntry(u, combatOf(u), SPRINT)!;
    expect(
      entry.casts.map((c) => [c.timeSeconds, c.freeRecast ?? false]),
    ).toEqual([
      [35.641, true],
      [35.874, false],
      [200, false],
    ]);
    const back = 35.874 + entry.cooldownSeconds - 4;
    expect(pressReadyAgainAtSeconds(entry, 35.874)).toBeCloseTo(back, 6);
    expect(cdAvailableAt(entry, 45)).toBe(false);
    expect(cdAvailableAt(cooldownViewBefore(entry, 200), 200)).toBe(true);
    const sprintPresses = extractOffListPresses(
      [u],
      combatOf(u),
      T0 + 300_000,
    ).filter((p) => p.spellId === SPRINT);
    expect(sprintPresses.map((p) => [p.timeSeconds, p.free ?? false])).toEqual([
      [35.641, true],
      [35.874, false],
      [200, false],
    ]);
    expect(sprintPresses[0]!.readyAgainAtSeconds).toBe(35.641);
    expect(sprintPresses[1]!.readyAgainAtSeconds).toBeCloseTo(back, 6);
  });

  it.each([
    ["the free press's own refresh", sprintRefresh(35_641)],
    ["outside the cast–refresh pairing window", sprintRefresh(35_850)],
    ["another unit's refresh on the rogue", sprintRefresh(35_873, "other")],
    ["the rogue's refresh on another unit", sprintRefresh(35_873, PID, "other")],
  ])("keeps the short echo with %s", (_label, refresh) => {
    const u = rogue([35.641, 35.874], [removed(ROGUE_SPIRAL, 35_642), refresh]);
    expect(timeSpiralEchoMs(u, SPRINT, [T0 + 35_641, T0 + 35_874])).toEqual([
      T0 + 35_874,
    ]);
  });

  it("assigns a refresh to only its nearest Sprint success", () => {
    const u = rogue(
      [35.641, 35.874, 35.880],
      [removed(ROGUE_SPIRAL, 35_642), sprintRefresh(35_873)],
    );
    expect(
      timeSpiralEchoMs(u, SPRINT, [T0 + 35_641, T0 + 35_874, T0 + 35_880]),
    ).toEqual([T0 + 35_880]);
  });

  it("leaves a Sprint row inside the free press's 50 ms window an echo", () => {
    const u = rogue(
      [35.641, 35.686],
      [removed(ROGUE_SPIRAL, 35_642), sprintRefresh(35_685)],
    );
    expect(timeSpiralEchoMs(u, SPRINT, [T0 + 35_641, T0 + 35_686])).toEqual([
      T0 + 35_686,
    ]);
  });

  it("preserves the Subtlety short-row reading with a self refresh", () => {
    const u = rogue(
      [35.641, 35.874],
      [removed(ROGUE_SPIRAL, 35_642), sprintRefresh(35_873)],
    );
    u.spec = CombatUnitSpec.Rogue_Subtlety;
    expect(timeSpiralEchoMs(u, SPRINT, [T0 + 35_641, T0 + 35_874])).toEqual([
      T0 + 35_874,
    ]);
  });

  it("a free press spends no charge of the 2-second dedup window (codex review round 2)", () => {
    // Roll: two charges baseline, freed by the Monk's aura
    const ROLL = "109132";
    const u = makeUnit(PID, {
      class: CombatUnitClass.Monk,
      spec: CombatUnitSpec.Monk_Windwalker,
      info: { talents: [], pvpTalents: [] },
      spellCastEvents: [39_060, 40_000, 40_940].map((ms) =>
        makeSpellCastEvent(ROLL, T0 + ms, ""),
      ),
      auraEvents: [removed("375252", 40_005)],
    } as any);
    const entry = unitCooldownEntry(u, combatOf(u), ROLL)!;
    expect(entry.charges).toBe(2);
    expect(entry.casts.map((c) => c.timeSeconds)).toEqual([39.06, 40, 40.94]);
    expect(chargeSpendTimesOf(entry)).toEqual([39.06, 40.94]);
  });

  it("with no earlier press it is ready again at once", () => {
    const u = rogue([40], [removed(ROGUE_SPIRAL, 40_002)]);
    const entry = unitCooldownEntry(u, combatOf(u), SPRINT)!;
    expect(entry.casts[0]!.freeRecast).toBe(true);
    expect(pressReadyAgainAtSeconds(entry, 40)).toBe(40);
  });

  it("without the aura the same presses are ordinary", () => {
    const u = rogue([10, 40], []);
    const entry = unitCooldownEntry(u, combatOf(u), SPRINT)!;
    expect(entry.casts.some((c) => c.freeRecast)).toBe(false);
    expect(pressReadyAgainAtSeconds(entry, 40)).toBeCloseTo(
      40 + entry.cooldownSeconds,
      6,
    );
  });

  it("a free press under a recovery-rate window keeps the paid press's warped deadline (codex 85-tk-L6-T292-5 #4)", () => {
    // Sprint ×3 (1259614) for 12–22 s: the paid press at 10 s is back 20 s early
    const self = (event: LogEvent, atMs: number): any => ({
      logLine: { event, timestamp: T0 + atMs },
      timestamp: T0 + atMs,
      spellId: "1259614",
      srcUnitId: PID,
      destUnitId: PID,
    });
    const u = rogue(
      [10, 40],
      [
        self(LogEvent.SPELL_AURA_APPLIED, 12_000),
        self(LogEvent.SPELL_AURA_REMOVED, 22_000),
        removed(ROGUE_SPIRAL, 40_010),
      ],
    );
    const entry = unitCooldownEntry(u, combatOf(u), SPRINT)!;
    expect(entry.casts[1]!.freeRecast).toBe(true);
    const back = 10 + entry.cooldownSeconds - 20;
    expect(pressReadyAgainAtSeconds(entry, 40)).toBeCloseTo(back, 6);
    expect(cdAvailableAt(entry, back - 1)).toBe(false);
    expect(cdAvailableAt(entry, back + 0.6)).toBe(true);
    expect(
      (entry.readyWindows ?? []).some(
        (w) => Math.abs(w.fromSeconds - back) < 1e-6,
      ),
    ).toBe(true);
  });
});

describe("hidden Sprint under a directly logged Time Spiral grant (#220)", () => {
  const casterId = "evoker-1";
  function entry({
    grantSource = casterId,
    grantAt = 46_493,
    castAt = 46_493,
    removedAt,
    sprintRemovedAt = 61_708,
    extraGrantAt,
    ordinaryPressAt,
    diedAt,
    dispelledAt,
    roundEnd,
  }: {
    grantSource?: string;
    grantAt?: number;
    castAt?: number;
    removedAt?: number;
    sprintRemovedAt?: number;
    extraGrantAt?: number;
    ordinaryPressAt?: number;
    diedAt?: number;
    dispelledAt?: number;
    roundEnd?: number;
  } = {}) {
    const apply = (id: string, at: number, src = PID) =>
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, T0 + at, src, PID, "BUFF");
    const batch = (at: number) =>
      [SPRINT, "21562", "2383", "108211", "110310", "359082"].map((id) =>
        apply(id, at),
      );
    const u = rogue(
      ordinaryPressAt === undefined ? [] : [ordinaryPressAt / 1000],
      [
        apply("381754", 1_000, casterId),
        ...batch(7_418),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, SPRINT, T0 + 12_728, PID, PID, "BUFF"),
        apply(ROGUE_SPIRAL, grantAt, grantSource),
        ...batch(51_272),
        ...(removedAt === undefined ? [] : [removed(ROGUE_SPIRAL, removedAt)]),
        ...(extraGrantAt === undefined ? [] : [apply(ROGUE_SPIRAL, extraGrantAt, grantSource)]),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, SPRINT, T0 + sprintRemovedAt, PID, PID, "BUFF"),
      ].sort((a, b) => a.logLine.timestamp - b.logLine.timestamp),
    );
    u.spec = CombatUnitSpec.Rogue_Assassination;
    // Featherfoot extends Sprint to the 12 seconds seen in 63312c97 r0.
    u.info!.talents = [
      { id1: 90687, id2: 112575, count: 1 },
      { id1: 101714, id2: 125615, count: 1 },
    ];
    if (diedAt !== undefined)
      u.deathRecords = [
        { event: LogEvent.UNIT_DIED, timestamp: T0 + diedAt, parameters: [] },
      ];
    if (dispelledAt !== undefined) {
      const dispel = makeSpellCastEvent("527", T0 + dispelledAt, PID);
      dispel.logLine.event = LogEvent.SPELL_DISPEL;
      dispel.extraSpellId = ROGUE_SPIRAL;
      u.actionIn = [dispel as ISpellEvent];
    }
    const caster = makeUnit(casterId, {
      spellCastEvents: [makeSpellCastEvent("374968", T0 + castAt, "", "", casterId)],
    });
    const fight = combatOf(u);
    fight.units[casterId] = caster;
    if (roundEnd !== undefined) fight.endTime = T0 + roundEnd;
    return unitCooldownEntry(u, fight, SPRINT)!;
  }

  it("keeps the hidden press at its latest and anchors its return to the paid press", () => {
    const cooldown = entry();
    const hidden = cooldown.casts.find((c) => c.timeSeconds === 51.272);
    expect(hidden).toMatchObject({ timedAtLatest: true, freeRecast: true, freeRecastOf: 7.418 });
    expect(pressReadyAgainAtSeconds(cooldown, 51.272)).toBeCloseTo(58.418, 6);
    expect(chargeSpendTimesOf(cooldown)).not.toContain(51.272);
  });

  it.each([
    ["a grant from a different caster", { grantSource: "another-evoker" }],
    ["an unpaired re-listing after the cast", { grantAt: 46_800 }],
    ["a removal before the possible press", { removedAt: 48_000 }],
    ["a logged natural expiry slightly after ten seconds", { removedAt: 56_497 }],
    ["a later removal from the same caster", { removedAt: 56_700 }],
    ["a time window that crosses the grant start", { sprintRemovedAt: 58_000 }],
    ["a time window that crosses the expiry", { grantAt: 40_493, castAt: 40_493 }],
    ["a second application in the same window", { extraGrantAt: 49_000 }],
    ["a previous application still within its lifetime", { extraGrantAt: 44_000 }],
    ["a logged Sprint in the grant window", { ordinaryPressAt: 47_000 }],
    ["the recipient dies during the grant", { diedAt: 50_000 }],
    ["the recipient's grant is dispelled", { dispelledAt: 50_000 }],
    ["the round ends before grant expiry", { roundEnd: 54_000 }],
  ] as const)("keeps the press paid given %s", (_name, options) => {
    const cooldown = entry(options);
    const hidden = cooldown.casts.find((c) => c.timeSeconds === 51.272);
    expect(hidden).toMatchObject({ timedAtLatest: true });
    expect(hidden?.freeRecast).toBeUndefined();
  });
});

it("leaves a logged Sprint in the restating millisecond on the existing path", () => {
  const u = rogue([51.272], [
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, ROGUE_SPIRAL, T0 + 46_493, "evoker-1", PID, "BUFF"),
    ...[SPRINT, "21562", "2383", "108211", "110310", "359082"].map((id) =>
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, T0 + 51_272, PID, PID, "BUFF"),
    ),
    makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, SPRINT, T0 + 61_708, PID, PID, "BUFF"),
  ]);
  const fight = combatOf(u);
  fight.units["evoker-1"] = makeUnit("evoker-1", {
    spellCastEvents: [makeSpellCastEvent("374968", T0 + 46_493, "", "", "evoker-1")],
  });
  const cooldown = unitCooldownEntry(u, fight, SPRINT)!;
  expect(cooldown.casts).toHaveLength(1);
  expect(cooldown.casts[0]?.timedAtLatest).toBeUndefined();
  expect(cooldown.casts[0]?.freeRecast).toBeUndefined();
});

describe("Sprint success re-stated with arena preparation (#220)", () => {
  const enemy = "enemy-1";
  const other = "enemy-2";
  const openerMs = 8_395;
  function read({
    preparation = true,
    priorSapAt = 6_812,
    sapTo = enemy,
    secondSapAt,
    refreshedSapAt,
    fullLength = false,
  }: {
    preparation?: boolean;
    priorSapAt?: number;
    sapTo?: string;
    secondSapAt?: number;
    refreshedSapAt?: number;
    fullLength?: boolean;
  } = {}) {
    const prep = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "32727", T0 + openerMs, PID, PID, "BUFF");
    const sprintRow = makeSpellCastEvent(SPRINT, T0 + openerMs, "", "", PID);
    const sapRow = makeSpellCastEvent("6770", T0 + openerMs, sapTo, "", PID);
    const u = rogue([], [
      ...(preparation ? [prep] : []),
      ...[SPRINT, "21562", "2383", "108211", "110310", "359082"].map((id) =>
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, T0 + openerMs, PID, PID, "BUFF"),
      ),
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, SPRINT, T0 + openerMs + 1, PID, PID, "BUFF"),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED, SPRINT,
        T0 + openerMs + (fullLength ? 11_956 : 6_884), PID, PID, "BUFF",
      ),
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, SPRINT, T0 + 64_191, PID, PID, "BUFF"),
    ]);
    u.spec = CombatUnitSpec.Rogue_Assassination;
    u.info!.talents = [
      { id1: 90687, id2: 112575, count: 1 },
      { id1: 101714, id2: 125615, count: 1 },
    ];
    u.spellCastEvents = [
      ...(secondSapAt === undefined ? [] : [makeSpellCastEvent("6770", T0 + secondSapAt, enemy, "", PID)]),
      sprintRow,
      sapRow,
      makeSpellCastEvent(SPRINT, T0 + 64_191, "", "", PID),
    ] as ISpellEvent[];
    const fight = combatOf(u);
    fight.units[enemy] = makeUnit(enemy, {
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "6770", T0 + priorSapAt, PID, enemy),
        ...(refreshedSapAt === undefined
          ? []
          : [makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, "6770", T0 + refreshedSapAt, PID, enemy)]),
      ],
    });
    fight.units[other] = makeUnit(other);
    const ledger = unitCooldownEntry(u, fight, SPRINT)!;
    const presses = extractOffListPresses([u], fight, fight.endTime).filter((p) => p.spellId === SPRINT);
    return { ledger, presses };
  }

  it("retains the success and removes its exact return from the press line", () => {
    const { ledger, presses } = read();
    expect(ledger.casts[0]).toMatchObject({ timeSeconds: 8.395, timedAtLatest: true });
    expect(presses.map((p) => p.timeSeconds)).toEqual([8.395, 64.191]);
    expect(presses[0]?.cooldownUnpriced).toBe(true);
    expect(presses[0]?.unseen).toBeUndefined();
    expect(presses[1]?.cooldownUnpriced).toBeUndefined();
  });

  it.each([
    ["no preparation loss", { preparation: false }],
    ["Sap applied in the same batch", { priorSapAt: openerMs }],
    ["Sap cast at another target", { sapTo: other }],
    ["Sap has another success already recorded", { secondSapAt: 6_811 }],
    ["another Sap application can back the success", { refreshedSapAt: openerMs + 11 }],
    ["a near-complete double application outside a preparation batch", { fullLength: true, preparation: false }],
    ["a full Sprint alongside a re-stated Sap", { fullLength: true }],
  ] as const)("keeps the logged instant given %s", (_name, options) => {
    const { ledger, presses } = read(options);
    expect(ledger.casts[0]?.timedAtLatest).toBeUndefined();
    expect(presses[0]?.cooldownUnpriced).toBeUndefined();
    expect(presses[0]?.readyAgainAtSeconds).toEqual(expect.any(Number));
  });
});
