import { CombatUnitClass, CombatUnitSpec } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { cdAvailableAt, unitCooldownEntry } from "../src/utils/cooldowns";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const T0 = 1_000_000;
const SURGE = "359073";
const empower = (s: number, level?: number) => ({
  spellId: SURGE,
  timestamp: T0 + s * 1000,
  logLine: { timestamp: T0 + s * 1000, parameters: [] },
  ...(level === undefined ? {} : { level, empowerLevel: level }),
});

/** Eternity Surge pressed at 10 s, released at 11 s, no hit logged; the rows
 * end at `untilS` — a clipped read, or a round read whole. */
function readyAt(untilS: number, whole = false): boolean {
  const unit = Object.assign(
    makeUnit("p1", {
      class: CombatUnitClass.Evoker,
      spec: CombatUnitSpec.Evoker_Devastation,
      spellCastEvents: [makeSpellCastEvent(SURGE, T0 + 10_000, "", "", "p1")],
    }),
    { empowerStarts: [empower(10)], empowerEnds: [empower(11, 2)] },
  );
  const combat = {
    startTime: T0,
    endTime: T0 + untilS * 1000,
    units: { p1: unit },
  } as unknown as Parameters<typeof unitCooldownEntry>[1];
  const e = unitCooldownEntry(
    unit as never,
    combat,
    SURGE,
    whole ? undefined : { singleRead: true },
  )!;
  return cdAvailableAt(e, untilS);
}

describe("a release is dead only once its hit had the time to be logged", () => {
  it("0.2 s after the release the cooldown counts as spent", () => {
    expect(readyAt(11.2)).toBe(false);
  });
  it("just short of the window it still does", () => {
    expect(readyAt(12.499)).toBe(false);
  });
  it("with the whole window logged and no hit, nothing was spent", () => {
    expect(readyAt(12.5)).toBe(true);
    expect(readyAt(14)).toBe(true);
  });
  it("a round read whole answers as before, also right at its end", () => {
    expect(readyAt(11.2, true)).toBe(true);
    expect(readyAt(14, true)).toBe(true);
  });
});
