/**
 * Pipeline T623 (GH #268 A4, user ruling R175 = (c), 2026-12-09; R162 / R165
 * stand): a hit a school-limited immunity refused carries no amount, so it is
 * estimated — the median whole hit of the same spell from the same source in
 * the round, else the spell's corpus median, else nothing — and joins R133's
 * in-school share.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  killAttemptImmunityCovers,
  killAttemptImmunityShare,
  refusedHitEstimate,
} from "../src/utils/killAttempts";

const BOP = "1022"; // Blessing of Protection: physical
const row = (spellId: string | undefined, swing = false) => ({
  spellId,
  srcUnitId: "R",
  logLine: {
    timestamp: 10_000,
    event: swing ? LogEvent.SWING_MISSED : LogEvent.SPELL_MISSED,
  },
});
const hit = (spellId: string, amount: number, absorbed = 0, src = "R") => ({
  spellId,
  srcUnitId: src,
  amount: -amount,
  ...(absorbed ? { absorbed } : {}),
});
const attackers = (hits: unknown[]) => [{ damageOut: hits }] as never;

describe("refusedHitEstimate", () => {
  it("the round's median whole hit of the same spell from the same source", () => {
    const e = refusedHitEstimate(
      row("100"),
      attackers([
        hit("100", 10_000),
        hit("100", 20_000, 10_000),
        hit("100", 40_000),
        hit("100", 99_000, 0, "OTHER"),
        hit("200", 99_000),
      ]),
      () => 1,
    );
    expect(e).toMatchObject({ amount: 30_000, source: "round" });
  });
  it("no landed hit of it this round: the corpus median, else none", () => {
    expect(
      refusedHitEstimate(row("100"), attackers([]), (id) =>
        id === "100" ? 12_345 : undefined,
      ),
    ).toMatchObject({ amount: 12_345, source: "corpus" });
    expect(
      refusedHitEstimate(row("100"), attackers([]), () => undefined),
    ).toMatchObject({ amount: 0, source: "none" });
  });
  it("a swing reads the source's swings, and has no corpus median", () => {
    expect(
      refusedHitEstimate(
        row(undefined, true),
        attackers([hit("0", 8_000), hit("0", 6_000), hit("100", 50_000)]),
        () => 1,
      ),
    ).toMatchObject({ amount: 7_000, source: "round", spellId: "" });
    expect(
      refusedHitEstimate(row(undefined, true), attackers([]), () => 1),
    ).toMatchObject({ amount: 0, source: "none" });
  });
});

describe("killAttemptImmunityCovers with the refused hits' estimate", () => {
  const PHYS = "1";
  const SHADOW = "32";
  it("R162 holds: one refused jab beside a big out-of-school burst does not cover (37c9c76d r4 2:06)", () => {
    const bySchool = { [SHADOW]: 180_000, [PHYS]: 5_000 };
    expect(killAttemptImmunityCovers(BOP, () => bySchool)).toBe(false);
    expect(killAttemptImmunityCovers(BOP, () => bySchool, 9_000)).toBe(false);
  });
  it("refusals that would have been most of the go cover", () => {
    const bySchool = { [SHADOW]: 20_000 };
    expect(killAttemptImmunityCovers(BOP, () => bySchool)).toBe(false);
    expect(killAttemptImmunityCovers(BOP, () => bySchool, 90_000)).toBe(true);
    expect(killAttemptImmunityShare(BOP, bySchool)).toEqual({
      covered: 0,
      total: 20_000,
    });
  });
});
