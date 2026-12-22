// Offline corroboration only. A second delivery need not be another input.
import { effectAurasOfCast } from "@gladlog/analysis/src/data/castEffectAuras";
import { NO_COOLDOWN_ROW_BUTTON_IDS } from "@gladlog/analysis/src/data/noCooldownRowButtons";
import { ON_GCD_SPELL_IDS } from "@gladlog/analysis/src/data/offGcdGenerated";
import { isButtonPress } from "@gladlog/analysis/src/utils/castCommitSpans";
import {
  COMPANION_CAST_ROWS,
  filterRealPresses,
  isAutoEffectRow,
  LOOSE_IMPACT_IDS,
} from "@gladlog/analysis/src/utils/castPress";
import { foldSamePressRows, isNoPlayerPressRow } from "@gladlog/analysis/src/utils/pressRow";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { interruptibleCastOf } from "@gladlog/analysis/src/utils/spellMechanics";
import { parseLine } from "@gladlog/parser";
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

type Cast = ICombatUnit["spellCastEvents"][number];
const button = (e: Cast) => isButtonPress(e.spellId) || NO_COOLDOWN_ROW_BUTTON_IDS.has(e.spellId);

function paid(e: Cast) {
  // Positive cost also rules out a free Stasis replay (stasisCastKind).
  return (
    e.timestamp === e.logLine.timestamp &&
    e.destUnitId?.startsWith("Player-") &&
    e.powerCosts?.some((p) => p.cost > 0)
  );
}

// A miss records delivery, never a hit. Use the exact raw event name and
// canonical spell field (a SWING_DAMAGE row has a different layout).
function directReceipt(
  lines: readonly string[],
  cast: Cast,
  line: number,
  until: number,
  limit: number,
) {
  const anchor = lines[line] && parseLine(lines[line]);
  if (
    !anchor ||
    anchor.eventName !== "SPELL_CAST_SUCCESS" ||
    anchor.timestamp !== cast.timestamp ||
    anchor.params[0] !== cast.srcUnitId ||
    anchor.params[4] !== cast.destUnitId ||
    anchor.params[8] !== cast.spellId ||
    !/^[1-9][0-9]*$/.test(cast.spellId)
  )
    return;

  let receipt: { event: string; lineIndex: number; ms: number } | undefined;
  for (let i = line + 1; i < limit; i++) {
    const text = lines[i];
    if (!text || !text.includes(cast.srcUnitId)) continue;
    const row = parseLine(text);
    if (
      !row ||
      row.params[0] !== cast.srcUnitId ||
      row.params[8] !== cast.spellId ||
      row.timestamp > until
    )
      continue;
    if (row.eventName === "SPELL_CAST_SUCCESS") {
      // A later cast cuts the interval in both orders, even on rollback.
      if (!receipt || receipt.ms >= row.timestamp) return;
      break;
    }
    if (
      row.timestamp === until ||
      row.params[4] !== cast.destUnitId ||
      row.timestamp < cast.timestamp ||
      row.timestamp - cast.timestamp > 100 ||
      (row.eventName !== "SPELL_DAMAGE" &&
        row.eventName !== "SPELL_MISSED" &&
        row.eventName !== "SPELL_DISPEL")
    )
      continue;
    if (receipt) return;
    receipt = { event: row.eventName, lineIndex: i, ms: row.timestamp };
  }
  return receipt;
}

// rows contains this actor's nonautomatic successes in segment order.
export function rapidPair(
  sameTarget: boolean,
  unit: ICombatUnit,
  rows: Cast[],
  second: Cast,
  ms: number,
  index: number | undefined,
) {
  const id = second.spellId,
    b = second.logLine.lineIndex;
  if (
    index == null ||
    b == null ||
    b >= index ||
    second.timestamp >= ms ||
    !unit.id.startsWith("Player-") ||
    unit.spec === "263" ||
    !paid(second) ||
    // A companion or impact can precede its owner, even beyond the refusal.
    COMPANION_CAST_ROWS.has(id) ||
    LOOSE_IMPACT_IDS.has(id) ||
    !button(second) ||
    !ON_GCD_SPELL_IDS.has(id) ||
    interruptibleCastOf(id) !== "none"
  )
    return;
  const visible = rows.filter(
    (e) =>
      e.logLine.lineIndex != null &&
      e.logLine.lineIndex <= b &&
      e.timestamp <= second.timestamp &&
      e.logLine.timestamp <= second.timestamp,
  );
  const first = rows
    .slice(0, rows.indexOf(second))
    .filter((e) => e.spellId === id)
    .at(-1);
  const a = first?.logLine.lineIndex;
  if (
    !first ||
    a == null ||
    a < 0 ||
    a >= b ||
    !paid(first) ||
    (first.destUnitId === second.destUnitId) !== sameTarget ||
    first.timestamp >= second.timestamp ||
    filterRealPresses([first, second]).includes(second)
  )
    return;
  for (const prefix of [visible, visible.filter(button)]) {
    if (filterRealPresses(prefix).includes(second)) return;
    const distinct = foldSamePressRows(prefix);
    if (
      [first, second].some(
        (e) => !distinct.includes(e) || isNoPlayerPressRow(e, prefix) || isAutoEffectRow(e, prefix),
      )
    )
      return;
  }
  return { first, a, b, index };
}

