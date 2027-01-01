import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { dropAuraRebroadcasts } from "./auraRebroadcast";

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

/** The buttons of the table, by the names the prompt prints them under. */
export const auraEndCooldownNames = (): string[] => [
  ...new Set(
    [...COOLDOWN_FROM_AURA_END.keys()].map((id) => getEnglishSpellName(id, id)),
  ),
];

/**
 * The names a `[RES]` row prints with a time left (`cd:Stasis(87–92s)`,
 * `,2:Tip the Scales(≤3s)`), of the friendly cooldowns `cds` whose own id the
 * table rules. By id, not by name: a name can belong to another button too
 * (the Druid's Nature's Swiftness 132158, the Shaman's 378081).
 */
export function auraEndCooldownNamesIn(
  lines: readonly string[],
  cds: ReadonlyArray<{ spellId: string; spellName: string }>,
): string[] {
  const rows = lines.filter((l) => l.includes("[RES]"));
  const names = cds
    .filter((c) => COOLDOWN_FROM_AURA_END.has(c.spellId))
    .map((c) => c.spellName);
  return [...new Set(names)].filter((n) =>
    rows.some((l) => l.includes(`${n}(`)),
  );
}

/** The legend line for the buttons printed; the number of a row can be longer
 * than the cooldown itself (Tip the Scales 131 s on a 120 s cooldown). */
export function auraEndCooldownLegend(names: readonly string[]): string {
  const one = names.length === 1;
  const list = one
    ? names[0]
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `    ${list} ${one ? "starts" : "start"} to cool down when ${one ? "its" : "their"} buff ends, not at the press: while the buff stands, N includes the rest of it and can exceed the spell's own cooldown.`;
}

/** The buff's APPLIED row is written beside the press. */
const APPLIED_BESIDE_PRESS_MS = 100;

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
 * Stasis's buff is re-broadcast while it stores (REMOVED then APPLIED, 276
 * times in one millisecond and 17 times 1 ms apart in the 214 logs, never
 * 2-50 ms): `dropAuraRebroadcasts` says which REMOVED is no end, as it does
 * for the store window (`extractStasisEvents`).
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
  const rows = dropAuraRebroadcasts(
    unit.auraEvents.filter(
      (a) =>
        a.spellId === auraId &&
        a.destUnitId === unit.id &&
        a.srcUnitId === unit.id &&
        a.logLine.timestamp >= pressMs - APPLIED_BESIDE_PRESS_MS &&
        a.logLine.timestamp <= untilMs,
    ),
  );
  const up = rows.findIndex(
    (a) =>
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      Math.abs(a.logLine.timestamp - pressMs) <= APPLIED_BESIDE_PRESS_MS,
  );
  if (up < 0) return { kind: "unknown" };
  const end = rows.find(
    (a, i) => i > up && a.logLine.event === LogEvent.SPELL_AURA_REMOVED,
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
