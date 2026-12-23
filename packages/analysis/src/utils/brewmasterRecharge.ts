import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { foldSamePressRows, isAutomaticCastRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";

const BREATH = "115181";
const KEG = "121253";
const EXPLODING = "325153";
const STRENGTH = "383697";
const EMPTY = "1265307";
const BRING_ME_ANOTHER = "1265129";
const REFILL_TALENT = "1265138";

export const brewRules = [
  { key: STRENGTH, spellId: BREATH, relatedIds: [STRENGTH, KEG], via: "cast", effect: "reset" },
  { key: EXPLODING, spellId: KEG, relatedIds: [EXPLODING], via: "cast", effect: "refund" },
  { key: EMPTY, spellId: KEG, relatedIds: [EMPTY, BRING_ME_ANOTHER, REFILL_TALENT], via: "aura", effect: "refund" },
] as const;
export const brewmasterRechargeIds = [...new Set(brewRules.flatMap(r => [r.spellId, ...r.relatedIds]))];

type Cast = ICombatUnit["spellCastEvents"][number];
type Aura = ICombatUnit["auraEvents"][number];
type Row = Pick<Cast, "timestamp" | "logLine">;

/**
 * 71319 scripted resets. DB2 names the two Keg casts' reset targets and
 * Empty Barrel's talent gate. SimC confirms the last two grant one charge
 * each. A refresh of the same aura is ambiguous in PvP (even one Brew
 * can write APPLIED and REFRESH), so require a fresh, observed application.
 */
export function indexBrewmasterRecharge(
  unit: ICombatUnit,
  opening: ICombatUnit,
  casts: readonly Cast[],
  start: number,
  id: string,
) {
  if (opening.spec !== "268" || (id !== BREATH && id !== KEG)) return;
  const trigger = id === BREATH ? KEG : EXPLODING;
  const talent = id === BREATH ? STRENGTH : EXPLODING;
  const order = (a: Row, b: Row) => a.timestamp - b.timestamp ||
    a.logLine.lineIndex! - b.logLine.lineIndex!;
  const valid = (row: Row) => row.timestamp > start + 1000 &&
    row.timestamp === row.logLine.timestamp && Number.isSafeInteger(row.logLine.lineIndex);
  const presses = talentRankOf(opening, talent) > 0
    ? casts.filter((cast) => cast.spellId === trigger && cast.srcUnitId === unit.id &&
        cast.logLine.event === LogEvent.SPELL_CAST_SUCCESS && valid(cast) &&
        !isAutomaticCastRow(cast))
    : [];
  const receipts = id === KEG && talentRankOf(opening, BRING_ME_ANOTHER) > 0 &&
    talentRankOf(opening, REFILL_TALENT) > 0
    ? unit.auraEvents.filter((a) => a.spellId === EMPTY && a.srcUnitId === unit.id &&
        a.destUnitId === unit.id && a.auraType === "BUFF" && valid(a)).sort(order)
    : [];
  if (!presses.length && !receipts.length) return;

  const build = (seenCasts: readonly Cast[], seenReceipts: readonly Aura[], auras: Aura[]) => {
    const holder = { id: unit.id, auraEvents: auras };
    const events = new Map<number, RechargeEvidence>();
    const add = (row: Row, source: string, kind: "reset" | "refund") => {
      const atMs = row.timestamp;
      // An ambiguous same-millisecond second source cannot add another
      // charge. Prefer the exact Exploding Keg cast to an aura observation.
      if (events.has(atMs) || isResyncBatchAt(holder, atMs)) return;
      events.set(atMs, {
        kind, source, atMs,
        visibleAtMs: atMs + RESYNC_BATCH_SPAN_MS + 1,
        lines: [row.logLine.lineIndex!],
      });
    };
    for (const cast of foldSamePressRows([...seenCasts].sort(order)))
      add(cast, talent, id === BREATH ? "reset" : "refund");
    let active = false;
    for (const row of seenReceipts) {
      if (row.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
        active = false;
      } else if (row.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
        if (!active) add(row, EMPTY, "refund");
        active = true;
      } else if (row.logLine.event === LogEvent.SPELL_AURA_REFRESH) {
        active = true;
      }
    }
    return [...events.values()].sort((a, b) => a.atMs - b.atMs);
  };
  const indexed = build(presses, receipts, unit.auraEvents);
  return (end: number, beforeLine?: number) => {
    const seen = (row: Row) => row.timestamp <= end &&
      (row.logLine.lineIndex == null || row.logLine.lineIndex < beforeLine!);
    const events = beforeLine === undefined ? indexed :
      build(presses.filter(seen), receipts.filter(seen), unit.auraEvents.filter(seen));
    return events.filter((e) => e.visibleAtMs! <= end);
  };
}
