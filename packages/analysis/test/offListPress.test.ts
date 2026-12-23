/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitSpec,
  CombatUnitType,
  type IHpEvent,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { emitOffListPressEntries } from "../src/context/timelineSections/offListPress";
import { ensureAnalysisData } from "../src/data/ensure";
import trinketItemIds from "../src/data/trinketItemIds.json";
import { unitCooldownEntry } from "../src/utils/cooldowns";
import {
  extractOffListPresses,
  isOffListPressId,
  isRosterPressId,
  lineStatesPress,
  PRESS_LINE_MIN_CD_SECONDS,
  PRESS_LINE_WHITELIST_IDS,
  PRESS_TARGET_AURA_LEAD_MS,
  pressChainFollowUps,
  pressDuration,
  pressEffectCutShort,
  pressEffectHandoffRow,
  pressLineCaster,
  timeStopHeldSeconds,
} from "../src/utils/offListPress";
import {
  equippedBadgeCount,
  GLADIATOR_BADGE_SPELL_ID,
} from "../src/utils/trinketType";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

it("files the Voracious Heart activation under its DB2 90 s cooldown (#271 N)", () => {
  const spellId = "1297761";
  const start = 1_000_000;
  const unit = makeUnit("rogue", {
    spellCastEvents: [
      makeSpellCastEvent(spellId, start + 1000, "rogue", "Rogue", "rogue"),
    ],
  });
  const combat = {
    startTime: start,
    endTime: start + 30_000,
    units: { rogue: unit },
  } as unknown as AtomicArenaCombat;
  expect(isOffListPressId(spellId)).toBe(true);
  const presses = extractOffListPresses([unit], combat, combat.endTime);
  expect(presses).toEqual([
    expect.objectContaining({ spellId, cooldownSeconds: 90 }),
  ]);
  const lines: string[] = [];
  expect(
    emitOffListPressEntries({
      owner: unit,
      friends: [unit],
      pid: () => "1(Rogue)",
      enemyPid: () => "2(Enemy)",
      entries: [],
      presses,
      addEntry: (_time, line) => {
        if (typeof line !== "string") throw new Error("Expected a press line");
        lines.push(line);
        return true;
      },
    }),
  ).toBe(true);
  expect(lines[0]).toContain("[PRESS]");
  expect(lines[0]).toContain("Voracious Heart of Ula'tek");
});

it.each([
  ["ended", "lasts 1.1s observed"],
  ["full", "lasts 3.8s observed"],
  ["missing", "nominal 4s"],
  ["no aura", "nominal 4s"],
  ["other source", "nominal 4s"],
  ["next application", "nominal 4s"],
] as const)("幽魂步区分同一次光环实测与标称时长（%s）", (kind, expected) => {
  const spellId = "212552";
  const start = 1_000_000;
  const time = start + 72_000;
  const id = "dk";
  const apply = (when: number) =>
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, spellId, when, id, id);
  const remove = (when: number, source = id) =>
    makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, spellId, when, source, id);
  const unit = makeUnit(id, {
    class: CombatUnitClass.DeathKnight,
    spec: CombatUnitSpec.DeathKnight_Frost,
    spellCastEvents: [
      makeSpellCastEvent(spellId, time, id, "Knight", id),
      makeSpellCastEvent("49143", time + 1077, "other", "Other", id),
    ],
    auraEvents: kind === "no aura" ? [] : [
      apply(time),
      ...(kind === "missing" ? [] : [
        ...(kind === "next application" ? [apply(time + 500)] : []),
        remove(time + (kind === "full" ? 3797 : 1076), kind === "other source" ? "other" : id),
      ]),
    ],
  });
  const combat = {
    startTime: start,
    endTime: time + 70_000,
    units: { [id]: unit },
  } as unknown as AtomicArenaCombat;
  const lines: string[] = [];
  emitOffListPressEntries({
    owner: unit,
    friends: [unit],
    pid: () => "1(Knight)",
    enemyPid: () => "2(Other)",
    entries: [],
    presses: extractOffListPresses([unit], combat, combat.endTime),
    addEntry: (_time, line) => {
      if (typeof line !== "string") throw new Error("Expected a press line");
      lines.push(line);
      return true;
    },
  });
  expect(lines[0]).toContain(`Wraith Walk (${expected}, 60s cd, back 2:12)`);
});

describe("Wake of Ashes — Truth's Wake's terminal crit (GH #179)", () => {
  const start = 1_000_000;
  const applied = start + 23;
  const wake = "255937";
  const dot = "403695";
  const removed = LogEvent.SPELL_AURA_REMOVED;
  const application = LogEvent.SPELL_AURA_APPLIED;
  const period = LogEvent.SPELL_PERIODIC_DAMAGE;
  const aura = (event: LogEvent, time: number, target = "enemy") =>
    makeAuraEvent(event, dot, time, "pal", target);
  const tick = (offset: number, target = "enemy"): IHpEvent => {
    const row = makeDamageEvent(applied + offset, 100, target);
    return {
      ...row,
      spellId: dot,
      srcUnitId: "pal",
      crit: true,
      logLine: { ...row.logLine, event: period },
    } as IHpEvent;
  };

  function duration(
    endsAt: number,
    {
      earlyCrit = true,
      absorbed = false,
      roundEnd = Infinity,
      targetExtras = [],
      afterRemoval = [],
      dispelled = false,
      nextPressAt = Infinity,
    }: {
      earlyCrit?: boolean;
      absorbed?: boolean;
      roundEnd?: number;
      targetExtras?: ReturnType<typeof makeAuraEvent>[];
      afterRemoval?: ReturnType<typeof makeAuraEvent>[];
      dispelled?: boolean;
      nextPressAt?: number;
    } = {},
  ) {
    const cast = makeSpellCastEvent(wake, start, "enemy", "Enemy", "pal") as
      ISpellEvent;
    const edge = tick(earlyCrit ? 11_000 : 9_000);
    const caster = makeUnit("pal", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Retribution,
      info: {
        talents: [{ id1: 92686, id2: 114824, count: 1 }],
        pvpTalents: [],
      },
      spellCastEvents: Number.isFinite(nextPressAt)
        ? [cast, makeSpellCastEvent(wake, nextPressAt, "enemy", "Enemy", "pal")]
        : [cast],
      damageOut: [
        ...(earlyCrit ? [tick(3_000)] : []),
        // This copy never extends the selected target's window.
        tick(1_000, "other"),
        ...(absorbed ? [] : [edge]),
      ],
    });
    if (absorbed)
      (caster.missesOut ??= []).push({
        ...edge,
        logLine: { ...edge.logLine, event: LogEvent.SPELL_PERIODIC_MISSED },
        missType: "ABSORB",
        amount: 100,
      });
    const target = makeUnit("enemy", {
      auraEvents: [
        aura(application, applied),
        ...targetExtras,
        aura(removed, applied + endsAt),
        ...afterRemoval,
      ],
      actionIn: dispelled
        ? [
            {
              ...makeSpellCastEvent("527", applied + endsAt, "enemy"),
              logLine: {
                event: LogEvent.SPELL_DISPEL,
                timestamp: applied + endsAt,
              },
              extraSpellId: dot,
            },
          ]
        : [],
    });
    const other = makeUnit("other", {
      auraEvents: [
        aura(application, applied, "other"),
        aura(removed, applied + 11_000, "other"),
      ],
    });
    return pressDuration(
      caster,
      cast,
      [caster, target, other],
      caster.spellCastEvents,
      roundEnd,
    );
  }

  it("keeps an earlier +2 but skips the crit exactly at this copy's expiry (45e12c2b r1)", () => {
    expect(duration(11_000)).toMatchObject({
      durationSeconds: 11,
      unit: { id: "enemy" },
      row: { spellId: dot },
    });
  });

  it("skips a terminal crit at the base expiry (edd32034 r3)", () => {
    expect(duration(9_000, { earlyCrit: false })?.durationSeconds).toBe(9);
  });

  it("credits a fully absorbed edge crit when this copy stays up (fdf73b68 r1)", () => {
    expect(duration(13_000, { absorbed: true })?.durationSeconds).toBe(13);
  });

  it("does not treat a later removal as terminal evidence", () => {
    expect(duration(11_001)?.durationSeconds).toBe(13);
  });

  it("keeps the modeled length without a natural end inside the press's window", () => {
    expect(
      duration(11_000, { roundEnd: applied + 11_000 })?.durationSeconds,
    ).toBe(13);
    expect(
      duration(11_000, { nextPressAt: applied + 11_000 })?.durationSeconds,
    ).toBe(13);
    expect(duration(11_000, { dispelled: true })?.durationSeconds).toBe(13);
  });

  it("does not use a removal after a refresh or before a re-broadcast", () => {
    expect(
      duration(11_000, {
        targetExtras: [aura(LogEvent.SPELL_AURA_REFRESH, applied + 4_000)],
      })?.durationSeconds,
    ).toBe(13);
    expect(
      duration(11_000, {
        afterRemoval: [aura(application, applied + 11_001)],
      })?.durationSeconds,
    ).toBe(13);
  });
});

describe("[PRESS] — which presses (GH #176, user ruling 2026-11-02)", () => {
  it("the threshold is 45 s", () => {
    expect(PRESS_LINE_MIN_CD_SECONDS).toBe(45);
  });
  it("an off-roster 45 s button is the line's; a 30 s one, a trinket and a roster button are not", () => {
    expect(isOffListPressId("190784")).toBe(true); // Divine Steed, 45 s
    expect(isOffListPressId("13877")).toBe(false); // Blade Flurry, 30 s
    expect(isOffListPressId("336126")).toBe(false); // Gladiator's Medallion
    expect(isRosterPressId("642")).toBe(true); // Divine Shield
    expect(isOffListPressId("642")).toBe(false);
  });
  it("a picked button under 45 s is the line's, its other cast ids too; an unpicked 30 s button is not (GH #183)", () => {
    expect(isOffListPressId("586")).toBe(true); // Fade, 30 s, picked
    expect(isOffListPressId("1245412")).toBe(true); // Voidblade
    expect(isOffListPressId("1245483")).toBe(true); // Pierce the Veil, its variant
    expect(isOffListPressId("382411")).toBe(true); // Eternity Surge (Font of Magic)
    expect(isOffListPressId("122")).toBe(false); // Frost Nova, not picked
    expect(PRESS_LINE_WHITELIST_IDS.size).toBe(33);
  });
  it("every picked id is on no roster and passes the press predicate (else the pick is moot)", () => {
    for (const id of PRESS_LINE_WHITELIST_IDS) {
      expect(isRosterPressId(id), id).toBe(false);
      expect(isOffListPressId(id), id).toBe(true);
    }
  });
});

describe("[PRESS] — a press logged under its button's alias (GH #225 B6, pipeline T375)", () => {
  const PID = "player-1";
  const T0 = 1_000_000;
  const warrior = () =>
    makeUnit(PID, {
      class: CombatUnitClass.Warrior,
      spec: CombatUnitSpec.Warrior_Arms,
      info: { talents: [], pvpTalents: [] },
      // Heroic Leap: the log writes the press as 52174, never as 6544
      spellCastEvents: [makeSpellCastEvent("52174", T0 + 20_000, "")],
    } as any);
  const combatOf = (u: any) =>
    ({
      startTime: T0,
      endTime: T0 + 120_000,
      units: { [PID]: u },
    }) as unknown as AtomicArenaCombat;

  it("52174 has no cooldown row of its own and is decided on the 6544 button", () => {
    expect(isOffListPressId("6544")).toBe(true);
    expect(isOffListPressId("52174")).toBe(true);
  });
  it("the leap prints one press with the button's 45 s", () => {
    const u = warrior();
    const presses = extractOffListPresses([u], combatOf(u), T0 + 120_000);
    expect(
      presses.map((p) => [p.spellId, p.timeSeconds, p.cooldownSeconds]),
    ).toEqual([["52174", 20, 45]]);
  });
});

