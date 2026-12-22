// Offline observations only. Neither net change identifies a price or an input.
import { COPY_CAST_IDS } from "@gladlog/analysis/src/utils/castPress";
import { GAP_CLOSER_SPELL_IDS } from "@gladlog/analysis/src/utils/gapClosers";
import { GCD_FLOOR_MS } from "@gladlog/analysis/src/utils/pressRow";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { parseLine } from "@gladlog/parser";
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import { compressedSpendEvidence } from "./actionGcd";
import { paymentBarrier, validPool } from "./paymentReadings";
import { rapidPair } from "./refusalRapid";

type Cast = ICombatUnit["spellCastEvents"][number];
type Raw = NonNullable<ReturnType<typeof parseLine>>;

function observation(rows: Raw[], offset: number, cast: Cast, type: number, until: number) {
  const row = rows[offset];
  const costs = row.castCosts?.filter(c => c.cost > 0);
  if (row.eventName !== "SPELL_CAST_SUCCESS" || row.timestamp !== cast.timestamp ||
      row.params[0] !== cast.srcUnitId || row.params[4] !== cast.destUnitId ||
      row.params[8] !== cast.spellId || costs?.length !== 1 || costs[0].powerType !== type ||
      costs[0].cost !== cast.powerCosts?.find(c => c.cost > 0)?.cost) return;
  const actor = cast.srcUnitId;
  const pools = (r: Raw) => r.advanced?.actorGuid === actor
    ? r.advanced.powers.filter(p => p.powerType === type) : [];
  const initial = pools(row);
  if (initial.length !== 1) return;
  const { current: before, max } = initial[0];
  const lineIndex = cast.logLine.lineIndex!;
  const ms = row.timestamp;
  // A change or payment in this tick is ambiguous on either side of
  // the success, even if the success row itself shows the old balance.
  for (let j = offset - 1; j >= 0 && rows[j].timestamp === ms; j--) {
    if (paymentBarrier(rows[j]) === actor || pools(rows[j]).some(p => p.current !== before)) return;
  }
  let sample;
  for (let j = offset + 1; j < rows.length; j++) {
    const next = rows[j];
    if (sample && next.timestamp > sample.sampleMs) break;
    if (next.timestamp >= until || next.timestamp - ms > 150 || paymentBarrier(next) === actor) return;
    const readings = pools(next);
    if (!readings.length) continue;
    const pool = readings[0];
    if (next.timestamp === ms) {
      if (pool.current !== before) return;
      continue;
    }
    if (pool.current >= before || (sample && sample.after !== pool.current)) return;
    sample ??= { lineIndex, ms, sampleLineIndex: lineIndex + j - offset, sampleMs: next.timestamp,
      before, after: pool.current, net: before - pool.current };
  }
  if (sample) return { max, sample };
}

export function rapidResourceDrops(
  combat: Pick<AtomicArenaCombat, "startTime" | "units" | "rawLines">,
  unit: ICombatUnit, manual: Cast[], second: Cast, ms: number, cutoff?: number,
) {
  const lines = combat.rawLines;
  const id = second.spellId;
  if (!lines || !/^[1-9][0-9]*$/.test(id) || COPY_CAST_IDS.has(id) ||
      GAP_CLOSER_SPELL_IDS.has(id)) return;
  if (cutoff == null || !Number.isSafeInteger(cutoff) || cutoff > lines.length) return;
  const pair = rapidPair(true, unit, manual, second, ms, cutoff);
  if (!pair) return;
  const { first, a, b, index } = pair;
  const target = combat.units[first.destUnitId];
  const type = first.powerCosts?.find(c => c.cost > 0)?.type;
  if (!target || target.id !== first.destUnitId || type == null || !Number.isSafeInteger(type) ||
      type < 0 || second.timestamp - first.timestamp < GCD_FLOOR_MS) return;

  // Reject a clock reversal anywhere between the first success and this
  // refusal, even outside the two short observation windows.
  let start = a;
  while (start > 0) {
    const prior = lines[start - 1] && parseLine(lines[start - 1]);
    if (!prior || !Number.isFinite(prior.timestamp) || prior.timestamp > first.timestamp) return;
    if (prior.timestamp < first.timestamp) break;
    start--;
  }
  const rows: Raw[] = [];
  let capacity: number | undefined;
  let previous = first.timestamp;
  for (let i = start; i < index; i++) {
    const row = lines[i] && parseLine(lines[i]);
    if (!row || !Number.isFinite(row.timestamp) || row.timestamp < previous || row.timestamp > ms) return;
    previous = row.timestamp;
    if ((row.eventName === "UNIT_DIED" || row.eventName === "UNIT_DESTROYED" ||
        row.eventName === "SPELL_RESURRECT") && [unit.id, target.id].includes(row.params[4])) return;
    if (row.eventName === "SPELL_CAST_SUCCESS" && row.params[0] === unit.id &&
        row.params[8] === id && i !== a && i !== b && row.timestamp - second.timestamp < GCD_FLOOR_MS) return;
    if (row.advanced?.actorGuid === unit.id) {
      const pools = row.advanced.powers.filter(p => p.powerType === type);
      if (!(row.advanced.hp > 0) || pools.length > 1 ||
          pools.some(p => !validPool(p) || (capacity != null && p.max !== capacity))) return;
      capacity ??= pools[0]?.max;
    }
    rows.push(row);
  }
  const one = observation(rows, a - start, first, type, second.timestamp);
  const two = observation(rows, b - start, second, type, ms);
  if (!one || !two || one.max !== two.max) return;

  const visible = (e: Cast | ICombatUnit["auraEvents"][number]) =>
    e.logLine.lineIndex != null && e.logLine.lineIndex < index && e.logLine.timestamp <= ms && e.timestamp <= ms;
  for (const holder of new Set([unit, target])) {
    const auraEvents = holder.auraEvents.filter(visible);
    const prefix = { id: holder.id, auraEvents };
    const anchors = [first.timestamp, one.sample.sampleMs, second.timestamp, two.sample.sampleMs];
    if (anchors.some(t => isResyncBatchAt(prefix, t)) ||
        auraEvents.some(e => e.logLine.timestamp >= first.timestamp - RESYNC_BATCH_SPAN_MS &&
          isResyncBatchAt(prefix, e.logLine.timestamp))) return;
  }
  const spellCastEvents = unit.spellCastEvents.filter(visible);
  if (spellCastEvents.some(e => e.srcUnitId === unit.id && e.spellId === id &&
      e.logLine.event === "SPELL_CAST_SUCCESS" && e.logLine.lineIndex! < a &&
      first.timestamp - e.logLine.timestamp < GCD_FLOOR_MS)) return;
  const compressed = compressedSpendEvidence({ ...unit, spellCastEvents }, combat.startTime);
  if (compressed(first.timestamp, ms) || compressed(second.timestamp, ms)) return;
  return { target: target.id, type, max: one.max, first: one.sample, second: two.sample };
}
