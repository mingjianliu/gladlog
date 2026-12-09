/**
 * Pipeline T629 (GH #268 I1 = #225 §E 7, user ruling R183): the part of a
 * reflected return a shield ate is logged under the reflected spell's id,
 * the reflector as the attacker. It folds into the reflector's return entry
 * (`— Nether Ward` / `— Spell Reflection`), never an attack of the
 * reflector's under the reflected spell's name (c8f3c912: Nether Ward →
 * Pyroblast).
 */
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { reflectedReturnOwnIdOfAbsorb } from "../src/context/spellOutcomeLines";
import { getTopDamageSourcesInWindow } from "../src/context/timelineHelpers";
import { ensureAnalysisData } from "../src/data/ensure";

const T0 = 1_000_000;
const HOSTILE_PLAYER = 0x548;
const PYRO = "11366";
const WARD = "212295";

const reflectRow = (ms: number) => ({
  missType: "REFLECT",
  spellId: PYRO,
  spellName: "Pyroblast",
  srcUnitId: "Player-V",
  destUnitId: "Player-W",
  logLine: { event: LogEvent.SPELL_MISSED, timestamp: ms },
});
const wardHit = (amount: number) => ({
  logLine: { timestamp: T0 + 5_010 },
  effectiveAmount: -amount,
  srcUnitId: "Player-W",
  srcUnitName: "Lock-Illidan-US",
  srcUnitFlags: HOSTILE_PLAYER,
  spellId: WARD,
  spellName: "Nether Ward",
});
const pyroAbsorb = (amount: number) => ({
  timestamp: T0 + 5_010,
  absorbedAmount: amount,
  attackerId: "Player-W",
  attackSpellId: PYRO,
  attackSpellName: "Pyroblast",
  srcUnitFlags: HOSTILE_PLAYER,
  logLine: {
    timestamp: T0 + 5_010,
    parameters: ["Player-W", "Lock-Illidan-US"],
  },
});
const victim = (missesOut: unknown[]) =>
  ({
    id: "Player-V",
    reaction: CombatUnitReaction.Friendly,
    damageIn: [wardHit(40_000)],
    absorbsIn: [pyroAbsorb(30_000)],
    missesOut,
  }) as never;
const top = (unit: never) =>
  getTopDamageSourcesInWindow(
    unit,
    T0 + 10_000,
    10_000,
    3,
    new Map(),
    new Map([["Lock-Illidan-US", 5]]),
    undefined,
    new Map([["Player-W", "Lock-Illidan-US"]]),
  );

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T629: the absorbed part of a reflected return", () => {
  it("joins the reflector's Nether Ward entry (c8f3c912)", () => {
    const out = top(victim([reflectRow(T0 + 5_000)]));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(
      /^5 — Nether Ward( \[[^\]]+\])? \(70k; 30k of it absorbed\)$/,
    );
  });

  it("with no REFLECT row of the spell on the attacker in reach, it stays its own attack", () => {
    for (const misses of [[], [reflectRow(T0 + 1_000)]]) {
      const out = top(victim(misses));
      expect(out.some((l) => /^5 — Pyroblast\b/.test(l))).toBe(true);
    }
  });

  it("the reflector's own press of that spell just before: no claim", () => {
    const a = pyroAbsorb(30_000);
    const caster = {
      id: "Player-V",
      missesOut: [reflectRow(T0 + 5_000)],
      damageIn: [wardHit(40_000)],
      absorbsIn: [a],
    } as never;
    expect(reflectedReturnOwnIdOfAbsorb(caster, a)).toBe(WARD);
    expect(
      reflectedReturnOwnIdOfAbsorb(caster, a, {
        spellCastEvents: [
          {
            spellId: PYRO,
            logLine: { timestamp: T0 + 4_000 },
          },
        ] as never,
      }),
    ).toBeUndefined();
  });

  it("a fully absorbed Spell Reflection return: the reflector's aura names the id", () => {
    const a = { ...pyroAbsorb(30_000) };
    const caster = {
      id: "Player-V",
      missesOut: [reflectRow(T0 + 5_000)],
      damageIn: [],
      absorbsIn: [a],
    } as never;
    expect(reflectedReturnOwnIdOfAbsorb(caster, a)).toBeUndefined();
    expect(
      reflectedReturnOwnIdOfAbsorb(caster, a, {
        auraEvents: [
          {
            spellId: "23920",
            logLine: {
              event: LogEvent.SPELL_AURA_APPLIED,
              timestamp: T0 + 4_500,
            },
          },
          {
            spellId: "23920",
            logLine: {
              event: LogEvent.SPELL_AURA_REMOVED,
              timestamp: T0 + 5_000,
            },
          },
        ] as never,
      }),
    ).toBe("23920");
  });
});
