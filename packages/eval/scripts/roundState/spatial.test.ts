import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../../analysis/test/ported/testHelpers";
import { strictCastPairs, strictPairs } from "./controlAudit";
import { classifyGeometry, observedPath, restrictions } from "./spatial";

describe("replay component evidence", () => {
  it("keeps disagreement and missing elevation distinct from a double geometric block", () => {
    expect(classifyGeometry(false, false)).toBe("blocked");
    expect(classifyGeometry(true, true)).toBe("clear");
    expect(classifyGeometry(false, true)).toBe("disagree");
    expect(classifyGeometry(false, null)).toBe("unknown");
  });

  it("does not bridge sparse movement samples or double count a repeated sample", () => {
    expect(
      observedPath([
        { ms: 0, pos: [1, 1] },
        { ms: 30, pos: [4, 5] },
        { ms: 30, pos: [4, 5] },
        { ms: 2000, pos: [500, 500] },
        { ms: 2010, pos: [500, 502] },
      ]),
    ).toEqual({ distance: 7, segments: 2, gaps: 1 });
  });

  it("tests the specific spell and school through a root, silence, and Frost lock", () => {
    const actor = makeUnit("player-1");
    const root = {
      id: "122",
      name: "Frost Nova",
      from: 0,
      to: null,
      source: "enemy-1",
    };
    const silence = { ...root, id: "15487", name: "Silence" };
    const lock = { id: "1766", school: "Frost", schoolMask: 16, to: 1000 };
    const common = { dr: {}, casting: null };
    expect(
      restrictions("116", actor, false, {
        ...common,
        controls: [root],
        locks: [lock],
      }),
    ).toEqual({ blockers: [], locks: [lock] });
    expect(
      restrictions("2061", actor, false, {
        ...common,
        controls: [silence],
        locks: [lock],
      }),
    ).toEqual({ blockers: [silence], locks: [] });
    expect(
      restrictions("1766", actor, false, {
        ...common,
        controls: [silence],
        locks: [lock],
      }),
    ).toEqual({ blockers: [], locks: [] });
  });

  it("does not bridge instant starts and their same-millisecond completions", () => {
    const a = makeSpellCastEvent("194509", 1000, "friend");
    a.logLine.event = LogEvent.SPELL_CAST_START;
    const aDone = makeSpellCastEvent("194509", 1000, "friend");
    const b = makeSpellCastEvent("194509", 3100, "friend");
    b.logLine.event = LogEvent.SPELL_CAST_START;
    const bDone = makeSpellCastEvent("194509", 3100, "friend");
    const c = makeSpellCastEvent("194509", 6200, "friend");
    c.logLine.event = LogEvent.SPELL_CAST_START;
    const cDone = makeSpellCastEvent("194509", 7210, "friend");
    const caster = makeUnit("player-1", {
      castStartEvents: [a, b, c],
      spellCastEvents: [aDone, bDone, cDone],
    });
    expect(
      strictCastPairs(
        caster.castStartEvents ?? [],
        caster.spellCastEvents,
        [],
        10_000,
      ),
    ).toEqual([{ begin: c, end: cDone }]);
  });

  it("rejects ambiguous reapplications and keeps exact same-source endings", () => {
    const a = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", 1000);
    const repeated = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", 2000);
    const c = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      "853",
      2400,
      "enemy-2",
    );
    const x = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", 3000);
    const y = makeAuraEvent(
      LogEvent.SPELL_AURA_REMOVED,
      "853",
      3900,
      "enemy-2",
    );
    const holder = makeUnit("player-1", { auraEvents: [a, repeated, c, x, y] });
    expect(strictPairs(holder.auraEvents, holder.id)).toEqual([
      { begin: c, end: y },
    ]);
  });
});
