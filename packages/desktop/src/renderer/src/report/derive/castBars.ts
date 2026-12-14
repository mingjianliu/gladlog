import {
  CAST_QUEUE_TOLERANCE_MS,
  castBarOutcomesOf,
  type RawStreams,
} from "@gladlog/analysis";

import { toLegacySafe } from "./legacySource";
import type { ReportSource } from "./types";

/** Fallback duration (ms) for a cast bar with no matching end event -- arena
 * casts almost never exceed 4s. */
export const CAST_BAR_MAX_MS = 4_000;
/** start->success pairing window (ms): beyond this they are treated as
 * unrelated (disconnect / missing event). */
const PAIR_WINDOW_MS = 12_000;
/** Spell-queue tolerance (ms): the next ability's CAST_START often lands in the
 * log before this cast's SUCCESS (client-side queuing), so a SUCCESS may follow
 * the next start by this much and still count as completing this cast.
 * A/B over 10 user matches on 2026-07-25: 10 falsely-cut bars fixed, 0
 * regressions; the more aggressive variant ("constrain by the next start of the
 * same spell + fall back to same name") fixed 8 but broke 42 (SUCCESSes from
 * proc'd instant casts get mispaired) and was rejected.
 *
 * The number lives in analysis (`kickAudit.ts` → `CAST_QUEUE_TOLERANCE_MS`):
 * the kick audit's juke test bounds a cast's completion by the same rule, so
 * a bar drawn as "cut" here and a kick called "juked" there are one fact
 * (triage 2026-09-29, kick-priority F-B1). */
const QUEUE_TOLERANCE_MS = CAST_QUEUE_TOLERANCE_MS;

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
  const successes = [...(u?.casts ?? [])].sort(
    (a, b) =>
      a.timestamp - b.timestamp || (a.lineIndex ?? 0) - (b.lineIndex ?? 0),
  );
  // row order inside one ms: the log line when both rows carry it, else a
  // same-ms SUCCESS stays with the earlier bar (codex 20-F19-02: a Lightning
  // Bolt SUCCESS logged just before the next Bolt's START closes the first)
  const loggedAfter = (
    c: (typeof successes)[number],
    st: (typeof starts)[number],
  ): boolean =>
    c.timestamp !== st.timestamp
      ? c.timestamp > st.timestamp
      : c.lineIndex !== undefined && st.lineIndex !== undefined
        ? c.lineIndex > st.lineIndex
        : false;

  const bars: CastBar[] = [];
  const endMs = source.endTime ?? Infinity;
  // a SUCCESS closes one bar only (codex R6C-02 #4: a Lightning Bolt
  // SUCCESS logged just before the next START of the same ms also closed
  // that new bar at zero length)
  const used = new Set<(typeof successes)[number]>();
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
    const success = successes.find(
      (c) =>
        !used.has(c) &&
        c.spellId === st.spellId &&
        c.timestamp >= st.timestamp &&
        c.timestamp <= st.timestamp + PAIR_WINDOW_MS &&
        c.timestamp <= nextStartT + QUEUE_TOLERANCE_MS &&
        // the next bar of the same spell owns a SUCCESS logged after its own
        // start (codex R6C-02 #4: a kicked Healing Wave paired with the next
        // Healing Wave's SUCCESS 10.4 s later)
        !(next && next.spellId === st.spellId && loggedAfter(c, next)),
    );
    if (success) used.add(success);
    // The end of the match ends every cast: the fallback duration for a bar
    // with no SUCCESS must not cross endTime, or the replay's final moment
    // shows a bar that "never finishes" (reported by the user from real use).
    const cap = Math.min(nextStartT, st.timestamp + CAST_BAR_MAX_MS, endMs);
    bars.push({
      unitId,
      spellId: st.spellId,
      spellName: st.spellName,
      fromMs: st.timestamp,
      toMs: success?.timestamp ?? cap,
      outcome: success ? "completed" : "cut",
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
