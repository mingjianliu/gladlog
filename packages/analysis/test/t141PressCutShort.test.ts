/**
 * T141 (round-14 D21; user ruling R57, 2026-11-18): a `[PRESS]` line's
 * `lasts Ns` for a one-holder effect the log shows dispelled, broken or
 * stolen before then says what ended it — `lasts 19s — stolen at 0:30`. A
 * debuff on several units with one copy dispelled is not written.
 */
import { CombatUnitType, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { emitOffListPressEntries } from "../src/context/timelineSections/offListPress";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  type IOffListPress,
  pressDuration,
  pressEffectCutShort,
} from "../src/utils/offListPress";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T = 1_000_000;
const GRACE = "79206"; // Spiritwalker's Grace, 15 s
const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REMOVED: REMOVED } = LogEvent;

/** a dispel / steal row naming `aura`, as it sits in the holder's actionIn */
const took = (event: LogEvent, aura: string, ms: number) =>
  ({
    logLine: { event, timestamp: ms, parameters: [] },
    timestamp: ms,
    spellId: "30449",
    extraSpellId: aura,
    srcUnitId: "foe",
    destUnitId: "sh",
  }) as never;

function shaman(
  removedAt: number,
  actionIn: unknown[] = [],
  extra: unknown[] = [],
) {
  const cast = makeSpellCastEvent(GRACE, T, "sh", "Sh", "sh", "Sh");
  const sh = makeUnit("sh", {
    name: "Sh",
    spellCastEvents: [cast],
    auraEvents: [
      makeAuraEvent(APPLIED, GRACE, T, "sh", "sh", "BUFF"),
      ...(extra as never[]),
      makeAuraEvent(REMOVED, GRACE, T + removedAt, "sh", "sh", "BUFF"),
    ],
    actionIn: actionIn as never,
  });
  const dur = pressDuration(sh, cast as never, [sh], sh.spellCastEvents)!;
  return {
    sh,
    cast,
    dur,
    cut: pressEffectCutShort(dur, sh, cast as never, [sh], sh.spellCastEvents),
  };
}

describe("pressEffectCutShort (T141, ruling R57)", () => {
  it("stolen 9.1 s into 15 s: the steal row names it", () => {
    const r = shaman(9_100, [took(LogEvent.SPELL_STOLEN, GRACE, T + 9_100)]);
    expect(r.dur.durationSeconds).toBe(15);
    expect(r.cut).toEqual({ cause: "stolen", atMs: T + 9_100 });
  });

  it("dispelled: a SPELL_DISPEL naming it within 50 ms of the REMOVED", () => {
    expect(
      shaman(4_000, [took(LogEvent.SPELL_DISPEL, GRACE, T + 4_030)]).cut,
    ).toEqual({ cause: "dispelled", atMs: T + 4_000 });
    // 51 ms away, or naming another aura: no cause row
    expect(
      shaman(4_000, [took(LogEvent.SPELL_DISPEL, GRACE, T + 4_051)]).cut,
    ).toBeUndefined();
    expect(
      shaman(4_000, [took(LogEvent.SPELL_DISPEL, "1", T + 4_000)]).cut,
    ).toBeUndefined();
  });

  it("broken: a BROKEN row of the aura", () => {
    const r = shaman(
      6_000,
      [],
      [
        makeAuraEvent(
          LogEvent.SPELL_AURA_BROKEN_SPELL,
          GRACE,
          T + 6_000,
          "sh",
          "sh",
          "BUFF",
        ),
      ],
    );
    expect(r.cut).toEqual({ cause: "broken", atMs: T + 6_000 });
  });

  // review 80-PIPE-156-B142 (f8910d3a r1): a BROKEN row's source is the
  // BREAKER — another unit's Kill Command broke a Landslide (aura 355689,
  // cast 358385) 11 ms before the application's own REMOVED
  it("broken by another unit: the BROKEN row beside the application's REMOVED", () => {
    const CAST = "358385";
    const AURA = "355689";
    const cast = makeSpellCastEvent(CAST, T, "ev", "Ev", "", "");
    const ev = makeUnit("ev", { name: "Ev", spellCastEvents: [cast] });
    const rows = (brokenAt: number | null) => [
      makeAuraEvent(APPLIED, AURA, T + 486, "ev", "foe", "DEBUFF"),
      ...(brokenAt === null
        ? []
        : [
            makeAuraEvent(
              LogEvent.SPELL_AURA_BROKEN_SPELL,
              AURA,
              T + brokenAt,
              "pet",
              "foe",
              "DEBUFF",
            ),
          ]),
      makeAuraEvent(REMOVED, AURA, T + 2_953, "ev", "foe", "DEBUFF"),
    ];
    const cutOf = (brokenAt: number | null) => {
      const foe = makeUnit("foe", { name: "Foe", auraEvents: rows(brokenAt) });
      const dur = pressDuration(
        ev,
        cast as never,
        [ev, foe],
        ev.spellCastEvents,
      )!;
      return pressEffectCutShort(
        dur,
        ev,
        cast as never,
        [ev, foe],
        ev.spellCastEvents,
      );
    };
    expect(cutOf(2_942)).toEqual({ cause: "broken", atMs: T + 2_942 });
    // a BROKEN row of the aura far from this application's REMOVED is not
    // its cause; neither is no row at all
    expect(cutOf(1_000)).toBeUndefined();
    expect(cutOf(null)).toBeUndefined();
  });

  it("a plain REMOVED, or one inside the 'ran its length' allowance: nothing", () => {
    expect(shaman(5_000).cut).toBeUndefined();
    expect(
      shaman(14_900, [took(LogEvent.SPELL_DISPEL, GRACE, T + 14_900)]).cut,
    ).toBeUndefined();
  });

  it("past the round's end: nothing", () => {
    const r = shaman(9_100, [took(LogEvent.SPELL_STOLEN, GRACE, T + 9_100)]);
    expect(
      pressEffectCutShort(
        r.dur,
        r.sh,
        r.cast as never,
        [r.sh],
        r.sh.spellCastEvents,
        T + 9_000,
      ),
    ).toBeUndefined();
  });

  it("a copy on a second player: not a one-holder effect, not written; a pet's copy does not count", () => {
    const cast = makeSpellCastEvent(GRACE, T, "sh", "Sh", "sh", "Sh");
    const sh = makeUnit("sh", {
      name: "Sh",
      spellCastEvents: [cast],
      auraEvents: [
        makeAuraEvent(APPLIED, GRACE, T, "sh", "sh", "BUFF"),
        makeAuraEvent(REMOVED, GRACE, T + 4_000, "sh", "sh", "BUFF"),
      ],
      actionIn: [took(LogEvent.SPELL_DISPEL, GRACE, T + 4_000)],
    });
    const copyOn = (type: CombatUnitType) =>
      ({
        ...makeUnit("other", {
          auraEvents: [makeAuraEvent(APPLIED, GRACE, T, "sh", "other", "BUFF")],
        }),
        type,
      }) as ReturnType<typeof makeUnit>;
    const cutWith = (other: ReturnType<typeof makeUnit>) => {
      const dur = pressDuration(
        sh,
        cast as never,
        [sh, other],
        sh.spellCastEvents,
      )!;
      expect(dur.unit.id).toBe("sh");
      return pressEffectCutShort(
        dur,
        sh,
        cast as never,
        [sh, other],
        sh.spellCastEvents,
      );
    };
    expect(cutWith(copyOn(CombatUnitType.Player))).toBeUndefined();
    // a pet's copy is not a second holder (Camouflage: the hunter and the pet)
    expect(cutWith(copyOn(CombatUnitType.Pet))).toEqual({
      cause: "dispelled",
      atMs: T + 4_000,
    });
  });
});

