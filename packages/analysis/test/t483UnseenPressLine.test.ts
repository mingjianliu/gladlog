/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T483 (GH #258 A8): a press made while its holder was out of the
 * log's sight prints its `[PRESS]` line, tagged `[pressed while unseen]`
 * (ea690690 r0: a rogue's Sprint pressed in Stealth, its aura first seen in
 * the re-listing batch at 0:06.6) — and an aura nothing presses is no such
 * press for any reader (`canBeHiddenPress`: Call of the Elder Druid 319454
 * read as 51 | 75 lost presses on 605 | 1215).
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  emitOffListPressEntries,
  OFF_LIST_PRESS_UNSEEN_LEGEND,
} from "../src/context/timelineSections/offListPress";
import { AURA_ONLY_ACTIVATION_IDS } from "../src/data/auraActivation";
import { ensureAnalysisData } from "../src/data/ensure";
import { OBSERVED_CAST_SPELL_IDS } from "../src/data/observedCastSpellIds";
import { buffFullDurationForCaster } from "../src/utils/buffDuration";
import { ENEMY_DEF_UNSEEN_PRESS_TAG } from "../src/utils/enemyDefensives";
import {
  canBeHiddenPress,
  hiddenPressMs,
  sameNamedSelfAurasUpAt,
} from "../src/utils/hiddenPress";
import {
  extractOffListPresses,
  type IOffListPress,
  isOffListPressId,
  UNSEEN_PRESS_PREP_MS,
  UNSEEN_PRESS_ROW_NEAR_MS,
} from "../src/utils/offListPress";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 3_000_000;
const PID = "rogue-1";
const SPRINT = "2983";
const ELDER_DRUID = "319454";
const BATCH_S = 6.6;

/** the re-stating batch on the unit at `s`: 30 APPLIED rows in one ms, the
 * last of them `id` */
const batchWith = (id: string, s: number): any[] => [
  ...Array.from({ length: 29 }, (_, i) =>
    makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      String(900_000 + i),
      T0 + s * 1000,
      "x",
      PID,
      "BUFF",
    ),
  ),
  makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    id,
    T0 + s * 1000,
    PID,
    PID,
    "BUFF",
  ),
];
const rogue = (auraEvents: any[], casts: any[] = []) =>
  makeUnit(PID, {
    name: "Rogue",
    class: CombatUnitClass.Rogue,
    spec: CombatUnitSpec.Rogue_Subtlety,
    reaction: CombatUnitReaction.Hostile,
    info: { talents: [], pvpTalents: [] },
    auraEvents,
    spellCastEvents: casts,
  } as any);
const combatOf = (u: any) =>
  ({
    startTime: T0,
    endTime: T0 + 300_000,
    units: { [PID]: u },
  }) as unknown as AtomicArenaCombat;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("canBeHiddenPress — is the aura a button whose press the log writes", () => {
  it("a button with a logged cast row in the corpus: yes", () => {
    expect(OBSERVED_CAST_SPELL_IDS.has(SPRINT)).toBe(true);
    expect(canBeHiddenPress(SPRINT)).toBe(true);
  });
  it("an aura with a cooldown and no cast row anywhere: no (Call of the Elder Druid, Tyr's Deliverance, Dark Archangel)", () => {
    for (const id of [ELDER_DRUID, "200652", "197871"]) {
      expect(OBSERVED_CAST_SPELL_IDS.has(id), id).toBe(false);
      expect(canBeHiddenPress(id), id).toBe(false);
    }
  });
  it("an aura id whose button is cast under a same-named id with a cooldown: yes (Blur 212800 beside 198589)", () => {
    expect(OBSERVED_CAST_SPELL_IDS.has("212800")).toBe(false);
    expect(OBSERVED_CAST_SPELL_IDS.has("198589")).toBe(true);
    expect(canBeHiddenPress("212800")).toBe(true);
  });
  it("a button whose press writes no cast row and shows as its aura: yes, every key of the table", () => {
    // Feign Death and Rain from Above have no cast row in the corpus at all
    expect(OBSERVED_CAST_SPELL_IDS.has("5384")).toBe(false);
    expect(OBSERVED_CAST_SPELL_IDS.has("206803")).toBe(false);
    for (const id of Object.keys(AURA_ONLY_ACTIVATION_IDS))
      expect(canBeHiddenPress(id), id).toBe(true);
  });
  it("a button whose logged cast id is another id of it: yes (Heroic Leap 6544 lands as 52174, Havoc Metamorphosis 191427 as 200166)", () => {
    for (const [cast, button] of [
      ["52174", "6544"],
      ["200166", "191427"],
    ]) {
      expect(OBSERVED_CAST_SPELL_IDS.has(cast), cast).toBe(true);
      expect(OBSERVED_CAST_SPELL_IDS.has(button), button).toBe(false);
      expect(canBeHiddenPress(button), button).toBe(true);
    }
  });
  it("the generated set is a real corpus pass, not a stub", () => {
    expect(OBSERVED_CAST_SPELL_IDS.size).toBeGreaterThan(1000);
  });
});

