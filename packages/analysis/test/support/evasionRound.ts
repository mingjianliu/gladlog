import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../ported/testHelpers";

/**
 * One hunter shooting one rogue under Evasion, from the logs' own rows
 * (second, line, event, spell id; no player names). Read by the producer's
 * tests and by the scan that holds the rendered line to the round.
 */
const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);

const NAMES: Record<string, string> = {
  "5277": "Evasion",
  "19434": "Aimed Shot",
  "185358": "Arcane Shot",
  "257044": "Rapid Fire",
  "257045": "Rapid Fire",
  "259495": "Wildfire Bomb",
  "265157": "Wildfire Bomb",
  "269747": "Wildfire Bomb",
  "466930": "Black Arrow",
  "467718": "Bleak Arrows",
  "468037": "Black Arrow",
  "468572": "Black Arrow",
  "1253733": "Lunar Storm",
  "1261193": "Boomstick",
  "1261215": "Boomstick",
};

/** second, line, what, spell id; `SELF` = an aura the hunter put on itself */
export type EvasionRow = [
  number,
  number,
  "CAST" | "HIT" | "DODGE" | "ABSORB" | "AURA" | "SELF" | "UP" | "DOWN",
  string,
];

export function evasionRound(rows: readonly EvasionRow[]) {
  const casts: unknown[] = [];
  const hits: unknown[] = [];
  const misses: unknown[] = [];
  const auras: unknown[] = [];
  const selfAuras: unknown[] = [];
  // each spell is a large share of the damage, dealt before the window
  for (const id of new Set(rows.map((r) => r[3])))
    if (id !== "5277")
      hits.push({
        ...makeDamageEvent(at(1), 100_000, "E1"),
        srcUnitId: "F1",
        spellId: id,
        spellName: NAMES[id],
      });
  for (const [s, lineIndex, what, id] of rows) {
    const line = <T extends { logLine: object }>(e: T): T => ({
      ...e,
      logLine: { ...e.logLine, lineIndex },
    });
    const own = what === "UP" || what === "DOWN" ? "E1" : "F1";
    if (what === "CAST")
      casts.push(
        line(
          makeSpellCastEvent(
            id,
            at(s),
            "E1",
            "Rogue",
            "F1",
            "Hunter",
            0,
            NAMES[id],
          ) as never,
        ),
      );
    else if (what === "HIT")
      hits.push(
        line({
          ...makeDamageEvent(at(s), 50_000, "E1"),
          srcUnitId: "F1",
          spellId: id,
          spellName: NAMES[id],
        } as never),
      );
    else if (what === "DODGE" || what === "ABSORB")
      misses.push({
        spellId: id,
        spellName: NAMES[id],
        missType: what,
        srcUnitId: "F1",
        destUnitId: "E1",
        timestamp: at(s),
        logLine: {
          event: LogEvent.SPELL_MISSED,
          timestamp: at(s),
          parameters: [],
          lineIndex,
        },
      });
    else
      (what === "SELF" ? selfAuras : auras).push(
        line({
          ...makeAuraEvent(
            what === "DOWN"
              ? LogEvent.SPELL_AURA_REMOVED
              : LogEvent.SPELL_AURA_APPLIED,
            id,
            at(s),
            own,
            what === "SELF" ? "F1" : "E1",
            what === "AURA" ? "DEBUFF" : "BUFF",
          ),
          spellName: NAMES[id],
        } as never),
      );
  }
  const rogue = makeUnit("E1", {
    name: "Rogue",
    spec: CombatUnitSpec.Rogue_Subtlety,
    reaction: CombatUnitReaction.Hostile,
    auraEvents: auras as never,
  });
  const hunter = Object.assign(
    makeUnit("F1", {
      name: "Hunter",
      spec: CombatUnitSpec.Hunter_Marksmanship,
      spellCastEvents: casts as never,
      damageOut: hits as never,
      auraEvents: selfAuras as never,
    }),
    { missesOut: misses },
  );
  return {
    legacy: {
      startTime: T0,
      endTime: at(300),
      units: { E1: rogue, F1: hunter },
    },
    friends: [hunter],
    enemies: [rogue],
  };
}

/** full285 round 2, 0:25 (user ruling C's first named round) */
export const FULL285_ROUND2: EvasionRow[] = [
  [25.389, 2100, "UP", "5277"],
  [26.286, 2154, "CAST", "466930"],
  [26.325, 2164, "DODGE", "257045"],
  [26.805, 2203, "DODGE", "466930"],
  [27.221, 2343, "DODGE", "468037"],
  [29.086, 2805, "DODGE", "467718"],
  [31.406, 3681, "CAST", "19434"],
  [31.967, 3871, "DODGE", "19434"],
  [33.558, 4339, "CAST", "185358"],
  [34.121, 4506, "DODGE", "185358"],
  [34.911, 4730, "CAST", "185358"],
  [35.114, 4814, "DODGE", "467718"],
  [35.403, 4952, "DOWN", "5277"],
  [35.467, 5001, "DODGE", "185358"],
];

/** live9 round 0's Boomstick (raw rows 15020–15380, spaced as logged) put into
 * an Evasion, with a Wildfire Bomb after it: the channel's aura is on the
 * hunter, its projectiles have an id of their own. */
export const LIVE9_BOOMSTICK: EvasionRow[] = [
  [40, 15000, "UP", "5277"],
  [40.998, 15020, "SELF", "1261193"],
  [41, 15021, "CAST", "1261193"],
  [41.001, 15033, "ABSORB", "1261215"],
  [41.928, 15169, "ABSORB", "1261215"],
  [42.865, 15271, "HIT", "1261215"],
  [43.796, 15380, "HIT", "1261215"],
  [45, 15400, "CAST", "259495"],
  [45.4, 15410, "HIT", "265157"],
  [50, 15500, "DOWN", "5277"],
];

/** full209 round 5, 0:43 (the second) */
export const FULL209_ROUND5: EvasionRow[] = [
  [43.525, 2700, "UP", "5277"],
  [44.66, 2816, "CAST", "19434"],
  [45.177, 2871, "DODGE", "19434"],
  [47.191, 3186, "CAST", "185358"],
  [47.754, 3287, "DODGE", "185358"],
  [49.692, 3961, "HIT", "467718"],
  [50.481, 4121, "CAST", "19434"],
  [50.558, 4150, "HIT", "19434"],
  [51.858, 4299, "CAST", "466930"],
  [52.493, 4369, "DODGE", "466930"],
  [52.992, 4408, "DODGE", "467718"],
  [53.517, 4627, "DOWN", "5277"],
];
