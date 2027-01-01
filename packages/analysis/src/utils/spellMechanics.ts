/**
 * Official spell-mechanic facts (`spellMechanicsGenerated.json`, GH #77) —
 * the one place that answers "what kind of control is this", "is it
 * instant", "does this aura make its carrier immune to it" and "does this
 * aura stop its carrier casting". Every answer that cannot be read off DB2
 * is `undefined` / `null`, and callers treat that as "don't know → say
 * nothing", never as a yes or a no.
 */
import { effectAurasOfCast } from "../data/castEffectAuras";
import { CHANNELED_SPELL_IDS } from "../data/channeledGenerated";
import raw from "../data/spellMechanicsGenerated.json";

interface Entry {
  mech?: number;
  mechVia?: "trigger" | "name";
  castMs?: number;
  immuneMech?: number[];
  immuneMechMask?: number;
  immuneAll?: boolean;
  locksCasting?: boolean;
  silenceable?: boolean;
  unsilenceable?: boolean;
  pacifyOnly?: boolean;
  weaponRequired?: boolean;
  ctrlAura?: number[];
}

const SPELLS = (raw as unknown as { spells: Record<string, Entry | undefined> })
  .spells;

/** SpellMechanic ids that `mechanicStateOf` maps onto the three official
 * usable-while-CC states. */
const STUN_MECHANICS = new Set([12]);
const FEAR_MECHANICS = new Set([5, 24]); // fleeing, horrified
const CONFUSE_MECHANICS = new Set([2]); // disoriented

/** SpellMechanic SNARED: a movement slow — the carrier can still move. */
export const SNARED_MECHANIC = 11;
/** DB2 SpellMechanic 1, "charmed": Mind Control 605 and Dominant Mind
 * 205364 are the two spells DB2 labels with it. */
export const CHARMED_MECHANIC = 1;
/** DB2 SpellMechanic 12, "stunned" (F15 C9: a stun with no DR family —
 * Infernal Awakening 22703 — is a stun by its mechanic). */
export const STUNNED_MECHANIC = 12;

/** The CC's mechanic (SpellMechanic id), or undefined when DB2 cannot say
 * (Holy Word: Chastise 88625: its aura is an incapacitate or a stun
 * depending on a talent). */
export function ccMechanicOf(spellId: string): number | undefined {
  return SPELLS[spellId]?.mech;
}

/** The spells DB2 labels `CHARMED_MECHANIC`. */
export const CHARM_SPELL_IDS: readonly string[] = Object.keys(SPELLS).filter(
  (id) => ccMechanicOf(id) === CHARMED_MECHANIC,
);

/** The spell's OWN DB2 mechanic (SpellCategories / SpellEffect of the id
 * itself), never one `ccMechanicOf` inherits through its EffectTriggerSpell
 * or a same-named spell (T448, codex 85-tk-L2-T448-1 #4: Solar Beam 78675
 * reads its triggered interrupt 97547's mechanic 26). */
export function ownMechanicOf(spellId: string): number | undefined {
  const e = SPELLS[spellId];
  return e?.mechVia === undefined ? e?.mech : undefined;
}

/** Does this aura ITSELF take control of its holder: one of its own DB2
 * effects is of a control aura type — MOD_CONFUSE, MOD_CHARM, MOD_FEAR,
 * MOD_STUN, MOD_POSSESS (Mind Control), MOD_PACIFY_SILENCE (Hex), AOE_CHARM
 * or type 298 (Asphyxiate 221562); the list and how it was closed are in
 * `genSpellMechanics.ts` (pipeline T225). `true` / `false` from DB2,
 * `undefined` for a spell the table does not know. `ccMechanicOf` is the
 * label of the spell, and an aura that takes no control carries it too
 * (Binding Shot's tether 117405 and Snowdrift's pulse 390171 are both
 * "stunned"). It says what the aura does to its holder, not who put it
 * there: a unit's own Ice Block is a pacify-silence aura too. `false` is
 * "none of these types", never a proof of "no control". */
