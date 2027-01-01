import {
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { emitOffListPressEntries } from "../src/context/timelineSections/offListPress";
import {
  auraEndCooldownLegend,
  auraEndCooldownNamesIn,
  auraHeldCooldownSeconds,
  cooldownBeginOf,
} from "../src/utils/auraEndCooldown";
import { extractStasisEvents } from "../src/utils/combatStates";
import {
  cdAvailableAt,
  cdSecondsUntilReady,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const T0 = 1_000_000;
const TIP = "370553";
const STASIS = "370537";
const SWIFTNESS = "378081"; // Nature's Swiftness (Shaman)
const ANCESTRAL = "443454"; // Ancestral Swiftness
const at = (s: number) => T0 + Math.round(s * 1000);
const aura = (event: LogEvent, id: string, s: number) =>
  makeAuraEvent(event, id, at(s), "p1", "p1", "BUFF");

/** One press of `id` at each `[press, buff end?]`. */
function evoker(
  id: string,
  presses: Array<[number, number?]>,
  spec = CombatUnitSpec.Evoker_Preservation,
) {
  return makeUnit("p1", {
    spec,
    spellCastEvents: presses.map(([s]) =>
      makeSpellCastEvent(id, at(s), "p1", "Me", "p1"),
    ),
    auraEvents: presses.flatMap(([s, end]) => [
      aura(LogEvent.SPELL_AURA_APPLIED, id, s),
      ...(end === undefined
        ? []
        : [aura(LogEvent.SPELL_AURA_REMOVED, id, end)]),
    ]),
  });
}

function entryOf(
  id: string,
  presses: Array<[number, number?]>,
  endS = 300,
) {
  const unit = evoker(id, presses);
  const combat = {
    startTime: T0,
    endTime: at(endS),
    units: { p1: unit },
  } as unknown as Parameters<typeof unitCooldownEntry>[1];
  return unitCooldownEntry(unit, combat, id, { singleRead: true })!;
}

describe("cooldownBeginOf", () => {
  it("the buff's end starts the cooldown, not the press", () => {
    const u = evoker(TIP, [[10, 18.5]]);
    expect(cooldownBeginOf(u, TIP, at(10), at(200))).toEqual({
      kind: "ended",
      atMs: at(18.5),
    });
  });

  it("taken off early (dispelled, or the holder died): that is the end", () => {
    const u = evoker(TIP, [[10, 10.4]]);
    expect(cooldownBeginOf(u, TIP, at(10), at(200))).toEqual({
      kind: "ended",
      atMs: at(10.4),
    });
  });

  it("still up where the rows end: nothing has begun, whether the end comes later or never", () => {
    for (const u of [evoker(TIP, [[10, 18.5]]), evoker(TIP, [[10]])])
      expect(cooldownBeginOf(u, TIP, at(10), at(15))).toEqual({
        kind: "running",
        atMs: at(15),
      });
  });

  it("no end logged before the next press: unknown, not a guess", () => {
    const u = evoker(TIP, [[10], [140, 141]]);
    expect(cooldownBeginOf(u, TIP, at(10), at(200), at(140))).toEqual({
      kind: "unknown",
    });
  });

  it("no buff of one's own beside the press: unknown", () => {
    expect(cooldownBeginOf(makeUnit("p1", {}), TIP, at(10), at(200))).toEqual({
      kind: "unknown",
    });
    const other = makeUnit("p1", {
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, TIP, at(10), "p2", "p2", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, TIP, at(14), "p2", "p2", "BUFF"),
      ],
    });
    expect(cooldownBeginOf(other, TIP, at(10), at(200))).toEqual({
      kind: "unknown",
    });
  });

  it("a spell the table does not rule gets no answer", () => {
    const u = evoker("363916", [[10, 22]]);
    expect(cooldownBeginOf(u, "363916", at(10), at(200))).toBeUndefined();
  });

  it("Stasis re-stocking its buff in one millisecond does not end it", () => {
    const u = evoker(STASIS, [[10, 22]]);
    u.auraEvents.splice(
      1,
      0,
      aura(LogEvent.SPELL_AURA_REMOVED, STASIS, 15) as never,
      aura(LogEvent.SPELL_AURA_APPLIED, STASIS, 15) as never,
    );
    expect(cooldownBeginOf(u, STASIS, at(10), at(200))).toEqual({
      kind: "ended",
      atMs: at(22),
    });
  });

  it("the held time is read on the recovery clock", () => {
    const u = evoker(TIP, [[10, 14]]);
    // recovery runs twice as fast from 12 s on: 4 s of wall time are 6 s
    const tau = (x: number) => x + Math.max(0, x - 12);
    expect(
      auraHeldCooldownSeconds(u, TIP, { atSeconds: 10 }, T0, at(200), tau),
    ).toBeCloseTo(6);
  });
});