describe("hiddenPressMs — the shared reading asks canBeHiddenPress", () => {
  it("Sprint new in a re-listing batch is a press at the batch", () => {
    expect(
      hiddenPressMs(rogue(batchWith(SPRINT, BATCH_S)), SPRINT, T0),
    ).toEqual([T0 + BATCH_S * 1000]);
  });
  it("Call of the Elder Druid new in the same batch is not", () => {
    expect(
      hiddenPressMs(rogue(batchWith(ELDER_DRUID, BATCH_S)), ELDER_DRUID, T0),
    ).toEqual([]);
  });
});

describe("extractOffListPresses — a press made while unseen", () => {
  it("Sprint is the [PRESS] line's, and the aura nothing presses would be too by its cooldown", () => {
    expect(isOffListPressId(SPRINT)).toBe(true);
    expect(isOffListPressId(ELDER_DRUID)).toBe(true);
  });
  it("the batch's Sprint is one unseen press: its cooldown, no length, no return", () => {
    const u = rogue(batchWith(SPRINT, BATCH_S));
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(presses).toHaveLength(1);
    const p = presses[0]!;
    expect(p.spellId).toBe(SPRINT);
    expect(p.unseen).toBe(true);
    expect(p.timeSeconds).toBeCloseTo(BATCH_S, 5);
    expect(p.readyAgainAtSeconds).toBeNull();
    expect(p.durationSeconds).toBeUndefined();
    expect(p.cooldownSeconds).toBeGreaterThanOrEqual(60);
  });
  it("an aura nothing presses gets no line", () => {
    const u = rogue(batchWith(ELDER_DRUID, BATCH_S));
    expect(extractOffListPresses([u], combatOf(u), T0 + 300_000)).toEqual([]);
  });
  it("a batch past the round's end is no press of the round", () => {
    const u = rogue(batchWith(SPRINT, BATCH_S));
    expect(extractOffListPresses([u], combatOf(u), T0 + 5_000)).toEqual([]);
  });
  it("a logged press of the button beside the batch is that press, once", () => {
    const near = T0 + BATCH_S * 1000 - (UNSEEN_PRESS_ROW_NEAR_MS - 500);
    const u = rogue(batchWith(SPRINT, BATCH_S), [
      makeSpellCastEvent(SPRINT, near, ""),
    ]);
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(presses.filter((p) => p.unseen)).toEqual([]);
    expect(presses.filter((p) => !p.unseen)).toHaveLength(1);
  });
  it("a logged press earlier inside the aura's length is that press, whatever the gap (Sprint cast at 2.0 s, listed again at 6.6 s)", () => {
    const u = rogue(batchWith(SPRINT, BATCH_S), [
      makeSpellCastEvent(SPRINT, T0 + 2_000, ""),
    ]);
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(presses.map((p) => !!p.unseen)).toEqual([false]);
  });
  it("a logged press whose aura came off before the batch is not the batch's press (e7444643 r6)", () => {
    // cast at 2.0 s, the aura off at 4.0 s, listed anew at 6.6 s
    const u = rogue(
      [
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          SPRINT,
          T0 + 4_000,
          PID,
          PID,
          "BUFF",
        ),
        ...batchWith(SPRINT, BATCH_S),
      ],
      [makeSpellCastEvent(SPRINT, T0 + 2_000, "")],
    );
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(presses.map((p) => !!p.unseen)).toEqual([false, true]);
  });
  it("an aura long enough to have come into the round already up is not dated to it", () => {
    // Sprint runs seconds: listed at 6.6 s it was pressed inside the
    // countdown at the earliest
    const life = buffFullDurationForCaster(SPRINT, rogue([]), T0)!;
    expect(life * 1000).toBeLessThan(UNSEEN_PRESS_PREP_MS);
    // an aura that runs past the countdown's room (Stealth has no length
    // the table can bound the press with — asked through the same reader)
    const long = Object.keys(AURA_ONLY_ACTIVATION_IDS)
      .concat([...OBSERVED_CAST_SPELL_IDS])
      .find(
        (id) =>
          isOffListPressId(id) &&
          (buffFullDurationForCaster(id, rogue([]), T0) ?? 0) * 1000 >
            UNSEEN_PRESS_PREP_MS + BATCH_S * 1000,
      );
    expect(long, "a [PRESS] id with a long aura").toBeDefined();
    const u = rogue(batchWith(long!, BATCH_S));
    expect(hiddenPressMs(u, long!, T0)).toHaveLength(1);
    expect(extractOffListPresses([u], combatOf(u), T0 + 300_000)).toEqual([]);
    // the log shows it coming off the unit 35 s before the round: the
    // batch's copy went up after that (3f5210f3)
    const off = rogue([
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        long!,
        T0 - 35_000,
        PID,
        PID,
        "BUFF",
      ),
      ...batchWith(long!, BATCH_S),
    ]);
    if (hiddenPressMs(off, long!, T0).length === 1)
      expect(
        extractOffListPresses([off], combatOf(off), T0 + 300_000).map(
          (p) => p.unseen,
        ),
      ).toEqual([true]);
  });
  it("a logged press and a later unseen one are two lines", () => {
    const u = rogue(batchWith(SPRINT, 150), [
      makeSpellCastEvent(SPRINT, T0 + 10_000, ""),
    ]);
    const presses = extractOffListPresses([u], combatOf(u), T0 + 300_000);
    expect(presses.map((p) => [Math.round(p.timeSeconds), !!p.unseen])).toEqual(
      [
        [10, false],
        [150, true],
      ],
    );
  });
});