// codex 85-tk-L7-T375-1 #11: a Time Spiral echo of a leap logged as 52174
// is asked under the 6544 button the free-press table keys
it("[PRESS] B6:52174 的 Time Spiral 回声不是第二次按键", () => {
  const PID = "player-1";
  const T0 = 1_000_000;
  const u = makeUnit(PID, {
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Arms,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: [
      makeSpellCastEvent("52174", T0 + 10_000, ""),
      makeSpellCastEvent("52174", T0 + 40_000, ""),
      makeSpellCastEvent("52174", T0 + 40_258, ""),
    ],
    auraEvents: [
      {
        // the aura goes at the press; the row is written at the landing
        // (pipeline T424)
        logLine: { event: LogEvent.SPELL_AURA_REMOVED, timestamp: T0 + 39_400 },
        timestamp: T0 + 39_400,
        spellId: "375258",
        spellName: "Time Spiral",
        destUnitId: PID,
      },
    ],
  } as any);
  const combat = {
    startTime: T0,
    endTime: T0 + 120_000,
    units: { [PID]: u },
  } as unknown as AtomicArenaCombat;
  const presses = extractOffListPresses([u], combat, T0 + 120_000);
  // pipeline T510: the free leap is stated at its press, the aura's REMOVED
  // (39.4 s, line 0:39), not at its landing row (40.0 s)
  expect(presses.map((p) => p.timeSeconds)).toEqual([10, 39.4]);
  // the ledger prices the landing as the free press: it stands on the first
  // leap's cooldown, 10 s + 45 s (codex 85-tk-L1-T424-1 #4: with the ledger
  // alone back on the row-first pairing the line read a paid press, back 1:25)
  expect(presses.map((p) => [p.free ?? false, p.readyAgainAtSeconds])).toEqual([
    [false, 55],
    [true, 55],
  ]);
});

describe("[PRESS] — does a line already state the press", () => {
  it("reads the caster from (by N), N's, [YOU], or the first unit", () => {
    expect(
      pressLineCaster(
        "[CC ON TEAM]   1(AWarrior) ← Sap (by 4(ORogue))",
        "Sap",
        "1",
      ),
    ).toBe("4");
    expect(
      pressLineCaster(
        "[KICK]   4(ORogue) interrupted 2(AMage)'s Arcane Surge",
        "Arcane Surge",
        "1",
      ),
    ).toBe("2");
    expect(
      pressLineCaster(
        "[YOU] [PRESS]   Gladiator's Badge (60s cd)",
        "Gladiator's Badge",
        "1",
      ),
    ).toBe("1");
    expect(
      pressLineCaster(
        "[TEAM] [CD]   2(AMage) (Arcane Mage): Mass Invisibility",
        "Mass Invisibility",
        "1",
      ),
    ).toBe("2");
  });
  it("ruling R228: a [CC AVOIDED?] line never stands in for a [PRESS] line (it carries no cooldown or back time)", () => {
    const avoided =
      "[CC AVOIDED?]   1(HPaladin): Sigil of Misery (by 6(HDHunter)) did not land; Divine Steed (own) active";
    expect(lineStatesPress(avoided, "Sigil of Misery", "6", "1")).toBe(false);
    expect(lineStatesPress(avoided, "Divine Steed", "1", "1")).toBe(false);
  });
  it("a press tag naming the spell for that caster states it; another caster's or a damage line does not", () => {
    const team = "[TEAM] [CD]   2(AMage) (Arcane Mage): Mirror Image";
    expect(lineStatesPress(team, "Mirror Image", "2", "1")).toBe(true);
    expect(lineStatesPress(team, "Mirror Image", "3", "1")).toBe(false);
    expect(
      lineStatesPress(
        "[STATE]   friends 2(AMage):90 Mirror Image",
        "Mirror Image",
        "2",
        "1",
      ),
    ).toBe(false);
    expect(
      lineStatesPress(
        "[PRESS]   4(ORogue) (Outlaw Rogue): Sprint (60s cd)",
        "Sprint",
        "4",
        "1",
      ),
    ).toBe(true);
  });
  // pipeline T119 (coordinator ruling): a passive / side-effect part of a
  // [MINOR DISPELS] line carries none of the press's facts — the [PRESS]
  // line keeps its cooldown numbers; a deliberate part (`×N (m:ss …)`)
  // states the press
  it("a [MINOR DISPELS] line states a press only through a deliberate part", () => {
    const L = (body: string) =>
      `[MINOR DISPELS]   3(PEvoker): ${body} (low-priority, folded)`;
    expect(
      lineStatesPress(
        L("Rescue (side effect of the cast)"),
        "Rescue",
        "3",
        "1",
      ),
    ).toBe(false);
    expect(
      lineStatesPress(
        L("Cauterizing Flame (passive) x2"),
        "Cauterizing Flame",
        "3",
        "1",
      ),
    ).toBe(false);
    expect(
      lineStatesPress(
        L(
          "Cauterizing Flame ×1 (1:15 Bleeding), Rescue (side effect of the cast)",
        ),
        "Cauterizing Flame",
        "3",
        "1",
      ),
    ).toBe(true);
    expect(
      lineStatesPress(
        L(
          "Cauterizing Flame ×1 (1:15 Bleeding), Rescue (side effect of the cast)",
        ),
        "Rescue",
        "3",
        "1",
      ),
    ).toBe(false);
  });
});

describe("a reset between two presses keeps both (Ace Up Your Sleeve, GH #176)", () => {
  const PID = "player-1";
  const T0 = 1_000_000;
  const energize = (spellId: string, atMs: number) => ({
    logLine: {
      event: LogEvent.SPELL_ENERGIZE,
      timestamp: T0 + atMs,
      parameters: [],
    },
    timestamp: T0 + atMs,
    spellId,
    srcUnitId: PID,
    destUnitId: PID,
  });
  const rogue = (actionOut: any[]) =>
    makeUnit(PID, {
      class: CombatUnitClass.Rogue,
      spec: CombatUnitSpec.Rogue_Outlaw,
      // Ace Up Your Sleeve: node 90668
      info: { talents: [{ id1: 90668, id2: 0, count: 2 }], pvpTalents: [] },
      spellCastEvents: [
        makeSpellCastEvent("315341", T0 + 20_000, "e"),
        makeSpellCastEvent("315341", T0 + 20_800, "e"),
      ],
      actionOut,
    });
  const combatOf = (u: any) =>
    ({
      startTime: T0,
      endTime: T0 + 120_000,
      units: { [PID]: u },
    }) as unknown as AtomicArenaCombat;

  it("the proc's energize on the first press: both presses count, the first is ready again at once", () => {
    const u = rogue([energize("394120", 20_000)]);
    const entry = unitCooldownEntry(u, combatOf(u), "315341")!;
    expect(entry.casts.map((c) => c.timeSeconds)).toEqual([20, 20.8]);
    const presses = extractOffListPresses([u], combatOf(u), T0 + 120_000);
    expect(presses.map((p) => [p.timeSeconds, p.readyAgainAtSeconds])).toEqual([
      [20, 20],
      [20.8, 65.8],
    ]);
  });
  it("no proc: the two rows 0.8 s apart are one press", () => {
    const u = rogue([]);
    const entry = unitCooldownEntry(u, combatOf(u), "315341")!;
    expect(entry.casts.map((c) => c.timeSeconds)).toEqual([20]);
  });
});

describe("two Gladiator's Badges — two items, a cooldown each (GH #176)", () => {
  const PID = "player-2";
  const T0 = 2_000_000;
  const badges = trinketItemIds.badgeItemIds;
  const eq = (slot12: string, slot13: string) =>
    Array.from({ length: 16 }, (_, i) => ({
      id: i === 12 ? slot12 : i === 13 ? slot13 : "0",
      ilvl: 0,
      enchants: [],
      bonuses: [],
      gems: [],
    }));
  const unit = (equipment: any[], pressS: number[]) =>
    makeUnit(PID, {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Retribution,
      info: { talents: [], pvpTalents: [], equipment },
      spellCastEvents: pressS.map((s) =>
        makeSpellCastEvent(GLADIATOR_BADGE_SPELL_ID, T0 + s * 1000, ""),
      ),
    } as any);
  const combatOf = (u: any) =>
    ({
      startTime: T0,
      endTime: T0 + 300_000,
      units: { [PID]: u },
    }) as unknown as AtomicArenaCombat;

  it("reads the badges off the trinket slots", () => {
    expect(equippedBadgeCount(unit(eq(badges[0]!, badges[1]!), []))).toBe(2);
    expect(equippedBadgeCount(unit(eq(badges[0]!, "1"), []))).toBe(1);
    expect(equippedBadgeCount(unit([], []))).toBe(0);
  });

  it("alternating presses 30 s apart: each back when either badge is", () => {
    const u = unit(eq(badges[0]!, badges[1]!), [10, 40, 75]);
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(
      presses.map((p) => [p.timeSeconds, p.readyAgainAtSeconds, p.equipped]),
    ).toEqual([
      [10, 10, 2], // the other badge in hand
      [40, 70, 2], // both out: the first is back at 70
      [75, 100, 2], // took the first (back at 70); the second back at 100
    ]);
  });

  it("one badge: the plain 60 s", () => {
    const u = unit(eq(badges[0]!, "1"), [10, 75]);
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(presses.map((p) => [p.readyAgainAtSeconds, p.equipped])).toEqual([
      [70, undefined],
      [135, undefined],
    ]);
  });
});

