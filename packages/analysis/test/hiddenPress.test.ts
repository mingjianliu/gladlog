/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * fact3 D35 (5f4142ec r1): a save pressed while its holder was unseen — its
 * aura new in the batch that re-states the unit, no press row — is a press
 * (`hiddenPressMs`), on the `[ENEMY DEF]` / KILL ATTEMPTS path too
 * (`selfSaveCasts`).
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { buildAuraIntervalsUncached } from "../src/utils/auraIntervals";
import { castlessHealCdAuras } from "../src/utils/auraOnlyActivations";
import { isFormReshiftCast } from "../src/utils/castPress";
import { cooldownMayReturnEarlyFor } from "../src/utils/cooldowns";
import {
  enemyDefensiveEventsUncached,
  selfSaveCasts,
} from "../src/utils/enemyDefensives";
import {
  chargelessBatchAuraMs,
  chargelessOwnAuraMs,
  hiddenAuraLifeMs,
  hiddenPressCandidates,
  hiddenPressMs,
  isResyncBatchAt,
  pressRowsWithHidden,
  relistedRunAt,
  RESYNC_BATCH_MIN_APPLIED,
  RESYNC_BATCH_SPAN_MS,
} from "../src/utils/hiddenPress";
import {
  makeAuraEvent,
  makeHealEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const EVASION = "5277";
const BATCH_MS = T0 + 70_516;

const aura = (event: LogEvent, id: string, ms: number, src = "rogue"): any => ({
  spellId: id,
  spellName: id,
  srcUnitId: src,
  destUnitId: "rogue",
  timestamp: ms,
  logLine: { event, timestamp: ms },
});
/** the re-stating batch: `n` APPLIED rows on the rogue in one ms */
const batch = (n: number, withEvasion = true): any[] => [
  ...Array.from({ length: n - (withEvasion ? 1 : 0) }, (_, i) =>
    aura(LogEvent.SPELL_AURA_APPLIED, String(900_000 + i), BATCH_MS, "x"),
  ),
  ...(withEvasion
    ? [aura(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS)]
    : []),
];
const rogue = (auraEvents: any[], casts: any[] = []): any => ({
  id: "rogue",
  name: "rogue",
  auraEvents,
  spellCastEvents: casts,
});

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("hiddenPressMs", () => {
  it("an aura new in a re-stating batch, no press row: a press at the batch", () => {
    expect(hiddenPressMs(rogue(batch(30)), EVASION, T0)).toEqual([BATCH_MS]);
  });
  it("re-stated while already up: no press (the state re-sync)", () => {
    const u = rogue([
      aura(LogEvent.SPELL_AURA_APPLIED, EVASION, T0 + 65_000),
      ...batch(30),
    ]);
    expect(hiddenPressMs(u, EVASION, T0)).toEqual([]);
  });
  it("up before, then removed: a new application in the batch is a press", () => {
    const u = rogue([
      aura(LogEvent.SPELL_AURA_APPLIED, EVASION, T0 + 20_000),
      aura(LogEvent.SPELL_AURA_REMOVED, EVASION, T0 + 30_000),
      ...batch(30),
    ]);
    expect(hiddenPressMs(u, EVASION, T0)).toEqual([BATCH_MS]);
  });
  it("a batch straddling a millisecond boundary is one batch (0284fcd9 r1 0:12: ten rows at .108, five at .109)", () => {
    const u = rogue([
      ...Array.from({ length: 10 }, (_, i) =>
        aura(
          LogEvent.SPELL_AURA_APPLIED,
          String(800_000 + i),
          BATCH_MS - 1,
          "x",
        ),
      ),
      ...batch(5),
    ]);
    expect(hiddenPressMs(u, EVASION, T0)).toEqual([BATCH_MS]);
  });
  it("a press that runs as its own effect aura (Alter Time 342245 → 342246) is found by its aura", () => {
    const u = rogue([
      ...batch(30, false),
      aura(LogEvent.SPELL_AURA_APPLIED, "342246", BATCH_MS),
    ]);
    expect(hiddenPressMs(u, "342245", T0)).toEqual([BATCH_MS]);
  });
  it("a copy applied while seen and re-stated by the batch (Exhilaration → Smoke Screen's Survival of the Fittest) is no hidden press", () => {
    const exhil = {
      spellId: "109304",
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: BATCH_MS - 1 },
    };
    const u = rogue(
      [aura(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS - 1), ...batch(30)],
      [exhil],
    );
    expect(hiddenPressMs(u, EVASION, T0)).toEqual([]);
  });
  it("a press's second same-named aura in the batch is no re-statement (Incarnation: Avatar of Ashamane 252071 beside 102543)", () => {
    const u = rogue([
      aura(LogEvent.SPELL_AURA_APPLIED, "252071", BATCH_MS),
      ...batch(30, false),
      aura(LogEvent.SPELL_AURA_APPLIED, "102543", BATCH_MS),
    ]);
    expect(hiddenPressMs(u, "102543", T0)).toEqual([BATCH_MS]);
  });
  it("Herald of the Sun's proc Avenging Wrath, its bundle in the batch, is no hidden press (136-1-737 2:12)", () => {
    const u = rogue([
      aura(LogEvent.SPELL_AURA_APPLIED, "1241410", BATCH_MS),
      aura(LogEvent.SPELL_AURA_APPLIED, "454351", BATCH_MS),
      ...batch(8, false),
    ]);
    expect(hiddenPressMs(u, "454351", T0)).toEqual([]);
    // without the bundle, the same re-listing keeps it
    const plain = rogue([
      aura(LogEvent.SPELL_AURA_APPLIED, "454351", BATCH_MS),
      ...batch(8, false),
    ]);
    expect(hiddenPressMs(plain, "454351", T0)).toEqual([BATCH_MS]);
  });
  it("a stealth opener's cast in the batch's ms leaves the hidden press (51-4 0:08 Trueshot beside Moonlight Chakram)", () => {
    const opener = {
      spellId: "1264949",
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: BATCH_MS },
    };
    expect(hiddenPressMs(rogue(batch(30), [opener]), EVASION, T0)).toEqual([
      BATCH_MS,
    ]);
  });
  it("a press row beside it, or no batch: no hidden press", () => {
    const cast = {
      spellId: EVASION,
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: BATCH_MS + 3 },
    };
    expect(hiddenPressMs(rogue(batch(30), [cast]), EVASION, T0)).toEqual([]);
    expect(hiddenPressMs(rogue(batch(3)), EVASION, T0)).toEqual([]);
  });
});

