/* eslint-disable @typescript-eslint/no-explicit-any -- hand-built legacy rows */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../ported/testHelpers";

/**
 * One shaman's Grounding Totems and what enemies cast into them, from the
 * logs' own rows (second, line, event, spell id, caster, where; no player
 * names). Read by the credit's tests and by the scan that holds the
 * rendered credits to the round.
 */
export type GroundingRow = [
  s: number,
  line: number,
  what: "CAST" | "IMMUNE" | "AURA" | "GONE",
  spellId: string,
  caster: string,
  /** a totem of `totems`, `F1` (the shaman), or null: no destination */
  where: string | null,
];

export const TOTEM_A = "Creature-0-3888-572-1234-5925-0000AAAAAA";
export const TOTEM_B = "Creature-0-3888-572-1234-5925-0000BBBBBB";

const T0 = 1_000_000;
const NAME: Record<string, string> = {
  "51514": "Hex",
  "33786": "Cyclone",
  "221527": "Imprison",
  "3355": "Freezing Trap",
  "187650": "Freezing Trap",
  "6358": "Seduction",
};

export function groundingRound(
  rows: readonly GroundingRow[],
  /** a caster that is another's summon → its owner */
  petOf: Record<string, string> = {},
  /** the shaman's own totem presses */
  presses: readonly number[] = [0],
) {
  const at = (s: number) => T0 + Math.round(s * 1000);
  const casts: Record<string, unknown[]> = {};
  const misses: Record<string, unknown[]> = {};
  const auras: unknown[] = [];
  const ids = new Set([...rows.map((r) => r[4]), ...Object.values(petOf)]);
  for (const [s, lineIndex, what, id, src, where] of rows) {
    const line = (e: any) => ({
      ...e,
      logLine: { ...e.logLine, lineIndex },
    });
    if (what === "CAST")
      (casts[src] ??= []).push(
        line(
          makeSpellCastEvent(
            id,
            at(s),
            where ?? "0000000000000000",
            where === null ? "nil" : where === "F1" ? "F1" : "Grounding Totem",
            src,
            src,
            0,
            NAME[id],
          ),
        ),
      );
    else if (what === "IMMUNE")
      (misses[src] ??= []).push({
        spellId: id,
        spellName: NAME[id],
        missType: "IMMUNE",
        srcUnitId: src,
        destUnitId: where,
        destUnitName: "Grounding Totem",
        timestamp: at(s),
        logLine: {
          event: LogEvent.SPELL_MISSED,
          timestamp: at(s),
          parameters: [],
          lineIndex,
        },
      });
    else
      auras.push(
        line({
          ...makeAuraEvent(
            what === "AURA"
              ? LogEvent.SPELL_AURA_APPLIED
              : LogEvent.SPELL_AURA_REMOVED,
            id,
            at(s),
            src,
            "F1",
            "DEBUFF",
          ),
          spellName: NAME[id],
        }),
      );
  }
  const shaman = makeUnit("F1", {
    name: "F1",
    class: CombatUnitClass.Shaman,
    spec: CombatUnitSpec.Shaman_Restoration,
    reaction: CombatUnitReaction.Friendly,
    info: { talents: [], pvpTalents: [] },
    auraEvents: auras,
    spellCastEvents: presses.map((s) =>
      makeSpellCastEvent("204336", at(s), "", "", "F1", "F1"),
    ),
  } as never);
  const casters = [...ids].map((id) =>
    Object.assign(
      makeUnit(id, {
        name: id,
        spec: CombatUnitSpec.Druid_Balance,
        reaction: CombatUnitReaction.Hostile,
        spellCastEvents: casts[id] ?? [],
        ...(petOf[id]
          ? { ownerId: petOf[id] }
          : { info: { talents: [], pvpTalents: [] } }),
      } as never),
      { missesOut: misses[id] ?? [] },
    ),
  );
  const totems = [TOTEM_A, TOTEM_B].map((id) =>
    makeUnit(id, { name: "Grounding Totem", ownerId: "F1" } as never),
  );
  const units = [shaman, ...casters, ...totems];
  return {
    shaman,
    enemies: casters.filter((c) => !petOf[c.id]),
    pets: casters.filter((c) => petOf[c.id]),
    units,
    combat: {
      startTime: T0,
      endTime: at(400),
      startInfo: { zoneId: "1672", bracket: "Rated Solo Shuffle" },
      units: Object.fromEntries(units.map((u) => [u.id, u])),
    },
  };
}

/** fresh205 round 3, 2:50: one totem takes a Hex and a Cyclone (user ruling
 * 2026-12-26's named round) */
export const FRESH205_ROUND3: GroundingRow[] = [
  [170.587, 26640, "CAST", "51514", "E1", TOTEM_A],
  [170.588, 26641, "IMMUNE", "51514", "E1", TOTEM_A],
  [172.608, 26816, "CAST", "33786", "E2", TOTEM_A],
  [172.608, 26817, "IMMUNE", "33786", "E2", TOTEM_A],
];

/** full188 round 1, 1:52: one totem takes a Cyclone, an Imprison and the
 * druid's second Cyclone; the third Cyclone lands on the shaman 1.354 s
 * after the second went into it */
export const FULL188_ROUND1: GroundingRow[] = [
  [112.273, 13000, "CAST", "33786", "E1", TOTEM_A],
  [112.273, 13001, "IMMUNE", "33786", "E1", TOTEM_A],
  [114.19, 13216, "CAST", "221527", "E2", TOTEM_A],
  [114.456, 13245, "IMMUNE", "221527", "E2", TOTEM_A],
  [115.197, 13313, "CAST", "33786", "E1", TOTEM_A],
  [115.197, 13314, "IMMUNE", "33786", "E1", TOTEM_A],
  [116.544, 13478, "CAST", "33786", "E1", "F1"],
  [116.551, 13484, "AURA", "33786", "E1", "F1"],
  [122.551, 13990, "GONE", "33786", "E1", "F1"],
];