describe("[PRESS] lasts — a window the press's effect took over from (T284)", () => {
  const T = 1_000_000;
  const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REMOVED: REMOVED } = LogEvent;
  // the log's own shape (52816a5f lines 4858–4889): the window on the
  // rogue and on its target, removed together when the rogue's next hit
  // consumes it
  const tricks = (windowEndsMs: number | undefined) => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const rogRows = [makeAuraEvent(APPLIED, "57934", T, "rog", "rog", "BUFF")];
    if (windowEndsMs !== undefined)
      rogRows.push(
        makeAuraEvent(REMOVED, "57934", T + windowEndsMs, "rog", "rog", "BUFF"),
      );
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: rogRows,
    });
    const rows = [makeAuraEvent(APPLIED, "57934", T, "rog", "hun", "BUFF")];
    if (windowEndsMs !== undefined)
      rows.push(
        makeAuraEvent(REMOVED, "57934", T + windowEndsMs, "rog", "hun", "BUFF"),
        makeAuraEvent(
          APPLIED,
          "221630",
          T + windowEndsMs + 10,
          "rog",
          "hun",
          "BUFF",
        ),
      );
    const hun = makeUnit("hun", { auraEvents: rows });
    return pressDuration(rog, cast as any, [rog, hun], rog.spellCastEvents);
  };

  it("Tricks of the Trade: the 57934 window closed by the rogue's next hit hands off to 221630's 10 s (52816a5f r5)", () => {
    const d = tricks(627);
    expect(d?.row.spellId).toBe("221630");
    expect(d?.durationSeconds).toBe(10);
  });

  it("a window that ran its length keeps it", () => {
    expect(tricks(undefined)?.durationSeconds).toBe(30);
  });

  // the window on the hunter closed at 627 ms; `extra` adds rows
  const tricksWith = (extra: any[], roundEndAtMs = Infinity) => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 627, "rog", "rog", "BUFF"),
      ],
    });
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "hun", "BUFF"),
        ...extra,
        makeAuraEvent(REMOVED, "57934", T + 627, "rog", "hun", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 637, "rog", "hun", "BUFF"),
      ].sort((a, b) => a.timestamp - b.timestamp),
    });
    return pressDuration(
      rog,
      cast as any,
      [rog, hun],
      rog.spellCastEvents,
      roundEndAtMs,
    );
  };

  it("a re-broadcast is one aura: the window is read from its own application (codex 85-tk-L5-T284-1b #2, Halo)", () => {
    const rebroadcast = makeAuraEvent(
      APPLIED,
      "57934",
      T + 351,
      "rog",
      "hun",
      "BUFF",
    );
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 350, "rog", "hun", "BUFF"),
        rebroadcast,
        makeAuraEvent(REMOVED, "57934", T + 29_900, "rog", "hun", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 29_910, "rog", "hun", "BUFF"),
      ],
    });
    expect(
      pressEffectHandoffRow(
        { id: "rog" },
        hun,
        "57934",
        rebroadcast as any,
        30,
      ),
    ).toBeUndefined();
  });

  // T463 (wide own-102126_220755 r15 6:28): the HoT 355941 ended 36 ms
  // before the next breath's 355936 empower aura, logged 2 ms ahead of that
  // breath's SUCCESS — the next press's row, no successor of this one
  it("an aura logged in the next press's lead is that press's: a Dream Breath HoT hands off to nothing (T463)", () => {
    const NEXT = T + 18_402;
    const hot = makeAuraEvent(APPLIED, "355941", T + 360, "evo", "evo", "BUFF");
    const evo = makeUnit("evo", {
      auraEvents: [
        makeAuraEvent(APPLIED, "355936", T - 1, "evo", "evo", "BUFF"),
        makeAuraEvent(REMOVED, "355936", T + 359, "evo", "evo", "BUFF"),
        hot,
        makeAuraEvent(REMOVED, "355941", T + 18_364, "evo", "evo", "BUFF"),
        makeAuraEvent(APPLIED, "355936", NEXT - 2, "evo", "evo", "BUFF"),
        makeAuraEvent(REMOVED, "355936", NEXT + 364, "evo", "evo", "BUFF"),
      ],
    });
    const handoff = (nextPressMs?: number) =>
      pressEffectHandoffRow(
        { id: "evo" },
        evo,
        "355936",
        hot as any,
        22,
        NEXT,
        [evo],
        T,
        nextPressMs,
      );
    // bounded by the next press's cast row alone, its aura 2 ms ahead reads
    // as this press's successor
    expect(handoff()?.row.spellId).toBe("355936");
    expect(handoff(NEXT)).toBeUndefined();
  });

  // codex 85-tk-L3-T463-1: only the cast's own aura is the next press's —
  // the effect that takes over as the window closes inside that lead stays
  it("an effect aura in the next press's lead is still the hand-off: Tricks recast at +30.000 s (codex 85-tk-L3-T463-1)", () => {
    const NEXT = T + 30_000;
    const window = makeAuraEvent(
      APPLIED,
      "57934",
      T + 149,
      "rog",
      "hun",
      "BUFF",
    );
    const hun = makeUnit("hun", {
      auraEvents: [
        window,
        makeAuraEvent(REMOVED, "57934", T + 29_850, "rog", "hun", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 29_851, "rog", "hun", "BUFF"),
      ],
    });
    expect(
      pressEffectHandoffRow(
        { id: "rog" },
        hun,
        "57934",
        window as any,
        30,
        NEXT,
        [hun],
        T,
        NEXT,
      )?.row.spellId,
    ).toBe("221630");
  });

  it("the window closes on the rogue's own copy while the target's runs its 30 s (codex 85-tk-L5-T284-1c #2, a38e62d8 r0)", () => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 2, "rog", "rog", "BUFF"),
      ],
    });
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "hun", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 3, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "221630", T + 9_966, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 29_966, "rog", "hun", "BUFF"),
      ],
    });
    const d = pressDuration(rog, cast as any, [rog, hun], rog.spellCastEvents);
    expect(d?.unit.id).toBe("hun");
    expect(d?.row.spellId).toBe("221630");
    expect(d?.durationSeconds).toBe(10);
  });

  it("the rogue's copy applied 6 ms ahead of the cast row still closes the window (codex 85-tk-L5-T284-1d #1, e9306c04 r3)", () => {
    const rogApplied = makeAuraEvent(
      APPLIED,
      "57934",
      T - 6,
      "rog",
      "rog",
      "BUFF",
    );
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: [
        rogApplied,
        makeAuraEvent(REMOVED, "57934", T + 5, "rog", "rog", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 19, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "221630", T + 10_019, "rog", "rog", "BUFF"),
      ],
    });
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "hun", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 19, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "221630", T + 10_019, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 30_000, "rog", "hun", "BUFF"),
      ],
    });
    const d = pressDuration(rog, cast as any, [rog, hun], rog.spellCastEvents);
    expect(d?.row.spellId).toBe("221630");
    expect(d?.durationSeconds).toBe(10);
  });

  it("a successor logged in the window's own millisecond, after it, is the hand-off (codex 85-tk-L5-T284-1d #2, f156e7ac r0)", () => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 1, "rog", "rog", "BUFF"),
      ],
    });
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T + 1, "rog", "hun", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 1, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "221630", T + 10_041, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 30_001, "rog", "hun", "BUFF"),
      ],
    });
    const d = pressDuration(rog, cast as any, [rog, hun], rog.spellCastEvents);
    expect(d?.unit.id).toBe("hun");
    expect(d?.row.spellId).toBe("221630");
    expect(d?.durationSeconds).toBe(10);
  });

  it("the successor on the rogue only, both windows closed in one instant (codex 85-tk-L5-T284-1e #1, 6e3bcedf r2)", () => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "rog", "BUFF"),
        // the log's own order: the successor ahead of the windows' REMOVED
        // in their millisecond (codex 85-tk-L5-T284-1g #1)
        makeAuraEvent(APPLIED, "221630", T + 330, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 330, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "221630", T + 10_334, "rog", "rog", "BUFF"),
      ],
    });
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 330, "rog", "hun", "BUFF"),
      ],
    });
    const d = pressDuration(rog, cast as any, [rog, hun], rog.spellCastEvents);
    expect(d?.unit.id).toBe("rog");
    expect(d?.row.spellId).toBe("221630");
    expect(d?.durationSeconds).toBe(10);
  });

  it("an aura put up beside the window is no successor (605 cover 39-17-343: Berserker Shout keeps lasts 6s)", () => {
    const cast = makeSpellCastEvent("384100", T, "war", "War", "war", "War");
    const war = makeUnit("war", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "384100", T, "war", "war", "BUFF"),
        makeAuraEvent(APPLIED, "384102", T, "war", "war", "BUFF"),
        makeAuraEvent(REMOVED, "384100", T + 70, "war", "war", "BUFF"),
        makeAuraEvent(REMOVED, "384102", T + 70, "war", "war", "BUFF"),
      ],
    });
    const row = war.auraEvents[0];
    expect(
      pressEffectHandoffRow({ id: "war" }, war, "384100", row as any, 6),
    ).toBeUndefined();
  });

  it("a DoT put up while the stun still ran is no successor of another copy's early break (codex 85-tk-L5-T284-1h, a1cc7584 r1: Wake of Ashes keeps lasts 5s)", () => {
    const cast = makeSpellCastEvent("255937", T, "petb", "PetB", "pal", "Pal");
    const pal = makeUnit("pal", { spellCastEvents: [cast] });
    const petB = makeUnit("petb", {
      auraEvents: [
        makeAuraEvent(APPLIED, "255941", T, "pal", "petb", "DEBUFF"),
        makeAuraEvent(APPLIED, "403695", T + 18, "pal", "petb", "DEBUFF"),
        makeAuraEvent(REMOVED, "255941", T + 5_004, "pal", "petb", "DEBUFF"),
      ],
    });
    const petA = makeUnit("peta", {
      auraEvents: [
        makeAuraEvent(APPLIED, "255941", T, "pal", "peta", "DEBUFF"),
        makeAuraEvent(APPLIED, "403695", T + 18, "pal", "peta", "DEBUFF"),
        makeAuraEvent(REMOVED, "255941", T + 147, "pal", "peta", "DEBUFF"),
      ],
    });
    const row = petB.auraEvents[0];
    expect(
      pressEffectHandoffRow(
        { id: "pal" },
        petB,
        "255937",
        row as any,
        5,
        Infinity,
        [pal, petB, petA],
      ),
    ).toBeUndefined();
  });

  it("the successor 1 ms ahead of both windows' REMOVED is the hand-off (codex 85-tk-L5-T284-1i #1, 11475755 r1)", () => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "rog", "BUFF"),
        makeAuraEvent(APPLIED, "59628", T + 292, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 293, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "59628", T + 10_302, "rog", "rog", "BUFF"),
      ],
    });
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 293, "rog", "hun", "BUFF"),
      ],
    });
    const d = pressDuration(rog, cast as any, [rog, hun], rog.spellCastEvents);
    expect(d?.row.spellId).toBe("59628");
    expect(d?.durationSeconds).toBe(10);
  });

  it("other units' stuns broken as the DoT lands on the target close nothing (codex 85-tk-L5-T284-1i #2, a8b818af r5)", () => {
    const cast = makeSpellCastEvent("255937", T, "pet", "Pet", "pal", "Pal");
    const pal = makeUnit("pal", { spellCastEvents: [cast] });
    const pet = makeUnit("pet", {
      auraEvents: [
        makeAuraEvent(APPLIED, "255941", T, "pal", "pet", "DEBUFF"),
        makeAuraEvent(APPLIED, "403695", T + 18, "pal", "pet", "DEBUFF"),
        makeAuraEvent(REMOVED, "255941", T + 4_975, "pal", "pet", "DEBUFF"),
      ],
    });
    const guards = ["g1", "g2"].map((id) =>
      makeUnit(id, {
        auraEvents: [
          makeAuraEvent(APPLIED, "255941", T, "pal", id, "DEBUFF"),
          makeAuraEvent(REMOVED, "255941", T + 18, "pal", id, "DEBUFF"),
        ],
      }),
    );
    expect(
      pressEffectHandoffRow(
        { id: "pal" },
        pet,
        "255937",
        pet.auraEvents[0] as any,
        5,
        Infinity,
        [pal, pet, ...guards],
      ),
    ).toBeUndefined();
  });

  it("the target's window closed and the successor followed on it, the rogue's copy with no logged REMOVED (codex 85-tk-L5-T284-1j, d1553082 r0)", () => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: [makeAuraEvent(APPLIED, "57934", T, "rog", "rog", "BUFF")],
    });
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 1_601, "rog", "hun", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 1_622, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "221630", T + 11_630, "rog", "hun", "BUFF"),
      ],
    });
    const d = pressDuration(rog, cast as any, [rog, hun], rog.spellCastEvents);
    expect(d?.row.spellId).toBe("221630");
    expect(d?.durationSeconds).toBe(10);
  });

  it("a guardian whose stun broke and then took the DoT in its millisecond: the DoT logged first is no successor (Wake of Ashes)", () => {
    const cast = makeSpellCastEvent("255937", T, "pet", "Pet", "pal", "Pal");
    const pal = makeUnit("pal", { spellCastEvents: [cast] });
    const pet = makeUnit("pet", {
      auraEvents: [
        makeAuraEvent(APPLIED, "255941", T, "pal", "pet", "DEBUFF"),
        makeAuraEvent(REMOVED, "255941", T + 4_975, "pal", "pet", "DEBUFF"),
      ],
    });
    const dot = makeAuraEvent(APPLIED, "403695", T + 18, "pal", "g1", "DEBUFF");
    const broke = makeAuraEvent(
      REMOVED,
      "255941",
      T + 18,
      "pal",
      "g1",
      "DEBUFF",
    );
    (dot as any).logLine.lineIndex = 10;
    (broke as any).logLine.lineIndex = 11;
    const g1 = makeUnit("g1", {
      auraEvents: [
        makeAuraEvent(APPLIED, "255941", T, "pal", "g1", "DEBUFF"),
        dot,
        broke,
      ],
    });
    expect(
      pressEffectHandoffRow(
        { id: "pal" },
        pet,
        "255937",
        pet.auraEvents[0] as any,
        5,
        Infinity,
        [pal, pet, g1],
      ),
    ).toBeUndefined();
  });

  it("neither window's REMOVED logged: the successor the rogue laid is the hand-off (codex 85-tk-L5-T284-1l #1, 9e8824f1 r0)", () => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: [
        // an earlier press's effect, the round before this window
        makeAuraEvent(APPLIED, "221630", T - 43_000, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "221630", T - 33_000, "rog", "rog", "BUFF"),
        makeAuraEvent(APPLIED, "57934", T, "rog", "rog", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 620, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "221630", T + 6_591, "rog", "rog", "BUFF"),
      ],
    });
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "hun", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 827, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "221630", T + 6_623, "rog", "hun", "BUFF"),
      ],
    });
    const d = pressDuration(
      rog,
      cast as any,
      [rog, hun],
      rog.spellCastEvents,
      T + 31_505,
    );
    expect(d?.row.spellId).toBe("221630");
    expect(d?.durationSeconds).toBe(10);
  });

  it("the target's window REMOVED, the rogue's never, its 59628 shown by a resync: the hand-off (codex 85-tk-L5-T284-1m, 897840ab r0)", () => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const resync = ["1001", "1002", "1003", "1004", "1005", "59628"].map((id) =>
      makeAuraEvent(APPLIED, id, T + 6_123, "rog", "rog", "BUFF"),
    );
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "rog", "BUFF"),
        ...resync,
      ],
    });
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 5_510, "rog", "hun", "BUFF"),
      ],
    });
    const d = pressDuration(rog, cast as any, [rog, hun], rog.spellCastEvents);
    expect(d?.row.spellId).toBe("59628");
    expect(d?.durationSeconds).toBe(10);
  });

  it("no REMOVED logged and an aura laid with the press: no hand-off (Wake of Ashes' DoT)", () => {
    const cast = makeSpellCastEvent("255937", T, "pet", "Pet", "pal", "Pal");
    const pal = makeUnit("pal", { spellCastEvents: [cast] });
    const pet = makeUnit("pet", {
      auraEvents: [
        makeAuraEvent(APPLIED, "255941", T, "pal", "pet", "DEBUFF"),
        makeAuraEvent(APPLIED, "403695", T + 18, "pal", "pet", "DEBUFF"),
      ],
    });
    expect(
      pressEffectHandoffRow(
        { id: "pal" },
        pet,
        "255937",
        pet.auraEvents[0] as any,
        5,
        Infinity,
        [pal, pet],
      ),
    ).toBeUndefined();
  });

  it("no hand-off past the round's end (codex 85-tk-L5-T284-1 #2)", () => {
    expect(tricksWith([], T + 300)?.durationSeconds).toBe(30);
  });

  it("an aura the caster was already re-laying while the window ran is no hand-off (codex 85-tk-L5-T284-1 #2: Holy Bulwark's 2 s shield)", () => {
    const relaid = makeAuraEvent(
      APPLIED,
      "221630",
      T + 100,
      "rog",
      "hun",
      "BUFF",
    );
    expect(tricksWith([relaid])?.durationSeconds).toBe(30);
  });

  it("two holders handed off: a cut on one is no single-holder cut (codex 85-tk-L5-T284-1 #6)", () => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const own = (u: string) => [
      makeAuraEvent(APPLIED, "57934", T, "rog", u, "BUFF"),
      makeAuraEvent(REMOVED, "57934", T + 627, "rog", u, "BUFF"),
      makeAuraEvent(APPLIED, "221630", T + 630, "rog", u, "BUFF"),
    ];
    const rog = makeUnit("rog", {
      spellCastEvents: [cast],
      auraEvents: own("rog"),
    });
    const hun = makeUnit("hun", {
      auraEvents: [
        ...own("hun"),
        makeAuraEvent(
          LogEvent.SPELL_AURA_BROKEN,
          "221630",
          T + 3000,
          "rog",
          "hun",
          "BUFF",
        ),
      ],
    });
    const d = pressDuration(rog, cast as any, [rog, hun], rog.spellCastEvents);
    expect(d?.row.spellId).toBe("221630");
    expect(
      pressEffectCutShort(
        d!,
        rog,
        cast as any,
        [rog, hun],
        rog.spellCastEvents,
      ),
    ).toBeUndefined();
  });
});