export function auraTakesControl(spellId: string): boolean | undefined {
  const e = SPELLS[spellId];
  return e === undefined ? undefined : (e.ctrlAura?.length ?? 0) > 0;
}

/** Does this aura hold its holder on one spot: every control effect it
 * applies is MOD_STUN (12; stuns and the incapacitates built on it — Sap,
 * Cyclone, Imprison). A confuse or a fear (MOD_CONFUSE 5 / MOD_FEAR 7:
 * Polymorph, Blind, Sleep Walk, Fear) moves it; unknown is not held. */
export function auraHoldsInPlace(spellId: string): boolean {
  const c = SPELLS[spellId]?.ctrlAura;
  return !!c && c.length > 0 && c.every((t) => t === 12);
}

/** True only when DB2 says the base cast time is 0. Unknown is not instant. */
export function isInstantCast(spellId: string): boolean {
  return SPELLS[spellId]?.castMs === 0;
}

/** The spell's official BASE cast time in seconds (unhasted — an upper bound
 * on the bar a hasted caster shows); undefined for an instant or a spell the
 * table does not know. */
export function baseCastSeconds(spellId: string): number | undefined {
  const ms = SPELLS[spellId]?.castMs;
  return ms !== undefined && ms > 0 ? ms / 1000 : undefined;
}

/** What of a cast an interrupt can stop, by official data:
 *  - `bar`: DB2 gives it a base cast time (`castMs` > 0);
 *  - `channel`: no cast time, but the cast — or an effect aura the log shows
 *    it applying (`effectAurasOfCast`) — is officially channelled
 *    (`CHANNELED_SPELL_IDS`): Lightning Lasso 305483 begins instantly and
 *    channels its stun 305485, and a kick ends the channel;
 *  - `none`: DB2 says instant and nothing is channelled.
 * `undefined` when DB2 has no row for the cast — never read as `none`.
 * The BASE spell: a talent or proc that makes this unit's cast instant is not
 * read here. */
export type InterruptibleCast = "bar" | "channel" | "none";

export function interruptibleCastOf(
  castSpellId: string,
): InterruptibleCast | undefined {
  const ms = SPELLS[castSpellId]?.castMs;
  if (ms !== undefined && ms > 0) return "bar";
  if (
    CHANNELED_SPELL_IDS.has(castSpellId) ||
    effectAurasOfCast(castSpellId).some((a) => CHANNELED_SPELL_IDS.has(a))
  )
    return "channel";
  return ms === 0 ? "none" : undefined;
}

/** Does carrying this aura make the carrier immune to a CC of `mech`?
 * `null` = unknown (the aura carries an aura-147 mask whose bit order is
 * unresolved — see genSpellMechanics.ts). */
export function auraBlocksMechanic(
  auraId: string,
  mech: number,
): boolean | null {
  const e = SPELLS[auraId];
  if (!e) return false;
  if (e.immuneAll || e.immuneMech?.includes(mech)) return true;
  if (e.immuneMechMask !== undefined) return null;
  return false;
}

/** SpellMechanic 26: interrupt. An aura that is immune to it makes an enemy
 * kick miss IMMUNE (Spiritwalker's Aegis 378078, Precognition 377362,
 * Unending Resolve 104773 — DB2 aura 77 misc 26). */
export const INTERRUPT_MECHANIC = 26;

/** Is `mech` listed on this spell's own mechanic-immunity aura (aura 77)?
 * Those are the designed CC breakers, and the corpus confirms they are pressed
 * from inside that CC (S2 archive 1 in 30, cast within the CC or at its
 * removal instant): Will of the Forsaken 352 / 373 casts, Will to Survive
 * 227 / 248, Berserker Shout 292 / 469, Berserker Rage 49 / 64, Lichborne
 * 135 / 231, Icebound Fortitude 111 / 247 (stun), Blink 601 / 1,958. The
 * official usable-while-feared attribute does NOT list Berserker Rage, so it
 * cannot be the gate for these. Full-school immunities (Ice Block, Divine
 * Shield) are not "explicit" — see `auraBlocksMechanic`. */
export function explicitlyBreaksMechanic(
  spellId: string,
  mech: number,
): boolean {
  return SPELLS[spellId]?.immuneMech?.includes(mech) === true;
}

