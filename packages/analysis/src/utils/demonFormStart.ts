/**
 * demonFormStart.ts — did a control the log wrote IMMUNE meet a Demon Hunter
 * whose demon form had begun less than a second before? The ONE reading of
 * it, whichever side the Demon Hunter is on. Printed on `[CC NOT LANDED]` and
 * the cast lines' `[IMMUNE]` on an enemy; `[CC AVOIDED?]` on ours does not
 * print it yet. User ruling B, 2026-12-26.
 *
 * DB2 (12.1.7): the Metamorphosis button 191427 (Havoc) and the Void
 * Metamorphosis button 1217605 (Devourer) each trigger 201453, a 1000 ms
 * immunity to every school. 201453 is flagged "do not log", so no single row
 * can be proven to be its work: this states a possibility, never a cause. It
 * is NOT an entry of any immunity table and moves no other reading.
 *
 * Corpus, 687 archives, rows in [0, 1000 ms) after the form went up:
 *  - Havoc with a landing row, 647 forms: 3,306 IMMUNE, no damage;
 *  - Devourer that spent its stacks, 626: 3,522 IMMUNE, 2 damage (919 and
 *    995 ms) and 1 absorbed hit (999 ms);
 *  - Havoc with no landing row (mostly Demonic, from Eye Beam), 1,903: 82
 *    IMMUNE, 7,189 damage; Devourer re-listed after the unit was unseen, 25:
 *    9 and 81. Neither is a press, and neither has the immunity.
 * Vengeance's 187827 does not trigger 201453. Only an APPLIED row begins a
 * form: a REFRESH is not read.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";

import { DEMON_FORM_AURA_ID, METAMORPHOSIS_LANDING_ID } from "./demonForm";
import {
  isVoidFormSpend,
  VOID_FORM_AURA_ID,
} from "./demonHunterReceiptRecharge";
import { metamorphosisPressActivationMs } from "./offensiveAuraOccurrences";

/** DB2: the duration of 201453. The span is half-open: damage lands at the
 * full 1000 ms. */
export const FORM_START_IMMUNITY_MS = 1000;

export type DemonFormName = "Metamorphosis" | "Void Metamorphosis";

type Holder = Parameters<typeof metamorphosisPressActivationMs>[0];
/** The refusal asked about, itself: in the form's own millisecond only its
 * own line number tells whether it came after the form. */
type RefusedRow = {
  timestamp: number;
  logLine: { lineIndex?: number };
};

/**
 * The form `holder` pressed and that went up on it before the refused row
 * `miss`, less than `FORM_START_IMMUNITY_MS` before; undefined when there is
 * none, when the log does not show that it was a press, or when two rows of
 * one millisecond have no line numbers to order them.
 */
export function demonFormBegunBefore(
  holder: Holder,
  miss: RefusedRow,
): DemonFormName | undefined {
  const own = (holder.auraEvents ?? []).filter(
    (a) => a.srcUnitId === holder.id && a.destUnitId === holder.id,
  );
  const begins = own.filter((a) => {
    if (a.logLine.event !== LogEvent.SPELL_AURA_APPLIED) return false;
    const since = miss.timestamp - a.timestamp;
    if (since < 0 || since >= FORM_START_IMMUNITY_MS) return false;
    const [form, refused] = [a.logLine.lineIndex, miss.logLine.lineIndex];
    return (
      since > 0 ||
      (form !== undefined && refused !== undefined && refused > form)
    );
  });
  // the landing row and the Eye Beams that explain a form are its own casts
  const casts = (holder.spellCastEvents ?? []).filter(
    (c) => c.srcUnitId === holder.id,
  );
  for (const form of begins) {
    // Havoc: the press whose landing row follows went up with this row
    if (
      form.spellId === DEMON_FORM_AURA_ID &&
      holder.spec === CombatUnitSpec.DemonHunter_Havoc &&
      casts.some(
        (c) =>
          c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          c.spellId === METAMORPHOSIS_LANDING_ID &&
          c.timestamp > form.timestamp &&
          metamorphosisPressActivationMs(
            { ...holder, spellCastEvents: casts },
            c.timestamp,
          ) === form.timestamp,
      )
    )
      return "Metamorphosis";
    // Devourer: its press is never logged; the stacks it costs are
    if (
      form.spellId === VOID_FORM_AURA_ID &&
      holder.spec === CombatUnitSpec.DemonHunter_Devourer &&
      own.some((a) => isVoidFormSpend(a, form))
    )
      return "Void Metamorphosis";
  }
  return undefined;
}