describe("[PRESS] lasts — an effect that is a series of auras (pipeline T40)", () => {
  const T = 1_000_000;
  const { SPELL_AURA_APPLIED: APPLIED } = LogEvent;

  it("Chimaeral Sting: Scorpid → Spider → Viper, 3 + 3 + 3 s on the first venom's row", () => {
    const cast = makeSpellCastEvent("356719", T, "foe", "Foe", "hun", "Hun");
    const hun = makeUnit("hun", { spellCastEvents: [cast] });
    const row = makeAuraEvent(
      APPLIED,
      "356723",
      T + 150,
      "hun",
      "foe",
      "DEBUFF",
    );
    const foe = makeUnit("foe", { auraEvents: [row] });
    const d = pressDuration(hun, cast as any, [hun, foe], hun.spellCastEvents);
    expect(d?.row).toBe(row);
    expect(d?.durationSeconds).toBe(9);
  });

  it("Aspect of the Cheetah: 3 s, then its second phase's 9 s", () => {
    const cast = makeSpellCastEvent("186257", T, "hun", "Hun", "hun", "Hun");
    const hun = makeUnit("hun", {
      spellCastEvents: [cast],
      auraEvents: [makeAuraEvent(APPLIED, "186257", T, "hun", "hun", "BUFF")],
    });
    expect(
      pressDuration(hun, cast as any, [hun], hun.spellCastEvents)
        ?.durationSeconds,
    ).toBe(12);
  });
});

describe("[PRESS] lasts — a series' follow-ups at their own reading (codex 85-tk-G-T40-1)", () => {
  const T = 1_000_000;
  const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REMOVED: REMOVED } = LogEvent;
  const ROAR = "406971";

  it("#1 Aspect of the Fox: the second phase runs 13 s for its holder, 9 s without", () => {
    const cast = makeSpellCastEvent("186257", T, "hun", "Hun", "hun", "Hun");
    const hunter = (pvpTalents: string[]) =>
      makeUnit("hun", {
        spec: CombatUnitSpec.Hunter_Marksmanship,
        info: { talents: [], pvpTalents } as any,
        spellCastEvents: [cast],
        auraEvents: [makeAuraEvent(APPLIED, "186257", T, "hun", "hun", "BUFF")],
      });
    const lasts = (u: ReturnType<typeof hunter>) =>
      pressDuration(u, cast as any, [u], u.spellCastEvents)?.durationSeconds;
    expect(lasts(hunter(["1219162"]))).toBe(16);
    expect(lasts(hunter([]))).toBe(12);
  });

  it("#2 a Roar still up when Spider Venom lands and gone before Viper: 3.9 + 3.9 + 3", () => {
    const cast = makeSpellCastEvent("356719", T, "foe", "Foe", "hun", "Hun");
    const hun = makeUnit("hun", { spellCastEvents: [cast] });
    const venom = (id: string, event: string, ms: number) =>
      makeAuraEvent(event as never, id, T + ms, "hun", "foe", "DEBUFF");
    const head = venom("356723", APPLIED, 150);
    const spider = venom("356727", APPLIED, 4050);
    const viper = venom("356730", APPLIED, 7950);
    const foe = makeUnit("foe", {
      auraEvents: [
        makeAuraEvent(APPLIED, ROAR, T - 1000, "evo", "foe", "DEBUFF"),
        head,
        venom("356723", REMOVED, 4050),
        spider,
        makeAuraEvent(REMOVED, ROAR, T + 5000, "evo", "foe", "DEBUFF"),
        venom("356727", REMOVED, 7950),
        viper,
      ],
    });
    const d = pressDuration(hun, cast as any, [hun, foe], hun.spellCastEvents);
    expect(d?.followUps.map((f) => f.applied)).toEqual([spider, viper]);
    expect(d?.durationSeconds).toBeCloseTo(3.9 + 3.9 + 3, 5);
  });

  it("#2 a follow-up the log does not show runs its plain length, and none after it has a row", () => {
    const cast = makeSpellCastEvent("356719", T, "foe", "Foe", "hun", "Hun");
    const hun = makeUnit("hun", { spellCastEvents: [cast] });
    const head = makeAuraEvent(APPLIED, "356723", T, "hun", "foe", "DEBUFF");
    // a Viper Venom of another hunter is not this series'
    const stray = makeAuraEvent(
      APPLIED,
      "356730",
      T + 500,
      "hun2",
      "foe",
      "DEBUFF",
    );
    const foe = makeUnit("foe", { auraEvents: [head, stray] });
    expect(pressChainFollowUps(hun, foe, head as never)).toEqual([
      { spellId: "356727", source: hun },
      { spellId: "356730", source: hun },
    ]);
    expect(
      pressDuration(hun, cast as any, [hun, foe], hun.spellCastEvents)
        ?.durationSeconds,
    ).toBe(9);
  });

  // codex 85-tk-G-T40-1 #3, re-read by pipeline T194 (GH #218 3.6): the
  // ally's copy heads a series of the ALLY's own aura, 3 + 9 s. It is the
  // press's length only when the hunter has no row of its own.
  const allyCopy = (ownRowAheadMs: number | undefined) => {
    const cast = makeSpellCastEvent("186257", T, "hun", "Hun", "hun", "Hun");
    const own =
      ownRowAheadMs === undefined
        ? undefined
        : makeAuraEvent(
            APPLIED,
            "186257",
            T - ownRowAheadMs,
            "hun",
            "hun",
            "BUFF",
          );
    const hun = makeUnit("hun", {
      spec: CombatUnitSpec.Hunter_Marksmanship,
      // Aspect of the Fox: +4 s on the hunter's own second phase
      info: { talents: [], pvpTalents: ["1219162"] } as any,
      spellCastEvents: [cast],
      auraEvents: own ? [own] : [],
    });
    const head = makeAuraEvent(APPLIED, "356781", T, "hun", "ally", "BUFF");
    const second = makeAuraEvent(
      APPLIED,
      "186258",
      T + 3000,
      "ally",
      "ally",
      "BUFF",
    );
    const ally = makeUnit("ally", {
      auraEvents: [
        head,
        makeAuraEvent(REMOVED, "356781", T + 3000, "hun", "ally", "BUFF"),
        second,
      ],
    });
    return {
      d: pressDuration(hun, cast as any, [hun, ally], hun.spellCastEvents),
      own,
      head,
      ally,
      second,
    };
  };

  it("#3 the hunter's own row, logged ahead of the cast row, is the press's: 3 + 13 s with Aspect of the Fox", () => {
    // 605 capture: 22 press facts printed the ally copy's 12 s for a hunter
    // whose own series ran 16 s
    const { d, own } = allyCopy(2);
    expect(d?.row).toBe(own);
    expect(d?.durationSeconds).toBe(16);
  });

  it("#3 with no row of the hunter's own, the ally's copy stands: its second phase is the ally's aura", () => {
    const { d, head, ally, second } = allyCopy(undefined);
    expect(d?.row).toBe(head);
    expect(d?.followUps).toEqual([
      { spellId: "186258", source: ally, applied: second },
    ]);
    // the ally holds no Aspect of the Fox: 3 + 9
    expect(d?.durationSeconds).toBe(12);
  });
});

