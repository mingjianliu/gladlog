/**
 * GH #159 family 4 (pipeline T367): purge readiness keeps its own reader
 * (docs/predicate-index.md, "Not yet unified", T367). This pins that it and
 * the shared model agree on a purger's own presses — the cooldown and in
 * hand / out at every instant — for the purge spells the ledger has a
 * cooldown for.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import {
  isCdGatedPurger,
  purgeReadyAtSeconds,
  purgeSpellOf,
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

const SAMPLES = [5, 10, 10.5, 15, 19.9, 20.1, 24, 30, 31, 33, 40, 60];

describe("purge readiness: own reader and shared model agree (T367)", () => {
  for (const [label, cls, spec, id] of [
    [
      "Greater Purge",
      CombatUnitClass.Shaman,
      CombatUnitSpec.Shaman_Elemental,
      "378773",
    ],
    [
      "Consume Magic",
      CombatUnitClass.DemonHunter,
      CombatUnitSpec.DemonHunter_Havoc,
      "278326",
    ],
    [
      "Tranquilizing Shot",
      CombatUnitClass.Hunter,
      CombatUnitSpec.Hunter_Marksmanship,
      "19801",
    ],
  ] as const)
    it(`${label}: in hand at the same instants`, () => {
      const u = makeUnit("P", {
        class: cls,
        spec,
        spellCastEvents: [row(id, 10, "P"), row(id, 30, "P")] as never,
      });
      // Greater Purge is the button only when cast or talented
      expect(purgeSpellOf(u)).toBe(id);
      const c = combatOf(u);
      const e = unitCooldownEntry(u, c, id)!;
      expect(e.cooldownSeconds).toBeGreaterThan(0);
      for (const s of SAMPLES) {
        const view = { ...e, casts: e.casts.filter((x) => x.timeSeconds < s) };
        const model = cdAvailableAt(view, s - CD_INSTANT_SLACK_S);
        const own = purgeReadyAtSeconds(u, new Set(), T0 + s * 1000, T0) <= s;
        expect([s, model]).toEqual([s, own]);
      }
    });
});

describe("where the readers part (T367, codex 85-tk-L10-T367-1b)", () => {
  const SPELLSTEAL = "30449";
  const mage = (talented: boolean) => {
    const u = makeUnit("M", {
      class: CombatUnitClass.Mage,
      spec: CombatUnitSpec.Mage_Frost,
      spellCastEvents: [row(SPELLSTEAL, 25.428, "M")] as never,
    });
    // Improved Spellsteal 1270827: node 110082, entry 136581
    (u as { info: unknown }).info = {
      talents: talented ? [{ id1: 110082, id2: 136581, count: 1 }] : [],
      pvpTalents: [],
    };
    return u;
  };
  it("Improved Spellsteal gives the free Spellsteal its 4 s, as the ledger reads it (#1, 1ed23e4a r0: 25.428 s)", () => {
    for (const talented of [true, false]) {
      const u = mage(talented);
      const c = combatOf(u);
      const e = unitCooldownEntry(u, c, SPELLSTEAL)!;
      expect(e.cooldownSeconds).toBe(talented ? 4 : 0);
      expect(isCdGatedPurger(u)).toBe(talented);
      for (const s of [25.5, 26, 29.3, 29.5, 30]) {
        const view = { ...e, casts: e.casts.filter((x) => x.timeSeconds < s) };
        const model = cdAvailableAt(view, s - CD_INSTANT_SLACK_S);
        const own = purgeReadyAtSeconds(u, new Set(), T0 + s * 1000, T0) <= s;
        expect([talented, s, own]).toEqual([talented, s, model]);
      }
    }
  });
  it("a Felhunter's Devour Magic spends the warlock's purge; the model holds no pet press (#3, ec7bd3f5 r0: 45.582 s)", () => {
    const DEVOUR_MAGIC = "19505";
    const u = makeUnit("W", {
      class: CombatUnitClass.Warlock,
      spec: CombatUnitSpec.Warlock_Affliction,
      petSpellCastEvents: [row(DEVOUR_MAGIC, 45.582, "Pet-1")] as never,
    });
    const back = purgeReadyAtSeconds(
      u,
      new Set([DEVOUR_MAGIC]),
      T0 + 46_000,
      T0,
    );
    expect(back).toBeGreaterThan(46);
    expect(unitCooldownEntry(u, combatOf(u), DEVOUR_MAGIC)?.casts.length ?? 0).toBe(0);
  });
});