describe("sameNamedSelfAurasUpAt — the log's rows show the copy still up at the batch (dac75479 r6)", () => {
  const own = (ev: LogEvent, s: number) =>
    makeAuraEvent(ev, SPRINT, T0 + s * 1000, PID, PID, "BUFF");
  const upAt = (rows: any[], s: number) =>
    sameNamedSelfAurasUpAt(rogue(rows), "Sprint", T0 + s * 1000);
  it("refreshed, listed again, REMOVED only later: up, whatever its official length", () => {
    const rows = [
      own(LogEvent.SPELL_AURA_APPLIED, 100),
      own(LogEvent.SPELL_AURA_REFRESH, 110),
      ...batchWith(SPRINT, 150),
      own(LogEvent.SPELL_AURA_REMOVED, 160),
    ];
    expect(upAt(rows, 150)).toEqual([SPRINT]);
  });
  it("its REMOVED before the batch, no row before the batch, or a lost REMOVED past its length: not up", () => {
    expect(
      upAt(
        [
          own(LogEvent.SPELL_AURA_APPLIED, 100),
          own(LogEvent.SPELL_AURA_REMOVED, 108),
          ...batchWith(SPRINT, 150),
          own(LogEvent.SPELL_AURA_REMOVED, 160),
        ],
        150,
      ),
    ).toEqual([]);
    expect(upAt(batchWith(SPRINT, 150), 150)).toEqual([]);
    expect(
      upAt(
        [own(LogEvent.SPELL_AURA_APPLIED, 100), ...batchWith(SPRINT, 150)],
        150,
      ),
    ).toEqual([]);
  });
  it("the unseen line asks it: a copy listed again while up is no press; one that came off is", () => {
    const relisted = rogue([
      own(LogEvent.SPELL_AURA_APPLIED, 100),
      ...batchWith(SPRINT, 150),
      own(LogEvent.SPELL_AURA_REMOVED, 160),
    ]);
    expect(
      extractOffListPresses(
        [relisted],
        combatOf(relisted),
        T0 + 300_000,
      ).filter((p) => p.unseen),
    ).toEqual([]);
    const again = rogue([
      own(LogEvent.SPELL_AURA_APPLIED, 100),
      own(LogEvent.SPELL_AURA_REMOVED, 108),
      ...batchWith(SPRINT, 150),
      own(LogEvent.SPELL_AURA_REMOVED, 158),
    ]);
    expect(
      extractOffListPresses([again], combatOf(again), T0 + 300_000)
        .filter((p) => p.unseen)
        .map((p) => Math.round(p.timeSeconds)),
    ).toEqual([150]);
  });
});

describe("the [PRESS] line of an unseen press", () => {
  const owner = makeUnit("o1", {
    name: "Owner",
    class: CombatUnitClass.Priest,
    spec: CombatUnitSpec.Priest_Discipline,
    reaction: CombatUnitReaction.Friendly,
  });
  const lineOf = (p: Partial<IOffListPress>): string => {
    const lines: string[] = [];
    emitOffListPressEntries({
      owner,
      friends: [owner],
      pid: () => "1(DPriest)",
      enemyPid: () => "5(SRogue)",
      addEntry: (_t: number, l: string) => {
        lines.push(l);
        return true;
      },
      entries: [],
      presses: [
        {
          unit: rogue([]),
          spellId: SPRINT,
          timeSeconds: BATCH_S,
          cooldownSeconds: 120,
          charges: 1,
          readyAgainAtSeconds: null,
          ...p,
        } as IOffListPress,
      ],
    } as unknown as Parameters<typeof emitOffListPressEntries>[0]);
    return lines.join("\n");
  };
  it("carries the tag after the cooldown, and neither `lasts` nor `back`", () => {
    const l = lineOf({ unseen: true });
    expect(l).toContain(`Sprint (120s cd) ${ENEMY_DEF_UNSEEN_PRESS_TAG}`);
    expect(l).not.toMatch(/lasts|back \d/);
  });
  it("a length read for it is not printed either", () => {
    expect(lineOf({ unseen: true, durationSeconds: 8 })).not.toContain("lasts");
  });
  it("a logged press keeps its plain line", () => {
    const l = lineOf({ readyAgainAtSeconds: 126.6, durationSeconds: 8 });
    expect(l).toContain("Sprint (lasts 8s, 120s cd, back 2:06)");
    expect(l).not.toContain(ENEMY_DEF_UNSEEN_PRESS_TAG);
  });
  it("the legend names the tag", () => {
    expect(OFF_LIST_PRESS_UNSEEN_LEGEND.join("\n")).toContain(
      `\`${ENEMY_DEF_UNSEEN_PRESS_TAG}\` on [PRESS]`,
    );
  });
});
