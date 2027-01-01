import {
  CombatUnitType,
  getUnitType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  AURA_REBROADCAST_GAP_MS,
  dropAuraRebroadcasts,
} from "./auraRebroadcast";
import { coveredMsWithin } from "./cannotCastIntervals";
import { ccMechanicOf, CHARMED_MECHANIC } from "./spellMechanics";

/**
 * A player under someone else's control (Mind Control): the log keeps the
 * player's GUID but flags the unit as a PET (COMBATLOG_OBJECT_TYPE_PET, the
 * player bit cleared) on the other side's reaction for as long as it lasts —
 * a5a8d31b: `Limìts` 0x512 before, 0x11148 / 0x1148 from 72.7 s to 75.5 s.
 *
 * One predicate for two consumers (reliability round 2 W1d):
 *  - dispelAnalysis: a charmed teammate is hostile, so a friendly Cleanse
 *    cannot touch anything on them — in the corpus every Mind Control
 *    removal (386 of 386 in a 1-in-5 sample of the 08-28 new-season
 *    manifest) is an offensive one (Dispel Magic 272, Greater Purge 55,
 *    Spellsteal 22 — SPELL_STOLEN —, Tranquilizing Shot 18, Consume Magic
 *    10, Purge 3, Devour Magic 3, Scouring-Flame Fire Breath 2, Mass Dispel
 *    1), never Purify / Cleanse / Nature's Cure;
 *  - matchTimeline: a cast at a charmed teammate is not a "[totem/pet]" cast
 *    (7b3c556e: "Holy Fire → 2 [totem/pet]" on the Mind-Controlled priest).
 */
export function isControlledPlayerFlags(
  unitId: string | undefined,
  flags: number | undefined,
): boolean {
  return (
    !!unitId &&
    unitId.startsWith("Player-") &&
    flags !== undefined &&
    getUnitType(flags) === CombatUnitType.Pet
  );
}

/**
 * The spans `unit` was under enemy control, from the log's own flags: a span
 * opens at the first event flagging the unit as a controlled player and
 * closes at the next event flagging it as a player again (or at its last
 * logged event). Reads only events where the unit is the DESTINATION —
 * `destUnitFlags` line up with `destUnitId`, while `srcUnitFlags` on some
 * event kinds describe a different actor (parser-compat convert.ts).
 */
export function charmedSpans(
  unit: ICombatUnit,
): Array<{ from: number; to: number }> {
  const marks: Array<{ ts: number; controlled: boolean }> = [];
  const streams = [
    unit.auraEvents,
    unit.damageIn,
    unit.healIn,
    unit.actionIn,
  ] as ReadonlyArray<
    | ReadonlyArray<{
        timestamp: number;
        destUnitId?: string;
        destUnitFlags?: number;
      }>
    | undefined
  >;
  for (const stream of streams)
    for (const e of stream ?? []) {
      if (e.destUnitId !== unit.id || e.destUnitFlags === undefined) continue;
      marks.push({
        ts: e.timestamp,
        controlled: isControlledPlayerFlags(e.destUnitId, e.destUnitFlags),
      });
    }
  marks.sort((a, b) => a.ts - b.ts);
  const spans: Array<{ from: number; to: number }> = [];
  let open: number | null = null;
  let last = 0;
  for (const m of marks) {
    if (m.controlled && open === null) open = m.ts;
    else if (!m.controlled && open !== null) {
      spans.push({ from: open, to: m.ts });
      open = null;
    }
    last = m.ts;
  }
  if (open !== null) spans.push({ from: open, to: last });
  return spans;
}

const charmedSpansMemo = new WeakMap<
  ICombatUnit,
  Array<{ from: number; to: number }>
>();
/**
 * Was `unit` charmed (under enemy control, `charmedSpans`) at `ms`? A control
 * its OWN team put on it then is a control on it (F16 retest idx 21: the
 * mage under our Mind Control took its warlock's Mortal Coil) — the one
 * admission `ccInstances` and the cannot-cast intervals read (codex
 * 21-R12-b #1: the latter still dropped it, and the horrified mage read a
 * ready kicker).
 */
export function charmedAt(unit: ICombatUnit, ms: number): boolean {
  let spans = charmedSpansMemo.get(unit);
  if (!spans) {
    spans = charmedSpans(unit);
    charmedSpansMemo.set(unit, spans);
  }
  return spans.some((sp) => sp.from <= ms && ms <= sp.to);
}

type LogRow = { timestamp: number; logLine: { lineIndex?: number } };
/** In one ms by the line number; without one, no order is known: false. */
const loggedBefore = (a: LogRow, b: LogRow): boolean =>
  a.timestamp !== b.timestamp
    ? a.timestamp < b.timestamp
    : a.logLine.lineIndex !== undefined &&
      b.logLine.lineIndex !== undefined &&
      a.logLine.lineIndex < b.logLine.lineIndex;

