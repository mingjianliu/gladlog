/**
 * GH #159 family 5 (pipeline T368): the PvP trinket and the break racials
 * keep their own readiness readers (docs/predicate-index.md, "Not yet
 * unified", T368) — the shared model holds no Adaptation proc, so moving
 * them would only widen. This pins that the two agree where both see the
 * press: the cooldown, and in hand / out at every instant.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { BREAK_RACIAL_SPELL_IDS } from "../src/data/racialAbilities";
import { effectiveCooldownSeconds } from "../src/data/spellEffectData";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  cdAvailableAt,
  CD_INSTANT_SLACK_S,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { trinketRacialReadyMs } from "../src/utils/ccTrinketAnalysis";
import {
  pvpTrinketUses,
  trinketUseRemainingSeconds,
} from "../src/utils/pvpTrinketUses";
import {
  DPS_TRINKET_CD_S,
  HEALER_TRINKET_CD_S,
} from "../src/utils/trinketCooldown";
import { makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const MEDALLION = "336126";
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
    endTime: T0 + 400_000,
    units: { [(u as { id: string }).id]: u },
  }) as unknown as AtomicArenaCombat;
/** the model's in-hand reading at the instant, a press at the instant
 * spent (as both own readers count it) */
const modelInHand = (
  u: Parameters<typeof unitCooldownEntry>[0],
  c: AtomicArenaCombat,
  id: string,
  atS: number,
) => {
  const e = unitCooldownEntry(u, c, id)!;
  const view = { ...e, casts: e.casts.filter((x) => x.timeSeconds <= atS) };
  return cdAvailableAt(view, atS - CD_INSTANT_SLACK_S);
};
const SAMPLES = [5, 10, 10.5, 60, 99.9, 100.1, 130, 130.5, 150, 250, 300];

describe("the PvP trinket: own reader and shared model agree (T368)", () => {
  for (const [label, spec, cls, cd] of [
    [
      "healer",
      CombatUnitSpec.Priest_Discipline,
      CombatUnitClass.Priest,
      HEALER_TRINKET_CD_S,
    ],
    [
      "dps",
      CombatUnitSpec.Warrior_Arms,
      CombatUnitClass.Warrior,
      DPS_TRINKET_CD_S,
    ],
  ] as const)
    it(`${label}: cooldown ${cd} s, and in hand at the same instants`, () => {
      const u = makeUnit("U", {
        class: cls,
        spec,
        spellCastEvents: [
          row(MEDALLION, 10, "U"),
          row(MEDALLION, 130, "U"),
        ] as never,
      });
      const c = combatOf(u);
      expect(unitCooldownEntry(u, c, MEDALLION)!.cooldownSeconds).toBe(cd);
      const uses = pvpTrinketUses(u).map((x) => ({
        atSeconds: (x.atMs - T0) / 1000,
      }));
      for (const s of SAMPLES)
        expect(
          [s, modelInHand(u, c, MEDALLION, s)],
        ).toEqual([s, trinketUseRemainingSeconds(uses, cd, s, false) <= 0]);
    });
});

describe("the break racials: own reader and shared model agree (T368)", () => {
  for (const id of BREAK_RACIAL_SPELL_IDS)
    it(`${id}: the model's cooldown is the DB2 one trinketRacialReadyMs reads, and in hand at the same instants`, () => {
      const u = makeUnit("U", {
        class: CombatUnitClass.Warrior,
        spec: CombatUnitSpec.Warrior_Arms,
        spellCastEvents: [row(id, 10, "U")] as never,
      });
      const c = combatOf(u);
      const entry = unitCooldownEntry(u, c, id);
      expect(entry?.cooldownSeconds).toBe(effectiveCooldownSeconds(id));
      for (const s of SAMPLES) {
        const own =
          trinketRacialReadyMs(
            id,
            [{ ts: T0 + 10_000, spellId: id }],
            [],
            false,
            T0 + s * 1000,
          ) <=
          T0 + s * 1000;
        expect([s, modelInHand(u, c, id, s)]).toEqual([s, own]);
      }
    });
});