export function rapidEvidence(
  combat: Pick<AtomicArenaCombat, "units" | "rawLines">,
  unit: ICombatUnit,
  rows: Cast[],
  second: Cast,
  ms: number,
  cutoff: number | undefined,
) {
  const pairRows = rapidPair(false, unit, rows, second, ms, cutoff);
  if (!pairRows) return;
  const { first, a, b, index } = pairRows;
  const id = second.spellId;
  const effects = new Set([id, ...effectAurasOfCast(id)]);
  function witness(cast: Cast, line: number, until: number, limit: number) {
    const target = combat.units[cast.destUnitId];
    if (!target || target.id !== cast.destUnitId) return;
    // Earlier lines in the refusal millisecond can disprove a receipt
    // via a resync batch, but cannot supply one (strict "until" below).
    const auraEvents = target.auraEvents.filter(
      (e) =>
        e.logLine.lineIndex != null &&
        e.logLine.lineIndex < index! &&
        e.logLine.timestamp <= ms &&
        e.timestamp <= ms,
    );
    const hits = auraEvents.filter(
      (e) =>
        e.srcUnitId === unit.id &&
        e.destUnitId === target.id &&
        effects.has(e.spellId) &&
        ["SPELL_AURA_APPLIED", "SPELL_AURA_REFRESH"].includes(e.logLine.event) &&
        e.timestamp === e.logLine.timestamp &&
        e.timestamp >= cast.timestamp &&
        e.timestamp - cast.timestamp <= 100 &&
        e.timestamp < until &&
        e.logLine.lineIndex! > line &&
        e.logLine.lineIndex! < limit,
    );
    // A separate rider need not obscure the cast's own aura. Never pick
    // between repeated rows of that aura or fall back after a resync.
    const direct = hits.filter((e) => e.spellId === id);
    const receipts = direct.length ? direct : hits;
    if (receipts.length !== 1 || isResyncBatchAt({ id: target.id, auraEvents }, receipts[0].timestamp))
      return;
    return receipts[0];
  }
  const one = witness(first, a, second.timestamp, b),
    two = witness(second, b, ms, index);
  const pair = {
    firstLineIndex: a,
    firstMs: first.timestamp,
    firstTarget: first.destUnitId,
    secondTarget: second.destUnitId,
  };
  if (!one || !two || one.spellId !== two.spellId) {
    if (!combat.rawLines?.length) return;
    const firstReceipt = directReceipt(combat.rawLines, first, a, second.timestamp, b);
    if (!firstReceipt) return;
    const secondReceipt = directReceipt(combat.rawLines, second, b, ms, index);
    if (!secondReceipt) return;
    // A preceding delivery on the same target could own this receipt.
    for (const [cast, receipt] of [
      [first, firstReceipt],
      [second, secondReceipt],
    ] as const) {
      if (
        unit.spellCastEvents.some(
          (e) =>
            e !== cast &&
            e.logLine.event === "SPELL_CAST_SUCCESS" &&
            e.srcUnitId === unit.id &&
            e.spellId === id &&
            e.destUnitId === cast.destUnitId &&
            e.logLine.lineIndex != null &&
            e.logLine.lineIndex < receipt.lineIndex &&
            e.logLine.timestamp <= receipt.ms &&
            receipt.ms - e.logLine.timestamp <= 100,
        )
      )
        return;
    }
    return { ...pair, firstReceipt, secondReceipt };
  }
  return {
    ...pair,
    auraId: one.spellId,
    firstAuraLineIndex: one.logLine.lineIndex,
    firstAuraMs: one.timestamp,
    secondAuraLineIndex: two.logLine.lineIndex,
    secondAuraMs: two.timestamp,
  };
}