describe("the ledger reads a buff-held cooldown from the buff's end", () => {
  it("Stasis pressed at 10 s and released at 15 s is back at 105 s, not 100 s", () => {
    const e = entryOf(STASIS, [[10, 15]]);
    expect(cdAvailableAt(e, 101)).toBe(false);
    expect(cdAvailableAt(e, 104)).toBe(false);
    expect(cdAvailableAt(e, 105)).toBe(true);
    expect(cdSecondsUntilReady(e, 50)).toBeCloseTo(55);
  });

  it("Tip the Scales held 8 s is back 8 s later", () => {
    const e = entryOf(TIP, [[10, 18]]);
    expect(cdAvailableAt(e, 131)).toBe(false);
    expect(cdAvailableAt(e, 138)).toBe(true);
  });

  it("with the buff still up at the cut, a whole cooldown is left", () => {
    const e = entryOf(STASIS, [[10]], 130);
    expect(cdAvailableAt(e, 130)).toBe(false);
    expect(cdSecondsUntilReady(e, 130)).toBeCloseTo(90);
  });

  it("the stated cooldown stays the spell's own: only the return moves", () => {
    const e = entryOf(STASIS, [[10, 15]]);
    expect(e.cooldownSeconds).toBe(90);
    expect(e.casts[0]!.baseCooldownSeconds).toBeUndefined();
  });

  it("a held press never reads as a second charge", () => {
    const e = entryOf(STASIS, [
      [10, 15],
      [104.9, 110],
    ]);
    expect(e.maxChargesDetected).toBe(1);
  });
});

describe("one reading of when Stasis stopped storing (predicate-index: dropAuraRebroadcasts)", () => {
  it.each([0, 1, 2, 5, 6])(
    "the buff back %i ms after its REMOVED: the store window and the cooldown end together",
    (gapMs) => {
      const unit = makeUnit("p1", {
        spec: CombatUnitSpec.Evoker_Preservation,
        spellCastEvents: [
          makeSpellCastEvent(STASIS, at(10), "p1", "Me", "p1"),
          makeSpellCastEvent("364343", at(12), "p1", "Me", "p1"),
        ],
        auraEvents: [
          aura(LogEvent.SPELL_AURA_APPLIED, STASIS, 10),
          aura(LogEvent.SPELL_AURA_REMOVED_DOSE, STASIS, 12),
          aura(LogEvent.SPELL_AURA_REMOVED, STASIS, 15),
          aura(LogEvent.SPELL_AURA_APPLIED, STASIS, 15 + gapMs / 1000),
          aura(LogEvent.SPELL_AURA_REMOVED, STASIS, 22),
        ],
      });
      const combat = { startTime: T0, endTime: at(300), units: { p1: unit } };
      const stored = extractStasisEvents(unit, combat as never)[0]!;
      const begin = cooldownBeginOf(unit, STASIS, at(10), at(300));
      expect(begin).toEqual({
        kind: "ended",
        atMs: at(stored.storedSeconds),
      });
    },
  );
});

describe("other buttons' observed charge count is left as it was", () => {
  it("a Guardian Spirit pressed 10 ms inside its own longer return still reads 2", () => {
    const GS = "47788";
    const unit = makeUnit("p1", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Holy,
      info: {
        talents: [
          { id1: 82637, id2: 103774, count: 1 },
          { id1: 82636, id2: 128315, count: 1 },
        ],
        pvpTalents: [],
      },
      spellCastEvents: [10, 78.99].map((s) =>
        makeSpellCastEvent(GS, at(s), "p1", "Me", "p1"),
      ),
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, GS, 10),
        aura(LogEvent.SPELL_AURA_REMOVED, GS, 20),
        aura(LogEvent.SPELL_AURA_APPLIED, GS, 78.99),
        aura(LogEvent.SPELL_AURA_REMOVED, GS, 88.99),
      ],
    });
    const combat = { startTime: T0, endTime: at(300), units: { p1: unit } };
    const e = unitCooldownEntry(unit, combat as never, GS, {
      singleRead: true,
    })!;
    expect(e.maxChargesDetected).toBe(2);
  });
});