describe("Reforestation with its removal missing (GH #235)", () => {
  const tree = "33891";
  const marker = "392360";
  const swiftmend = "18562";
  const druid = "druid";
  const resetAt = BATCH_MS + 9_242;
  const endMs = BATCH_MS + 20_000;
  const ownAura = (event: LogEvent, id: string, ms: number) =>
    makeAuraEvent(event, id, ms, druid, druid, "BUFF");
  const cast = (id: string, ms: number) =>
    makeSpellCastEvent(id, ms, "ally", "Ally", druid);

  function reforestation(
    options: {
      healSource?: string;
      healOffsetMs?: number;
      formSource?: string;
      previousStacks?: number;
      resetCastMs?: number;
      earlierSwiftmend?: boolean;
      lostStacks?: boolean;
      died?: boolean;
      dispelled?: boolean;
      treePressAt?: number;
      treePressStartsNewForm?: boolean;
      noHeal?: boolean;
      sotf?: { offsetMs: number; event?: LogEvent; source?: string };
    } = {},
  ) {
    return makeUnit(druid, {
      spec: CombatUnitSpec.Druid_Restoration,
      auraEvents: [
        {
          ...ownAura(
            LogEvent.SPELL_AURA_APPLIED_DOSE,
            marker,
            BATCH_MS - 21_252,
          ),
          amount: options.previousStacks ?? 3,
        },
        ...(options.lostStacks
          ? [ownAura(LogEvent.SPELL_AURA_REMOVED_DOSE, marker, BATCH_MS - 100)]
          : []),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "117679",
          BATCH_MS,
          options.formSource ?? druid,
          druid,
          "BUFF",
        ),
        ownAura(LogEvent.SPELL_AURA_APPLIED, tree, BATCH_MS),
        ...Array.from({ length: RESYNC_BATCH_MIN_APPLIED }, (_, i) =>
          ownAura(LogEvent.SPELL_AURA_APPLIED, String(900_000 + i), BATCH_MS),
        ),
        ...(options.treePressAt !== undefined &&
        options.treePressAt > BATCH_MS + RESYNC_BATCH_SPAN_MS
          ? [
              ownAura(
                LogEvent.SPELL_AURA_REMOVED,
                tree,
                options.treePressAt - 20,
              ),
              ownAura(LogEvent.SPELL_AURA_APPLIED, tree, options.treePressAt),
              ...(options.treePressStartsNewForm
                ? [
                    ownAura(
                      LogEvent.SPELL_AURA_REFRESH,
                      "117679",
                      options.treePressAt,
                    ),
                  ]
                : []),
            ]
          : []),
        ...(options.sotf
          ? [
              makeAuraEvent(
                options.sotf.event ?? LogEvent.SPELL_AURA_APPLIED,
                "114108",
                BATCH_MS + options.sotf.offsetMs,
                options.sotf.source ?? druid,
                druid,
                "BUFF",
              ),
            ]
          : []),
        ownAura(LogEvent.SPELL_AURA_APPLIED, marker, resetAt),
        ownAura(LogEvent.SPELL_AURA_REMOVED, tree, BATCH_MS + 9_977),
      ],
      spellCastEvents: [
        ...(options.earlierSwiftmend
          ? [cast(swiftmend, BATCH_MS - 2_000)]
          : []),
        ...(options.treePressAt === undefined
          ? []
          : [cast(tree, options.treePressAt)]),
        cast(swiftmend, options.resetCastMs ?? resetAt - 10),
      ],
      healOut: options.noHeal
        ? []
        : [
            {
              ...makeHealEvent(
                BATCH_MS + (options.healOffsetMs ?? -40),
                options.healSource ?? druid,
                100,
              ),
              spellId: swiftmend,
            },
          ],
      deathRecords: options.died
        ? [{ event: LogEvent.UNIT_DIED, timestamp: BATCH_MS - 100 }]
        : [],
      actionIn: options.dispelled
        ? [
            {
              destUnitId: druid,
              extraSpellId: marker,
              logLine: {
                event: LogEvent.SPELL_DISPEL,
                timestamp: BATCH_MS - 100,
              },
            },
          ]
        : [],
    });
  }

  it("keeps the aura-only activation and spends no cooldown when the trigger and restart are logged", () => {
    const unit = reforestation();
    expect(hiddenPressMs(unit, tree, T0, endMs)).toEqual([]);
    expect(castlessHealCdAuras(unit, T0, endMs)).toEqual([
      expect.objectContaining({
        atSeconds: (BATCH_MS - T0) / 1000,
        spellId: tree,
        family: "heal",
      }),
    ]);
  });

  it.each([
    { healSource: "someone-else" },
    { healOffsetMs: -51 },
    { formSource: "someone-else" },
    { previousStacks: 2 },
    { resetCastMs: resetAt - 51 },
    { earlierSwiftmend: true },
    { lostStacks: true },
    { died: true },
    { dispelled: true },
  ])(
    "preserves the unseen press without the complete sequence (%j)",
    (options) => {
      const unit = reforestation(options);
      expect(hiddenPressMs(unit, tree, T0, endMs)).toEqual([BATCH_MS]);
      expect(castlessHealCdAuras(unit, T0, endMs)).toEqual([]);
    },
  );

  // pipeline T531, d02ff7c4 r6 63.757 s: no Swiftmend heal, a fresh Soul of
  // the Forest 62 ms after the form
  it("reads a fresh Soul of the Forest as the trigger when no heal is logged (T531)", () => {
    const unit = reforestation({ noHeal: true, sotf: { offsetMs: 62 } });
    expect(hiddenPressMs(unit, tree, T0, endMs)).toEqual([]);
    expect(castlessHealCdAuras(unit, T0, endMs)).toEqual([
      expect.objectContaining({
        atSeconds: (BATCH_MS - T0) / 1000,
        spellId: tree,
        family: "heal",
      }),
    ]);
  });

  it.each([
    { noHeal: true },
    {
      noHeal: true,
      sotf: { offsetMs: 62, event: LogEvent.SPELL_AURA_REFRESH },
    },
    { noHeal: true, sotf: { offsetMs: 201 } },
    { noHeal: true, sotf: { offsetMs: -1 } },
    { noHeal: true, sotf: { offsetMs: 62, source: "someone-else" } },
    { noHeal: true, sotf: { offsetMs: 62 }, previousStacks: 2 },
    { noHeal: true, sotf: { offsetMs: 62 }, resetCastMs: resetAt - 51 },
    { noHeal: true, sotf: { offsetMs: 62 }, died: true },
  ])(
    "preserves the unseen press without a fresh Soul of the Forest proof (%j)",
    (options) => {
      const unit = reforestation(options);
      expect(hiddenPressMs(unit, tree, T0, endMs)).toEqual([BATCH_MS]);
      expect(castlessHealCdAuras(unit, T0, endMs)).toEqual([]);
    },
  );

  it("does not borrow the restart from after the window being analyzed", () => {
    const unit = reforestation();
    expect(hiddenPressMs(unit, tree, T0, resetAt - 1)).toEqual([BATCH_MS]);
    expect(castlessHealCdAuras(unit, T0, resetAt - 1)).toEqual([]);
  });

  it("keeps a real Tree of Life press beside the batch ahead of the inferred proc", () => {
    const unit = reforestation({ treePressAt: BATCH_MS + 3 });
    const presses = pressRowsWithHidden(
      unit,
      (id) => id === tree,
      T0,
      endMs,
    ).filter((row) => row.spellId === tree);
    expect(
      presses.map((row) => [row.logLine.timestamp, row.unseenPress]),
    ).toEqual([[BATCH_MS + 3, undefined]]);
    expect(castlessHealCdAuras(unit, T0, endMs)).toEqual([]);
  });

  it.each([
    { kind: "a new activation", delayMs: 1_200, treePressStartsNewForm: true },
    { kind: "a shift back", delayMs: 1_200, treePressStartsNewForm: false },
    { kind: "a shift back", delayMs: 800, treePressStartsNewForm: false },
  ])("keeps the Reforestation proc beside $kind $delayMs ms later", (test) => {
    const treePressAt = BATCH_MS + test.delayMs;
    const unit = reforestation({
      treePressAt,
      treePressStartsNewForm: test.treePressStartsNewForm,
    });
    const presses = pressRowsWithHidden(
      unit,
      (id) => id === tree,
      T0,
      endMs,
    ).filter((row) => row.spellId === tree && !isFormReshiftCast(unit, row));
    expect(
      presses.map((row) => [row.logLine.timestamp, row.unseenPress]),
    ).toEqual(test.treePressStartsNewForm ? [[treePressAt, undefined]] : []);
    expect(hiddenPressMs(unit, tree, T0, endMs)).toEqual([]);
    expect(castlessHealCdAuras(unit, T0, endMs)).toEqual([
      expect.objectContaining({
        atSeconds: (BATCH_MS - T0) / 1000,
        spellId: tree,
        family: "heal",
      }),
    ]);
  });
});

