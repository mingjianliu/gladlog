import { describe, expect, it } from "vitest";

import { isButtonPress } from "../src/utils/castCommitSpans";
import { isPassiveProcCast } from "../src/utils/cooldowns";
import { isNoPlayerPressRow } from "../src/utils/pressRow";
import { makeSpellCastEvent } from "./ported/testHelpers";

/**
 * Pipeline T334 (found by T329, 8f110f66 r1 3:28): the unit an Evoker's
 * Rescue 370665 carried logs its own SPELL_CAST_SUCCESS 420217 "Rescue",
 * no target, 0.27–1.46 s after the press; the timeline printed
 * `[YOU] [CAST]   Rescue` for the rescued healer.
 */
describe("T334: Rescue 420217 is the rescued unit's row, not a press", () => {
  it("is a passive proc cast and has no button in DB2", () => {
    expect(isPassiveProcCast({ spellId: "420217" })).toBe(true);
    expect(isButtonPress("420217")).toBe(false);
    // the Evoker's press itself stays one
    expect(isPassiveProcCast({ spellId: "370665" })).toBe(false);
    expect(isButtonPress("370665")).toBe(true);
  });

  it("isNoPlayerPressRow drops it", () => {
    const row = makeSpellCastEvent("420217", 208_494, "0000000000000000");
    expect(isNoPlayerPressRow(row as never, [row] as never[])).toBe(true);
  });
});
