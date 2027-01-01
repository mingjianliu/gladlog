import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

/**
 * Eradicate, the Reap a full Void Ray channel turns into (buff 1239524, aura
 * 332: 1226019 and 1245453 become 1225826), draws on Reap's charges
 * (category 2409) and writes no SPELL_CAST_SUCCESS. What the log has of the
 * press is the buff's REMOVED, and Scythe's Embrace's fury on the same
 * instant: 253 of 267 removals on 175 logs, all 51 units with the buff holding
 * that talent. The other 14 are no press (the buff ends with the unit).
 *
 * Reap refusals while the model said ready, Umbral Blade holders: 6 of 42
 * without these spends, 4 with them, the same 4 as before any give-back was
 * priced; be18cfbf r0 92.034 s and 123.504 s, each followed by refusals.
 */
const ERADICATE_BUFF = "1239524";
const REAP_FURY = "1261679";
const REAP_IDS: ReadonlySet<string> = new Set(["1226019", "1245453"]);
/** the energize, the removal and a Reap's own row sit within a few ms */
const SAME_PRESS_MS = 50;

export const eradicateIds = [ERADICATE_BUFF, REAP_FURY, ...REAP_IDS];

/** When `unit` pressed Eradicate, ascending (epoch ms). */
export function eradicatePressMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "actionOut">>,
): number[] {
  const spent = (unit.auraEvents ?? []).filter(
    (a) =>
      a.spellId === ERADICATE_BUFF &&
      a.destUnitId === unit.id &&
      a.logLine.event === LogEvent.SPELL_AURA_REMOVED,
  );
  if (!spent.length) return [];
  const near = (a: number, b: number) => Math.abs(a - b) <= SAME_PRESS_MS;
  const fury = (unit.actionOut ?? []).filter(
    (e) =>
      e.spellId === REAP_FURY &&
      e.srcUnitId === unit.id &&
      e.logLine.event === LogEvent.SPELL_ENERGIZE,
  );
  // a Reap row on the same instant is the press already
  const rows = unit.spellCastEvents.filter(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      REAP_IDS.has(c.spellId ?? ""),
  );
  return spent
    .map((a) => a.logLine.timestamp)
    .filter(
      (ms) =>
        fury.some((e) => near(e.logLine.timestamp, ms)) &&
        !rows.some((c) => near(c.logLine.timestamp, ms)),
    )
    .sort((a, b) => a - b);
}
