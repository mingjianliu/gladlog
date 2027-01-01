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
 * 687 logs of November and December 2026, Shamans, wall-clock seconds:
 *  - Ancestral Swiftness 443454 (row 735812, 0x2040000), 2,011 pairs: from
 *    the buff's end none is early, the closest 0.00 s past the cooldown;
 *    between the two starts pressed 0 times, refused 9 times.
 *  - Nature's Swiftness 378081 (row 636868, 0x2040000), 86 pairs: none
 *    early, the closest 0.24 s; between the two starts pressed 0 times,
 *    refused 11 times.
 * Left out on purpose: the Druid's Nature's Swiftness 132158 (buff up 0.24 s
 * at the median, and Control of the Dream shortens it), Camouflage 199483
 * (326 of 568 presses log no end), Tricks of the Trade 57934, Shield of
 * Virtue 215652 and Spectral Sight (small, short or never printed).
 */
export const COOLDOWN_FROM_AURA_END: ReadonlyMap<string, string> = new Map([
  ["370553", "370553"], // Tip the Scales
  ["370537", "370537"], // Stasis (the storing buff; the release is 370564)
  ["378081", "378081"], // Nature's Swiftness (Shaman)
  ["443454", "443454"], // Ancestral Swiftness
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

/**
 * The one legend line for the buttons printed: `resNames` with a time left in
 * a `[RES]` row, `pressNames` with a `back` time on a `[PRESS]` line. Both
 * numbers can be longer than the cooldown itself (Tip the Scales 131 s on a
 * 120 s cooldown; Ancestral Swiftness, 30 s, back 32 s after the press).
 */
export function auraEndCooldownLegend(
  resNames: readonly string[],
  pressNames: readonly string[] = [],
): string {
  const names = [...new Set([...resNames, ...pressNames])];
  const one = names.length === 1;
  const list = one
    ? names[0]
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const head = `    ${list} ${one ? "starts" : "start"} to cool down when ${one ? "its" : "their"} buff ends, not at the press:`;
  if (!resNames.length)
    return `${head} ${one ? "its" : "their"} back time can be later than press + cd.`;
  if (!pressNames.length)
    return `${head} while the buff stands, N includes the rest of it and can exceed the spell's own cooldown.`;
  return `${head} while the buff stands, N in a \`cd:\` entry includes the rest of it and can exceed the spell's own cooldown, and a \`back\` time can be later than press + cd.`;
}

/**
 * Casts that always use the buff up, by press id: one of them pressed while
 * the buff should stand, with no end logged beside it, means the end row is
 * missing — not that the buff still stands. Only spells that never failed to
 * end it are listed: 687 logs, casts made under the buff and followed by its
 * REMOVED, Ancestral Swiftness by Healing Wave 1,856 of 1,856 and Lava Burst
 * 727 of 727, Nature's Swiftness by Tempest 58 of 58 and Healing Wave 49 of
 * 49. Lightning Bolt is left out (its extra copies log casts that use up
 * nothing), and so is Lava Burst under Nature's Swiftness (30 of 58 did not).
 */
export const BUFF_ALWAYS_SPENT_BY: ReadonlyMap<string, readonly string[]> =
  new Map([
    ["378081", ["452201", "77472"]], // Tempest, Healing Wave
    ["443454", ["77472", "51505"]], // Healing Wave, Lava Burst
  ]);
/** The REMOVED follows the cast that used the buff up by at most 71 ms in
 * those logs. */
const SPENT_END_ROW_MS = 100;

/** The buff's APPLIED row is written beside the press. */
const APPLIED_BESIDE_PRESS_MS = 100;

type AuraHolder = Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents">;

export type CooldownBegin =
  /** the buff came off at `atMs`: the cooldown runs from there */
  | { kind: "ended"; atMs: number }
  /** the buff is still up where the rows end: no cooldown has begun */
  | { kind: "running"; atMs: number }
  /** the rows do not show when it began: no buff beside the press, or the
   * button pressed again or the buff certainly used up
   * (`BUFF_ALWAYS_SPENT_BY`) with no end logged */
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
  const spenders = BUFF_ALWAYS_SPENT_BY.get(spellId);
  const spentUnlogged =
    spenders !== undefined &&
    unit.spellCastEvents.some(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.srcUnitId === unit.id &&
        spenders.includes(c.spellId ?? "") &&
        c.logLine.timestamp > pressMs &&
        c.logLine.timestamp + SPENT_END_ROW_MS <= untilMs,
    );
  if (spentUnlogged) return { kind: "unknown" };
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