describe("T276 × the interval builder and the save reader (codex 85-tk-L2-T276-3 #1 #2)", () => {
  const pressAt = BATCH_MS - 30_000;
  const cast = (ms: number): any => ({
    spellId: EVASION,
    logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
  });
  const COMBAT = { startTime: T0, endTime: T0 + 200_000 } as any;
  const evasionRuns = (u: any) =>
    buildAuraIntervalsUncached(u, COMBAT)
      .filter((iv) => iv.spellId === EVASION)
      .map((iv) => [iv.fromS, iv.toS, iv.inferredEnd]);
  it("the builder reads a batch row with no charge as the run under way, as the timeline does", () => {
    // pressed 30 s before the batch, never REMOVED until 5 s after it: one
    // run (before: closed at its 10 s cap, a new run from the batch)
    const under = rogue(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, EVASION, pressAt),
        ...batch(30),
        aura(LogEvent.SPELL_AURA_REMOVED, EVASION, BATCH_MS + 5_000),
      ],
      [cast(pressAt)],
    );
    expect(relistedRunAt(under, EVASION, BATCH_MS)).toBe(true);
    expect(evasionRuns(under)).toEqual([[40.516, 75.516, false]]);
    // no REMOVED: the run is open and the row carries it to the batch
    const open = rogue(
      [aura(LogEvent.SPELL_AURA_APPLIED, EVASION, pressAt), ...batch(30)],
      [cast(pressAt)],
    );
    expect(evasionRuns(open)).toEqual([[40.516, 70.516, true]]);
    // a batch row the unit had a charge for is still a new run
    const charged = rogue(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS - 121_000),
        ...batch(30),
      ],
      [cast(BATCH_MS - 121_000)],
    );
    expect(evasionRuns(charged)).toHaveLength(2);
  });
  it("selfSaveCasts states a no-charge batch row that lists no run again as a save with no press — beside T336's cast-borne copy", () => {
    // the press 30 s before put nothing on the unit (on an ally); another
    // spell pressed in the batch row's instant brought the aura (Mass
    // Barrier's Blazing Barrier)
    const carrier = {
      spellId: "414660",
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: BATCH_MS + 1 },
    };
    const other = rogue(batch(30), [
      { ...cast(pressAt), destUnitId: "ally" },
      carrier,
    ]);
    expect(chargelessBatchAuraMs(other, EVASION, T0)).toEqual([BATCH_MS]);
    expect(
      selfSaveCasts(other, T0).filter((c) => c.atSeconds === 70.516),
    ).toHaveLength(1);
    expect(
      selfSaveCasts(other, T0).find((c) => c.atSeconds === 70.516)?.unseenPress,
    ).toBeFalsy();
    // the run under way listed again is no second save
    const under = rogue(
      [aura(LogEvent.SPELL_AURA_APPLIED, EVASION, pressAt), ...batch(30)],
      [cast(pressAt)],
    );
    expect(
      selfSaveCasts(under, T0).filter((c) => c.atSeconds === 70.516),
    ).toHaveLength(0);
  });
});