describe("[PRESS] lasts — a series' rows are its own (codex 85-tk-G-T40-1b)", () => {
  const T = 1_000_000;
  const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REMOVED: REMOVED } = LogEvent;
  const TIME_STOP = "378441";

  it("#1 a Time Stop in the second phase holds that phase", () => {
    const cast = makeSpellCastEvent("186257", T, "hun", "Hun", "hun", "Hun");
    const self = (event: string, id: string, ms: number, src = "hun") =>
      makeAuraEvent(event as never, id, T + ms, src, "hun", "BUFF");
    const hun = makeUnit("hun", {
      spellCastEvents: [cast],
      auraEvents: [
        self(APPLIED, "186257", 0),
        self(REMOVED, "186257", 3000),
        self(APPLIED, "186258", 3000),
        self(APPLIED, TIME_STOP, 5000, "evo"),
        self(REMOVED, TIME_STOP, 10000, "evo"),
      ],
    });
    expect(
      pressDuration(hun, cast as any, [hun], hun.spellCastEvents)
        ?.durationSeconds,
    ).toBe(3 + 9 + 5);
    // …one of the round's own. The round over at 4 s, that Time Stop is a
    // row of what came after: it holds nothing of this press (codex
    // 85-tk-G-T40-1c #1: `lasts 12s` became 17s)
    expect(
      pressDuration(hun, cast as any, [hun], hun.spellCastEvents, T + 4000)
        ?.durationSeconds,
    ).toBe(3 + 9);
  });

  it("#2 a follow-up row after the round's end is not read", () => {
    const ROAR = "372048";
    const cast = makeSpellCastEvent("356719", T, "foe", "Foe", "hun", "Hun");
    const hun = makeUnit("hun", { spellCastEvents: [cast] });
    const venom = (id: string, event: string, ms: number) =>
      makeAuraEvent(event as never, id, T + ms, "hun", "foe", "DEBUFF");
    const foe = makeUnit("foe", {
      auraEvents: [
        venom("356723", APPLIED, 0),
        makeAuraEvent(APPLIED, ROAR, T + 2000, "evo", "foe", "DEBUFF"),
        venom("356723", REMOVED, 3000),
        venom("356727", APPLIED, 3000),
      ],
    });
    const at = (roundEnd?: number) =>
      pressDuration(
        hun,
        cast as any,
        [hun, foe],
        hun.spellCastEvents,
        roundEnd,
      );
    // read: Spider Venom landed under the Roar, 3 + 3.9 + 3
    expect(at()?.durationSeconds).toBeCloseTo(9.9, 5);
    expect(at(T + 3000)?.durationSeconds).toBeCloseTo(9.9, 5);
    // the round ended at 1 s: the rows after it are not this round's
    expect(at(T + 1000)?.followUps.some((f) => f.applied)).toBe(false);
    expect(at(T + 1000)?.durationSeconds).toBe(9);
  });

  it("#3 a second phase the holder got from its own later press is not this copy's", () => {
    const cast = makeSpellCastEvent("186257", T, "hunA", "A", "hunA", "A");
    const hunA = makeUnit("hunA", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "186257", T - 2, "hunA", "hunA", "BUFF"),
      ],
    });
    const head = makeAuraEvent(APPLIED, "356781", T, "hunA", "hunB", "BUFF");
    const own = (event: string, id: string, ms: number) =>
      makeAuraEvent(event as never, id, T + ms, "hunB", "hunB", "BUFF");
    const hunB = makeUnit("hunB", {
      auraEvents: [
        head,
        // the copy ends with no second phase
        makeAuraEvent(REMOVED, "356781", T + 1000, "hunA", "hunB", "BUFF"),
        // B's own Cheetah 30 s later
        own(APPLIED, "186257", 30000),
        own(REMOVED, "186257", 33000),
        own(APPLIED, "186258", 33000),
        own(REMOVED, "186258", 42000),
      ],
    });
    expect(pressChainFollowUps(hunA, hunB, head as never)).toEqual([
      { spellId: "186258", source: hunB },
    ]);
  });

  it("an aura applied again before it ends hands nothing over; an older instance's REMOVED in the row's millisecond is not its end", () => {
    const hun = makeUnit("hun", {});
    const venom = (id: string, event: string, ms: number) =>
      makeAuraEvent(event as never, id, T + ms, "hun", "foe", "DEBUFF");
    const head = venom("356723", APPLIED, 0);
    const again = makeUnit("foe", {
      auraEvents: [
        head,
        venom("356723", APPLIED, 60000),
        venom("356723", REMOVED, 63000),
        venom("356727", APPLIED, 63000),
      ],
    });
    expect(
      pressChainFollowUps(hun, again, head as never).some((f) => f.applied),
    ).toBe(false);
    const spider = venom("356727", APPLIED, 3000);
    const viper = venom("356730", APPLIED, 6000);
    const sameMs = makeUnit("foe", {
      auraEvents: [
        head,
        venom("356723", REMOVED, 3000),
        // the Spider Venom of an earlier press leaves in this millisecond
        venom("356727", REMOVED, 3000),
        spider,
        venom("356727", REMOVED, 6000),
        viper,
      ],
    });
    expect(
      pressChainFollowUps(hun, sameMs, head as never).map((f) => f.applied),
    ).toEqual([spider, viper]);
  });
});

describe("[PRESS] lasts — which aura it reads (GH #179)", () => {
  // Holy Bulwark: the cast 432459 arms its target and its caster with 432496
  const CAST = "432459";
  const AURA = "432496";
  const T = 1_000_000;
  const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REFRESH: REFRESH } = LogEvent;
  const setup = (targetRows: any[], casterExtra: any[] = []) => {
    const cast = makeSpellCastEvent(CAST, T, "ally", "Ally", "pal", "Pal");
    const pal = makeUnit("pal", {
      spellCastEvents: [cast, ...casterExtra],
      auraEvents: [makeAuraEvent(APPLIED, AURA, T, "pal", "pal", "BUFF")],
    });
    const ally = makeUnit("ally", { auraEvents: targetRows });
    return { cast, pal, ally };
  };

  it("the target's copy, landing 1.5 s after the cast, before the caster's own", () => {
    const row = makeAuraEvent(APPLIED, AURA, T + 1500, "pal", "ally", "BUFF");
    const { cast, pal, ally } = setup([row]);
    const d = pressDuration(pal, cast as any, [pal, ally], pal.spellCastEvents);
    expect(d?.unit.id).toBe("ally");
    expect(d?.row).toBe(row);
    expect(d?.durationSeconds).toBe(20);
    expect(PRESS_TARGET_AURA_LEAD_MS).toBe(4000);
  });

  it("not past the caster's next press of the spell: then the caster's copy", () => {
    const row = makeAuraEvent(APPLIED, AURA, T + 1500, "pal", "ally", "BUFF");
    const next = makeSpellCastEvent(CAST, T + 1200, "x", "X", "pal", "Pal");
    const { cast, pal, ally } = setup([row], [next]);
    const d = pressDuration(pal, cast as any, [pal, ally], pal.spellCastEvents);
    expect(d?.unit.id).toBe("pal");
  });

  it("a second copy in the same millisecond (APPLIED then REFRESH): no lasts", () => {
    const rows = [
      makeAuraEvent(APPLIED, AURA, T + 300, "pal", "ally", "BUFF"),
      makeAuraEvent(REFRESH, AURA, T + 300, "pal", "ally", "BUFF"),
    ];
    const { cast, pal, ally } = setup(rows);
    expect(
      pressDuration(pal, cast as any, [pal, ally], pal.spellCastEvents),
    ).toBeUndefined();
  });
});