describe("[PRESS] line — the ending clause", () => {
  const owner = makeUnit("sh", { name: "Sh" });
  const line = (p: Partial<IOffListPress>): string => {
    const lines: string[] = [];
    emitOffListPressEntries({
      owner,
      friends: [owner],
      pid: () => "1(EShaman)",
      enemyPid: () => "?",
      addEntry: (_t: number, l: string) => {
        lines.push(l);
        return true;
      },
      entries: [],
      presses: [
        {
          unit: owner,
          spellId: GRACE,
          timeSeconds: 21.2,
          cooldownSeconds: 120,
          charges: 1,
          readyAgainAtSeconds: 141.2,
          durationSeconds: 19,
          ...p,
        } as IOffListPress,
      ],
    } as unknown as Parameters<typeof emitOffListPressEntries>[0]);
    return lines.join("\n");
  };

  it("实测正时长小于显示精度时不显示为零", () => {
    const observed = (durationSeconds: number) => line({ durationSeconds, durationBasis: "observed" });
    expect(observed(0.001)).toContain("lasts <0.1s observed");
    expect(observed(0.049)).toContain("lasts <0.1s observed");
    expect(observed(0.05)).toContain("lasts 0.1s observed");
    expect(observed(0)).toContain("lasts 0s observed");
  });

  it("the ruling's example", () => {
    expect(line({ cutShort: { cause: "stolen", atSeconds: 30.3 } })).toContain(
      "Spiritwalker's Grace (lasts 19s — stolen at 0:30, 120s cd, back 2:21)",
    );
  });
  it("nothing named: the line as before", () => {
    expect(line({})).toContain(
      "Spiritwalker's Grace (lasts 19s, 120s cd, back 2:21)",
    );
  });
});

it("同一次效果在同步批次重列后仍能识别提前驱散，刷新或单独重上则停止", () => {
  const up = (id: string, kind = APPLIED) =>
    makeAuraEvent(kind, id, T + 724, "sh", "sh", "BUFF");
  const batch = Array.from({length: 6}, (_, n) => up(String(n)));
  const cut = (extra: unknown[]) =>
    shaman(2103, [took(LogEvent.SPELL_DISPEL, GRACE, T + 2103)], extra).cut;
  expect(cut([up(GRACE), ...batch])).toEqual({cause: "dispelled", atMs: T + 2103});
  expect(cut([up(GRACE)])).toBeUndefined();
  expect(cut([up(GRACE, LogEvent.SPELL_AURA_REFRESH), ...batch])).toBeUndefined();
});

it("再次施放同毫秒的驱散不结算到上一轮", () => {
  const {sh, cast, dur} = shaman(2103, [took(LogEvent.SPELL_DISPEL, GRACE, T + 2103)]);
  const next = makeSpellCastEvent(GRACE, T + 2103, "sh", "Sh", "sh", "Sh");
  expect(pressEffectCutShort(dur, sh, cast as never, [sh], [...sh.spellCastEvents, next as never])).toBeUndefined();
});