describe("T276 × bundle C review (codex 80-WSL-BWC-1 #6 #7 #8)", () => {
  const COMBAT = { startTime: T0, endTime: T0 + 200_000 } as any;
  const at = (s: number) => T0 + s * 1000;
  const castOf = (id: string, ms: number, dest?: string): any => ({
    spellId: id,
    srcUnitId: "rogue",
    ...(dest ? { destUnitId: dest } : {}),
    logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
  });
  /** `n` APPLIED rows of other auras at `ms` plus `ids` — a re-stating batch */
  const batchWith = (ms: number, ids: string[], n = 30): any[] => [
    ...Array.from({ length: n - ids.length }, (_, i) =>
      aura(LogEvent.SPELL_AURA_APPLIED, String(920_000 + i), ms, "x"),
    ),
    ...ids.map((id) => aura(LogEvent.SPELL_AURA_APPLIED, id, ms)),
  ];
  const runs = (u: any, id: string, resync?: any[]) =>
    buildAuraIntervalsUncached(u, COMBAT, undefined, resync)
      .filter((iv) => iv.spellId === id)
      .map((iv) => [iv.fromS, iv.toS]);

  it("#7 过滤后的流 + 完整的 resyncRows:和完整流读出同一段", () => {
    const rows = [
      aura(LogEvent.SPELL_AURA_APPLIED, EVASION, at(40)),
      ...batchWith(at(70), [EVASION]),
      aura(LogEvent.SPELL_AURA_REMOVED, EVASION, at(75)),
    ];
    const full = rogue(rows, [castOf(EVASION, at(40))]);
    const filtered = rogue(
      rows.filter((r) => r.spellId === EVASION),
      [castOf(EVASION, at(40))],
    );
    expect(runs(full, EVASION)).toEqual([[40, 75]]);
    expect(runs(filtered, EVASION, rows)).toEqual([[40, 75]]);
  });

  it("#6 Alter Time 按 342245、光环 342246:充能按拥有它的冷却判,区间不断、不多一条自救", () => {
    const CAST = "342245";
    const AURA = "342246";
    const u = rogue(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, AURA, at(60)),
        ...batchWith(at(90), [AURA]),
        aura(LogEvent.SPELL_AURA_REMOVED, AURA, at(95)),
      ],
      [castOf(CAST, at(60))],
    );
    expect(relistedRunAt(u, AURA, at(90))).toBe(true);
    expect(runs(u, AURA)).toEqual([[60, 95]]);
    expect(selfSaveCasts(u, T0).filter((c) => c.atSeconds === 90)).toEqual([]);
  });

  it("T423 区间构建器的无充能读数也只读到回合结束:日志尾部的按键不把回合内的一段并回去", () => {
    const SINISTER = "193315";
    // up from an unseen press at 40 s, listed again at 70 s beside another
    // press, gone at 75 s; the button's next logged press is at 80 s
    const u = rogue(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, EVASION, at(40)),
        ...batchWith(at(70), [EVASION]),
        aura(LogEvent.SPELL_AURA_REMOVED, EVASION, at(75)),
      ],
      [castOf(SINISTER, at(70) + 1, "enemy"), castOf(EVASION, at(80))],
    );
    const runsIn = (endS: number) =>
      buildAuraIntervalsUncached(u, {
        startTime: T0,
        endTime: at(endS),
        units: { rogue: u },
      })
        .filter((iv) => iv.spellId === EVASION)
        .map((iv) => [iv.fromS, iv.toS]);
    // the press at 80 s inside the round: no charge at 70 s, one run
    expect(runsIn(200)).toEqual([[40, 75]]);
    // the round ended at 78 s: that press is not the round's, and the row
    // at 70 s is read as every other reader reads it
    expect(runsIn(78)).not.toEqual([[40, 75]]);
    expect(hiddenPressMs(u, EVASION, T0, at(78))).toEqual([at(70)]);
    expect(chargelessOwnAuraMs(u, EVASION, -Infinity, at(78))).toEqual([]);
    expect(chargelessOwnAuraMs(u, EVASION, -Infinity)).toEqual([at(70)]);
  });

  it("#8 回合结束后日志尾部的按键不改变回合内的判断", () => {
    const SINISTER = "193315";
    const u = rogue(
      [
        ...batchWith(at(68), [EVASION]),
        aura(LogEvent.SPELL_AURA_REMOVED, EVASION, at(69)),
      ],
      [castOf(SINISTER, at(68) + 1, "enemy"), castOf(EVASION, at(71))],
    );
    const inRound = selfSaveCasts(u, T0, [], at(70)).filter(
      (c) => c.atSeconds === 68,
    );
    expect(inRound).toHaveLength(1);
    expect(inRound[0]!.unseenPress).toBe(true);
    expect(inRound[0]!.noPressLogged).toBeFalsy();
    expect(hiddenPressMs(u, EVASION, T0, at(70))).toEqual([at(68)]);
    // …and the [ENEMY DEF] reader on a bare start / end span reads the
    // round's end its caller handed (85-tk-L2-T276-bwc-1 #1)
    const span = { startTime: T0, endTime: at(72) };
    const ev = enemyDefensiveEventsUncached(u, [], span, at(70)).filter(
      (e) => Math.abs(e.atSeconds - 68) < 1e-6,
    );
    expect(ev.length).toBeGreaterThan(0);
    expect(ev.every((e) => !e.noPressLogged)).toBe(true);
  });
});

describe("selfSaveCasts — a hidden press of a save", () => {
  it("is listed at the batch, marked unseen", () => {
    expect(selfSaveCasts(rogue(batch(30)), T0)).toEqual([
      {
        atSeconds: 70.516,
        spellId: EVASION,
        spellName: "Evasion",
        unseenPress: true,
      },
    ]);
  });
});