describe("[PRESS] lasts — a row the log wrote ahead of the cast row (GH #179 3d)", () => {
  const T = 1_000_000;
  const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REFRESH: REFRESH } = LogEvent;

  it("no row at or after the press: the one 1 ms ahead is its own", () => {
    const cast = makeSpellCastEvent(
      GLADIATOR_BADGE_SPELL_ID,
      T,
      "",
      "",
      "r",
      "R",
    );
    const ret = makeUnit("r", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(
          APPLIED,
          GLADIATOR_BADGE_SPELL_ID,
          T - 1,
          "r",
          "r",
          "BUFF",
        ),
      ],
    });
    expect(
      pressDuration(ret, cast as any, [ret], ret.spellCastEvents)
        ?.durationSeconds,
    ).toBe(15);
  });

  it("past the lead (151 ms ahead) it is not", () => {
    const cast = makeSpellCastEvent(
      GLADIATOR_BADGE_SPELL_ID,
      T,
      "",
      "",
      "r",
      "R",
    );
    const ret = makeUnit("r", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(
          APPLIED,
          GLADIATOR_BADGE_SPELL_ID,
          T - 151,
          "r",
          "r",
          "BUFF",
        ),
      ],
    });
    expect(
      pressDuration(ret, cast as any, [ret], ret.spellCastEvents),
    ).toBeUndefined();
  });

  it("a row at the press elsewhere wins over one ahead on the target (Holy Armament's self REFRESH 1 ms ahead)", () => {
    const cast = makeSpellCastEvent("432459", T, "pal", "Pal", "pal", "Pal");
    const pal = makeUnit("pal", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(REFRESH, "432496", T - 1, "pal", "pal", "BUFF"),
      ],
    });
    const ally = makeUnit("ally", {
      auraEvents: [makeAuraEvent(APPLIED, "432496", T, "pal", "ally", "BUFF")],
    });
    const d = pressDuration(pal, cast as any, [pal, ally], pal.spellCastEvents);
    expect(d?.unit.id).toBe("ally");
    expect(d?.durationSeconds).toBe(20);
  });

  it("ahead of the press, the first row of that millisecond: Holy Bulwark's 432496, not its re-laid shield 432607", () => {
    const cast = makeSpellCastEvent("432459", T, "ally", "Ally", "pal", "Pal");
    const pal = makeUnit("pal", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "432496", T - 1, "pal", "pal", "BUFF"),
        makeAuraEvent(APPLIED, "432607", T - 1, "pal", "pal", "BUFF"),
      ],
    });
    const ally = makeUnit("ally", { auraEvents: [] });
    expect(
      pressDuration(pal, cast as any, [pal, ally], pal.spellCastEvents)?.row
        .spellId,
    ).toBe("432496");
  });

  it("T397: a self-cast whose buff 432496 is 1 ms ahead and whose shield 432607 is in the cast's millisecond reads the buff, never the shield (5e2218a8: the shield lived 76.2 s)", () => {
    const cast = makeSpellCastEvent("432459", T, "pal", "Pal", "pal", "Pal");
    const pal = makeUnit("pal", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "432496", T - 1, "pal", "pal", "BUFF"),
        makeAuraEvent(APPLIED, "432607", T, "pal", "pal", "BUFF"),
      ],
    });
    const ally = makeUnit("ally", {
      auraEvents: [
        makeAuraEvent(APPLIED, "432496", T + 1, "pal", "ally", "BUFF"),
        makeAuraEvent(APPLIED, "432607", T + 11, "pal", "ally", "BUFF"),
      ],
    });
    const d = pressDuration(pal, cast as any, [pal, ally], pal.spellCastEvents);
    expect(d?.row.spellId).toBe("432496");
    // the ally's row at the press wins over the caster's own 1 ms ahead (the
    // rule of "a row at the press elsewhere wins over one ahead on the
    // target" above; codex 85-tk-L8-T397-1 #2)
    expect(d?.unit.id).toBe("ally");
    expect(d?.durationSeconds).toBe(20);
  });

  it("T397: a row logged just ahead of the caster's next press is that press's, not this one's (Between the Eyes pressed again 0.8 s later)", () => {
    const { SPELL_AURA_REMOVED: REMOVED } = LogEvent;
    const first = makeSpellCastEvent("315341", T, "foe", "Foe", "rog", "Rog");
    const second = makeSpellCastEvent(
      "315341",
      T + 800,
      "foe",
      "Foe",
      "rog",
      "Rog",
    );
    const own = makeAuraEvent(APPLIED, "315341", T - 6, "rog", "rog", "BUFF");
    const rog = makeUnit("rog", {
      spellCastEvents: [first, second],
      advancedActions: [{
        timestamp: T,
        advancedActorPowers: [{ type: CombatUnitPowerType.ComboPoints, current: 5, max: 7 }],
      }],
      auraEvents: [
        own,
        makeAuraEvent(REMOVED, "315341", T + 794, "rog", "rog", "BUFF"),
        makeAuraEvent(APPLIED, "315341", T + 794, "rog", "rog", "BUFF"),
      ],
    });
    const foe = makeUnit("foe", { auraEvents: [] });
    expect(
      pressDuration(rog, first as any, [foe, rog], rog.spellCastEvents)?.row,
    ).toBe(own);
  });

  it("extensions stay bounded by the row: a Lightning Bolt between Spiritwalker's Grace's row and its SUCCESS adds its 1 s (codex 20-179d #1)", () => {
    const cast = makeSpellCastEvent("79206", T, "", "", "sh", "Sh");
    const sh = makeUnit("sh", {
      spec: CombatUnitSpec.Shaman_Elemental,
      spellCastEvents: [
        // the talent's own cast is the ownership evidence without a loadout
        makeSpellCastEvent("443425", T - 100_000, "", "", "sh", "Sh"),
        makeSpellCastEvent("188196", T - 50, "", "", "sh", "Sh"),
        cast,
      ],
      auraEvents: [
        makeAuraEvent(APPLIED, "79206", T - 100, "sh", "sh", "BUFF"),
      ],
    });
    (sh as any).info = { talents: [], pvpTalents: [] };
    expect(
      pressDuration(sh, cast as any, [sh], sh.spellCastEvents)?.durationSeconds,
    ).toBe(16);
  });

  it("priced at the press: a Tip the Scales Dream Breath's HoT 1 ms ahead is level 3's 8 s, not DB2's 2 s", () => {
    const cast = makeSpellCastEvent("355936", T, "", "", "ev", "Ev");
    const ev = makeUnit("ev", {
      spellCastEvents: [cast],
      auraEvents: [makeAuraEvent(APPLIED, "355941", T - 1, "ev", "ev", "BUFF")],
    });
    (ev as any).empowerEnds = [];
    const d = pressDuration(ev, cast as any, [ev], ev.spellCastEvents);
    expect(d?.row.spellId).toBe("355941");
    expect(d?.durationSeconds).toBe(8);
  });
});

describe("[PRESS] lasts — a Timewalker floor (user ruling 2026-11-05)", () => {
  const SP = "406732"; // Spatial Paradox
  const T = 1_000_000;
  const press = (spec: CombatUnitSpec) => {
    const cast = makeSpellCastEvent(SP, T, "ev", "Ev", "ev", "Ev");
    const ev = makeUnit("ev", {
      spec,
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, SP, T, "ev", "ev", "BUFF"),
      ],
    });
    return pressDuration(ev, cast as any, [ev], ev.spellCastEvents);
  };

  it("an Augmentation evoker's copy is a floor, the number stays the official one", () => {
    const d = press(CombatUnitSpec.Evoker_Augmentation);
    expect(d?.durationSeconds).toBe(10);
    expect(d?.floor).toBe(true);
  });

  it("another spec's is not", () => {
    expect(press(CombatUnitSpec.Evoker_Preservation)?.floor).toBe(false);
  });
});

// GH #179 (2026-11-05): what the game did to one application
describe("[PRESS] lasts — re-stated rows, Oppressing Roar, Time Stop (GH #179)", () => {
  const T = 1_000_000;
  const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REMOVED: REMOVED } = LogEvent;

  it("a target row inside a re-state batch is skipped: the caster's own copy prints", () => {
    const cast = makeSpellCastEvent("432459", T, "ally", "Ally", "pal", "Pal");
    const pal = makeUnit("pal", {
      spellCastEvents: [cast],
      auraEvents: [makeAuraEvent(APPLIED, "432496", T, "pal", "pal", "BUFF")],
    });
    // the target vanished; 2.09 s later the log re-states six of its auras
    const at = T + 2090;
    const restate = ["1", "2", "3", "4", "5"].map((id) =>
      makeAuraEvent(APPLIED, id, at, "x", "ally", "BUFF"),
    );
    const own = makeAuraEvent(APPLIED, "432496", at, "pal", "ally", "BUFF");
    const ally = makeUnit("ally", { auraEvents: [...restate, own] });
    const d = pressDuration(pal, cast as any, [pal, ally], pal.spellCastEvents);
    expect(d?.unit.id).toBe("pal");
    // one APPLIED short of a batch: the target's row is the press's
    const ally5 = makeUnit("ally", {
      auraEvents: [...restate.slice(1), own],
    });
    expect(
      pressDuration(pal, cast as any, [pal, ally5], pal.spellCastEvents)?.unit
        .id,
    ).toBe("ally");
  });

  it("after a re-stated row, the same aura on another unit — logged ahead of the cast row too", () => {
    const cast = makeSpellCastEvent("432459", T, "ally", "Ally", "pal", "Pal");
    // the caster's own copy 1 ms before the SUCCESS, beside the shield
    // 432607 the bulwark re-lays (in the press's millisecond)
    const pal = makeUnit("pal", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "432496", T - 1, "pal", "pal", "BUFF"),
        makeAuraEvent(APPLIED, "432607", T, "pal", "pal", "BUFF"),
      ],
    });
    const at = T + 1760;
    const ally = makeUnit("ally", {
      auraEvents: [
        ...["1", "2", "3", "4", "5"].map((id) =>
          makeAuraEvent(APPLIED, id, at, "x", "ally", "BUFF"),
        ),
        makeAuraEvent(APPLIED, "432496", at, "pal", "ally", "BUFF"),
      ],
    });
    const d = pressDuration(pal, cast as any, [pal, ally], pal.spellCastEvents);
    expect(d?.unit.id).toBe("pal");
    expect(d?.row.spellId).toBe("432496");
    // the caster's copy missing: no other aura of the press stands in
    const palShieldOnly = makeUnit("pal", {
      spellCastEvents: [cast],
      auraEvents: [makeAuraEvent(APPLIED, "432607", T, "pal", "pal", "BUFF")],
    });
    expect(
      pressDuration(
        palShieldOnly,
        cast as any,
        [palShieldOnly, ally],
        palShieldOnly.spellCastEvents,
      ),
    ).toBeUndefined();
  });

  it("the lead never takes a previous press's row over this press's REFRESH (codex 20-179a #1)", () => {
    const cast = makeSpellCastEvent("432459", T, "ally", "Ally", "pal", "Pal");
    const pal = makeUnit("pal", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, "432496", T - 100, "pal", "pal", "BUFF"),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REFRESH,
          "432496",
          T + 10,
          "pal",
          "pal",
          "BUFF",
        ),
      ],
    });
    const at = T + 2000;
    const ally = makeUnit("ally", {
      auraEvents: [
        ...["1", "2", "3", "4", "5"].map((id) =>
          makeAuraEvent(APPLIED, id, at, "x", "ally", "BUFF"),
        ),
        makeAuraEvent(APPLIED, "432496", at, "pal", "ally", "BUFF"),
      ],
    });
    expect(
      pressDuration(pal, cast as any, [pal, ally], pal.spellCastEvents),
    ).toBeUndefined();
  });

  it("an empowered press's bundle at its release is no re-state (codex 20-179a #3)", () => {
    const cast = makeSpellCastEvent("355936", T, "ally", "Ally", "ev", "Ev");
    const rel = T + 2000;
    const ev = makeUnit("ev", { spellCastEvents: [cast] });
    // makeUnit carries no empower rows
    (ev as any).empowerEnds = [
      {
        spellId: "355936",
        spellName: "Dream Breath",
        timestamp: rel,
        level: 1,
        logLine: { timestamp: rel, lineIndex: 1 },
      },
    ];
    const ally = makeUnit("ally", {
      auraEvents: [
        ...["1", "2", "3", "4", "5"].map((id) =>
          makeAuraEvent(APPLIED, id, rel, "x", "ally", "BUFF"),
        ),
        makeAuraEvent(APPLIED, "355941", rel, "ev", "ally", "BUFF"),
      ],
    });
    const d = pressDuration(ev, cast as any, [ev, ally], ev.spellCastEvents);
    expect(d?.unit.id).toBe("ally");
    expect(d?.row.spellId).toBe("355941");
  });

  it("a batch in the press's own millisecond is its bundle, not a re-state", () => {
    // Gladiator's Badge pressed beside wings and procs: six APPLIED rows on
    // the caster at the press, the badge's own among them
    const cast = makeSpellCastEvent("345228", T, "", "", "r", "R");
    const bundle = ["1", "2", "3", "4", "5"].map((id) =>
      makeAuraEvent(APPLIED, id, T, "r", "r", "BUFF"),
    );
    const badge = makeAuraEvent(APPLIED, "345228", T, "r", "r", "BUFF");
    const ret = makeUnit("r", {
      spellCastEvents: [cast],
      auraEvents: [...bundle, badge],
    });
    expect(
      pressDuration(ret, cast as any, [ret], ret.spellCastEvents)
        ?.durationSeconds,
    ).toBe(15);
  });

  it("Oppressing Roar on the target at the landing: Chimaeral Sting's slow runs 3.9 s of its series", () => {
    const sting = (roar: boolean) => {
      const cast = makeSpellCastEvent("356719", T, "e", "E", "h", "H");
      const hunter = makeUnit("h", { spellCastEvents: [cast] });
      const rows = [
        ...(roar
          ? [makeAuraEvent(APPLIED, "406971", T - 1000, "ev", "e", "DEBUFF")]
          : []),
        makeAuraEvent(APPLIED, "356723", T + 100, "h", "e", "DEBUFF"),
      ];
      const enemy = makeUnit("e", { auraEvents: rows });
      return pressDuration(
        hunter,
        cast as any,
        [hunter, enemy],
        hunter.spellCastEvents,
      )?.durationSeconds;
    };
    // the whole series since pipeline T40: 3 + 3 + 3
    expect(sting(false)).toBe(9);
    // the roar is read on the first venom's row: 3.9 + 3 + 3
    expect(sting(true)).toBeCloseTo(9.9, 5);
  });

  it("a Time Stop on the holder holds the aura for its own length", () => {
    const u = (spans: Array<[number, number]>) =>
      makeUnit("u", {
        auraEvents: spans.flatMap(([a, b]) => [
          makeAuraEvent(APPLIED, "378441", T + a * 1000, "u", "u", "BUFF"),
          makeAuraEvent(REMOVED, "378441", T + b * 1000, "u", "u", "BUFF"),
        ]),
      });
    // a 15 s badge: Time Stop from 14.9 s for 5 s → 20 s
    expect(timeStopHeldSeconds(u([[14.9, 19.9]]), T, 15)).toBeCloseTo(5, 5);
    // one starting at the (held) end or before the aura: nothing
    expect(timeStopHeldSeconds(u([[15, 20]]), T, 15)).toBe(0);
    expect(timeStopHeldSeconds(u([[-1, 4]]), T, 15)).toBe(0);
    // the second one starts inside the time the first one added
    expect(
      timeStopHeldSeconds(
        u([
          [14, 19],
          [19.5, 21],
        ]),
        T,
        15,
      ),
    ).toBeCloseTo(6.5, 5);
    // another unit's Time Stop holds nothing here
    const other = makeUnit("u", {
      auraEvents: [
        makeAuraEvent(APPLIED, "378441", T + 1000, "v", "v", "BUFF"),
        makeAuraEvent(REMOVED, "378441", T + 6000, "v", "v", "BUFF"),
      ],
    });
    expect(timeStopHeldSeconds(other, T, 15)).toBe(0);
  });

  it("a Time Stop after the aura's own REMOVED holds nothing", () => {
    // Time Spiral: 10 s press, its aura consumed 1.1 s in, Time Stop 3.2 s in
    const rows = [
      makeAuraEvent(APPLIED, "375234", T, "u", "u", "BUFF"),
      makeAuraEvent(REMOVED, "375234", T + 1100, "u", "u", "BUFF"),
      makeAuraEvent(APPLIED, "378441", T + 3200, "u", "u", "BUFF"),
      makeAuraEvent(REMOVED, "378441", T + 8200, "u", "u", "BUFF"),
    ];
    const u = makeUnit("u", { auraEvents: rows });
    const aura = { spellId: "375234", srcUnitId: "u" };
    expect(timeStopHeldSeconds(u, T, 10, aura)).toBe(0);
    // still up at the Time Stop: held
    const up = makeUnit("u", {
      auraEvents: [rows[0]!, rows[2]!, rows[3]!],
    });
    expect(timeStopHeldSeconds(up, T, 10, aura)).toBeCloseTo(5, 5);
    // consumed in its own millisecond, logged after the aura's row (#4)
    const applied = {
      ...rows[0]!,
      logLine: { ...rows[0]!.logLine, lineIndex: 10 },
    };
    const gone = {
      ...rows[1]!,
      logLine: { ...rows[1]!.logLine, timestamp: T, lineIndex: 11 },
    };
    const sameMs = makeUnit("u", {
      auraEvents: [applied, gone, rows[2]!, rows[3]!] as any,
    });
    expect(timeStopHeldSeconds(sameMs, T, 10, applied)).toBe(0);
  });

  it("Time Stop rows pair per caster (codex 20-179a #2)", () => {
    // A's Time Stop never closes; B's REMOVED has no APPLIED
    const u = makeUnit("u", {
      auraEvents: [
        makeAuraEvent(APPLIED, "378441", T + 1000, "a", "u", "BUFF"),
        makeAuraEvent(REMOVED, "378441", T + 35_000, "b", "u", "BUFF"),
      ],
    });
    expect(timeStopHeldSeconds(u, T, 15)).toBe(0);
  });
});

