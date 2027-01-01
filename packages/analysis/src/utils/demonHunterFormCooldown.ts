import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

/**
 * Void Ray has a cooldown only in Void Metamorphosis: effect 1201784 of
 * 1217607 is a flat +16,000 ms on its cooldown, and the spell's own row has
 * none. Devourer, 175 logs (12.1.7.71319), 2,756 presses; "late" is a press
 * more than 0.5 s before the modelled return:
 *   this rule                                0
 *   16 s outside the form too            1,037
 *   leaving the form does not reset it      18
 *   Voidpurge's -2.5 s left out             16 of its holders' 343
 *   not scaled by haste                    205
 * The refusals are few: 4 with no cooldown at all said ready, 1 with the rule.
 */
const FORM_COOLDOWNS: Readonly<
  Record<string, { formAuraId: string; seconds: number }>
> = { "473728": { formAuraId: "1217607", seconds: 16 } };

export const formCooldownIds = Object.entries(FORM_COOLDOWNS).flatMap(
  ([id, r]) => [id, r.formAuraId],
);

/** The cooldown `spellId` has while its form is up; undefined for a spell
 * with no such rule. */
export function formCooldownSeconds(spellId: string): number | undefined {
  return FORM_COOLDOWNS[spellId]?.seconds;
}

/** Was `press` made outside the form that gives its spell a cooldown? It then
 * starts none. False for a spell with no such rule. */
export function isPressOutsideForm(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  spellId: string,
  press: { atMs: number; line?: number },
): boolean {
  const rule = FORM_COOLDOWNS[spellId];
  if (!rule) return false;
  let up = false;
  for (const a of unit.auraEvents ?? []) {
    if (a.spellId !== rule.formAuraId || a.destUnitId !== unit.id) continue;
    const at = a.logLine.timestamp;
    const before =
      at < press.atMs ||
      (at === press.atMs &&
        press.line !== undefined &&
        a.logLine.lineIndex !== undefined &&
        a.logLine.lineIndex < press.line);
    if (!before) continue;
    if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) up = false;
    else if (
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
      a.logLine.event === LogEvent.SPELL_AURA_REFRESH
    )
      up = true;
  }
  return !up;
}