// mutationProbe.ts (2026-10-24): 16 of 34 mutants of hiddenPress.ts survived
// every test in the repo — mostly the window bounds. Each case pins one; the
// two left (`d > 0` / `&&` in `hiddenAuraLifeMs`) are equivalent on the real
// data: no spell has a duration ≤ 0.
describe("hiddenPressMs — the bounds no test pinned", () => {
  const SPAN = RESYNC_BATCH_SPAN_MS;
  const MIN = RESYNC_BATCH_MIN_APPLIED;
  /** `n` APPLIED rows of other auras at `ms`, plus Evasion at `evasionMs` */
  const batchAt = (n: number, ms: number, evasionMs = ms): any[] => [
    ...Array.from({ length: n - 1 }, (_, i) =>
      aura(LogEvent.SPELL_AURA_APPLIED, String(910_000 + i), ms, "x"),
    ),
    aura(LogEvent.SPELL_AURA_APPLIED, EVASION, evasionMs),
  ];
  const cast = (ms: number): any => ({
    spellId: EVASION,
    logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
  });

  it("the window includes rows exactly at its start and at its end", () => {
    const u = rogue(batchAt(30, BATCH_MS));
    expect(hiddenPressMs(u, EVASION, BATCH_MS, BATCH_MS)).toEqual([BATCH_MS]);
  });
  it("a batch outside the window is not read", () => {
    const u = rogue(batchAt(30, BATCH_MS));
    expect(hiddenPressMs(u, EVASION, BATCH_MS + 1)).toEqual([]);
    expect(hiddenPressMs(u, EVASION, T0, BATCH_MS - 1)).toEqual([]);
  });
  it("exactly the minimum batch size is a batch; one fewer is not", () => {
    expect(hiddenPressMs(rogue(batchAt(MIN, BATCH_MS)), EVASION, T0)).toEqual([
      BATCH_MS,
    ]);
    expect(
      hiddenPressMs(rogue(batchAt(MIN - 1, BATCH_MS)), EVASION, T0),
    ).toEqual([]);
  });
  it("a batch row exactly SPAN ms from the aura counts toward the batch", () => {
    // MIN − 1 rows at the batch ms, the aura SPAN ms later: MIN in the span
    const u = rogue(batchAt(MIN, BATCH_MS, BATCH_MS + SPAN));
    expect(hiddenPressMs(u, EVASION, T0)).toEqual([BATCH_MS + SPAN]);
  });
  it("a press row exactly PAIR ms away is the aura's own press", () => {
    const u = rogue(batchAt(30, BATCH_MS), [cast(BATCH_MS - 1000)]);
    expect(hiddenPressMs(u, EVASION, T0)).toEqual([]);
  });
  it("T276: no press without a charge — where the log shows what the aura is instead", () => {
    // Evasion: 120 s, one charge. A logged press inside the cooldown before
    // the batch spent it, and the run that press began was never REMOVED
    const run = (pressAt: number) =>
      rogue(
        [aura(LogEvent.SPELL_AURA_APPLIED, EVASION, pressAt), ...batch(30)],
        [cast(pressAt)],
      );
    // (read from before the round's start: the rows of the run are in it)
    const FROM = T0 - 200_000;
    expect(hiddenPressMs(run(BATCH_MS - 30_000), EVASION, FROM)).toEqual([]);
    expect(hiddenPressMs(run(BATCH_MS - 119_000), EVASION, FROM)).toEqual([]);
    // the cooldown ran out before the batch: a press made unseen
    expect(hiddenPressMs(run(BATCH_MS - 121_000), EVASION, FROM)).toEqual([
      BATCH_MS,
    ]);
    // the count alone refuses nothing: the run ended in the log and no other
    // press stands in the batch's instant
    const ended = rogue(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS - 30_000),
        aura(LogEvent.SPELL_AURA_REMOVED, EVASION, BATCH_MS - 20_000),
        ...batch(30),
      ],
      [cast(BATCH_MS - 30_000)],
    );
    expect(hiddenPressMs(ended, EVASION, T0)).toEqual([BATCH_MS]);
    expect(chargelessBatchAuraMs(ended, EVASION, T0)).toEqual([]);
  });
  it("T276: a cooldown the ledger can bring back early is not refused on the static number", () => {
    // Sprint: a conditional rate row (`cooldownMayReturnEarlyFor`) — a press
    // 30 s before proves no empty pool
    const SPRINT = "2983";
    const sprintBatch = [
      ...batch(30, false),
      aura(LogEvent.SPELL_AURA_APPLIED, SPRINT, BATCH_MS),
    ];
    const u = rogue(sprintBatch, [
      {
        spellId: SPRINT,
        logLine: {
          event: LogEvent.SPELL_CAST_SUCCESS,
          timestamp: BATCH_MS - 30_000,
        },
      },
    ]);
    expect(cooldownMayReturnEarlyFor(u, SPRINT)).toBe(true);
    expect(cooldownMayReturnEarlyFor(u, EVASION)).toBe(false);
    expect(hiddenPressMs(u, SPRINT, T0)).toEqual([BATCH_MS]);
    expect(chargelessBatchAuraMs(u, SPRINT, T0)).toEqual([]);
  });
  it("T276: 没有充能的批次行归它的读者 — 之前的一段没 REMOVED 就是续列,没有自己的一段就是别的技能带起的光环", () => {
    // pressed 30 s before (its aura row beside the cast, never REMOVED),
    // listed again in the batch past its 10 s length: the run under way
    const pressAt = BATCH_MS - 30_000;
    const under = rogue(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, EVASION, pressAt),
        ...batchAt(30, BATCH_MS),
      ],
      [cast(pressAt)],
    );
    expect(hiddenPressMs(under, EVASION, T0)).toEqual([]);
    expect(chargelessBatchAuraMs(under, EVASION, T0)).toEqual([BATCH_MS]);
    expect(relistedRunAt(under, EVASION, BATCH_MS)).toBe(true);
    // the press put no aura on the unit itself (Guardian Spirit on an ally):
    // the batch's aura lists no run of the unit's again
    // and another spell pressed in the batch row's instant, its carrier
    const carrier = {
      spellId: "64843",
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: BATCH_MS + 1 },
    };
    const other = rogue(batchAt(30, BATCH_MS), [cast(pressAt), carrier]);
    expect(hiddenPressMs(other, EVASION, T0)).toEqual([]);
    expect(chargelessBatchAuraMs(other, EVASION, T0)).toEqual([BATCH_MS]);
    expect(relistedRunAt(other, EVASION, BATCH_MS)).toBe(false);
    // …or the button is pressed again inside the cooldown AFTER the batch:
    // a press at the batch would leave that logged press without a charge
    // (codex 85-tk-L2-T276-1 #7; 605 a431153b r2, Guardian Spirit in Divine
    // Hymn's instant, pressed on an ally 8.5 s later)
    const gone = aura(LogEvent.SPELL_AURA_REMOVED, EVASION, BATCH_MS + 1_200);
    const after = rogue(
      [...batchAt(30, BATCH_MS), gone],
      [cast(BATCH_MS + 8_500), carrier],
    );
    expect(hiddenPressMs(after, EVASION, T0)).toEqual([]);
    expect(chargelessBatchAuraMs(after, EVASION, T0)).toEqual([BATCH_MS]);
    // (alone, the later press proves nothing either)
    const afterAlone = rogue(
      [...batchAt(30, BATCH_MS), gone],
      [cast(BATCH_MS + 8_500)],
    );
    expect(hiddenPressMs(afterAlone, EVASION, T0)).toEqual([BATCH_MS]);
    // a cast kept past the reading's own window (the round's end) is no
    // press of the round (codex 85-tk-L2-T276-1b #3)
    expect(hiddenPressMs(after, EVASION, T0, BATCH_MS + 5_000)).toEqual([
      BATCH_MS,
    ]);
    // …and the cast-reading families' rows carry the same window (pipeline
    // T423, GH #242): the unseen press is among them only read to that end
    const unseenRows = (toMs?: number) =>
      pressRowsWithHidden(after, (id) => id === EVASION, T0, toMs)
        .filter((r) => r.unseenPress)
        .map((r) => r.logLine.timestamp);
    expect(unseenRows()).toEqual([]);
    expect(unseenRows(BATCH_MS + 5_000)).toEqual([BATCH_MS]);
    // a REMOVED past the next logged press may be that press's own (-1b #2)
    const lateEnd = rogue(
      [
        ...batchAt(30, BATCH_MS),
        aura(LogEvent.SPELL_AURA_REMOVED, EVASION, BATCH_MS + 18_500),
      ],
      [cast(BATCH_MS + 8_500), carrier],
    );
    expect(hiddenPressMs(lateEnd, EVASION, T0)).toEqual([BATCH_MS]);
    // …but a press made on an ally puts nothing on the unit: the unit's own
    // aura ending after it still dates the batch row (-1c #1)
    const allyPress = rogue(
      [
        ...batchAt(30, BATCH_MS),
        aura(LogEvent.SPELL_AURA_REMOVED, EVASION, BATCH_MS + 2_501),
      ],
      [{ ...cast(BATCH_MS + 2_500), destUnitId: "ally" }, carrier],
    );
    expect(hiddenPressMs(allyPress, EVASION, T0)).toEqual([]);
    // the batch is only the latest the press can have been: with no end of
    // the aura logged, how long before it is unknown, and a later press
    // refuses nothing
    const noEnd = rogue(batchAt(30, BATCH_MS), [
      cast(BATCH_MS + 8_500),
      carrier,
    ]);
    expect(hiddenPressMs(noEnd, EVASION, T0)).toEqual([BATCH_MS]);
    // with no carrier beside it the count proves nothing: a press
    const alone = rogue(batchAt(30, BATCH_MS), [cast(pressAt)]);
    expect(hiddenPressMs(alone, EVASION, T0)).toEqual([BATCH_MS]);
    // with a charge back it is a press made unseen, and no re-listing
    const back = rogue(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS - 121_000),
        ...batchAt(30, BATCH_MS),
      ],
      [cast(BATCH_MS - 121_000)],
    );
    expect(hiddenPressMs(back, EVASION, T0)).toEqual([BATCH_MS]);
    expect(chargelessBatchAuraMs(back, EVASION, T0)).toEqual([]);
    expect(relistedRunAt(back, EVASION, BATCH_MS)).toBe(false);
  });
  it("re-stated exactly SPAN ms later is a re-statement, not a press", () => {
    const u = rogue([
      ...batchAt(30, BATCH_MS),
      aura(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS + SPAN),
    ]);
    expect(hiddenPressMs(u, EVASION, T0)).toEqual([]);
    const later = rogue([
      ...batchAt(30, BATCH_MS),
      aura(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS + SPAN + 1),
    ]);
    expect(hiddenPressMs(later, EVASION, T0)).toEqual([BATCH_MS]);
  });
  it("up until exactly the official length + 1 s: a re-listing then is no new press", () => {
    const life = hiddenAuraLifeMs(EVASION);
    const first = T0 + 10_000;
    const atEdge = rogue([
      aura(LogEvent.SPELL_AURA_APPLIED, EVASION, first),
      ...batchAt(30, first + life),
    ]);
    expect(hiddenPressMs(atEdge, EVASION, T0)).toEqual([]);
    const past = rogue([
      aura(LogEvent.SPELL_AURA_APPLIED, EVASION, first),
      ...batchAt(30, first + life + 1),
    ]);
    expect(hiddenPressMs(past, EVASION, T0)).toEqual([first + life + 1]);
  });
  it("Prowl removes 252071: the re-listing of the still-running 102543 is no press (fact7 D34)", () => {
    const press = T0 + 6_000;
    const prowl = press + 1_400;
    const listedAt = prowl + 270;
    const at = (event: LogEvent, id: string, ms: number) => ({
      ...aura(event, id, ms),
      destUnitId: "rogue",
    });
    const u = rogue([
      at(LogEvent.SPELL_AURA_APPLIED, "102543", press),
      at(LogEvent.SPELL_AURA_APPLIED, "252071", press),
      at(LogEvent.SPELL_AURA_REMOVED, "252071", prowl),
      ...Array.from({ length: 29 }, (_, i) =>
        aura(LogEvent.SPELL_AURA_APPLIED, String(920_000 + i), listedAt, "x"),
      ),
      at(LogEvent.SPELL_AURA_APPLIED, "102543", listedAt),
      at(LogEvent.SPELL_AURA_REMOVED, "102543", press + 25_000),
    ]);
    expect(hiddenPressMs(u, "102543", T0)).toEqual([]);
  });
  it("a run a talent took past its length: the re-listing near its end is no press", () => {
    const first = T0 + 6_000;
    const life = hiddenAuraLifeMs(EVASION);
    const listedAt = first + life + 1;
    const batchAt = (ms: number) =>
      Array.from({ length: RESYNC_BATCH_MIN_APPLIED }, (_, i) =>
        aura(
          LogEvent.SPELL_AURA_APPLIED,
          i === 0 ? EVASION : String(930_000 + i),
          ms,
          i === 0 ? "rogue" : "x",
        ),
      );
    const relisted = rogue([
      aura(LogEvent.SPELL_AURA_APPLIED, EVASION, first),
      ...batchAt(listedAt),
      aura(LogEvent.SPELL_AURA_REMOVED, EVASION, listedAt + 400),
    ]);
    expect(hiddenPressMs(relisted, EVASION, T0)).toEqual([]);
    // the same rows with the second run at full length: its own press
    const pressed = rogue([
      aura(LogEvent.SPELL_AURA_APPLIED, EVASION, first),
      ...batchAt(listedAt),
      aura(LogEvent.SPELL_AURA_REMOVED, EVASION, listedAt + life),
    ]);
    expect(hiddenPressMs(pressed, EVASION, T0)).toEqual([listedAt]);
  });
  it("both of a press's auras down: a batch that lists one of them is a press", () => {
    const first = T0 + 6_000;
    const listedAt = first + 40_000;
    const at = (event: LogEvent, id: string, ms: number) => ({
      ...aura(event, id, ms),
      destUnitId: "rogue",
    });
    const u = rogue([
      at(LogEvent.SPELL_AURA_APPLIED, "102543", first),
      at(LogEvent.SPELL_AURA_APPLIED, "252071", first),
      at(LogEvent.SPELL_AURA_REMOVED, "252071", first + 1_000),
      at(LogEvent.SPELL_AURA_REMOVED, "102543", first + 20_000),
      ...Array.from({ length: 29 }, (_, i) =>
        aura(LogEvent.SPELL_AURA_APPLIED, String(920_000 + i), listedAt, "x"),
      ),
      at(LogEvent.SPELL_AURA_APPLIED, "102543", listedAt),
    ]);
    expect(hiddenPressMs(u, "102543", T0)).toEqual([listedAt]);
  });
  it("a run's REMOVED lost, a new press first seen late: the gap from the last row says it (codex 04-1)", () => {
    const u = rogue([
      aura(LogEvent.SPELL_AURA_APPLIED, EVASION, T0 + 1_000),
      ...batch(30),
      aura(LogEvent.SPELL_AURA_REMOVED, EVASION, BATCH_MS + 9_000),
    ]);
    expect(hiddenPressMs(u, EVASION, T0)).toEqual([BATCH_MS]);
  });
  it("a press of two same-named auras: one's logged REMOVED keeps the press up across the other's re-listing (Alter Time 342245 / 342246)", () => {
    // untilOf's "up to its own REMOVED" is only visible here: the run of
    // 342246 is searched past the other id's rows to its REMOVED, so a
    // re-listing of 342245 in between finds the press still up
    const first = T0 + 10_000;
    const listedAt = first + hiddenAuraLifeMs("342246") + 5_000;
    const at = (event: LogEvent, id: string, ms: number) => ({
      ...aura(event, id, ms),
      destUnitId: "rogue",
    });
    const u = rogue([
      at(LogEvent.SPELL_AURA_APPLIED, "342246", first),
      ...Array.from({ length: 29 }, (_, i) =>
        aura(LogEvent.SPELL_AURA_APPLIED, String(920_000 + i), listedAt, "x"),
      ),
      at(LogEvent.SPELL_AURA_APPLIED, "342245", listedAt),
      at(LogEvent.SPELL_AURA_REMOVED, "342246", listedAt + 2_000),
    ]);
    expect(hiddenPressMs(u, "342245", T0)).toEqual([]);
  });
});