describe("[PRESS] lasts — Prismatic Barrier shortens a harmful Magic effect only (GH #126)", () => {
  const T = 1_000_000;
  it("the barrier's own buff keeps its length under itself (codex 20-cat4A-01 #1: it read 60 → 51)", () => {
    const cast = makeSpellCastEvent(
      "235450",
      T,
      "mage",
      "Mage",
      "mage",
      "Mage",
    );
    const mage = makeUnit("mage", {
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "235450",
          T,
          "mage",
          "mage",
          "BUFF",
        ),
      ],
    });
    const d = pressDuration(mage, cast as any, [mage], mage.spellCastEvents);
    expect(d?.durationSeconds).toBe(60);
  });
});

it("prices the press's Magic control when Null Magic is confirmed on its target", () => {
  const at = 1_000_000;
  const ended = at + 4400;
  const targetId = "Player-1-DK";
  const cast = makeSpellCastEvent("853", at, targetId, "DK", "pal");
  const caster = makeUnit("pal", {
    spec: CombatUnitSpec.Paladin_Retribution,
    spellCastEvents: [cast],
  });
  const effect = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", at, "pal", targetId);
  const target = makeUnit(targetId, {
    spec: CombatUnitSpec.DeathKnight_Frost,
    info: { talents: [{ id1: 102008, id2: 126016, count: 1 }] },
    auraEvents: [
      effect,
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", ended, "pal", targetId),
    ],
    actionIn: [{
      ...makeSpellCastEvent("527", ended, targetId),
      logLine: { event: LogEvent.SPELL_DISPEL, timestamp: ended },
      extraSpellId: "853",
    }],
  });
  const price = pressDuration(
    caster, caster.spellCastEvents[0]!, [caster, target], caster.spellCastEvents,
  );
  expect(price?.row).toBe(effect);
  expect(price?.durationSeconds).toBeCloseTo(4.4925, 6);
  expect(price?.durationBeforeRecipientPassive).toBe(5);
  expect(pressEffectCutShort(
    price!, caster, caster.spellCastEvents[0]!, [caster, target], caster.spellCastEvents,
  )).toEqual({ cause: "dispelled", atMs: ended });
});

it("keeps a shared press duration independent of which player has Null Magic", () => {
  const t = 1_000_000;
  const id = "355689";
  const caster = makeUnit("evoker", {
    spellCastEvents: [makeSpellCastEvent("358385", t, "", "", "evoker")],
  });
  const holder = (guid: string, ms: number, source = caster.id) =>
    makeUnit(guid, {
      auraEvents: [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, ms, source, guid)],
    });
  const dk = makeUnit("Player-1-DK", {
    auraEvents: holder("Player-1-DK", t + 10).auraEvents,
    spec: CombatUnitSpec.DeathKnight_Frost,
    info: { talents: [{ id1: 102008, id2: 126016, count: 1 }] },
  });
  const pal = holder("Player-2-Pal", t + 9);
  const cast = caster.spellCastEvents[0]!;
  const price = (units: Parameters<typeof pressDuration>[2], end?: number) =>
    pressDuration(caster, cast, [caster, ...units], caster.spellCastEvents, end);
  // fresh134/1: same Landslide, two player copies landed 1 ms apart.
  expect(price([dk, pal])?.durationSeconds).toBe(6);
  expect(price([pal, dk])?.durationSeconds).toBe(6);
  expect(price([dk, pal])?.durationBeforeRecipientPassive).toBeUndefined();
  expect(price([dk, holder(pal.id, t - 1)])?.durationSeconds).toBe(6);
  // full166/0: 358385 at 5764, 355689 at 6431 (DK) then 6782 (shaman).
  const first = { ...dk, auraEvents: holder(dk.id, t + 667).auraEvents };
  const late = holder(pal.id, t + 1018);
  expect(price([first, late])?.durationSeconds).toBe(6);
  // A late, non-targeted copy may veto a discount, never establish the press.
  expect(price([late])).toBeUndefined();
  expect(price([first, holder(pal.id, t + PRESS_TARGET_AURA_LEAD_MS + 1)])?.durationSeconds)
    .toBeCloseTo(5.391, 6);
  const next = { ...cast, logLine: { ...cast.logLine, timestamp: t + 1000 } };
  expect(pressDuration(caster, cast, [caster, first, late], [cast, next])?.durationSeconds)
    .toBeCloseTo(5.391, 6);
  const other = { ...holder("Player-3-DK", t + 11), info: dk.info, spec: dk.spec };
  expect(price([dk, other])?.durationSeconds).toBeCloseTo(5.391, 6);
  expect(price([dk, { ...pal, type: CombatUnitType.Pet }])?.durationSeconds).toBeCloseTo(5.391, 6);
  expect(price([dk, holder(pal.id, t, "other")])?.durationSeconds).toBeCloseTo(5.391, 6);
  expect(price([dk, holder(pal.id, t + 20)], t + 19)?.durationSeconds).toBeCloseTo(5.391, 6);
});

describe("T284 (b) × M3 assembly review 80-PIPE-255", () => {
  const T = 1_000_000;
  const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REMOVED: REMOVED } = LogEvent;
  it("#1: a roll's length stays on its enhancement — the next roll's marker, 5 ms after its REMOVED and 1 ms before that roll, is no successor (0cf7193d r2 0:56)", () => {
    // the real rows: enhancement 1 ms ahead of the roll; Keep It Rolling
    // 0.731 s on makes it 60 s; it is REMOVED at +59.765 s by the re-roll,
    // whose marker is APPLIED 5 ms later and whose cast row 1 ms after that
    const roll = makeSpellCastEvent("1214909", T, "rog", "Rog", "rog", "Rog");
    const kir = makeSpellCastEvent(
      "381989",
      T + 731,
      "rog",
      "Rog",
      "rog",
      "Rog",
    );
    const reroll = makeSpellCastEvent(
      "1214909",
      T + 59_770,
      "rog",
      "Rog",
      "rog",
      "Rog",
    );
    const rog = makeUnit("rog", {
      spellCastEvents: [roll, kir, reroll],
      // the previous roll's marker REMOVED 1 ms before this roll's APPLIED:
      // a re-broadcast pair, dropped — this roll's own marker row is not seen
      auraEvents: [
        makeAuraEvent(APPLIED, "1214909", T - 30_000, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "1214909", T - 1, "rog", "rog", "BUFF"),
        makeAuraEvent(APPLIED, "1214935", T - 1, "rog", "rog", "BUFF"),
        makeAuraEvent(APPLIED, "1214909", T, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "1214909", T + 59_764, "rog", "rog", "BUFF"),
        makeAuraEvent(REMOVED, "1214935", T + 59_764, "rog", "rog", "BUFF"),
        makeAuraEvent(APPLIED, "1214937", T + 59_764, "rog", "rog", "BUFF"),
        makeAuraEvent(APPLIED, "1214909", T + 59_769, "rog", "rog", "BUFF"),
      ],
    });
    const enhancement = rog.auraEvents[2];
    expect(
      pressEffectHandoffRow(
        { id: "rog" },
        rog,
        "1214909",
        enhancement as any,
        60,
        T + 59_770,
        [rog],
        T,
      ),
    ).toBeUndefined();
  });
  it("#2: a unit walking into Shadow Rift late and out when its 2 s are up ended on time (389530da r5 0:17)", () => {
    const rift = makeSpellCastEvent("353294", T, "wl", "Wl", "", "");
    const wl = makeUnit("wl", { spellCastEvents: [rift] });
    const ally = makeUnit("p", {
      auraEvents: [
        makeAuraEvent(APPLIED, "353293", T + 965, "wl", "p", "BUFF"),
        makeAuraEvent(REMOVED, "353293", T + 2_002, "wl", "p", "BUFF"),
        makeAuraEvent(APPLIED, "353821", T + 2_035, "wl", "p", "BUFF"),
      ],
    });
    const d = pressDuration(wl, rift as any, [wl, ally], wl.spellCastEvents);
    expect(d?.row.spellId).toBe("353293");
    expect(d?.durationSeconds).toBe(2);
    // the same copy measured from its own row (no press instant) still
    // reads as an early end — the press's instant is what decides
    expect(
      pressEffectHandoffRow(
        { id: "wl" },
        ally,
        "353294",
        ally.auraEvents[0] as any,
        2,
        Infinity,
        [wl, ally],
        T,
      ),
    ).toBeUndefined();
  });
  it("a window laid with the press (149 ms on) and consumed just before its end still hands off (codex 85-tk-L5-T284-1o)", () => {
    const cast = makeSpellCastEvent("57934", T, "hun", "Hun", "rog", "Rog");
    const rog = makeUnit("rog", { spellCastEvents: [cast] });
    const hun = makeUnit("hun", {
      auraEvents: [
        makeAuraEvent(APPLIED, "57934", T + 149, "rog", "hun", "BUFF"),
        makeAuraEvent(REMOVED, "57934", T + 29_850, "rog", "hun", "BUFF"),
        makeAuraEvent(APPLIED, "221630", T + 29_851, "rog", "hun", "BUFF"),
      ],
    });
    expect(
      pressEffectHandoffRow(
        { id: "rog" },
        hun,
        "57934",
        hun.auraEvents[0] as any,
        30,
        Infinity,
        [rog, hun],
        T,
      )?.row.spellId,
    ).toBe("221630");
  });
});

