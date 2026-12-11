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
const row = (
  spellId: string | undefined,
  swing = false,
  event: LogEvent = swing ? LogEvent.SWING_MISSED : LogEvent.SPELL_MISSED,
) => ({
  spellId,
  srcUnitId: "R",
  logLine: { timestamp: 10_000, event },
});
const hit = (
  spellId: string,
  amount: number,
  absorbed = 0,
  src = "R",
  event: LogEvent = spellId === "0"
    ? LogEvent.SWING_DAMAGE
    : LogEvent.SPELL_DAMAGE,
) => ({
  spellId,
  srcUnitId: src,
  amount: -amount,
  ...(absorbed ? { absorbed } : {}),
  logLine: { event },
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
  it("prices a refused Execute cast id from the same attacker's landed Execute damage id", () => {
    const rows = [
      hit("260798", 24_000, 4_000),
      hit("260798", 32_000),
      hit("260798", 99_000, 0, "OTHER"),
      hit("260798", 99_000, 0, "R", LogEvent.SPELL_PERIODIC_DAMAGE),
    ];
    expect(refusedHitEstimate(row("281000"), attackers(rows), () => undefined))
      .toMatchObject({ spellId: "281000", amount: 30_000, source: "round" });
    expect(refusedHitEstimate(row("281000"), attackers([...rows, hit("281000", 9_000)])))
      .toMatchObject({ amount: 9_000, source: "round" });
    expect(refusedHitEstimate(row("281000"), attackers([]), (id) => id === "260798" ? 16_000 : undefined))
      .toMatchObject({ amount: 16_000, source: "corpus" });
  });
  it("uses the same damage row for the independently evidenced Fury Execute cast id", () => {
    expect(refusedHitEstimate(row("163201"), attackers([hit("260798", 20_000)])))
      .toMatchObject({ amount: 20_000, source: "round", spellId: "163201" });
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
  it("a direct hit is priced at its direct hits, a tick at its ticks (codex 85-tk-L2-T623-1 #2, 0284fcd9 r4 Flame Shock)", () => {
    const rows = attackers([
      hit("188389", 6_000),
      hit("188389", 5_900),
      hit("188389", 1_000, 0, "R", LogEvent.SPELL_PERIODIC_DAMAGE),
      hit("188389", 1_100, 0, "R", LogEvent.SPELL_PERIODIC_DAMAGE),
      hit("188389", 1_200, 0, "R", LogEvent.SPELL_PERIODIC_DAMAGE),
    ]);
    expect(refusedHitEstimate(row("188389"), rows, () => 1)).toMatchObject({
      amount: 5_950,
      kind: "direct",
      source: "round",
    });
    expect(
      refusedHitEstimate(
        row("188389", false, LogEvent.SPELL_PERIODIC_MISSED),
        rows,
        () => 1,
      ),
    ).toMatchObject({ amount: 1_100, kind: "periodic", source: "round" });
  });
  it("a SPELL_ABSORBED row is no landed hit; the corpus median is read by kind", () => {
    const kinds: string[] = [];
    expect(
      refusedHitEstimate(
        row("17"),
        attackers([
          {
            spellId: "17",
            srcUnitId: "R",
            amount: 20_000,
            logLine: { event: LogEvent.SPELL_ABSORBED },
          },
        ]),
        (id, kind) => {
          kinds.push(kind);
          return 7_000;
        },
      ),
    ).toMatchObject({ amount: 7_000, source: "corpus" });
    expect(kinds).toEqual(["direct"]);
  });
  it("a refused damage shield is priced at that shield's landed hits (codex 85-tk-L2-T623-1b)", () => {
    expect(
      refusedHitEstimate(
        row("467", false, LogEvent.DAMAGE_SHIELD_MISSED),
        attackers([
          hit("467", 5_000, 0, "R", LogEvent.DAMAGE_SHIELD),
          hit("467", 99_000),
        ]),
        () => undefined,
      ),
    ).toMatchObject({ kind: "shield", amount: 5_000, source: "round" });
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