describe("hiddenPressMs — a summon that brings the aura (fact10 D7)", () => {
  const SACRED_WEAPON = "432472";
  const SW_AURA = "432502";
  const paladin = (summonMs: number | null): any => ({
    id: "rogue",
    name: "paladin",
    auraEvents: [
      ...batch(8, false),
      aura(LogEvent.SPELL_AURA_APPLIED, SW_AURA, BATCH_MS),
    ],
    spellCastEvents: [],
    actionOut:
      summonMs === null
        ? []
        : [
            {
              spellId: "434132",
              srcUnitId: "rogue",
              destUnitId: "weapon",
              logLine: { event: LogEvent.SPELL_SUMMON, timestamp: summonMs },
            },
          ],
  });
  it("070c4933 0:39.94: Blessing of the Forge's Sacred Weapon in the Avenging Crusader's bundle is no Holy Armaments press", () => {
    expect(hiddenPressMs(paladin(BATCH_MS + 1), SACRED_WEAPON, T0)).toEqual([]);
  });
  it("without the summon (or one far from the aura) the batch's new aura is still a hidden press", () => {
    expect(hiddenPressMs(paladin(null), SACRED_WEAPON, T0)).toEqual([BATCH_MS]);
    expect(hiddenPressMs(paladin(BATCH_MS + 500), SACRED_WEAPON, T0)).toEqual([
      BATCH_MS,
    ]);
  });
});