/**
 * The charm aura (DB2 SpellMechanic charmed: Mind Control, Dominant Mind)
 * that held `unit` when `row`, one of its own aura rows, was pressed
 * (`press`, the cast row) or, failing that, when it went up — and which of the
 * two the log shows: the charm's APPLIED, for who cast it.
 *
 * What ends a channelled Mind Control is its caster's next press, and that
 * press's aura goes up on a unit still flagged as the charmer's in the end's
 * own millisecond, or the next (17e20fe0 r3 2:39, 0x11111; 69df5434 r0: cast,
 * Mind Control's REMOVED 1 ms on, the shield 1 ms after that, 0x1112). So a
 * REMOVED logged after the press leaves it held at the press; held when
 * the aura went up needs a REMOVED logged after the row. The row itself must
 * flag the unit as controlled: a row later it may be its own again (0x548).
 * A charm removed over `AURA_REBROADCAST_GAP_MS` before the row does not
 * count, whatever the flags still say, and neither does one applied after it.
 *
 * In one ms the log's line order decides (codex t4r3 P1-2: cast, then Mind
 * Control in its ms, then the shield 1 s on is held at the landing only); rows
 * without a line number show no order, so nothing held at the press. A cast
 * row can be logged after its aura's (`AURA_BEFORE_CAST_ROW_MAX_MS`): the
 * press is then no later than `row`, and stands where `row` does — so a charm
 * removed before `row` is not shown to have held at that press (codex t4r4
 * P1-1), however close the two rows are.
 */
export function charmHolderAt(
  unit: ICombatUnit,
  row: ICombatUnit["auraEvents"][number],
  press?: LogRow,
):
  | { charm: ICombatUnit["auraEvents"][number]; at: "press" | "landing" }
  | undefined {
  if (!isControlledPlayerFlags(row.destUnitId, row.destUnitFlags))
    return undefined;
  const events = unit.auraEvents ?? [];
  let landing: ICombatUnit["auraEvents"][number] | undefined;
  let atPress: ICombatUnit["auraEvents"][number] | undefined;
  for (const a of dropAuraRebroadcasts(
    events
      .slice(0, events.indexOf(row))
      .filter(
        (x) =>
          x.destUnitId === unit.id &&
          !!x.spellId &&
          ccMechanicOf(x.spellId) === CHARMED_MECHANIC,
      ),
  )) {
    if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      landing = a;
      if (press && loggedBefore(a, press)) atPress = a;
    } else if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      if (a.srcUnitId === landing?.srcUnitId) landing = undefined;
      if (
        a.srcUnitId === atPress?.srcUnitId &&
        (!loggedBefore(press!, a) ||
          row.timestamp - a.timestamp > AURA_REBROADCAST_GAP_MS)
      )
        atPress = undefined;
    }
  }
  if (atPress) return { charm: atPress, at: "press" };
  return landing && { charm: landing, at: "landing" };
}

/**
 * `charmedAt` with both ends open: charmed strictly after the first
 * controlled row and strictly before the first ordinary one — at that row
 * the unit is its own again (pipeline T305, codex 85-tk-L3-T305-1h #2:
 * ba4a6967 r1 3:51.087, a Chastise cast on the healer at its first
 * ordinary-flag row read as charmed). A span also ends at the removal of a
 * charm aura on the unit (DB2 SpellMechanic charmed, `CHARMED_MECHANIC`:
 * Mind Control, Dominant Mind) inside it: that REMOVED row still carries the
 * controlled flags (codex -1i #1, 49643222 r2: Mind Control removed
 * 1:22.759, the first ordinary row 1:24.685, Paralysis and Chastise dropped
 * at the window between them).
 */
export function charmedStrictlyAt(unit: ICombatUnit, ms: number): boolean {
  let spans = charmStrictSpansMemo.get(unit);
  if (!spans) {
    spans = charmedSpans(unit).map((sp) => {
      const removed = (unit.auraEvents ?? []).find(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
          a.destUnitId === unit.id &&
          // …the span's first controlled row itself (codex -1j #1, 2c207b38
          // r1: Mind Control's REMOVED at 2:32.470 was the first)
          a.timestamp >= sp.from &&
          a.timestamp <= sp.to &&
          !!a.spellId &&
          ccMechanicOf(a.spellId) === CHARMED_MECHANIC,
      );
      return removed ? { from: sp.from, to: removed.timestamp } : sp;
    });
    charmStrictSpansMemo.set(unit, spans);
  }
  return spans.some((sp) => sp.from < ms && ms < sp.to);
}
const charmStrictSpansMemo = new WeakMap<
  ICombatUnit,
  Array<{ from: number; to: number }>
>();

/**
 * Was `unit` charmed for all but less than `freeMs` of [fromMs, toMs]? A
 * 34 s Curse of Tongues with a 3 s Mind Control in the middle is not a
 * charmed window — the target was cleansable for 31 s of it (443-2-2611).
 */
export function charmedThrough(
  unit: ICombatUnit,
  fromMs: number,
  toMs: number,
  freeMs: number,
): boolean {
  const spans = charmedSpans(unit);
  if (spans.length === 0) return false;
  return toMs - fromMs - coveredMsWithin(spans, fromMs, toMs) < freeMs;
}
