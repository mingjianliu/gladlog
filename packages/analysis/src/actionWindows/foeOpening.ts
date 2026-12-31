/**
 * foeOpening.ts — "ready since the gates opened" for a button the action
 * stack's own opening proof leaves out.
 *
 * `openingButton` (actionCooldown.ts) accepts a button that lands on the
 * presser or an ally; an interrupt, a purge, most cleanses and every offensive
 * cooldown nobody had pressed yet read `unseen`. The arena reset gives them
 * back just the same (coordinator ruling 2026-12-30, STEP1b Q2), when all
 * four hold; the reason code is this file's own, behind its own switch
 * (`ACTION_STACK_FLAGS.foeOpening`):
 *  1. the button is held for certain — picked in the round's loadout, or on
 *     the spec's own list (`heldBasis` names which), or, behind a switch of
 *     its own, pressed in an earlier round (`earlierRounds.ts`); never by
 *     elimination alone, and never a button the pet carries out, which can be
 *     missing;
 *  2. the opening was recorded: the arena gate and this player's roster row;
 *  3. the record since has no gap (`historyClock`'s six seconds, no rollback);
 *  4. no trace of it since: no cast, aura, interrupt or dispel row of the
 *     button or of one sharing its charges, by the player or their pets — or
 *     by a source nothing so far says whose it is (`sourceMayBeOf`).
 */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import {
  BASELINE_DEFENSIVE_BY_SPEC,
  canonicalSpellId,
  spendsSharedChargeOf,
} from "../utils/cooldowns";
import {
  canDefensiveCleanse,
  PURGE_SPELLS_BY_SPEC,
  removalSpellIdsFor,
} from "../utils/dispelAnalysis";
import { interruptForUnit } from "../utils/enemyInterrupts";
import { logInstantOf } from "../utils/logEra";
import { type historyClock, openingSide } from "../utils/openingHistory";
import { PET_COMMAND_SPELL_IDS } from "../utils/petPresence";
import { ACTION_STACK_FLAGS } from "../utils/stackReadiness";
import { talentOwnershipFromTables } from "../utils/talentOwnership";
import {
  choiceSelectionResolved,
  getPlayerTalentedSpellInfo,
  isLoadoutFullyResolved,
  talentsOf,
} from "../utils/talents";
import { pressedInEarlierRound } from "./earlierRounds";

/** The codes an answer of this file carries: by what the button is known to
 * be there. */
export const FOE_OPENING_CODE = "foe-opening";
export const EARLIER_ROUND_CODE = "foe-opening-earlier-round";

const DISPEL_TYPES = ["Magic", "Curse", "Poison", "Disease"] as const;

/** What says the player holds the button, or undefined when nothing does for
 * certain. */
export function heldBasis(
  unit: ICombatUnit,
  spellId: string,
): string | undefined {
  if (PET_COMMAND_SPELL_IDS.has(spellId)) return undefined;
  if (talentOwnershipFromTables(unit, spellId) !== "yes") return undefined;
  if (unit.info?.pvpTalents?.includes(spellId)) return "pvp-talent";
  const spec = Number(unit.spec);
  const loadout = talentsOf(unit);
  if (!loadout?.length || !isLoadoutFullyResolved(spec, loadout))
    return undefined;
  if (
    getPlayerTalentedSpellInfo(spec, loadout)?.get(spellId)?.type === "active"
  )
    return choiceSelectionResolved(spec, loadout, spellId)
      ? "talent"
      : undefined;
  const kick = interruptForUnit(unit);
  if (kick?.confirmed && kick.spellId === spellId) return "spec-interrupt";
  if (PURGE_SPELLS_BY_SPEC[unit.spec]?.includes(spellId)) return "spec-purge";
  if (BASELINE_DEFENSIVE_BY_SPEC[unit.spec]?.includes(spellId))
    return "spec-defensive";
  if (
    DISPEL_TYPES.some(
      (type) =>
        canDefensiveCleanse(unit, type) &&
        removalSpellIdsFor(unit, type).includes(spellId),
    )
  )
    return "spec-cleanse";
  return undefined;
}

/**
 * May a row of `srcId` be the unit's, as far as the round has shown? The one
 * place a pet's owner is read for a proof. `ownerId` carries no time — the
 * parser fills it from any row of the round — so it only ever counts a source
 * IN; what counts one out is another player's id, or a row of the round so far
 * that the parser gave to another player.
 */
export function sourceMayBeOf(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
): (srcId: string | undefined) => boolean {
  const others = new Set(
    Object.values(combat.units)
      .filter((u) => u.id !== unit.id)
      .flatMap((u) => (u.petSpellCastEvents ?? []).map((c) => c.srcUnitId)),
  );
  return (srcId) => {
    if (!srcId || srcId === unit.id) return true;
    if (combat.units[srcId]?.ownerId === unit.id) return true;
    return !(
      srcId.startsWith("Player-") ||
      combat.units[srcId]?.info ||
      others.has(srcId)
    );
  };
}

type Row = {
  spellId?: string | null;
  srcUnitId?: string;
  logLine: { event: string; timestamp: number };
};

export function foeOpeningProof(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  clock: ReturnType<typeof historyClock>,
) {
  const epoch = logInstantOf(combat, combat.startTime);
  const held = new Map<string, string | undefined>();
  const firstTrace = new Map<string, number>();
  // the player's own rows and their pets'
  const pets = Object.values(combat.units).filter((u) => u.ownerId === unit.id);
  const maybeOurs = sourceMayBeOf(combat, unit);
  let rows: Row[] | undefined;
  function traces(): Row[] {
    rows ??= [
      ...[unit, ...pets].flatMap((u): Row[] => [
        ...u.spellCastEvents,
        ...(u.petSpellCastEvents ?? []),
        ...(u.castStartEvents ?? []),
        ...u.actionOut,
      ]),
      ...Object.values(combat.units).flatMap((u) => u.auraEvents),
    ].filter(
      (r) =>
        !!r.spellId &&
        maybeOurs(r.srcUnitId) &&
        r.logLine.timestamp >= combat.startTime,
    );
    return rows;
  }
  return (spellId: string, ms: number): string | undefined => {
    if (clock(ms) !== combat.startTime || !openingSide(combat, unit, ms))
      return undefined;
    if (!held.has(spellId))
      held.set(
        spellId,
        heldBasis(unit, spellId) !== undefined
          ? FOE_OPENING_CODE
          : !PET_COMMAND_SPELL_IDS.has(spellId) &&
              talentOwnershipFromTables(unit, spellId) !== "no" &&
              pressedInEarlierRound(combat, unit, spellId)
            ? EARLIER_ROUND_CODE
            : undefined,
      );
    const code = held.get(spellId);
    if (!code) return undefined;
    if (code === EARLIER_ROUND_CODE && !ACTION_STACK_FLAGS.earlierRounds)
      return undefined;
    let first = firstTrace.get(spellId);
    if (first === undefined) {
      const family = canonicalSpellId(spellId, epoch);
      first = Math.min(
        Infinity,
        ...traces()
          .filter(
            (r) =>
              r.spellId === spellId ||
              canonicalSpellId(r.spellId!, epoch) === family ||
              spendsSharedChargeOf(r, spellId, String(unit.spec)),
          )
          .map((r) => r.logLine.timestamp),
      );
      firstTrace.set(spellId, first);
    }
    return first > ms ? code : undefined;
  };
}