describe("hiddenPressMs — an aura that proves another cooldown's press (fact10 D23)", () => {
  const FROZEN_ORB = "84714";
  const FREEZING_RAIN = "270232";
  const mage = (rainMs: number, casts: any[] = []): any =>
    rogue(
      [
        ...batch(8, false),
        aura(LogEvent.SPELL_AURA_APPLIED, FREEZING_RAIN, rainMs),
      ],
      casts,
    );
  it("733ef717 0:09.816: Freezing Rain new in the re-stating batch, no orb row — the orb was pressed while unseen", () => {
    const u = mage(BATCH_MS);
    expect(hiddenPressMs(u, FROZEN_ORB, T0)).toEqual([BATCH_MS]);
    // the [ENEMY CD] reader asks the orb because the rain names it
    expect([...hiddenPressCandidates(u, (id) => id === FROZEN_ORB)]).toEqual([
      FROZEN_ORB,
    ]);
    expect(
      pressRowsWithHidden(u, (id) => id === FROZEN_ORB, T0).map((r) => [
        r.spellId,
        r.logLine.timestamp,
        (r as any).unseenPress ?? false,
      ]),
    ).toEqual([[FROZEN_ORB, BATCH_MS, true]]);
  });
  it("an orb row beside it, or a rain outside a batch: no hidden press", () => {
    const orb = {
      spellId: FROZEN_ORB,
      spellName: "Frozen Orb",
      srcUnitId: "rogue",
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: BATCH_MS - 20 },
    };
    expect(hiddenPressMs(mage(BATCH_MS, [orb]), FROZEN_ORB, T0)).toEqual([]);
    expect(hiddenPressMs(mage(BATCH_MS + 3_000), FROZEN_ORB, T0)).toEqual([]);
  });
  it("fact12 D34: Ray of Frost's channel buff 269748 new in the batch proves 205021 pressed unseen", () => {
    // fcee94ea r0 0:18.2: out of Greater Invisibility, no 205021 SUCCESS
    const RAY = "205021";
    const u = rogue([
      ...batch(8, false),
      aura(LogEvent.SPELL_AURA_APPLIED, "269748", BATCH_MS),
    ]);
    expect(hiddenPressMs(u, RAY, T0)).toEqual([BATCH_MS]);
    expect([...hiddenPressCandidates(u, (id) => id === RAY)]).toEqual([RAY]);
  });
});

describe("hiddenPressMs — Herald of the Sun's proc bundle bound", () => {
  // the proc Avenging Wrath comes with its bundle in the same few ms: a
  // bundle row exactly SPAN ms from it still marks the proc (no press)
  const AW = "31884";
  const at = (id: string, ms: number, src = "rogue") =>
    aura(LogEvent.SPELL_AURA_APPLIED, id, ms, src);
  const withBundleAt = (offset: number) =>
    rogue([
      ...Array.from({ length: 29 }, (_, i) =>
        at(String(930_000 + i), BATCH_MS, "x"),
      ),
      at(AW, BATCH_MS),
      at("445206", BATCH_MS + offset, "rogue"),
    ]);
  it("a bundle row exactly SPAN ms away is the proc's", () => {
    expect(hiddenPressMs(withBundleAt(RESYNC_BATCH_SPAN_MS), AW, T0)).toEqual(
      [],
    );
  });
  it("one further away is not", () => {
    expect(
      hiddenPressMs(withBundleAt(RESYNC_BATCH_SPAN_MS + 1), AW, T0),
    ).toEqual([BATCH_MS]);
  });
});

describe("hiddenAuraLifeMs", () => {
  it("reads the caster's own length when the caster is given (Recklessness 1719: DB2 18 s, played 12 s)", () => {
    expect(hiddenAuraLifeMs("1719", { spellCastEvents: [] })).toBe(13_000);
    expect(hiddenAuraLifeMs("1719")).toBe(19_000);
  });
});

describe("isResyncBatchAt — a row in the batch that re-lists an unseen unit (hiddenPressMs' reading)", () => {
  it("RESYNC_BATCH_MIN_APPLIED APPLIED rows on the unit within the span: yes; one fewer, or a row outside it: no", () => {
    const unit = (rows: any[]) => ({ id: "rogue", auraEvents: rows });
    expect(
      isResyncBatchAt(unit(batch(RESYNC_BATCH_MIN_APPLIED)), BATCH_MS),
    ).toBe(true);
    expect(
      isResyncBatchAt(
        unit(batch(RESYNC_BATCH_MIN_APPLIED)),
        BATCH_MS + RESYNC_BATCH_SPAN_MS,
      ),
    ).toBe(true);
    // HAS TEETH
    expect(
      isResyncBatchAt(unit(batch(RESYNC_BATCH_MIN_APPLIED - 1)), BATCH_MS),
    ).toBe(false);
    expect(
      isResyncBatchAt(
        unit(batch(RESYNC_BATCH_MIN_APPLIED)),
        BATCH_MS + RESYNC_BATCH_SPAN_MS + 1,
      ),
    ).toBe(false);
    // rows on another unit are not this unit's re-listing
    const elsewhere = batch(RESYNC_BATCH_MIN_APPLIED).map((a) => ({
      ...a,
      destUnitId: "mage",
    }));
    expect(isResyncBatchAt(unit(elsewhere), BATCH_MS)).toBe(false);
  });
});

