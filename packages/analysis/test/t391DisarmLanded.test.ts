/**
 * T391 (codex 85-tk-L6-T391-1 #1, #3): a landed disarm aura answers a burst
 * on a weapon-dependent holder even when its cast id is another (Sticky Tar
 * Bomb 407028 → 407032), and a disarm aimed at the holder never times
 * another control's aura.
 */
import { CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { controlLandedResponses } from "../src/analysis/burstWindowDecisionPoints";
import { ensureAnalysisData } from "../src/data/ensure";

const holder = (spec: CombatUnitSpec, auraId: string, tMs: number) => ({
  id: "E1",
  spec,
  auraEvents: [
    {
      timestamp: tMs,
      spellId: auraId,
      srcUnitId: "F1",
      logLine: { event: "SPELL_AURA_APPLIED" },
    },
  ],
});
const run = (
  h: ReturnType<typeof holder>,
  casts: Array<{ spellId: string; dest: string | undefined; tMs: number }>,
) =>
  controlLandedResponses(
    [h],
    new Set(["E1"]),
    (id) => (id === "F1" ? "F1" : undefined),
    casts.map((c) => ({ unitId: "F1", ...c })),
    9_000,
    30_000,
  );

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T391 — landed disarm auras", () => {
  it("Sticky Tar Bomb's disarm aura answers on an Arms warrior, timed by its cast", () => {
    const out = run(holder(CombatUnitSpec.Warrior_Arms, "407032", 13_000), [
      { spellId: "407028", dest: "E1", tMs: 12_900 },
    ]);
    expect(out.map((r) => [r.spellId, r.tMs])).toEqual([["407032", 12_900]]);
  });
  it("…and not on an Unholy Death Knight", () => {
    expect(
      run(holder(CombatUnitSpec.DeathKnight_Unholy, "407032", 13_000), [
        { spellId: "407028", dest: "E1", tMs: 12_900 },
      ]),
    ).toEqual([]);
  });
  it("a Disarm aimed at the holder never times a Shockwave stun landing later", () => {
    const out = run(
      holder(CombatUnitSpec.DeathKnight_Unholy, "132168", 12_200),
      [{ spellId: "236077", dest: "E1", tMs: 10_000 }],
    );
    expect(out.map((r) => [r.spellId, r.tMs])).toEqual([["132168", 12_200]]);
  });
  it("a disarm aura with no cast row keeps its landing time — another aimed press never times it", () => {
    // codex 85-tk-L6-T391-2: a Counter Shot at 10.0 s timed a Sticky Tar
    // Bomb aura landing at 12.2 s
    const out = run(holder(CombatUnitSpec.Warrior_Arms, "407032", 12_200), [
      { spellId: "147362", dest: "E1", tMs: 10_000 },
    ]);
    expect(out.map((r) => [r.spellId, r.tMs])).toEqual([["407032", 12_200]]);
  });
});