describe("the legend line for cooldowns that start at the buff's end", () => {
  const RES = "      [RES] rdy:Rewind  cd:";

  const STASIS_CD = { spellId: STASIS, spellName: "Stasis" };
  const TIP_CD = { spellId: TIP, spellName: "Tip the Scales" };

  it("names only the buttons a [RES] row prints with a time left", () => {
    const cds = [TIP_CD, STASIS_CD];
    expect(
      auraEndCooldownNamesIn([`${RES}Stasis(87–92s)  focus:2`], cds),
    ).toEqual(["Stasis"]);
    expect(
      auraEndCooldownNamesIn(
        [
          `${RES}2:Stasis(31s)`,
          `${RES}Obsidian Scales(5s),2:Tip the Scales(≤3s)`,
        ],
        cds,
      ),
    ).toEqual(["Tip the Scales", "Stasis"]);
    // ready, pressed or named elsewhere: nothing to explain
    expect(
      auraEndCooldownNamesIn(
        [
          "      [RES] rdy:Stasis,Tip the Scales  cd:—",
          "2:21  [YOU] [CD]   Stasis (self: 76% HP)",
        ],
        cds,
      ),
    ).toEqual([]);
  });

  it("goes by the button's id: a namesake the table does not rule gets no line", () => {
    expect(
      auraEndCooldownNamesIn(
        [`${RES}Stasis(31s)`],
        [{ spellId: "1", spellName: "Stasis" }],
      ),
    ).toEqual([]);
  });

  it("reads as one sentence for one button and for several", () => {
    expect(auraEndCooldownLegend(["Stasis"])).toBe(
      "    Stasis starts to cool down when its buff ends, not at the press: while the buff stands, N includes the rest of it and can exceed the spell's own cooldown.",
    );
    expect(auraEndCooldownLegend(["Tip the Scales", "Stasis"])).toBe(
      "    Tip the Scales and Stasis start to cool down when their buff ends, not at the press: while the buff stands, N includes the rest of it and can exceed the spell's own cooldown.",
    );
  });

  it("three names read `A, B and C`", () => {
    expect(
      auraEndCooldownLegend(["Tip the Scales", "Stasis", "Nature's Swiftness"]),
    ).toBe(
      "    Tip the Scales, Stasis and Nature's Swiftness start to cool down when their buff ends, not at the press: while the buff stands, N includes the rest of it and can exceed the spell's own cooldown.",
    );
  });

  it("printed on [PRESS] only: the line is about `back`, not about N", () => {
    expect(auraEndCooldownLegend([], ["Ancestral Swiftness"])).toBe(
      "    Ancestral Swiftness starts to cool down when its buff ends, not at the press: its back time can be later than press + cd.",
    );
    expect(
      auraEndCooldownLegend([], ["Ancestral Swiftness", "Nature's Swiftness"]),
    ).toBe(
      "    Ancestral Swiftness and Nature's Swiftness start to cool down when their buff ends, not at the press: their back time can be later than press + cd.",
    );
  });

  it("printed on both: one line, the names of both, each once", () => {
    const both =
      " to cool down when their buff ends, not at the press: while the buff stands, N in a `cd:` entry includes the rest of it and can exceed the spell's own cooldown, and a `back` time can be later than press + cd.";
    expect(auraEndCooldownLegend(["Stasis"], ["Ancestral Swiftness"])).toBe(
      `    Stasis and Ancestral Swiftness start${both}`,
    );
    expect(
      auraEndCooldownLegend(
        ["Stasis", "Nature's Swiftness"],
        ["Nature's Swiftness", "Ancestral Swiftness"],
      ),
    ).toBe(
      `    Stasis, Nature's Swiftness and Ancestral Swiftness start${both}`,
    );
    expect(
      auraEndCooldownLegend(["Nature's Swiftness"], ["Nature's Swiftness"]),
    ).toBe(
      `    Nature's Swiftness starts${both.replace("their buff", "its buff")}`,
    );
  });

  it("the Druid's Nature's Swiftness shares the Shaman's name and gets no line", () => {
    const row = [`${RES}2:Nature's Swiftness(31s)`];
    const named = (spellId: string) => [
      { spellId, spellName: "Nature's Swiftness" },
    ];
    expect(auraEndCooldownNamesIn(row, named(SWIFTNESS))).toEqual([
      "Nature's Swiftness",
    ]);
    expect(auraEndCooldownNamesIn(row, named("132158"))).toEqual([]);
  });
});