describe("hiddenPressMs — an aura another cast of the unit brings (CAST_BORNE_AURA_IDS, T336)", () => {
  const GS = "47788";
  const HYMN = "64843";
  /** a Divine Hymn's aura batch on the priest, Guardian Spirit among it */
  const hymnBatch = (): any[] => [
    ...Array.from({ length: 29 }, (_, i) =>
      aura(LogEvent.SPELL_AURA_APPLIED, String(900_000 + i), BATCH_MS, "x"),
    ),
    aura(LogEvent.SPELL_AURA_APPLIED, GS, BATCH_MS),
  ];
  const cast = (id: string, ms: number): any => ({
    spellId: id,
    spellName: id,
    srcUnitId: "rogue",
    destUnitId: "",
    timestamp: ms,
    logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
  });
  it("神圣赞美诗施法行旁边升起的守护之魂:不是按键", () => {
    const u = rogue(hymnBatch(), [cast(HYMN, BATCH_MS)]);
    expect(hiddenPressMs(u, GS, T0)).toEqual([]);
  });
  it("HAS TEETH:没有赞美诗施法行,或施法行在 1 秒之外:仍是一次没看见的按键", () => {
    expect(hiddenPressMs(rogue(hymnBatch()), GS, T0)).toEqual([BATCH_MS]);
    expect(
      hiddenPressMs(rogue(hymnBatch(), [cast(HYMN, BATCH_MS - 1_500)]), GS, T0),
    ).toEqual([BATCH_MS]);
    // a cast row logged after the aura, later than an aura runs ahead of its
    // own cast row: not its bearer
    expect(
      hiddenPressMs(rogue(hymnBatch(), [cast(HYMN, BATCH_MS + 200)]), GS, T0),
    ).toEqual([BATCH_MS]);
    expect(
      hiddenPressMs(rogue(hymnBatch(), [cast(HYMN, BATCH_MS + 12)]), GS, T0),
    ).toEqual([]);
  });
  it("存档读者仍把这份副本写成一次没有按键的救命技(批次里也不跳过)", () => {
    const u = rogue(hymnBatch(), [cast(HYMN, BATCH_MS + 1)]);
    expect(selfSaveCasts(u, T0)).toEqual([
      {
        atSeconds: 70.516,
        spellId: GS,
        spellName: "Guardian Spirit",
        noPressLogged: true,
      },
    ]);
    // HAS TEETH: with no Hymn row it is the hidden press, as before
    expect(selfSaveCasts(rogue(hymnBatch()), T0)).toEqual([
      {
        atSeconds: 70.516,
        spellId: GS,
        spellName: "Guardian Spirit",
        unseenPress: true,
      },
    ]);
  });
});

describe("GH #179: a replayed Dream Breath still up during a resync", () => {
  const {
    SPELL_AURA_APPLIED: APPLIED,
    SPELL_AURA_REMOVED: REMOVED,
    SPELL_AURA_REFRESH: REFRESH,
    SPELL_AURA_REMOVED_DOSE: DOSE,
  } = LogEvent;
  const evoker = "player-1";
  const hot = "355941";
  const at = (ms: number) => T0 + ms;
  const own = (event: LogEvent, id: string, ms: number) =>
    makeAuraEvent(event, id, at(ms), evoker, evoker, "BUFF");
  const cast = (id: string, ms: number) =>
    makeSpellCastEvent(id, at(ms), evoker, "Evoker", evoker);
  const empower = (event: string, ms: number, level: number) => {
    const row = cast("355936", ms);
    return { ...row, level, logLine: { ...row.logLine, event } } as any;
  };
  const restate = (ms: number) => [
    own(APPLIED, hot, ms),
    ...Array.from({ length: 8 }, (_, i) =>
      own(APPLIED, String(900_000 + i), ms),
    ),
  ];
  const tick = (ms: number) => {
    const row = makeHealEvent(at(ms), evoker, 100);
    return {
      ...row,
      spellId: hot,
      logLine: { ...row.logLine, event: LogEvent.SPELL_PERIODIC_HEAL },
    };
  };
  const fixture = (startLogged: boolean, refreshMs = 16071) => {
    const u = makeUnit(evoker, {
      spec: CombatUnitSpec.Evoker_Preservation,
      spellCastEvents: [
        cast("370537", 4793),
        cast("361195", 5135),
        cast("355936", 6329),
        cast("361195", 8433),
        cast("361195", 15669),
        cast(hot, 16071),
        cast("361195", 16447),
      ],
      auraEvents: [
        own(APPLIED, "370537", 4793),
        own(DOSE, "370537", 5507),
        own(APPLIED, hot, 6773),
        own(DOSE, "370537", 6783),
        own(REMOVED, "370537", 9106),
        own(APPLIED, "370562", 9106),
        own(REMOVED, "370562", 15661),
        own(REFRESH, hot, refreshMs),
        ...restate(25118),
        own(REMOVED, hot, 32_000),
        ...restate(163170),
      ],
      healOut: [tick(24232), tick(25581)],
    });
    if (startLogged)
      u.empowerStarts!.push(empower("SPELL_EMPOWER_START", 6329, 0));
    u.empowerEnds!.push(
      empower("SPELL_EMPOWER_END", 6761, 1),
      empower("SPELL_EMPOWER_END", 163442, 1),
    );
    return u;
  };

  it("dac75479 r6: doesn't spend at the HoT resync, still finds the hidden released cast", () => {
    const u = fixture(true);
    expect(hiddenAuraLifeMs(hot, u, at(16071))).toBe(17_000);
    expect(hiddenPressMs(u, "355936", T0)).toEqual([at(163170)]);
  });

  it("codex 85-tk-L2-T542-1 #1 (605 05b762f1 r1): the HoT's row 1 ms ahead of the replay's cast still reads the stored rank", () => {
    const u = fixture(true, 16070);
    expect(hiddenAuraLifeMs(hot, u, at(16070))).toBe(17_000);
    expect(hiddenPressMs(u, "355936", T0)).toEqual([at(163170)]);
  });

  it("a replay cast more than the row lag after the HoT is not its replay", () => {
    const u = fixture(true, 16071 - 151);
    expect(hiddenAuraLifeMs(hot, u, at(16071 - 151))).toBe(3_000);
  });

  it("keeps the ordinary lifetime when the stored empower span can't be paired", () => {
    const u = fixture(false);
    expect(hiddenAuraLifeMs(hot, u, at(16071))).toBe(3_000);
  });
});
