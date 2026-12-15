/**
 * Pipeline T493 (GH #258 C2, user ruling R128: 「不算，和反射同等」): an
 * offensive cooldown's DEBUFF sent back onto its own caster by a dispel
 * (Reverse Magic 205604) is the cast coming back, like a reflected one — no
 * cooldown of the caster's running, no press. The copy is logged on the
 * caster, source and target both him, in the millisecond of a SPELL_DISPEL
 * of that debuff off another unit, one line BEFORE the dispel row.
 * Timings: 299195e7 (Strike of the Windlord 392983, pressed at 77.738 s,
 * sent back at 81.680 s, the copy off at 83.744 s).
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  auraIntervalsWithoutReflected,
  reflectedOffensiveAuraRuns,
  roundDispelRows,
} from "../src/utils/cooldowns";
import { auraOffensiveOccurrences } from "../src/utils/offensiveAuraOccurrences";
import {
  makeAuraEvent,
  makeDispelAction,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const SOTW = "392983";
const REVERSE_MAGIC = "205604";

function round(dispel?: { s: number; dest: string; removed?: string }) {
  const monk = makeUnit("e1", {
    name: "Monk",
    spec: CombatUnitSpec.Monk_Windwalker,
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        SOTW,
        at(81.68),
        "e1",
        "e1",
        "DEBUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        SOTW,
        at(83.744),
        "e1",
        "e1",
        "DEBUFF",
      ),
    ],
    spellCastEvents: [
      makeSpellCastEvent(SOTW, at(77.738), "f1", "Hunter", "e1", "Monk"),
    ],
  });
  const hunter = makeUnit("f1", {
    name: "Hunter",
    spec: CombatUnitSpec.DemonHunter_Havoc,
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        SOTW,
        at(77.738),
        "e1",
        "f1",
        "DEBUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        SOTW,
        at(81.68),
        "e1",
        "f1",
        "DEBUFF",
      ),
    ],
    actionOut: dispel
      ? [
          makeDispelAction(
            at(dispel.s),
            "f1",
            dispel.dest,
            REVERSE_MAGIC,
            dispel.removed ?? SOTW,
            "Strike of the Windlord",
          ),
        ]
      : [],
  } as never);
  const combat = {
    startTime: T0,
    endTime: at(200),
    units: { e1: monk, f1: hunter },
  };
  return { monk, hunter, combat };
}
const copies = (r: ReturnType<typeof round>, withUnits = true) =>
  reflectedOffensiveAuraRuns(
    r.monk as never,
    withUnits ? (r.combat.units as never) : undefined,
  ).map((x) => [x.spellId, x.fromMs, x.toMs]);

describe("T493 — an offensive debuff a dispel sent back onto its caster", () => {
  it("the copy in the dispel's millisecond is a send-back, like a reflected one", () => {
    const r = round({ s: 81.68, dest: "f1" });
    expect(roundDispelRows(r.combat.units as never)).toMatchObject([
      { ms: at(81.68), spellId: SOTW, destId: "f1" },
    ]);
    expect(copies(r)).toEqual([[SOTW, at(81.68), at(83.744)]]);
    // no interval of the caster's cooldown on him
    expect(
      auraIntervalsWithoutReflected(r.monk as never, r.combat as never).filter(
        (iv) => iv.spellId === SOTW,
      ),
    ).toEqual([]);
    // …and no occurrence "no press" of it at the copy
    expect(
      auraOffensiveOccurrences(
        r.monk as never,
        r.combat as never,
      ).occurrences.filter((o) => Math.abs(o.startMs - at(81.68)) < 1000),
    ).toEqual([]);
  });

  it("without the dispel row, or without the round's units, the rows are left as they are", () => {
    expect(copies(round())).toEqual([]);
    // …and the copy is an occurrence no press backs, as it was
    const bare = round();
    expect(
      auraOffensiveOccurrences(
        bare.monk as never,
        bare.combat as never,
      ).occurrences.filter((o) => Math.abs(o.startMs - at(81.68)) < 1000),
    ).toHaveLength(1);
    expect(copies(round({ s: 81.68, dest: "f1" }), false)).toEqual([]);
  });

  it("a dispel in another millisecond, of another debuff, or off the caster itself keys nothing", () => {
    expect(copies(round({ s: 81.63, dest: "f1" }))).toEqual([]);
    expect(copies(round({ s: 81.68, dest: "f1", removed: "12654" }))).toEqual(
      [],
    );
    expect(copies(round({ s: 81.68, dest: "e1" }))).toEqual([]);
  });

  it("a dispel row appended later is read (the answer is not kept without it)", () => {
    const r = round();
    expect(copies(r)).toEqual([]);
    (r.hunter.actionOut as object[]).push(
      makeDispelAction(
        at(81.68),
        "f1",
        "f1",
        REVERSE_MAGIC,
        SOTW,
        "Strike of the Windlord",
      ),
    );
    expect(copies(r)).toEqual([[SOTW, at(81.68), at(83.744)]]);
  });
});
