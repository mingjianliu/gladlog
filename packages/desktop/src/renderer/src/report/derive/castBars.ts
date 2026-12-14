import {
  castBarOutcomesOf,
  castCompletionTimes,
  interveningCastPress,
  JUKE_LOOKBACK_MS,
  type RawStreams,
} from "@gladlog/analysis";

import { toLegacySafe } from "./legacySource";
import type { ReportSource } from "./types";

/** Fallback duration (ms) for a cast bar with no matching end event -- arena
 * casts almost never exceed 4s. */
export const CAST_BAR_MAX_MS = JUKE_LOOKBACK_MS;
/** start->success pairing window (ms): beyond this they are treated as
 * unrelated (disconnect / missing event). */
const PAIR_WINDOW_MS = 12_000;
interface CastBar {
  unitId: string;
  spellId: number;
  spellName: string;
  fromMs: number;
  toMs: number;
  /** completed = closed by a SUCCESS of the same spell; cut = interrupted /
   * cancelled / replaced by another cast (no SUCCESS). */
  outcome: "completed" | "cut";
  refusal?: string;
}

/**
 * Real cast bars (#11b full version, once parser castStarts landed):
 * An observed SPELL_INTERRUPT ends the bar at its own timestamp. Other
 * bars retain the SUCCESS pairing and the display limit for an open bar.
 * Instant casts have no CAST_START and naturally produce no bar. Old archived
 * docs lack the castStarts field -> empty array.
 */
export function deriveCastBars(
  source: ReportSource,
  unitId: string,
  rawStreams?: RawStreams,
): CastBar[] {
  const u = source.units[unitId] as
    | {
        actionsIn?: Array<{ eventName: string }>;
        casts?: Array<{
          timestamp: number;
          spellId: number;
          lineIndex?: number;
        }>;
        castStarts?: Array<{
          timestamp: number;
          spellId: number;
          spellName: string;
          lineIndex?: number;
        }>;
      }
    | undefined;
  const starts = u?.castStarts ?? [];
  if (starts.length === 0) return [];
  const failed = rawStreams?.available
    ? rawStreams.castFailed.filter((row) => row.unitGuid === unitId)
    : [];
  const keyOf = (id: string | number, ms: number, line?: number) =>
    `${id}:${ms}:${line ?? ""}`;
  const closed = new Map<string, { toMs: number; refusal?: string }>();
  if (
    failed.length ||
    u?.actionsIn?.some((e) => e.eventName === "SPELL_INTERRUPT")
  ) {
    const combat = toLegacySafe(source);
    const unit = combat.units[unitId];
    if (unit) {
      const keys = new Set<string>();
      const ambiguous = new Set<string>();
      for (const start of starts) {
        const key = keyOf(start.spellId, start.timestamp, start.lineIndex);
        if (keys.has(key)) ambiguous.add(key);
        keys.add(key);
      }
      for (const bar of castBarOutcomesOf({
        unit,
        startMs: combat.startTime,
        failed,
      })) {
        const { end } = bar;
        if (end.kind === "none" || end.kind === "completed") continue;
        const fromMs = combat.startTime + Math.round(bar.t * 1000);
        const key = keyOf(bar.id, fromMs, bar.line);
        if (ambiguous.has(key)) continue;
        closed.set(key, {
          toMs: combat.startTime + Math.round(end.atS * 1000),
          ...(end.kind === "refused" ? { refusal: end.row.reason } : {}),
        });
      }
    }
  }
  const completions = castCompletionTimes(
    starts,
    u?.casts ?? [],
    PAIR_WINDOW_MS,
  );
  const bars: CastBar[] = [];
  const endMs = source.endTime ?? Infinity;
  for (let i = 0; i < starts.length; i++) {
    const st = starts[i]!;
    if (st.timestamp >= endMs) continue;
    const observedEnd = closed.get(
      keyOf(st.spellId, st.timestamp, st.lineIndex),
    );
    if (observedEnd) {
      bars.push({
        unitId,
        spellId: st.spellId,
        spellName: st.spellName,
        fromMs: st.timestamp,
        toMs: Math.min(observedEnd.toMs, endMs),
        outcome: "cut",
        ...(observedEnd.refusal ? { refusal: observedEnd.refusal } : {}),
      });
      continue;
    }
    const next = starts[i + 1];
    const nextStartT = next?.timestamp ?? Infinity;
    const matched = completions[i];
    const intervening =
      matched !== undefined && matched > st.timestamp + CAST_BAR_MAX_MS
        ? toLegacySafe(source).units[unitId]
        : undefined;
    const press =
      intervening && matched !== undefined
        ? interveningCastPress(intervening, st.timestamp, matched)
        : undefined;
    const success = press === undefined ? matched : undefined;
    // The end of the match ends every cast: the fallback duration for a bar
    // with no SUCCESS must not cross endTime, or the replay's final moment
    // shows a bar that "never finishes" (reported by the user from real use).
    const cap = Math.min(
      nextStartT,
      st.timestamp + CAST_BAR_MAX_MS,
      endMs,
      press ?? Infinity,
    );
    bars.push({
      unitId,
      spellId: st.spellId,
      spellName: st.spellName,
      fromMs: st.timestamp,
      toMs: success ?? cap,
      outcome: success !== undefined ? "completed" : "cut",
    });
  }
  return bars;
}

/** The unit's in-progress cast at playback clock t (null if none). */
export function castBarAt(bars: CastBar[], tMs: number): CastBar | null {
  for (const b of bars) {
    if (tMs >= b.fromMs && tMs < b.toMs) return b;
  }
  return null;
}
