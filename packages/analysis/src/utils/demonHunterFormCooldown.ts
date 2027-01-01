import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import type { IAuraInterval } from "./auraIntervals";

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

const VOID_METAMORPHOSIS = "1217607";
const SOUL_STACKS = "1225789";

type Aura = ICombatUnit["auraEvents"][number];

/** Did this row spend the 1225789 stacks on `form`, a 1217607 APPLIED row?
 * Its press is never logged; the stacks leave in the form's own millisecond,
 * on the line right before it. The one pairing for the form filter below, the
 * replay's refund (`demonHunterReceiptRecharge.ts`) and `demonFormBegunBefore`.
 * It lives in this leaf module because `cooldowns.ts` reads it: an import of
 * the refund module from here closes a cycle the package cannot load. */
export function isVoidFormSpend(spent: Aura, form: Aura): boolean {
  return (
    spent.spellId === SOUL_STACKS &&
    spent.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
    spent.auraType === "BUFF" &&
    spent.timestamp === form.timestamp &&
    spent.logLine.lineIndex! + 1 === form.logLine.lineIndex
  );
}

/**
 * The unit without the rows of Void Metamorphosis that neither begin nor end
 * a form. The log lists the aura again while it runs (24 of 647 APPLIED rows
 * on 175 logs) and can re-broadcast it, REMOVED and APPLIED a millisecond
 * apart; `lives` (`buildAuraIntervals`) reads either as one form, and so must
 * whoever counts entries and ends off the rows. When the first form's REMOVED
 * never reached the log, `lives` joins the next form to it; an APPLIED that
 * spent the soul stacks (`isVoidFormSpend`) is an entry all the same. The same
 * unit when there is nothing to drop.
 */
export function withoutFormRestatements<
  T extends Pick<ICombatUnit, "id" | "auraEvents" | "actionOut">,
>(
  unit: T,
  lives: readonly IAuraInterval[] | undefined,
  startMs: number,
  endMs: number,
): T {
  const own = (unit.auraEvents ?? []).filter((e) => e.destUnitId === unit.id);
  const edges = new Set([
    ...(lives ?? []).flatMap((iv) => [
      `${LogEvent.SPELL_AURA_APPLIED}@${Math.round(iv.fromS * 1000)}`,
      `${LogEvent.SPELL_AURA_REMOVED}@${Math.round(iv.toS * 1000)}`,
    ]),
    ...own
      .filter(
        (form) =>
          form.spellId === VOID_METAMORPHOSIS &&
          form.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          own.some((spent) => isVoidFormSpend(spent, form)),
      )
      .map(
        (form) =>
          `${LogEvent.SPELL_AURA_APPLIED}@${form.logLine.timestamp - startMs}`,
      ),
  ]);
  const restated = (e: {
    spellId?: string | null;
    destUnitId?: string;
    logLine: { event: string; timestamp: number };
  }) =>
    e.spellId === VOID_METAMORPHOSIS &&
    e.destUnitId === unit.id &&
    e.logLine.timestamp >= startMs &&
    e.logLine.timestamp <= endMs &&
    !edges.has(`${e.logLine.event}@${e.logLine.timestamp - startMs}`);
  if (!unit.auraEvents?.some(restated) && !unit.actionOut?.some(restated))
    return unit;
  return {
    ...unit,
    auraEvents: unit.auraEvents?.filter((e) => !restated(e)),
    actionOut: unit.actionOut?.filter((e) => !restated(e)),
  };
}
