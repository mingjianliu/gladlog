/**
 * Pipeline T370 (GH #143 item 2): a self-cleansing break (Stoneform 20594,
 * Fireblood 265221) ends a Magic / Poison silence by dispel type —
 * `breakPressEndedSilence`, read by the `[SILENCE]` tail and the racial's
 * `[TRINKET]` / `[ENEMY TRINKET]` `out of` clause.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { breakPressEndedSilence } from "../src/utils/ccTrinketAnalysis";

beforeAll(async () => {
  await ensureAnalysisData();
});

const FIREBLOOD = "265221";
const SILENCE = "15487"; // Magic, 4 s
const GARROTE_SILENCE = "1330"; // no dispel type
const T0 = 1_000_000;

describe("breakPressEndedSilence", () => {
  it("Fireblood 1 ms before a cut-short Magic silence's removal ended it (747e6472 r0 0:44)", () => {
    expect(
      breakPressEndedSilence(
        T0,
        T0 + 2460,
        { ts: T0 + 2459, spellId: FIREBLOOD },
        SILENCE,
      ),
    ).toBe(true);
  });
  it("a silence with no dispel type is not the press's", () => {
    expect(
      breakPressEndedSilence(
        T0,
        T0 + 1500,
        { ts: T0 + 1499, spellId: FIREBLOOD },
        GARROTE_SILENCE,
      ),
    ).toBe(false);
  });
  it("a silence that ran its official length ended on its own", () => {
    expect(
      breakPressEndedSilence(
        T0,
        T0 + 4000,
        { ts: T0 + 3999, spellId: FIREBLOOD },
        SILENCE,
      ),
    ).toBe(false);
  });
  it("a press well before the removal did not end it", () => {
    expect(
      breakPressEndedSilence(
        T0,
        T0 + 2460,
        { ts: T0 + 2000, spellId: FIREBLOOD },
        SILENCE,
      ),
    ).toBe(false);
  });
  it("a press before the silence landed did not end it", () => {
    expect(
      breakPressEndedSilence(
        T0,
        T0 + 5,
        { ts: T0 - 1, spellId: FIREBLOOD },
        SILENCE,
      ),
    ).toBe(false);
  });
});
