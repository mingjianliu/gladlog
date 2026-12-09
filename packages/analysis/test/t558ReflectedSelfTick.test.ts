/**
 * Pipeline T558 (GH #268 I2, eb13e321 r3): Reviless's Spell Reflection sent
 * Crøow's Pestilence back, and the copy ticked Crøow → Crøow for six
 * seconds. Top sources listed it `Pestilence (own)` — self-inflicted. A
 * reflected copy's tick is the reflector's: `<reflector> — <spell>
 * (reflected)` (the #268 I1 ruling's form), read by `reflectReturnOf`, the
 * predicate scan5 `burstRatioOwnSideDamage` shares.
 */
import {
  CombatUnitReaction,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { getTopDamageSourcesInWindow } from "../src/context/timelineHelpers";
import { ensureAnalysisData } from "../src/data/ensure";

const T0 = 1_000_000;
const DK = "Player-1-DK";
const WARRIOR = "Player-2-WAR";
const PESTILENCE = "327093";
const DK_FLAGS = 0x511;
const WARRIOR_FLAGS = 0x548;

beforeAll(async () => {
  await ensureAnalysisData();
});

const aura = (event: LogEvent, atS: number) => ({
  spellId: PESTILENCE,
  spellName: "Pestilence",
  srcUnitId: DK,
  destUnitId: DK,
  logLine: { event, timestamp: T0 + atS * 1000 },
});
const tick = (atS: number, amount: number) => ({
  spellId: PESTILENCE,
  spellName: "Pestilence",
  srcUnitId: DK,
  srcUnitName: "Crow-Realm",
  srcUnitFlags: DK_FLAGS,
  destUnitId: DK,
  destUnitFlags: DK_FLAGS,
  effectiveAmount: -amount,
  logLine: {
    event: LogEvent.SPELL_PERIODIC_DAMAGE,
    timestamp: T0 + atS * 1000,
  },
});

function deathKnight(reflected: boolean): ICombatUnit {
  return {
    id: DK,
    name: "Crow-Realm",
    reaction: CombatUnitReaction.Friendly,
    missesOut: reflected
      ? [
          {
            missType: "REFLECT",
            spellId: PESTILENCE,
            spellName: "Pestilence",
            srcUnitId: DK,
            destUnitId: WARRIOR,
            destUnitName: "Reviless-Realm",
            destUnitFlags: WARRIOR_FLAGS,
            logLine: { timestamp: T0 + 9_995 },
          },
        ]
      : [],
    auraEvents: [
      aura(LogEvent.SPELL_AURA_APPLIED, 10.012),
      aura(LogEvent.SPELL_AURA_REMOVED, 36.01),
    ],
    // ticks from 11 s to 35 s: past REFLECT_DAMAGE_WINDOW_S, still the copy
    damageIn: [11, 12, 13, 33, 34, 35].map((s) => tick(s, 1_000)),
  } as unknown as ICombatUnit;
}

const top = (u: ICombatUnit) =>
  getTopDamageSourcesInWindow(
    u,
    T0 + 36_000,
    36_000,
    3,
    new Map([["Crow-Realm", 1]]),
    new Map([["Reviless-Realm", 4]]),
  );

describe("T558 — a reflected DoT copy ticking on its caster is the reflector's", () => {
  it("反射回来的 Pestilence:记在反射者名下,不是 (own)", () => {
    const out = top(deathKnight(true));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^4 — Pestilence \(reflected\)/);
    expect(out[0]).toContain("(6k)");
    expect(out.join("\n")).not.toContain("(own)");
  });

  it("自己驱散反射回来的 UA:反噬仍是自己的单列项(R126),DoT 记反射者", () => {
    const UA = "1259790";
    const BACKLASH = "196364";
    const row = (spellId: string, atS: number, amount: number) => ({
      ...tick(atS, amount),
      spellId,
      spellName: "Unstable Affliction",
    });
    const u = {
      ...deathKnight(false),
      missesOut: [
        {
          missType: "REFLECT",
          spellId: UA,
          spellName: "Unstable Affliction",
          srcUnitId: DK,
          destUnitId: WARRIOR,
          destUnitName: "Reviless-Realm",
          destUnitFlags: WARRIOR_FLAGS,
          logLine: { timestamp: T0 + 9_995 },
        },
      ],
      damageIn: [row(UA, 11, 20_000), row(BACKLASH, 12, 50_000)],
    } as unknown as ICombatUnit;
    expect(top(u)).toEqual([
      "Unstable Affliction (dispel backlash) (own) (50k)",
      "4 — Unstable Affliction (reflected) (20k)",
    ]);
  });

  it("没有反射行:仍是自己的 (own)", () => {
    expect(top(deathKnight(false))[0]).toMatch(/^Pestilence \(own\)/);
  });
});
