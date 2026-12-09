/**
 * Pipeline T540 (GH #251 items 7, 9): two DoTs whose re-application the
 * interval builder did not anchor on.
 *  - Rune of Lingering 1287663: a REMOVED + APPLIED pair with the source's
 *    Rune of Unleashed Fire / Void-Touched Orbs hit beside it is a refresh;
 *  - Agony 980: a successful re-press with no aura row restarts the length
 *    of a run whose end the log never showed and whose ticks ran past its
 *    cap.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import {
  hitBacksReapplication,
  REAPPLY_HIT_PAIR_MS,
  REAPPLYING_HIT_IDS_BY_AURA,
  SILENT_REPRESS_AURAS,
  SILENT_REPRESS_ROW_MS,
  withReapplicationRefreshes,
} from "../src/utils/auraRebroadcast";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const span = (ivs: ReturnType<typeof buildAuraIntervals>, id: string) =>
  ivs
    .filter((iv) => iv.spellId === id)
    .map((iv) => [iv.fromS, Math.round(iv.toS * 1000) / 1000, iv.inferredEnd]);

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T540 — the tables", () => {
  it("Rune of Lingering is re-applied by the two rune hits; Agony re-presses silently", () => {
    expect(REAPPLYING_HIT_IDS_BY_AURA).toEqual({
      "1287663": ["1286970", "1286716"],
    });
    expect(REAPPLY_HIT_PAIR_MS).toBe(50);
    expect([...SILENT_REPRESS_AURAS]).toEqual(["980"]);
    expect(SILENT_REPRESS_ROW_MS).toBe(100);
  });
});

describe("T540 — a Rune of Lingering pair with its rune's hit beside it is a refresh", () => {
  const RUNE = "1287663";
  const row = (event: LogEvent, s: number) =>
    makeAuraEvent(event, RUNE, at(s), "src", "t1");
  const hit = (
    s: number,
    o: { id?: string; src?: string; event?: LogEvent; missType?: string } = {},
  ) => {
    const d = makeDamageEvent(at(s), 100, "t1");
    return {
      ...d,
      logLine: { ...d.logLine, event: o.event ?? LogEvent.SPELL_DAMAGE },
      spellId: o.id ?? "1286970",
      srcUnitId: o.src ?? "src",
      ...(o.missType ? { missType: o.missType } : {}),
    };
  };
  const tick = (s: number) => ({
    ...hit(s, { id: RUNE, event: LogEvent.SPELL_PERIODIC_DAMAGE }),
  });
  const round = (hits: object[], misses: object[] = [], removed?: number) => {
    const target = Object.assign(
      makeUnit("t1", {
        auraEvents: [
          row(LogEvent.SPELL_AURA_APPLIED, 92.9),
          row(LogEvent.SPELL_AURA_REMOVED, 96.944),
          row(LogEvent.SPELL_AURA_APPLIED, 96.944),
          ...(removed === undefined
            ? []
            : [row(LogEvent.SPELL_AURA_REMOVED, removed)]),
        ],
        damageIn: hits,
      } as never),
      {
        missesIn: misses,
      },
    );
    const combat = {
      startTime: T0,
      endTime: at(140),
      units: { t1: target, src: makeUnit("src") },
    };
    return span(buildAuraIntervals(target, combat), RUNE);
  };
  it("no hit beside the pair: one aura, capped 8 s from the first application", () => {
    expect(round([])).toEqual([[92.9, 100.9, true]]);
  });
  it("Unleashed Fire lands 1 ms after the pair: capped 8 s from the pair", () => {
    expect(round([hit(96.945)])).toEqual([[92.9, 104.944, true]]);
  });
  it("a hit a shield ate whole counts; Void-Touched Orbs counts", () => {
    expect(
      round(
        [],
        [hit(96.945, { event: LogEvent.SPELL_MISSED, missType: "ABSORB" })],
      ),
    ).toEqual([[92.9, 104.944, true]]);
    expect(round([hit(96.944, { id: "1286716" })])).toEqual([
      [92.9, 104.944, true],
    ]);
  });
  it("an immune hit, another source's hit, another spell's hit, a hit 0.5 s away: no refresh", () => {
    expect(
      round(
        [],
        [hit(96.945, { event: LogEvent.SPELL_MISSED, missType: "IMMUNE" })],
      ),
    ).toEqual([[92.9, 100.9, true]]);
    expect(round([hit(96.945, { src: "other" })])).toEqual([
      [92.9, 100.9, true],
    ]);
    expect(round([hit(96.945, { id: "196100" })])).toEqual([
      [92.9, 100.9, true],
    ]);
    expect(round([hit(97.444)])).toEqual([[92.9, 100.9, true]]);
  });
  it("a logged end stands either way", () => {
    expect(round([hit(96.945)], [], 104.954)).toEqual([[92.9, 104.954, false]]);
    expect(round([], [], 99)).toEqual([[92.9, 99, false]]);
  });
  it("its ticks still carry an unlogged end past the cap", () => {
    expect(round([hit(96.945), tick(105.5)])).toEqual([[92.9, 105.5, true]]);
  });
  it("the row-level reader: the pair becomes one REFRESH only with the hits passed", () => {
    const rows = [
      row(LogEvent.SPELL_AURA_APPLIED, 92.9),
      row(LogEvent.SPELL_AURA_REMOVED, 96.944),
      row(LogEvent.SPELL_AURA_APPLIED, 96.944),
    ] as Array<{
      spellId: string;
      destUnitId: string;
      timestamp: number;
      logLine: { event: string };
    }>;
    const hits = [hit(96.945)] as never[];
    expect(
      withReapplicationRefreshes(
        rows,
        () => [],
        () => hits,
      ).map((r) => r.logLine.event),
    ).toEqual([LogEvent.SPELL_AURA_APPLIED, LogEvent.SPELL_AURA_REFRESH]);
    expect(withReapplicationRefreshes(rows, () => [])).toBe(rows);
    expect(hitBacksReapplication(rows[2]!, hits)).toBe(true);
    expect(hitBacksReapplication({ ...rows[2]!, spellId: "980" }, hits)).toBe(
      false,
    );
  });
});

describe("T540 — a Rune of Lingering pair that is the copy's first rows keeps its APPLIED", () => {
  const RUNE = "1287663";
  const row = (event: LogEvent, s: number, src = "src") =>
    makeAuraEvent(event, RUNE, at(s), src, "t1");
  const round = (rows: ReturnType<typeof row>[]) => {
    const target = makeUnit("t1", { auraEvents: rows });
    const combat = {
      startTime: T0,
      endTime: at(140),
      units: { t1: target, src: makeUnit("src") },
    };
    return span(buildAuraIntervals(target, combat), RUNE);
  };
  it("REMOVED + APPLIED 126.826 s, closed 129.272 s: the aura from the pair to its close", () => {
    expect(
      round([
        row(LogEvent.SPELL_AURA_REMOVED, 126.826),
        row(LogEvent.SPELL_AURA_APPLIED, 126.826),
        row(LogEvent.SPELL_AURA_REMOVED, 129.272),
      ]),
    ).toEqual([[126.826, 129.272, false]]);
  });
  it("with no close: capped 8 s from the pair", () => {
    expect(
      round([
        row(LogEvent.SPELL_AURA_REMOVED, 126.826),
        row(LogEvent.SPELL_AURA_APPLIED, 126.826),
      ]),
    ).toEqual([[126.826, 134.826, true]]);
  });
  it("another source's copy before it does not make the pair a later row", () => {
    expect(
      round([
        row(LogEvent.SPELL_AURA_APPLIED, 100, "other"),
        row(LogEvent.SPELL_AURA_REMOVED, 104, "other"),
        row(LogEvent.SPELL_AURA_REMOVED, 126.826),
        row(LogEvent.SPELL_AURA_APPLIED, 126.826),
        row(LogEvent.SPELL_AURA_REMOVED, 129.272),
      ]),
    ).toEqual([
      [100, 104, false],
      [126.826, 129.272, false],
    ]);
  });
  it("a later pair of the copy is still one aura", () => {
    expect(
      round([
        row(LogEvent.SPELL_AURA_APPLIED, 120),
        row(LogEvent.SPELL_AURA_REMOVED, 126.826),
        row(LogEvent.SPELL_AURA_APPLIED, 126.826),
        row(LogEvent.SPELL_AURA_REMOVED, 127.5),
      ]),
    ).toEqual([[120, 127.5, false]]);
  });
});

describe("T540 — Agony re-pressed with no aura row restarts an unlogged end's length", () => {
  const AGONY = "980";
  const round = (o: {
    presses: number[];
    ticks: number[];
    removed?: number;
    refused?: number;
    endS?: number;
    pressTarget?: string;
  }) => {
    const lock = makeUnit("w", {
      spellCastEvents: [
        makeSpellCastEvent(AGONY, at(90), "t1", "Target", "w"),
        ...o.presses.map((s) =>
          makeSpellCastEvent(
            AGONY,
            at(s),
            o.pressTarget ?? "t1",
            "Target",
            "w",
          ),
        ),
      ],
    });
    const tick = (s: number) => {
      const d = makeDamageEvent(at(s), 100, "t1");
      return {
        ...d,
        logLine: { ...d.logLine, event: LogEvent.SPELL_PERIODIC_DAMAGE },
        spellId: AGONY,
        srcUnitId: "w",
      };
    };
    const target = Object.assign(
      makeUnit("t1", {
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, AGONY, at(90), "w", "t1"),
          ...(o.removed === undefined
            ? []
            : [
                makeAuraEvent(
                  LogEvent.SPELL_AURA_REMOVED,
                  AGONY,
                  at(o.removed),
                  "w",
                  "t1",
                ),
              ]),
        ],
        damageIn: o.ticks.map(tick),
      } as never),
      {
        missesIn:
          o.refused === undefined
            ? []
            : [
                {
                  ...tick(o.refused),
                  logLine: {
                    ...tick(o.refused).logLine,
                    event: LogEvent.SPELL_MISSED,
                  },
                  missType: "IMMUNE",
                },
              ],
      },
    );
    const combat = {
      startTime: T0,
      endTime: at(o.endS ?? 200),
      units: { t1: target, w: lock },
    };
    return span(buildAuraIntervals(target, combat), AGONY);
  };
  it("no re-press: the last tick past the cap is the end, as before", () => {
    expect(round({ presses: [], ticks: [100, 108.5, 109.7] })).toEqual([
      [90, 109.7, true],
    ]);
  });
  it("re-pressed 6 s before the cap, ticking past it: 18 s from the press plus the 5.4 s carried at most", () => {
    // cap 108; press at 102 carries min(6, 5.4) → 102 + 18 + 5.4
    expect(round({ presses: [102], ticks: [100, 108.5, 109.7] })).toEqual([
      [90, 125.4, true],
    ]);
    // press at 106 carries the 2 s left
    expect(round({ presses: [106], ticks: [100, 108.5] })).toEqual([
      [90, 126, true],
    ]);
  });
  it("the round's end bounds it", () => {
    expect(
      round({ presses: [102], ticks: [100, 108.5, 119.71], endS: 120.6 }),
    ).toEqual([[90, 120.6, true]]);
  });
  it("re-pressed, but no tick past the old cap: 18 s from the application, as before", () => {
    expect(round({ presses: [102], ticks: [100, 105] })).toEqual([
      [90, 108, true],
    ]);
  });
  it("a logged end stands", () => {
    expect(
      round({ presses: [102], ticks: [100, 108.5, 109.7], removed: 111 }),
    ).toEqual([[90, 111, false]]);
  });
  it("a press the unit refused, a press on another unit, a press after the cap: no restart", () => {
    expect(
      round({ presses: [102], ticks: [100, 108.5, 109.7], refused: 102.01 }),
    ).toEqual([[90, 109.7, true]]);
    expect(
      round({ presses: [102], ticks: [100, 108.5, 109.7], pressTarget: "t2" }),
    ).toEqual([[90, 109.7, true]]);
    expect(round({ presses: [108.2], ticks: [100, 108.5, 109.7] })).toEqual([
      [90, 109.7, true],
    ]);
  });
  it("two silent presses chain", () => {
    // 102 → cap 125.4; 120 inside it → 120 + 18 + min(5.4, 5.4)
    expect(
      round({ presses: [102, 120], ticks: [100, 108.5, 121], endS: 300 }),
    ).toEqual([[90, 143.4, true]]);
  });
});
