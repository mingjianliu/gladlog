import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";

import { killAttemptImmunityUpTimeReadingOf } from "../../src/utils/killAttempts";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../ported/testHelpers";

export const T0 = 1_000_000;
export const at = (s: number) => T0 + Math.round(s * 1000);
export const CLOAK = "31224";
export const BLESSING_OF_SPELLWARDING = "204018";
export const BLACK_ARROW = "466930"; // shadow, ranged class
export const JUDGMENT = "20271"; // holy, melee class
export const CHAOS_BOLT = "116858"; // shadow + fire, a spell roll
export const SHADOW = "0x20";
export const HOLY = "0x2";
export const PHYSICAL = "0x1";

export interface Hit {
  at: number;
  id: string;
  school: string;
  amount: number;
  event?: LogEvent;
  /** eaten by shields: this much (a list: one row per shield), `whole` = all
   * of it */
  absorbed?: number | number[];
  /** the aura behind each absorb row, when it is not a shield on the rogue */
  shields?: string[];
  /** the absorb rows' own instant, when it is not the hit's */
  absorbAt?: number;
  whole?: boolean;
  /** the absorb row alone, with no row of the hit itself */
  bare?: boolean;
  /** the hit's row states the absorb, and only this many of its absorb rows
   * were logged */
  logged?: number;
}

/** The round's rows and the reading of its Cloak (or `aura`): one hunter on
 * one rogue, seconds of the round, the press at 20 s unless given. */
export function cloakRound(
  hits: Hit[],
  over: {
    presses?: number[];
    from?: number;
    to?: number;
    attempt?: [number, number];
    aura?: string;
    /** an old stored document: rows without their log line */
    noLines?: boolean;
    /** the aura's rows sit at these log lines (hits start at 1001) */
    auraLines?: [number, number];
  } = {},
) {
  const { presses = [20], from = 20, to = 25, aura = CLOAK } = over;
  const [lo, hi] = over.attempt ?? [20, 30];
  const damageIn: unknown[] = [];
  const absorbsIn: unknown[] = [];
  const missesIn: unknown[] = [];
  let line = 0;
  for (const h of hits) {
    const base = {
      spellId: h.id,
      spellName: h.id,
      srcUnitId: "F1",
      srcUnitName: "F1",
      destUnitId: "E1",
      destUnitName: "E1",
      timestamp: at(h.at),
    };
    const event = h.event ?? LogEvent.SPELL_DAMAGE;
    const eaten = [h.absorbed ?? []].flat();
    const eatenSum = eaten.reduce((a, b) => a + b, 0);
    const log = (e: LogEvent, params: unknown[] = [], s = h.at) => ({
      event: e,
      timestamp: at(s),
      parameters: params,
      ...(over.noLines ? {} : { lineIndex: 1000 + ++line }),
    });
    const school: unknown[] = [];
    school[10] = h.school;
    for (const [i, amount] of eaten.slice(0, h.logged).entries()) {
      absorbsIn.push({
        ...base,
        spellId: h.shields?.[i] ?? "17",
        attackerId: "F1",
        attackSpellId: h.id,
        absorbedAmount: amount,
        logLine: log(LogEvent.SPELL_ABSORBED, school, h.absorbAt),
      });
    }
    if (eatenSum > 0 && h.whole) {
      missesIn.push({
        ...base,
        missType: "ABSORB",
        amount: eatenSum,
        logLine: log(
          event === LogEvent.SPELL_PERIODIC_DAMAGE
            ? LogEvent.SPELL_PERIODIC_MISSED
            : LogEvent.SPELL_MISSED,
          // a miss has no school field of its own, only the raw row's
          school,
        ),
      });
    }
    if (!h.whole && !h.bare)
      damageIn.push({
        ...base,
        spellSchoolId: h.school,
        amount: -h.amount,
        ...(eatenSum > 0 ? { absorbed: eatenSum } : {}),
        effectiveAmount: -h.amount,
        logLine: log(event),
      });
  }
  const rogue = Object.assign(
    makeUnit("E1", {
      name: "E1",
      spec: CombatUnitSpec.Rogue_Subtlety,
      reaction: CombatUnitReaction.Hostile,
      damageIn: damageIn as never,
      absorbsIn: absorbsIn as never,
      spellCastEvents: presses.map((s) =>
        makeSpellCastEvent(CLOAK, at(s), "E1", "E1", "E1", "E1"),
      ),
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          aura,
          at(from),
          "E1",
          "E1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          aura,
          at(to),
          "E1",
          "E1",
          "BUFF",
        ),
      ],
    }),
    { missesIn },
  );
  const hunter = makeUnit("F1", {
    name: "F1",
    spec: CombatUnitSpec.Hunter_Marksmanship,
  });
  if (over.auraLines)
    rogue.auraEvents.forEach((e, i) => {
      e.logLine.lineIndex = over.auraLines![i];
    });
  const iv = {
    spellId: aura,
    fromS: from,
    toS: to,
    srcUnitId: "E1",
    ...(over.auraLines
      ? { toRow: { ms: at(to), lineIndex: over.auraLines[1] } }
      : {}),
  } as never;
  const combat = {
    startTime: T0,
    endTime: at(60),
    units: { E1: rogue, F1: hunter },
  } as never;
  const reading = killAttemptImmunityUpTimeReadingOf(
    iv,
    rogue,
    [hunter],
    at(lo),
    at(hi),
    combat,
  );
  return { iv, rogue, hunter, combat, reading, fromMs: at(lo), toMs: at(hi) };
}
