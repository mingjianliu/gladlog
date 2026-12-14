import type { IAdvancedAction, ICombatUnit } from "@gladlog/parser-compat";

import { getSortedAdvancedActions } from "./advancedActions";
import { getUnitPositionAtTime } from "./losAnalysis";
import {
  INTERP_MAX_GAP_MS,
  MAX_INTERPOLATION_SPAN_MS,
} from "./positionSampling";

type Point = [number, number];
type Anchor = { ms: number; line: number | null };
type Method = "past" | "nearest" | "interpolated";

export type PositionSampleEvidence = {
  state: "fresh" | "stale" | "missing";
  method: Method | null;
  sampleMs: number | null;
  sampleLine: number | null;
  ageMs: number | null;
  samples: Anchor[];
  point: Point | null;
};

function usable(x: number, y: number): Point | null {
  return Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0)
    ? [x, y]
    : null;
}

function rowPoint(row: IAdvancedAction | undefined): Point | null {
  return row
    ? usable(row.advancedActorPositionX, row.advancedActorPositionY)
    : null;
}

function evidence(
  atMs: number,
  method: Method,
  sample: IAdvancedAction | undefined,
  point: Point | null,
  rows = sample ? [sample] : [],
): PositionSampleEvidence {
  const ageMs = sample ? Math.abs(atMs - sample.timestamp) : null;
  const state =
    !point || ageMs === null
      ? "missing"
      : ageMs > INTERP_MAX_GAP_MS
        ? "stale"
        : "fresh";
  return {
    state,
    method: sample ? method : null,
    sampleMs: sample?.timestamp ?? null,
    sampleLine: sample?.logLine.lineIndex ?? null,
    ageMs,
    samples: rows.map((r) => ({
      ms: r.timestamp,
      line: r.logLine.lineIndex ?? null,
    })),
    point: state === "fresh" ? point : null,
  };
}

export function pastPositionAt(
  atMs: number,
  sample: IAdvancedAction | undefined,
) {
  return evidence(atMs, "past", sample, rowPoint(sample));
}

export function makeReviewPosition(unit: ICombatUnit) {
  const rows = getSortedAdvancedActions(unit).filter(
    (row) => row.advancedActorId === unit.id,
  );
  const sampledUnit = { ...unit, advancedActions: rows };
  return (ms: number) => {
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid]!.timestamp <= ms) lo = mid + 1;
      else hi = mid;
    }
    const past = rows[lo - 1];
    const next = rows[lo];
    // The raw reader keeps the first row at its nearest millisecond. The
    // interpolation bracket uses the last row at or before the query.
    let first = lo - 1;
    while (past && first > 0 && rows[first - 1]!.timestamp === past.timestamp)
      first--;
    const pastIsNearest =
      past && (!next || ms - past.timestamp <= next.timestamp - ms);
    const nearestRaw = pastIsNearest ? rows[first] : next;
    const raw = evidence(ms, "nearest", nearestRaw, rowPoint(nearestRaw));
    if (!past || !next || past.timestamp === ms)
      return { raw, selected: evidence(ms, "past", past, rowPoint(past)) };
    // Cite the nearest endpoint of this reading. The raw reader may have
    // picked an earlier row at the same millisecond that was not interpolated.
    const near = pastIsNearest ? past : next;
    if (next.timestamp - past.timestamp > MAX_INTERPOLATION_SPAN_MS) {
      return { raw, selected: evidence(ms, "nearest", near, rowPoint(near)) };
    }
    const point =
      rowPoint(past) && rowPoint(next)
        ? getUnitPositionAtTime(sampledUnit, ms, INTERP_MAX_GAP_MS)
        : null;
    return {
      raw,
      selected: evidence(
        ms,
        "interpolated",
        near,
        point ? usable(point.x, point.y) : null,
        [past, next],
      ),
    };
  };
}
