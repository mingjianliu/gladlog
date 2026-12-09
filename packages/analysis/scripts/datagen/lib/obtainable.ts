/**
 * Which spells DB2 gives a player a way to have (pipeline T524, GH #266.1).
 *
 * The tracked universe of the cooldown-modifier generator takes the whole DB2
 * DiminishType table (`DR_CATEGORIES_GENERATED`: every control in the game,
 * creature copies and abandoned variants included). A label or class-mask
 * talent row then matches those copies too: Heavy Wingbeats 368838 (−120 s,
 * label 1425) covers the racial Wing Buffet 357214 (180 s) and its unused
 * 90 s twin 461039, which no SkillLineAbility row teaches, no effect triggers
 * and no log has ever shown — a cooldown of −30 s for a spell nobody can
 * press. A blanket "no SkillLineAbility row" test is not the predicate:
 * 607 of the 708 modifier targets of build 12.1.7.71319 have none (talents
 * and their triggered spells are granted by other tables), so every
 * acquisition path DB2 has is read here.
 */

export interface IObtainableTables {
  /** SkillLineAbility rows (`Spell`, `SupercedesSpell`) */
  skillLineAbilityRows: Record<string, string>[];
  /** SpecializationSpells rows (`SpellID`, `OverridesSpellID`) */
  specializationSpellRows: Record<string, string>[];
  /** SpellEffect rows (`EffectTriggerSpell`, `EffectAura`, `EffectBasePointsF`) */
  spellEffectRows: Record<string, string>[];
  /** talent-tree entries and the PvP talent pool, as spell ids */
  talentSpellIds: Iterable<string>;
}

/** SPELL_AURA_OVERRIDE_ACTIONBAR_SPELLS and its triggered twin: the aura's
 * points name the spell that takes the button. */
const OVERRIDE_AURAS = new Set(["332", "333"]);

const isId = (v: string | undefined): v is string =>
  !!v && v !== "0" && /^\d+$/.test(v);

/**
 * Spell ids with an acquisition path in DB2: taught by a skill line or a
 * specialization, a talent, the target of another spell's trigger, or the
 * spell an override aura puts on a button.
 */
export function obtainableSpellIds(t: IObtainableTables): Set<string> {
  const out = new Set<string>();
  for (const r of t.skillLineAbilityRows) {
    if (isId(r.Spell)) out.add(r.Spell);
  }
  for (const r of t.specializationSpellRows) {
    if (isId(r.SpellID)) out.add(r.SpellID);
  }
  for (const id of t.talentSpellIds) out.add(id);
  for (const r of t.spellEffectRows) {
    if (isId(r.EffectTriggerSpell)) out.add(r.EffectTriggerSpell);
    if (OVERRIDE_AURAS.has(r.EffectAura ?? "")) {
      const id = String(Math.trunc(Number(r.EffectBasePointsF)));
      if (isId(id)) out.add(id);
    }
  }
  return out;
}

/**
 * The ids a DB2-wide nomination (the DiminishType table) adds to a tracked
 * universe: those another source already tracks, plus those DB2 gives a
 * player a way to have. The rest are creature copies and dead variants.
 */
export function unobtainableNominations(
  nominated: Iterable<string>,
  trackedElsewhere: ReadonlySet<string>,
  obtainable: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  for (const id of nominated) {
    if (!trackedElsewhere.has(id) && !obtainable.has(id)) out.add(id);
  }
  return out;
}