/** The mechanics on this spell's own mechanic-immunity aura (aura 77) — what
 * `explicitlyBreaksMechanic` answers one at a time. Empty when DB2 lists
 * none. */
export function mechanicsBrokenBy(spellId: string): readonly number[] {
  return SPELLS[spellId]?.immuneMech ?? [];
}

/** Does this aura stop its carrier casting its other abilities (Ice Block,
 * Dispersion, Bladestorm)? */
export function auraLocksCasting(auraId: string): boolean {
  return SPELLS[auraId]?.locksCasting === true;
}

/** Does DB2 say a silence — and so an interrupt's school lockout — prevents
 * this cast (`SpellCategories.PreventionType` silence bit)? False also means
 * "no row": a caller may treat `true` as evidence, never `false` as "cannot
 * be locked". */
export function isSilenceableCast(spellId: string): boolean {
  return SPELLS[spellId]?.silenceable === true;
}

/** DB2 says a silence does NOT prevent this cast: the spell has a
 * SpellCategories row and none carries the silence bit (Stormstrike, Mortal
 * Strike, Judgment). Not the negation of `isSilenceableCast` — a spell with
 * no row is neither (no evidence either way). */
export function isUnsilenceableCast(spellId: string): boolean {
  return SPELLS[spellId]?.unsilenceable === true;
}

/** Does an interrupt's SCHOOL LOCKOUT prevent this cast, by DB2 — for a
 * spell whose every school is inside the lock (`schoolLockedBy`, the caller's
 * half)? One a silence prevents (`isSilenceableCast`), and one whose
 * `SpellCategories.PreventionType` is the pacify bit alone (Judgment, Blade
 * of Justice, Final Verdict, Rushing Wind Kick): a silence does not stop
 * those, a lock of their school does. Pipeline T46, 605 files, presses of a
 * spell of the locked school in the first half of the lock (scan5/t46.ts):
 * pacify-only went out 0× and was refused "not ready" 33× (whole lock
 * 3 / 54) — the silence-bit control 7 / 1,371 (61 / 2,733). So a success of
 * one inside the modelled lock is evidence the lock was over, as a
 * silenceable one's is. False also means "no row": `true` is evidence,
 * `false` never "cannot be locked" — that is `isSchoolLockExemptCast`. */
export function isSchoolLockableCast(spellId: string): boolean {
  const e = SPELLS[spellId];
  return e?.silenceable === true || e?.pacifyOnly === true;
}

/** DB2 says a school lockout does NOT prevent this cast: the spell has a
 * SpellCategories row and it is neither silenceable nor pacify-only
 * (PreventionType 0, 4 or 6 — Barkskin, Dispersion, Heart of the Wild,
 * Gladiator's Badge, Stormstrike). Same T46 scan: PreventionType 6 went out
 * inside a lock of its school 10× and was never refused; 4 and 0 were not
 * seen to go out (0 / 9, 12 / 6 with the triggered rows) and keep the
 * reading they had. Not the negation of `isSchoolLockableCast` — a spell
 * with no row is neither (no evidence either way; a reader keeps it
 * stopped). */
export function isSchoolLockExemptCast(spellId: string): boolean {
  const e = SPELLS[spellId];
  return e?.unsilenceable === true && e.pacifyOnly !== true;
}

/** DB2 SpellEquippedItems: the cast needs a weapon (EquippedItemClass 2) —
 * what a disarm stops (work order 2026-10-14d Part 2, preview: 0 of 163,906
 * such casts went out inside a disarm aura on 605 files). */
export function isWeaponRequiredCast(spellId: string): boolean {
  return SPELLS[spellId]?.weaponRequired === true;
}

/** Which official usable-while-CC state a mechanic puts its victim in, or
 * null when no such official attribute exists (incapacitate, sap, sleep,
 * polymorph, …). */
export function mechanicStateOf(
  mech: number,
): "stunned" | "feared" | "confused" | null {
  if (STUN_MECHANICS.has(mech)) return "stunned";
  if (FEAR_MECHANICS.has(mech)) return "feared";
  if (CONFUSE_MECHANICS.has(mech)) return "confused";
  return null;
}

