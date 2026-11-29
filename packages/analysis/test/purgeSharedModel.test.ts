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
  cdAvailableAt,
  CD_INSTANT_SLACK_S,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { purgeReadyAtSeconds, purgeSpellOf } from "../src/utils/dispelAnalysis";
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
