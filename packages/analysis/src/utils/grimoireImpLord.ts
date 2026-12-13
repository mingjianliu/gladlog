import {
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { talentOwnershipOf } from "./talentOwnership";
import { choiceSelectionResolved, talentsOf } from "./talents";

export const GRIMOIRE_IMP_LORD_ID = "1276452";
export const WARLOCK_SINGE_MAGIC_ID = "132411";
const IMP_LORD_NPC_ID = "258584";
export const GRIMOIRE_IMP_LORD_COOLDOWN_S = 120;
export const WARLOCK_SINGE_MAGIC_COOLDOWN_S = 15;

export function isImpLordGuid(id: string | undefined): boolean {
  return (
    id?.startsWith("Creature-") === true && id.split("-")[5] === IMP_LORD_NPC_ID
  );
}

function lastSuccess(unit: ICombatUnit, spellId: string, atMs: number): number {
  let last = -Infinity;
  for (const row of unit.spellCastEvents ?? []) {
    if (
      row.spellId === spellId &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      row.logLine.timestamp <= atMs
    )
      last = Math.max(last, row.logLine.timestamp);
  }
  return last;
}

/** How far before an Imp Lord's first logged row its owner's 1276452
 * press may sit and still be that summon's press. */
const SUMMON_PRESS_LEAD_MS = 2000;

/** The first logged row of each Imp Lord the unit owns in the round: its
 * own 89808 cast, an aura or a hit (`isImpLordGuid`, `ownerId`). */
function impLordFirstRowsMs(
  unit: ICombatUnit,
  units: readonly ICombatUnit[] | undefined,
): number[] {
  const out: number[] = [];
  for (const u of units ?? []) {
    if (!isImpLordGuid(u.id) || u.ownerId !== unit.id) continue;
    let first = Infinity;
    for (const rows of [u.spellCastEvents, u.auraEvents, u.damageOut] as const)
      for (const r of rows ?? []) first = Math.min(first, r.logLine.timestamp);
    if (first !== Infinity) out.push(first);
  }
  return out;
}

/**
 * Where the Grimoire cycle at `atMs` began: the owner's last logged 1276452
 * press, or — when an owned Imp Lord shows up with no press logged in the
 * `SUMMON_PRESS_LEAD_MS` before its first row — that row (claude-b review
 * T670-3 #2: b7016150, an Imp Lord's 89808 at 08:48:42.660 with no press
 * and no SPELL_SUMMON; the next press 138.5 s later). The real press came
 * at most a moment before, so the cycle is read on cooldown, never as a
 * ready Grimoire.
 */
export function grimoireSummonAtMs(
  unit: ICombatUnit,
  atMs: number,
  units?: readonly ICombatUnit[],
): number {
  let at = lastSuccess(unit, GRIMOIRE_IMP_LORD_ID, atMs);
  for (const first of impLordFirstRowsMs(unit, units)) {
    if (first > atMs) continue;
    const pressed = (unit.spellCastEvents ?? []).some(
      (r) =>
        r.spellId === GRIMOIRE_IMP_LORD_ID &&
        r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        r.logLine.timestamp <= first &&
        r.logLine.timestamp >= first - SUMMON_PRESS_LEAD_MS,
    );
    if (!pressed) at = Math.max(at, first);
  }
  return at;
}

export function holdsGrimoireImpLord(
  unit: ICombatUnit,
  units?: readonly ICombatUnit[],
): boolean {
  if (unit.spec !== CombatUnitSpec.Warlock_Demonology) return false;
  if (lastSuccess(unit, GRIMOIRE_IMP_LORD_ID, Infinity) !== -Infinity)
    return true;
  // an Imp Lord of its own is the Grimoire, its press logged or not
  if (impLordFirstRowsMs(unit, units).length > 0) return true;
  const talents = talentsOf(unit);
  return (
    !!talents?.length &&
    choiceSelectionResolved(Number(unit.spec), talents, GRIMOIRE_IMP_LORD_ID) &&
    talentOwnershipOf(unit, GRIMOIRE_IMP_LORD_ID) === "yes"
  );
}

/** The summoned Imp cleanses its owner once. It also starts the owner's
 * 15 s Singe cooldown. The owner's button can be used from that recovery
 * until Grimoire returns, and each own 132411 press costs another 15 s.
 * The permanent Imp's casts do not spend either button. */
export function impLordCleanseAt(
  unit: ICombatUnit,
  targetName: string,
  atMs: number,
  throughMs = atMs,
  /** the round's units, for an owned Imp Lord whose press the log lost */
  units?: readonly ICombatUnit[],
): string | undefined {
  if (!holdsGrimoireImpLord(unit, units)) return undefined;
  const summonAt = grimoireSummonAtMs(unit, atMs, units);
  const grimoireBackAt = summonAt + GRIMOIRE_IMP_LORD_COOLDOWN_S * 1000;
  if (atMs >= grimoireBackAt)
    return targetName === unit.name ? GRIMOIRE_IMP_LORD_ID : undefined;
  const singeBackAt =
    Math.max(summonAt, lastSuccess(unit, WARLOCK_SINGE_MAGIC_ID, atMs)) +
    WARLOCK_SINGE_MAGIC_COOLDOWN_S * 1000;
  return atMs >= singeBackAt && throughMs <= grimoireBackAt
    ? WARLOCK_SINGE_MAGIC_ID
    : undefined;
}
