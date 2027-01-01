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
 *     the spec's own list (`heldBasis` names which), or pressed by the player
 *     or their pet at any time in the round (`pressedInRound`): nobody gets a
 *     button after the gates. Never by elimination alone;
 *  2. the opening was recorded: the arena gate and this player's roster row;
 *  3. the record since has no gap (`historyClock`'s six seconds, no rollback);
 *  4. no trace of it since: no cast, aura, interrupt or dispel row of the
 *     button or of one sharing its charges, by the player or their pets — or
 *     by a source nothing so far says whose it is (`sourceMayBeOf`).
 */
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import baselineButtons from "../data/baselineButtonsGenerated.json";
import { PVP_TALENT_POOL_GENERATED } from "../data/pvpTalentPoolGenerated";
import {
  BASELINE_DEFENSIVE_BY_SPEC,
  canonicalSpellId,
  spendsSharedChargeOf,
  talentReplacementsOf,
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
import { isAutomaticCastRow } from "../utils/pressRow";
import { talentOwnershipFromTables } from "../utils/talentOwnership";
import {
  choiceSelectionResolved,
  getPlayerTalentedSpellInfo,
  isLoadoutFullyResolved,
  talentsOf,
} from "../utils/talents";

/** The code an answer of this file carries. */
export const FOE_OPENING_CODE = "foe-opening";

/** Every button with a cooldown a spec has without a talent, by DB2
 * (`genBaselineButtons.ts`). */
export const BASELINE_BUTTONS_BY_SPEC: Readonly<
  Record<string, readonly string[]>
> = baselineButtons.bySpec;

const DISPEL_TYPES = ["Magic", "Curse", "Poison", "Disease"] as const;

/** What says the player holds the button, or undefined when nothing does for
 * certain. */
export function heldBasis(
  unit: ICombatUnit,
  spellId: string,
): string | undefined {
  if (PET_COMMAND_SPELL_IDS.has(spellId)) return undefined;
  if (talentOwnershipFromTables(unit, spellId) !== "yes") return undefined;
  // (a talent the player took put another button in its place)
  const { pressedAs, procOnly } = talentReplacementsOf(unit);
  if (pressedAs.has(spellId) || procOnly.has(spellId)) return undefined;
  // (the talent's own id, or that of the talent that brings the button:
  // Spirit of Redemption 215769 is Spirit of the Redeemer 215982's)
  const picked = unit.info?.pvpTalents;
  const carrier = PVP_TALENT_POOL_GENERATED[unit.spec]?.[spellId];
  if (picked?.includes(spellId) || (carrier && picked?.includes(carrier)))
    return "pvp-talent";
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
  if (BASELINE_BUTTONS_BY_SPEC[unit.spec]?.includes(spellId))
    return "spec-button";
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
 * place a pet's owner is read for a proof. A source no row of the round has
 * named an owner for may be anyone's.
 */
export function sourceMayBeOf(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
): (srcId: string | undefined) => boolean {
  return (srcId) => {
    if (!srcId || srcId === unit.id) return true;
    const src = combat.units[srcId];
    if (srcId.startsWith("Player-") || src?.info) return false;
    return !src?.ownerId || src.ownerId === unit.id;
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
  const held = new Map<string, boolean>();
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
        // (a press that was refused, or a bar begun, spent nothing)
        r.logLine.event !== LogEvent.SPELL_CAST_FAILED &&
        r.logLine.event !== LogEvent.SPELL_CAST_START &&
        maybeOurs(r.srcUnitId) &&
        r.logLine.timestamp >= combat.startTime,
    );
    return rows;
  }
  /** The player, or a pet the log names theirs, pressed it in the round. */
  const pressedInRound = (spellId: string): boolean => {
    const family = canonicalSpellId(spellId, epoch);
    return [unit, ...pets].some((u) =>
      [...u.spellCastEvents, ...(u.petSpellCastEvents ?? [])].some(
        (c) =>
          !!c.spellId &&
          c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          !isAutomaticCastRow(c) &&
          (c.spellId === spellId ||
            canonicalSpellId(c.spellId, epoch) === family),
      ),
    );
  };
  return (spellId: string, ms: number): string | undefined => {
    if (clock(ms) !== combat.startTime || !openingSide(combat, unit, ms))
      return undefined;
    if (!held.has(spellId))
      held.set(
        spellId,
        heldBasis(unit, spellId) !== undefined || pressedInRound(spellId),
      );
    if (!held.get(spellId)) return undefined;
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
    return first > ms ? FOE_OPENING_CODE : undefined;
  };
}
