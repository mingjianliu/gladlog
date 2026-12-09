/* eslint-disable @typescript-eslint/no-explicit-any */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { isDispelBacklashAura } from "../src/data/backlashCc";
import {
  ccSecondsInSpan,
  mergedCcSecondsInSpan,
} from "../src/utils/ccTrinketAnalysis";
import { reconstructEnemyCDTimeline } from "../src/utils/enemyCDs";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;

describe("ccSecondsInSpan — controlled seconds read off ccInstances (T371)", () => {
  const inst = (
    spellId: string,
    atSeconds: number,
    durationSeconds: number,
  ) => ({
    spellId,
    atSeconds,
    durationSeconds,
  });

  it("clips each instance to the span and merges overlaps", () => {
    // 11–15 and 13–17 overlap → 11–17; span 10–16 keeps 11–16 = 5 s
    expect(
      ccSecondsInSpan(
        [inst("853", 11, 4), inst("118", 13, 4)],
        T0,
        T0 + 10_000,
        T0 + 16_000,
      ),
    ).toBeCloseTo(5, 6);
  });

  it("leaves a dispel-backlash silence out (fact3 D37)", () => {
    expect(
      ccSecondsInSpan([inst("196364", 11, 4)], T0, T0 + 10_000, T0 + 20_000),
    ).toBe(0);
  });

  it("counts Sin and Punishment — only the burst danger leaves it out (T392)", () => {
    // codex 85-tk-L6-T392-1 #1: `ccDurationInWindow` (offensive windows)
    // promises any control; the burst-danger caller filters instead
    expect(
      ccSecondsInSpan([inst("87204", 11, 3)], T0, T0 + 10_000, T0 + 20_000),
    ).toBe(3);
    expect(isDispelBacklashAura("87204")).toBe(true);
    expect(isDispelBacklashAura("196364")).toBe(true);
    expect(isDispelBacklashAura("34914")).toBe(false);
  });

  it("counts nothing outside the span", () => {
    expect(
      ccSecondsInSpan([inst("853", 1, 3)], T0, T0 + 10_000, T0 + 20_000),
    ).toBe(0);
  });
});

describe("enemyCDs healer-CC share reads the healer's ccInstances (T371)", () => {
  it("a dispel backlash never raises the burst's danger (T392)", () => {
    // user ruling 2026-11-30; 87ba r0 0:19: a Vampiric Touch dispel's fear
    // (Sin and Punishment 87204) had read a High burst as Critical. Fear
    // 11–14 s, a Hammer of Justice 15–17 s: only the Hammer's 2 s count.
    const combust = makeSpellCastEvent(
      "190319",
      T0 + 10_000,
      "e1",
      "Self",
      "e1",
      "Mage",
      0,
      "Combustion",
    );
    const e1 = makeUnit("e1", {
      name: "Mage",
      spec: CombatUnitSpec.Mage_Fire,
      spellCastEvents: [combust],
    });
    (e1 as any).id = "e1";
    const e2 = makeUnit("e2", {
      name: "Priest",
      spec: CombatUnitSpec.Priest_Shadow,
    });
    (e2 as any).id = "e2";
    const owner = makeUnit("h1", {
      name: "Healer",
      spec: CombatUnitSpec.Priest_Holy,
    });
    (owner as any).id = "h1";
    (owner as any).auraEvents = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "87204",
        T0 + 11_000,
        "e2",
        "h1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "87204",
        T0 + 14_000,
        "e2",
        "h1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "853",
        T0 + 15_000,
        "e2",
        "h1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "853",
        T0 + 17_000,
        "e2",
        "h1",
      ),
    ];
    const res = reconstructEnemyCDTimeline(
      [e1, e2] as any,
      {
        startTime: T0,
        endTime: T0 + 120_000,
        startInfo: { zoneId: "1672" },
      } as any,
      owner as any,
    );
    expect(res.alignedBurstWindows).toHaveLength(1);
    const w = res.alignedBurstWindows[0]!;
    const span = (w.observedToSeconds ?? w.toSeconds) - w.fromSeconds;
    const covered = Math.min(17, w.observedToSeconds ?? w.toSeconds) - 15;
    expect(covered).toBeGreaterThan(0);
    expect(w.dangerScore).toBeCloseTo(
      w.threatScore * w.damageRatio * (1 + Math.min(covered / span, 1) * 0.8),
      5,
    );
  });

  it("two stuns of one id from two casters are two applications, not one", () => {
    const combust = makeSpellCastEvent(
      "190319",
      T0 + 10_000,
      "e1",
      "Self",
      "e1",
      "Mage",
      0,
      "Combustion",
    );
    const e1 = makeUnit("e1", {
      name: "Mage",
      spec: CombatUnitSpec.Mage_Fire,
      spellCastEvents: [combust],
    });
    (e1 as any).id = "e1";
    const e2 = makeUnit("e2", {
      name: "Paladin",
      spec: CombatUnitSpec.Paladin_Retribution,
    });
    (e2 as any).id = "e2";
    const owner = makeUnit("h1", {
      name: "Healer",
      spec: CombatUnitSpec.Priest_Holy,
    });
    (owner as any).id = "h1";
    // Hammer of Justice from e1 11–13 s, a second one from e2 12.5–16 s:
    // paired per spell id the second APPLIED was swallowed and its REMOVED
    // found no start — 2 s; per application and source it is 11–16 = 5 s
    (owner as any).auraEvents = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "853",
        T0 + 11_000,
        "e1",
        "h1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "853",
        T0 + 12_500,
        "e2",
        "h1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "853",
        T0 + 13_000,
        "e1",
        "h1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "853",
        T0 + 16_000,
        "e2",
        "h1",
      ),
    ];
    const res = reconstructEnemyCDTimeline(
      [e1, e2] as any,
      {
        startTime: T0,
        endTime: T0 + 120_000,
        startInfo: { zoneId: "1672" },
      } as any,
      owner as any,
    );
    expect(res.alignedBurstWindows).toHaveLength(1);
    const w = res.alignedBurstWindows[0]!;
    expect(w.healerCCed).toBe(true);
    const span = (w.observedToSeconds ?? w.toSeconds) - w.fromSeconds;
    const covered = Math.min(16, w.observedToSeconds ?? w.toSeconds) - 11;
    // dangerScore = threatScore × damageRatio × (1 + ccFraction × 0.8)
    expect(w.dangerScore).toBeCloseTo(
      w.threatScore * w.damageRatio * (1 + Math.min(covered / span, 1) * 0.8),
      5,
    );
  });
});

describe("mergedCcSecondsInSpan — the merge without the backlash exclusion (T592)", () => {
  const inst = (
    spellId: string,
    atSeconds: number,
    durationSeconds: number,
  ) => ({
    spellId,
    atSeconds,
    durationSeconds,
  });
  it("counts overlapping controls once; ccSecondsInSpan is it minus backlash silences", () => {
    // 3 s stun at 10 s, 4 s fear at 11 s (overlap 2 s), a 4 s backlash silence at 20 s
    const all = [
      inst("408", 10, 3),
      inst("5782", 11, 4),
      inst("196364", 20, 4),
    ];
    expect(mergedCcSecondsInSpan(all, T0, -Infinity, Infinity)).toBe(5 + 4);
    expect(ccSecondsInSpan(all, T0, -Infinity, Infinity)).toBe(5);
    // clipped to a window
    expect(mergedCcSecondsInSpan(all, T0, T0 + 12_000, T0 + 22_000)).toBe(
      3 + 2,
    );
    // the sum the stats table used to print
    expect(all.reduce((s, i) => s + i.durationSeconds, 0)).toBe(11);
  });
});
