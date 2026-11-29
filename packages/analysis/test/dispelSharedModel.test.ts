/**
 * GH #159 family 4 (pipeline T367): the cleanse / purge readers ask the
 * shared cooldown model (`modelDispelBackAtSeconds`) on top of their own
 * readings, and it can only take a "ready" away.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { unitCooldownEntry } from "../src/utils/cooldowns";
import {
  modelDispelBackAtSeconds,
  purgeReadyAtSeconds,
} from "../src/utils/dispelAnalysis";
import { makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const row = (spellId: string, s: number, src: string) => ({
  spellId,
  spellName: "x",
  srcUnitId: src,
  timestamp: T0 + s * 1000,
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: T0 + s * 1000,
    parameters: [],
  },
});
const combatOf = (u: unknown) =>
  ({
    startTime: T0,
    endTime: T0 + 300_000,
    units: { [(u as { id: string }).id]: u },
  }) as unknown as AtomicArenaCombat;

const PURIFY_SPIRIT = "77130";
const shaman = (casts: number[]) =>
  makeUnit("S", {
    class: CombatUnitClass.Shaman,
    spec: CombatUnitSpec.Shaman_Restoration,
    spellCastEvents: casts.map((s) => row(PURIFY_SPIRIT, s, "S")) as never,
  });

describe("modelDispelBackAtSeconds (T367)", () => {
  it("a press with no SPELL_DISPEL spends the cleanse (0284fcd9 r1: Purify Spirit at 16.31 s, then 'Not yet recovered')", () => {
    const u = shaman([16.31]);
    const c = combatOf(u);
    const cd = unitCooldownEntry(u, c, PURIFY_SPIRIT)!.cooldownSeconds;
    expect(modelDispelBackAtSeconds(u, c, PURIFY_SPIRIT, 17)).toBeCloseTo(
      16.31 + cd,
      6,
    );
    // in hand again from the return on; a press at the instant is not yet
    // counted ("presses before")
    expect(modelDispelBackAtSeconds(u, c, PURIFY_SPIRIT, 16.31 + cd)).toBe(
      -Infinity,
    );
    expect(modelDispelBackAtSeconds(u, c, PURIFY_SPIRIT, 16.31)).toBe(
      -Infinity,
    );
  });

  it("no round units, or no cooldown in the row → no answer", () => {
    const u = shaman([16.31]);
    expect(
      modelDispelBackAtSeconds(
        u,
        { startTime: T0, endTime: T0 + 1 } as never,
        PURIFY_SPIRIT,
        17,
      ),
    ).toBeUndefined();
    // Remove Curse (475) has no cooldown
    expect(
      modelDispelBackAtSeconds(u, combatOf(u), "475", 17),
    ).toBeUndefined();
  });
});

describe("purgeReadyAtSeconds with the round (T367)", () => {
  const PURGE = "370";
  const GREATER_PURGE = "378773";
  it("the model never makes a purge ready sooner than the cast-list reading", () => {
    const u = makeUnit("E", {
      class: CombatUnitClass.Shaman,
      spec: CombatUnitSpec.Shaman_Elemental,
      spellCastEvents: [
        row(GREATER_PURGE, 15.99, "E"),
        row(GREATER_PURGE, 62.93, "E"),
      ] as never,
    });
    const c = combatOf(u);
    for (const s of [10, 16, 20, 27.9, 28.5, 63, 80]) {
      const ms = T0 + s * 1000;
      const without = purgeReadyAtSeconds(u, new Set(), ms, T0);
      const withModel = purgeReadyAtSeconds(u, new Set(), ms, T0, c);
      expect(withModel).toBeGreaterThanOrEqual(without);
    }
    void PURGE;
  });
});