describe("T492: offKitControlCooldowns (codex 85-tk-L8-T492-1 #1)", () => {
  it("按键行上写的目标带进条目的施放 —— e0e45175 r6 1:23 的 Quaking Palm 丢了它按在谁身上", async () => {
    const { offKitControlCooldowns } =
      await import("../src/utils/offListPress");
    const entry = {
      spellId: "107079",
      spellName: "Quaking Palm",
      tag: "Utility",
      cooldownSeconds: 120,
      maxChargesDetected: 1,
      casts: [{ timeSeconds: 83 }, { timeSeconds: 210 }],
      availableWindows: [],
      neverUsed: false,
    };
    const unit = { id: "m" };
    const out = offKitControlCooldowns(
      [
        {
          unit,
          spellId: "107079",
          timeSeconds: 83.01,
          controlEntry: entry,
          controlTargetName: "Paladin-Realm",
        },
        {
          unit: { id: "other" },
          spellId: "107079",
          timeSeconds: 210,
          controlEntry: entry,
        },
      ] as never,
      "m",
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.offRosterControl).toBe(true);
    expect(out[0]!.casts).toEqual([
      { timeSeconds: 83, targetName: "Paladin-Realm" },
    ]);
  });
});

describe("GH #179: Time Spiral's observed Timewalker copies", () => {
  it.each(["375230", "375254", "375256"])(
    "uses the 10-second floor for an Augmentation caster's %s copy only",
    (id) => {
      for (const spec of [
        CombatUnitSpec.Evoker_Augmentation,
        CombatUnitSpec.Evoker_Devastation,
        CombatUnitSpec.Evoker_Preservation,
      ]) {
        const at = 1_000_000;
        const cast = makeSpellCastEvent("374968", at, "ally", "Ally", "ev");
        const ev = makeUnit("ev", { spec, spellCastEvents: [cast] });
        const ally = makeUnit("ally", {
          auraEvents: [
            makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, at, "ev", "ally", "BUFF"),
          ],
        });
        expect(pressDuration(ev, ev.spellCastEvents[0]!, [ev, ally], ev.spellCastEvents)).toMatchObject({
          durationSeconds: 10,
          floor: spec === CombatUnitSpec.Evoker_Augmentation,
        });
      }
    },
  );
});

describe("GH #179: Fire Breath's release and target", () => {
  const T = 1_000_000;
  const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REMOVED: REMOVED } = LogEvent;
  const breath = (caster: string, holder: string, ms: number) =>
    makeAuraEvent(APPLIED, "357209", ms, caster, holder);

  it.each([true, false])(
    "cfe9ade3 r6: a DoT 590 ms later uses the same-ms Tip consumption only when present (%s)",
    (tip) => {
      const cast = makeSpellCastEvent("357208", T, "target", "Target", "ev");
      const ev = makeUnit("ev", {
        spellCastEvents: [cast],
        auraEvents: tip ? [makeAuraEvent(REMOVED, "370553", T, "ev", "ev", "BUFF")] : [],
      });
      const target = makeUnit("target", { auraEvents: [breath("ev", "target", T + 590)] });
      const d = pressDuration(ev, ev.spellCastEvents[0]!, [ev, target], ev.spellCastEvents);
      expect(d?.durationSeconds).toBe(tip ? 12 : undefined);
    },
  );

  it("ff31537b r4: a DoT 831 ms after an L1 release reads that release", () => {
    const cast = makeSpellCastEvent("357208", T, "target", "Target", "ev");
    const ev = makeUnit("ev", { spellCastEvents: [cast] });
    ev.empowerEnds!.push({
      ...makeSpellCastEvent("357208", T + 599, "target", "Target", "ev"),
      level: 1,
    } as any);
    const target = makeUnit("target", { auraEvents: [breath("ev", "target", T + 1430)] });
    expect(pressDuration(ev, ev.spellCastEvents[0]!, [ev, target], ev.spellCastEvents)?.durationSeconds).toBe(24);
  });

  it.each(["ev", "other"])(
    "2d4d9d9d r4: a same-ms dispel only proves transfer for a debuff of the same source (%s)",
    (source) => {
      const cast = makeSpellCastEvent("357208", T, "", "", "ev");
      const release = T + 495;
      const transfer = release + 589;
      const ev = makeUnit("ev", {
        spellCastEvents: [cast],
        auraEvents: [breath("ev", "ev", transfer)],
      });
      ev.empowerEnds!.push({
        ...makeSpellCastEvent("357208", release, "", "", "ev"),
        level: 1,
      } as any);
      const monk = makeUnit("monk", {
        auraEvents: [
          breath(source, "monk", release + 9),
          makeAuraEvent(REMOVED, "357209", transfer, source, "monk"),
        ],
        actionIn: [{
          logLine: { event: LogEvent.SPELL_DISPEL, timestamp: transfer },
          spellId: "115203",
          extraSpellId: "357209",
          srcUnitId: "monk",
          destUnitId: "monk",
        }],
      });
      const d = pressDuration(ev, ev.spellCastEvents[0]!, [ev, monk], ev.spellCastEvents);
      expect(d?.unit.id).toBe(source === "ev" ? "monk" : "ev");
      expect(d?.durationSeconds).toBe(24);
    },
  );

  it.each([true, false])(
    "codex 85-tk-L2-T542-1 #2 (1215 3c66550b r1): a copy already up at the release, re-listed after it, is not the press's (up %s)",
    (up) => {
      const cast = makeSpellCastEvent("357208", T, "", "", "ev");
      const release = T + 836;
      const ev = makeUnit("ev", { spellCastEvents: [cast] });
      ev.empowerEnds!.push({
        ...makeSpellCastEvent("357208", release, "", "", "ev"),
        level: 1,
      } as any);
      const old = makeUnit("old", {
        auraEvents: [
          breath("ev", "old", T - 15_913),
          ...(up ? [] : [makeAuraEvent(REMOVED, "357209", T - 1000, "ev", "old")]),
          breath("ev", "old", release + 595),
        ],
      });
      const fresh = makeUnit("fresh", { auraEvents: [breath("ev", "fresh", release + 1)] });
      const d = pressDuration(ev, ev.spellCastEvents[0]!, [ev, old, fresh], ev.spellCastEvents);
      expect(d?.unit.id).toBe(up ? "fresh" : "old");
      expect(d?.durationSeconds).toBe(24);
    },
  );

  it("codex 85-tk-L2-T542-1b (1215 3c66550b r2, 2d4d9d9d r4): one target's REFRESH at the release does not hide the APPLIED on another", () => {
    const cast = makeSpellCastEvent("357208", T, "", "", "ev");
    const release = T + 836;
    const ev = makeUnit("ev", { spellCastEvents: [cast] });
    ev.empowerEnds!.push({
      ...makeSpellCastEvent("357208", release, "", "", "ev"),
      level: 1,
    } as any);
    const old = makeUnit("old", {
      auraEvents: [breath("ev", "old", T - 15_913), breath("ev", "old", release + 595)],
    });
    const ref = makeUnit("ref", {
      auraEvents: [
        breath("ev", "ref", T - 10_000),
        makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, "357209", release + 1, "ev", "ref"),
      ],
    });
    const fresh = makeUnit("fresh", { auraEvents: [breath("ev", "fresh", release + 1)] });
    const d = pressDuration(ev, ev.spellCastEvents[0]!, [ev, old, ref, fresh], ev.spellCastEvents);
    expect(d?.unit.id).toBe("fresh");
    expect(d?.durationSeconds).toBe(24);
  });
});

describe("control witness attribution", () => {
  it.each([
    "Sprint",
    "Voidblade",
    "Between the Eyes",
    "Death's Advance",
    "Heroic Leap",
  ])(
    "keeps %s's PRESS stats when a control line merely witnesses the cast",
    (spell) => {
      for (const [kind, control] of [
        ["silence", "Garrote"],
        ["disarm", "Sticky Tar Bomb"],
      ]) {
        const row = `[${kind.toUpperCase()}]   1(ORogue) ← ${control} (by 5(SHunter)) | 4s | ${spell} successfully cast at 1:25 during this ${kind}`;
        expect(lineStatesPress(row, spell, "1", "1", 60)).toBe(false);
        expect(lineStatesPress(row, control, "5", "1")).toBe(true);
      }
    },
  );
});

it("prices Cheap Shot landing into Blessing of Sanctuary while preserving the cut-short clock", () => {
  const at = 1_000_000;
  const targetId = "Player-1-Target";
  const casterId = "Player-2-Rogue";
  const paladinId = "Player-1-Paladin";
  const cast = makeSpellCastEvent("1833", at - 16, targetId, "Target", casterId);
  const caster = makeUnit(casterId, { spellCastEvents: [cast] });
  const effect = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "1833", at, casterId, targetId);
  const target = makeUnit(targetId, {
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "210256", at - 2939, paladinId, targetId, "BUFF"),
      effect,
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "1833", at + 1604, casterId, targetId),
    ],
  });
  const price = pressDuration(
    caster, caster.spellCastEvents[0]!, [caster, target], caster.spellCastEvents,
  );
  expect(price?.row).toBe(effect);
  expect(price?.durationSeconds).toBeCloseTo(1.6, 6);
  expect(price?.durationBeforeRecipientPassive).toBe(4);
});
