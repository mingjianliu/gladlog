/**
 * corpusFactScan trinketOutOf (82-4 0:25): a control's mechanic is its
 * control effect's — Axe Toss 89766 (effect 0 interrupt 26, effect 1 the
 * stun aura, 12) is a stun, so Will to Survive (aura 77 mechanic 12) ends it.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { breakRemovesCc } from "../src/data/ccBreakAbilities";
import { ensureAnalysisData } from "../src/data/ensure";
import { ccMechanicOf } from "../src/utils/spellMechanics";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("ccMechanicOf — the loss-of-control effect's mechanic", () => {
  it("Axe Toss is a stun; Shambling Rush a root", () => {
    expect(ccMechanicOf("89766")).toBe(12);
    expect(ccMechanicOf("91807")).toBe(7);
  });
  it("Will to Survive breaks Axe Toss", () => {
    expect(breakRemovesCc("59752", "89766")).toBe(true);
  });
});

describe("breakRemovesCc — a self-cleansing break removes by dispel type (T370)", () => {
  it("Stoneform / Fireblood end a Magic or Poison silence", () => {
    // Silence 15487 (Magic), Strangulate 47476 (Magic), Spider Venom 356727 (Poison)
    for (const brk of ["20594", "265221"])
      for (const cc of ["15487", "47476", "356727"])
        expect(breakRemovesCc(brk, cc)).toBe(true);
  });
  it("a control with no dispel type stays: Garrote's silence, Disarm", () => {
    for (const brk of ["20594", "265221"]) {
      expect(breakRemovesCc(brk, "1330")).toBe(false);
      expect(breakRemovesCc(brk, "236077")).toBe(false);
    }
  });
  it("a mechanic break gets no dispel reading: Blink does not end a Magic silence", () => {
    expect(breakRemovesCc("1953", "15487")).toBe(false);
  });
  it("Blink names Axe Toss (its DB2 mechanic is 12, a stun)", () => {
    expect(breakRemovesCc("1953", "89766")).toBe(true);
  });
});
