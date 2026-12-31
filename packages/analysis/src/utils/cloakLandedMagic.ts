/**
 * The magic that landed through a Cloak of Shadows 31224 (user ruling
 * 2026-12-26, FIX-CLOAK-SHARE). The press gives about a second of magic
 * immunity; the rest of the aura is −200 % SPELL hit, which an attack that
 * rolls to hit as melee or ranged never asks (`cloakOfShadows.ts`: after the
 * first second 3.3 % of 487 melee-roll and 0 of 71 ranged-roll magic hits
 * missed). KILL ATTEMPTS counted every magic hit under the aura as covered by
 * it — full17 round 8, 3:02: 237k of Black Arrow and its kin that all landed
 * made the Cloak "a full immunity" of the attempt.
 *
 * What leaves the covered numerator is this and no more: a direct hit, landed
 * (a shield may have eaten it), of a spell DB2 classes Melee or Ranged, a
 * second or more after the real press. It stays in the total. The class
 * alone decides: a Melee-class spell that cannot miss leaves too when it
 * landed (Virulent Plague's Erupt 1241167). A periodic tick, a spell of no
 * known class (a cannot-miss one among them), a mixed-school hit (never
 * covered) and what the Cloak refused are read as before.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { CLOAK_OF_SHADOWS_ID } from "../data/cloakOfShadowsLabel";
import { isWeaponClassAttackRow } from "../data/spellDamageClass";
import { CLOAK_FIRST_PART_S } from "./cloakOfShadows";
import { pressMatchesAuraStart } from "./enemyDefensives";
import { SPLIT_ABSORB_LEAD_MS } from "./killingBlow";

/** The longest one press keeps the aura up: DB2 5 s, and Ethereal Cloak's
 * 2 s. An aura row that starts later than this after a press is not its. */
export const CLOAK_LONGEST_S = 7;

/** The absorb row of a hit and the hit's own row are this close (the hit
 * pairing's log-clock slack; full17 round 8: 1 ms). */
const ABSORB_TO_HIT_SLACK_MS = SPLIT_ABSORB_LEAD_MS;

const isPeriodic = (row: { logLine: { event: string } }): boolean =>
  row.logLine.event.includes("PERIODIC");

/**
 * The press behind a Cloak aura that starts at `auraStartMs`: the latest
 * logged cast it can be from. An aura applied again inside one press keeps
 * that press, so it opens no second immunity of its own. Undefined when the
 * log shows no such cast — nothing is inferred then.
 */
export function cloakPressMs(
  rogue: Pick<ICombatUnit, "spellCastEvents">,
  auraStartMs: number,
): number | undefined {
  let press: number | undefined;
  for (const c of rogue.spellCastEvents ?? []) {
    if (
      c.spellId !== CLOAK_OF_SHADOWS_ID ||
      c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS
    )
      continue;
    const ms = c.logLine.timestamp;
    const lateMs = auraStartMs - ms;
    if (
      pressMatchesAuraStart(ms / 1000, auraStartMs / 1000) ||
      (lateMs >= 0 && lateMs <= CLOAK_LONGEST_S * 1000)
    )
      press = Math.max(press ?? -Infinity, ms);
  }
  return press;
}

/**
 * The target's rows that landed through its Cloak, to be read by the same
 * damage reader as the whole (`killAttemptDamageBySchool`), so the two agree
 * on what counts. Undefined with no press to count the second from.
 */
export function cloakLandedThroughRows(
  target: Pick<
    ICombatUnit,
    "spellCastEvents" | "damageIn" | "absorbsIn" | "missesIn"
  >,
  auraStartMs: number,
): Pick<ICombatUnit, "damageIn" | "absorbsIn"> | undefined {
  const press = cloakPressMs(target, auraStartMs);
  if (press === undefined) return undefined;
  const afterMs = press + CLOAK_FIRST_PART_S * 1000;
  const damageIn = (target.damageIn ?? []).filter(
    (d) =>
      d.logLine.timestamp >= afterMs &&
      !isPeriodic(d) &&
      isWeaponClassAttackRow(d.logLine.event, d.spellId),
  );
  // a SPELL_ABSORBED row does not say whether the hit was a tick: its own
  // damage row (a part absorbed) or miss row (all of it) does; with neither,
  // or both kinds at once, the hit is unknown and stays covered
  const hits = [
    ...(target.damageIn ?? []),
    ...(target.missesIn ?? []).filter((m) => m.missType === "ABSORB"),
  ];
  const absorbsIn = (target.absorbsIn ?? []).filter((a) => {
    const ms = a.logLine.timestamp;
    if (ms < afterMs || !isWeaponClassAttackRow("", a.attackSpellId))
      return false;
    const own = hits.filter(
      (h) =>
        h.spellId === a.attackSpellId &&
        h.srcUnitId === a.attackerId &&
        Math.abs(h.logLine.timestamp - ms) <= ABSORB_TO_HIT_SLACK_MS,
    );
    return own.length > 0 && !own.some(isPeriodic);
  });
  return { damageIn, absorbsIn };
}
