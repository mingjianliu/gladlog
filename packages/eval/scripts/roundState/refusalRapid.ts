// Offline corroboration only. A second delivery need not be another input.
import { effectAurasOfCast } from "@gladlog/analysis/src/data/castEffectAuras";
import { NO_COOLDOWN_ROW_BUTTON_IDS } from "@gladlog/analysis/src/data/noCooldownRowButtons";
import { ON_GCD_SPELL_IDS } from "@gladlog/analysis/src/data/offGcdGenerated";
import { isButtonPress } from "@gladlog/analysis/src/utils/castCommitSpans";
import { COMPANION_CAST_ROWS, filterRealPresses, isAutoEffectRow, LOOSE_IMPACT_IDS } from "@gladlog/analysis/src/utils/castPress";
import { foldSamePressRows, isNoPlayerPressRow } from "@gladlog/analysis/src/utils/pressRow";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { interruptibleCastOf } from "@gladlog/analysis/src/utils/spellMechanics";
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

// rows contains this actor's nonautomatic successes in segment order.
export function rapidEvidence(
  combat: Pick<AtomicArenaCombat, "units">,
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
    first.destUnitId === second.destUnitId ||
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
  if (!one || !two || one.spellId !== two.spellId) return;
  return {
    firstLineIndex: a,
    firstMs: first.timestamp,
    firstTarget: first.destUnitId,
    secondTarget: second.destUnitId,
    auraId: one.spellId,
    firstAuraLineIndex: one.logLine.lineIndex,
    firstAuraMs: one.timestamp,
    secondAuraLineIndex: two.logLine.lineIndex,
    secondAuraMs: two.timestamp,
  };
}