/** DB2 SpellEffect.EffectAura types that take control of the holder, as
 * `ctrlAura` lists them: MOD_STUN, MOD_CONFUSE, MOD_FEAR. */
const STUN_AURA_TYPE = 12;
const CONFUSE_AURA_TYPE = 5;
const FEAR_AURA_TYPE = 7;
/** …and the two that are a control with no usable-while attribute of their
 * own: MOD_PACIFY_SILENCE (Hex) and type 298 (Asphyxiate 221562). */
const PACIFY_SILENCE_AURA_TYPE = 60;
const ASPHYXIATE_AURA_TYPE = 298;

/** The state a control aura puts its holder in, for the usable-while
 * attributes — read from the aura's own DB2 control aura TYPE as well as its
 * mechanic (pipeline T659, user ruling R218, 2026-12-09):
 *  - `stunned`: the stun mechanic (`mechanicStateOf`) — "Allow While
 *    Stunned" (163) and "Allow While Stunned by Stun Mechanic" (378);
 *  - `stunAura`: a MOD_STUN aura of another mechanic (Freezing Trap, Ring of
 *    Frost, Paralysis, Gouge, Sap, Imprison, Cyclone, Song of Chi-Ji) — 163
 *    only; 378 does not reach it;
 *  - `confused`: a MOD_CONFUSE aura (a disorient, Polymorph, Incapacitating
 *    Roar) — "Allow While Confused" (178);
 *  - `feared`: a MOD_FEAR aura (a fear, a horror, Sleep Walk, Seduction) —
 *    "Allow While Fleeing" (177).
 * With no control aura type on record the mechanic alone decides, as before.
 * Null: no usable-while attribute applies (Hex, Mind Control, an aura the
 * table does not know).
 *
 * 605 | 1215, presses of cooldown buttons inside each control
 * (t639Count, eval-private T639-usable-under-control.md): 378-only buttons
 * 737 | 727 inside a mechanic-stun and 0 | 1 inside every other hard
 * control; 163 buttons 7 | 6 inside the other stun auras (those without 178)
 * and 0 | 0 inside a confuse aura; 178 buttons 17 | 26 inside Polymorph. */
export type ControlState = "stunned" | "stunAura" | "feared" | "confused";
export function controlStateOf(auraSpellId: string): ControlState | null {
  const e = SPELLS[auraSpellId];
  const byMechanic = e?.mech === undefined ? null : mechanicStateOf(e.mech);
  if (byMechanic === "stunned") return "stunned";
  const types = e?.ctrlAura ?? [];
  if (types.includes(STUN_AURA_TYPE)) return "stunAura";
  if (types.includes(CONFUSE_AURA_TYPE)) return "confused";
  if (types.includes(FEAR_AURA_TYPE)) return "feared";
  return byMechanic;
}

/** Is this aura a control a full-school immunity (Divine Shield, Ice Block)
 * ends when pressed inside it: one of its own DB2 effects is a stun, confuse,
 * fear or pacify-silence aura, or Asphyxiate's type (T659, ruling R219 — the
 * rows of T639 Table 4; a charm / possess is not among them). */
export function auraIsPurgeableControl(auraSpellId: string): boolean {
  return (SPELLS[auraSpellId]?.ctrlAura ?? []).some(
    (t) =>
      t === STUN_AURA_TYPE ||
      t === CONFUSE_AURA_TYPE ||
      t === FEAR_AURA_TYPE ||
      t === PACIFY_SILENCE_AURA_TYPE ||
      t === ASPHYXIATE_AURA_TYPE,
  );
}

/** Spells whose aura grants immunity to `mech` (explicitly or to every
 * school) — the candidates for "the target could break or ignore it". */
export function spellsBlockingMechanic(mech: number): string[] {
  const out: string[] = [];
  for (const [id, e] of Object.entries(SPELLS))
    if (e && (e.immuneAll || e.immuneMech?.includes(mech))) out.push(id);
  return out;
}
