import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

/**
 * Buttons whose cooldown starts when their own buff leaves the caster, not
 * at the press. DB2 12.1.7.71319, SpellMisc.Attributes_0 bit 0x02000000
 * (COOLDOWN_ON_EVENT): row 485508 (370553, 0x2050000) and row 485494
 * (370537, 0x2010000). Neither buff has a duration of its own
 * (DurationIndex 21): it stands until it is used up or taken off.
 * Key: the press id; value: the buff it puts on the caster.
 *
 * 214 Evoker logs, recovery seconds (Flow State, Time Skip and Temporal
 * Burst counted) between a press and the next one:
 *  - Tip the Scales 370553, 317 pairs: from the buff's end none is early and
 *    they pile up at the cooldown (0.00, 0.00, 0.01, 0.02 s past it).
 *  - Stasis 370537, 510 pairs: from the press none is closer than 2.5 s to
 *    the cooldown; from the buff's end none is early and the closest are
 *    0.00, 0.00, 0.02 and 0.03 s past it.
 *  - Between press + cooldown and buff end + cooldown the button was pressed
 *    0 times and refused ("not yet recovered") 5 times.
 * Other classes' buttons carry the same bit (Nature's Swiftness, Presence of
 * Mind, Misdirection); nobody has measured them, so they are not listed.
 */
export const COOLDOWN_FROM_AURA_END: ReadonlyMap<string, string> = new Map([
  ["370553", "370553"], // Tip the Scales
  ["370537", "370537"], // Stasis (the storing buff; the release is 370564)
]);

/** The buff's APPLIED row is written beside the press. */
const APPLIED_BESIDE_PRESS_MS = 100;
/** Stasis re-stocks its buff while it stores: REMOVED and APPLIED in one
 * millisecond (293 times in the 214 logs). Such a REMOVED is no end. */
const RESTOCK_MS = 5;

type AuraHolder = Pick<ICombatUnit, "id" | "auraEvents">;

export type CooldownBegin =
  /** the buff came off at `atMs`: the cooldown runs from there */
  | { kind: "ended"; atMs: number }
  /** the buff is still up where the rows end: no cooldown has begun */
  | { kind: "running"; atMs: number }
  /** the rows do not show when it began (no buff beside the press, or the
   * button pressed again with no end logged before) */
  | { kind: "unknown" };

/**
 * When the cooldown of a press at `pressMs` began, as the rows up to
 * `untilMs` show it; undefined for a spell the table does not rule.
 * Rows are picked by their own time, never by their place at the end of the
 * list, so a round read whole and one cut at `untilMs` answer alike.
 */
export function cooldownBeginOf(
  unit: AuraHolder,
  spellId: string,
  pressMs: number,
  untilMs: number,
  nextPressMs = Number.POSITIVE_INFINITY,
): CooldownBegin | undefined {
  const auraId = COOLDOWN_FROM_AURA_END.get(spellId);
  if (!auraId) return undefined;
  const rows = unit.auraEvents.filter(
    (a) =>
      a.spellId === auraId &&
      a.destUnitId === unit.id &&
      a.srcUnitId === unit.id &&
      a.logLine.timestamp >= pressMs - APPLIED_BESIDE_PRESS_MS &&
      a.logLine.timestamp <= untilMs,
  );
  const applied = (a: (typeof rows)[number]) =>
    a.logLine.event === LogEvent.SPELL_AURA_APPLIED;
  const up = rows.findIndex(
    (a) =>
      applied(a) &&
      Math.abs(a.logLine.timestamp - pressMs) <= APPLIED_BESIDE_PRESS_MS,
  );
  if (up < 0) return { kind: "unknown" };
  const end = rows.find(
    (a, i) =>
      i > up &&
      a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
      !rows.some(
        (b, j) =>
          j > i &&
          applied(b) &&
          b.logLine.timestamp - a.logLine.timestamp <= RESTOCK_MS,
      ),
  );
  if (end && end.logLine.timestamp <= nextPressMs)
    return { kind: "ended", atMs: Math.max(pressMs, end.logLine.timestamp) };
  if (nextPressMs <= untilMs) return { kind: "unknown" };
  return { kind: "running", atMs: Math.max(pressMs, untilMs) };
}

/**
 * Seconds to add to the cooldown of a press that waits on its buff, on the
 * recovery clock `tau` (`warpClock`): nothing recovers while the buff is up,
 * however fast cooldowns run then. With the buff still up this is the least
 * it can be. Undefined when the press itself stays the anchor: the spell is
 * not ruled, or the log does not show when its cooldown began.
 */
export function auraHeldCooldownSeconds(
  unit: AuraHolder,
  spellId: string,
  press: { atSeconds: number; nextAtSeconds?: number },
  matchStartMs: number,
  untilMs: number,
  tau: (x: number) => number = (x) => x,
): number | undefined {
  const ms = (s: number) => Math.round(matchStartMs + s * 1000);
  const begin = cooldownBeginOf(
    unit,
    spellId,
    ms(press.atSeconds),
    untilMs,
    press.nextAtSeconds === undefined ? undefined : ms(press.nextAtSeconds),
  );
  if (!begin || begin.kind === "unknown") return undefined;
  return Math.max(
    0,
    tau((begin.atMs - matchStartMs) / 1000) - tau(press.atSeconds),
  );
}