describe("the [PRESS] lines the legend reads", () => {
  type Press = Parameters<typeof emitOffListPressEntries>[0]["presses"][number];
  /** the recorded `line -> name` of one printed press */
  function recorded(
    spellId: string,
    over: Partial<Press> = {},
    opts: { enemy?: boolean; spec?: CombatUnitSpec; dropped?: boolean } = {},
  ) {
    const owner = makeUnit("owner", { spec: CombatUnitSpec.Priest_Holy });
    const caster = makeUnit("p1", {
      spec: opts.spec ?? CombatUnitSpec.Shaman_Elemental,
    });
    const auraEndPressLines = new Map<string, string>();
    const lines: string[] = [];
    emitOffListPressEntries({
      owner,
      friends: opts.enemy ? [owner] : [owner, caster],
      pid: () => "2(EShaman)",
      enemyPid: () => "5(EShaman)",
      addEntry: (_t, ...l) => {
        if (opts.dropped) return false;
        lines.push(l[0] as string);
        return true;
      },
      entries: [],
      presses: [
        {
          unit: caster,
          spellId,
          timeSeconds: 10,
          cooldownSeconds: 30,
          charges: 1,
          readyAgainAtSeconds: 42,
          ...over,
        } as Press,
      ],
      auraEndPressLines,
    });
    return { lines, names: [...auraEndPressLines.values()], auraEndPressLines };
  }

  it("a line with a `back` time is recorded, an enemy's too", () => {
    for (const enemy of [false, true]) {
      const r = recorded(ANCESTRAL, {}, { enemy });
      expect(r.lines[0]).toContain("back 0:42");
      expect(r.names).toEqual(["Ancestral Swiftness"]);
      expect([...r.auraEndPressLines.keys()]).toEqual(r.lines);
    }
  });

  it("no `back` time on the line, or no line: nothing recorded", () => {
    expect(recorded(ANCESTRAL, { readyAgainAtSeconds: null }).names).toEqual([]);
    expect(recorded(ANCESTRAL, { readyAgainAtSeconds: 10 }).names).toEqual([]);
    expect(recorded(ANCESTRAL, { cooldownUnpriced: true }).names).toEqual([]);
    expect(recorded(ANCESTRAL, {}, { dropped: true }).names).toEqual([]);
  });

  it("goes by id: the Druid's Nature's Swiftness is not recorded, the Shaman's is", () => {
    expect(recorded(SWIFTNESS).names).toEqual(["Nature's Swiftness"]);
    const druid = recorded(
      "132158",
      {},
      { spec: CombatUnitSpec.Druid_Restoration },
    );
    expect(druid.lines[0]).toContain("Nature's Swiftness");
    expect(druid.names).toEqual([]);
  });
});

describe("the Shaman's two swiftness buttons recover from the end of their buff", () => {
  const shaman = (
    id: string,
    presses: Array<[number, number?]>,
    casts: Array<[number, string]> = [],
  ) => {
    const u = evoker(id, presses, CombatUnitSpec.Shaman_Elemental);
    u.spellCastEvents.push(
      ...casts.map(
        ([s, x]) => makeSpellCastEvent(x, at(s), "p1", "Me", "p1") as never,
      ),
    );
    return u;
  };
  const read = (unit: ReturnType<typeof shaman>, id: string, endS = 300) =>
    unitCooldownEntry(
      unit,
      { startTime: T0, endTime: at(endS), units: { p1: unit } } as never,
      id,
      { singleRead: true },
    )!;

  it.each([
    [ANCESTRAL, 30],
    [SWIFTNESS, 60],
  ])("%s held 8 s is back 8 s later than %i s", (id, cd) => {
    const e = read(shaman(id, [[10, 18]]), id);
    expect(cdAvailableAt(e, 10 + cd + 7)).toBe(false);
    expect(cdAvailableAt(e, 18 + cd)).toBe(true);
    expect(e.casts[0]!.baseCooldownSeconds).toBeUndefined();
  });

  it("still up with nothing that spends it pressed: not begun", () => {
    const u = shaman(ANCESTRAL, [[10]], [[12, "61295"]]); // Riptide
    expect(cooldownBeginOf(u, ANCESTRAL, at(10), at(45))?.kind).toBe("running");
  });

  it("a cast that always spends it, and no end row: the row is missing, unknown", () => {
    for (const spender of ["77472", "51505"]) {
      const u = shaman(ANCESTRAL, [[10]], [[12, spender]]);
      expect(cooldownBeginOf(u, ANCESTRAL, at(10), at(45))).toEqual({
        kind: "unknown",
      });
      // the press is the anchor again
      expect(cdAvailableAt(read(u, ANCESTRAL, 45), 41)).toBe(true);
    }
  });

  it("the end row of a spender may come a little later: not missing yet", () => {
    const u = shaman(ANCESTRAL, [[10]], [[12, "77472"]]);
    expect(cooldownBeginOf(u, ANCESTRAL, at(10), at(12.05))?.kind).toBe(
      "running",
    );
  });

  it("with its end row the spender's cast is the end, as logged", () => {
    const u = shaman(ANCESTRAL, [[10, 12.002]], [[12, "77472"]]);
    expect(cooldownBeginOf(u, ANCESTRAL, at(10), at(45))).toEqual({
      kind: "ended",
      atMs: at(12.002),
    });
  });
});
