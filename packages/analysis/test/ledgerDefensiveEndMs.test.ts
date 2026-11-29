/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * GitHub #210 (pipeline T351): the burst ledger's end of a target's
 * defensive interval. A logged end stands, for the unseen-end auras too
 * (Burrow 409293: no SpellInterrupts row in DB2, its own aura 60 pacifies
 * and silences the holder: the rows it logs inside a logged run are procs,
 * ground effects and redirects); only an end the builder inferred is cut at
 * the holder's first own action.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { ledgerDefensiveEndMs } from "../src/utils/burstLedger";
import {
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const BURROW = "409293";

beforeAll(async () => {
  await ensureAnalysisData();
});

function holder() {
  const hit = {
    ...makeDamageEvent(at(12.6), 5000, "enemy"),
    srcUnitId: "sham",
    srcUnitName: "Shaman",
  };
  return makeUnit("sham", {
    name: "Shaman",
    spellCastEvents: [
      makeSpellCastEvent(BURROW, at(10), "sham", "Shaman", "sham", "Shaman"),
    ],
    damageOut: [hit],
    auraEvents: [],
  }) as any;
}

describe("ledgerDefensiveEndMs", () => {
  it("a logged REMOVED of an unseen-end aura stands past the holder's own row", () => {
    expect(
      ledgerDefensiveEndMs(
        holder(),
        { spellId: BURROW, startMs: at(10), endMs: at(15), inferredEnd: false },
        [],
      ),
    ).toBe(at(15));
  });
  it("an inferred end of an unseen-end aura is cut at the holder's first own action", () => {
    expect(
      ledgerDefensiveEndMs(
        holder(),
        { spellId: BURROW, startMs: at(10), endMs: at(15), inferredEnd: true },
        [],
      ),
    ).toBe(at(12.6));
  });
  it("any other aura keeps its interval's end, inferred or not", () => {
    expect(
      ledgerDefensiveEndMs(
        holder(),
        { spellId: "48792", startMs: at(10), endMs: at(18), inferredEnd: true },
        [],
      ),
    ).toBe(at(18));
  });
});
