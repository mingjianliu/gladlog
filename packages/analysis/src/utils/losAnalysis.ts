import { ICombatUnit } from "@gladlog/parser-compat";

import { ArenaObstacle, arenaObstacles } from "../data/arenaGeometry";
import { firstSampleAfter, nearestFirstSample } from "./binarySearch";
import {
  INTERP_MAX_GAP_MS,
  LOS_SWEEP_GAP_MS,
  LOS_SWEEP_SLACK_S,
  MAX_INTERPOLATION_SPAN_MS,
} from "./positionSampling";

// ---------------------------------------------------------------------------
// Position interpolation
// ---------------------------------------------------------------------------

export interface IPosition {
  x: number;
  y: number;
}

const timeOrderedCache = new WeakMap<object, { len: number; ok: boolean }>();
/** Whether a sample stream never steps back in time (checked once per array,
 * again when its length changes). */
function isTimeOrdered(actions: ReadonlyArray<{ timestamp: number }>): boolean {
  const hit = timeOrderedCache.get(actions);
  if (hit && hit.len === actions.length) return hit.ok;
  let ok = true;
  for (let i = 1; i < actions.length; i++)
    // `!(a <= b)` so a NaN timestamp reads as unordered
    if (!(actions[i - 1].timestamp <= actions[i].timestamp)) {
      ok = false;
      break;
    }
  timeOrderedCache.set(actions, { len: actions.length, ok });
  return ok;
}

/**
 * Interpolate a unit's game position at a given absolute timestamp (ms).
 * Returns null when advanced logging is absent or the timestamp is outside
 * the unit's advancedActions range.
 *
 * Position snapshots are event-driven (damage taken, heals received, casts),
 * so an idle unit (drinking, stealthed, out of combat) produces none — the
 * straight line interpolated across such a gap is fabricated, not observed.
 * Pass `maxGapMs` to return null when the query time is further than maxGapMs
 * from the NEAREST recorded snapshot (also past the last snapshot). A guarded
 * read between two snapshots further apart than `MAX_INTERPOLATION_SPAN_MS`
 * takes the nearer snapshot, not the straight line: the line stands for
 * movement the log never showed, and near the edge of a long span it can be
 * far from both the unit's real spot and the nearer sample (T280: a rogue's
 * 7.2 s stealth span put a Sap 33.7 yd from its caster; the sample 1.2 s
 * later says 19.7). The guard only accepts or refuses — the value at an
 * instant never depends on it, so a looser guard reads every instant a
 * stricter one does, at the same point (positioningScan's TRAINED gate leans
 * on this).
 * Omitted = legacy behavior: interpolate any gap, hold the last position forever.
 */
export function getUnitPositionAtTime(
  unit: ICombatUnit,
  timestampMs: number,
  maxGapMs?: number,
): IPosition | null {
  const actions = unit.advancedActions;
  if (actions.length === 0) return null;

  // NaN cannot bracket a sample. Passing it to the upper bound would
  // select index zero and leave no preceding row to interpolate from.
  if (Number.isNaN(timestampMs) || timestampMs < actions[0].timestamp) return null;
  // After last recorded action — use last known position (until maxGapMs elapses)
  if (timestampMs >= actions[actions.length - 1].timestamp) {
    const last = actions[actions.length - 1];
    if (maxGapMs !== undefined && timestampMs - last.timestamp > maxGapMs)
      return null;
    return { x: last.advancedActorPositionX, y: last.advancedActorPositionY };
  }

  // The bracketing pair is the FIRST i with actions[i] <= t < actions[i+1].
  // On a time-ordered stream that is the pair ending at the first sample
  // past t, found by bisection (T81: this scan was 2.2 s of self time in the
  // ×12 report render); a stream with a sample out of order keeps the scan.
  const start = isTimeOrdered(actions)
    ? firstSampleAfter(actions, timestampMs) - 1
    : 0;
  for (let i = start; i < actions.length - 1; i++) {
    const curr = actions[i];
    const next = actions[i + 1];
    if (curr.timestamp <= timestampMs && next.timestamp > timestampMs) {
      if (maxGapMs !== undefined) {
        const sincePrev = timestampMs - curr.timestamp;
        const toNext = next.timestamp - timestampMs;
        if (Math.min(sincePrev, toNext) > maxGapMs) return null;
        if (next.timestamp - curr.timestamp > MAX_INTERPOLATION_SPAN_MS) {
          const near = sincePrev <= toNext ? curr : next;
          return {
            x: near.advancedActorPositionX,
            y: near.advancedActorPositionY,
          };
        }
      }
      const t =
        (timestampMs - curr.timestamp) / (next.timestamp - curr.timestamp);
      return {
        x:
          curr.advancedActorPositionX +
          (next.advancedActorPositionX - curr.advancedActorPositionX) * t,
        y:
          curr.advancedActorPositionY +
          (next.advancedActorPositionY - curr.advancedActorPositionY) * t,
      };
    }
  }

  return null;
}

/**
 * How far apart the two samples are that `getUnitPositionAtTime` reads
 * `timestampMs` between: 0 on a sample, the time since the last sample past
 * the end, null where it has no position. The position there is a straight
 * line across that span — over a long one (an idle unit, a charge, a
 * teleport) it is a guess, and a fact that prints a distance off it has to
 * say so (kick-eaten `sourceDistYd`, re-eval 2026-10-08 F07: eb8041ce printed
 * `sourceDistYd=1.3` across two samples 7.8 s and 36 yd apart).
 */
export function positionSampleSpanMs(
  unit: ICombatUnit,
  timestampMs: number,
): number | null {
  const actions = unit.advancedActions;
  if (actions.length === 0 || timestampMs < actions[0].timestamp) return null;
  const last = actions[actions.length - 1];
  if (timestampMs >= last.timestamp) return timestampMs - last.timestamp;
  for (let i = 0; i < actions.length - 1; i++) {
    const curr = actions[i];
    const next = actions[i + 1];
    if (curr.timestamp <= timestampMs && next.timestamp > timestampMs)
      return curr.timestamp === timestampMs
        ? 0
        : next.timestamp - curr.timestamp;
  }
  return null;
}

/**
 * Where in time the sample lies that a guarded position read at the instant
 * takes across a span of the log with no position between (over
 * `MAX_INTERPOLATION_SPAN_MS`): the nearer sample's timestamp minus the
 * instant — negative for the sample before, positive for the one after; a
 * spot the unit held then, not one it was seen at at the instant. 0 where the
 * read is on a sample or a straight line across a shorter span, and outside
 * the unit's samples (T280). The bracket and the tie are the ones
 * `getUnitPositionAtTime` reads.
 */
export function longSpanSampleOffsetMs(
  unit: ICombatUnit,
  timestampMs: number,
): number {
  return longSpanNearerSample(unit, timestampMs)?.offsetMs ?? 0;
}

/**
 * The speed (yards per second) the log shows the unit moving at into the
 * nearer sample of `longSpanSampleOffsetMs`'s read, from that sample's other
 * neighbour when it lies within `INTERP_MAX_GAP_MS` — the unit's own pace
 * then (a mount, a sprint), not a table of speed buffs. 0 where the read is
 * not across a long span or the neighbour is further (T280, codex
 * 85-tk-L3-T280-1e #1: 285aa6d2 r2 1:42, a holder on Divine Steed 2.09 yd in
 * the 161 ms before its sample).
 */
export function longSpanSampleSpeedYdS(
  unit: ICombatUnit,
  timestampMs: number,
): number {
  const near = longSpanNearerSample(unit, timestampMs);
  if (!near) return 0;
  const actions = unit.advancedActions;
  const a = actions[near.index];
  // past the rows a millisecond logs twice (285aa6d2 r2 1:42)
  const step = near.offsetMs <= 0 ? -1 : 1;
  let j = near.index + step;
  while (actions[j] && actions[j].timestamp === a.timestamp) j += step;
  const b = actions[j];
  if (!b) return 0;
  const dt = Math.abs(a.timestamp - b.timestamp);
  if (!(dt > 0) || dt > INTERP_MAX_GAP_MS) return 0;
  const d = Math.hypot(
    a.advancedActorPositionX - b.advancedActorPositionX,
    a.advancedActorPositionY - b.advancedActorPositionY,
  );
  return (d * 1000) / dt;
}

function longSpanNearerSample(
  unit: ICombatUnit,
  timestampMs: number,
): { index: number; offsetMs: number } | null {
  const actions = unit.advancedActions;
  if (
    actions.length === 0 ||
    !(timestampMs >= actions[0].timestamp) ||
    timestampMs >= actions[actions.length - 1].timestamp
  )
    return null;
  // the bracket `getUnitPositionAtTime` reads (codex 85-tk-L3-T280-1b #3)
  const start = isTimeOrdered(actions)
    ? firstSampleAfter(actions, timestampMs) - 1
    : 0;
  for (let i = Math.max(start, 0); i < actions.length - 1; i++) {
    const curr = actions[i];
    const next = actions[i + 1];
    if (curr.timestamp <= timestampMs && next.timestamp > timestampMs) {
      if (next.timestamp - curr.timestamp <= MAX_INTERPOLATION_SPAN_MS)
        return null;
      const sincePrev = timestampMs - curr.timestamp;
      const toNext = next.timestamp - timestampMs;
      return sincePrev <= toNext
        ? { index: i, offsetMs: -sincePrev }
        : { index: i + 1, offsetMs: toNext };
    }
  }
  return null;
}

/**
 * Nearest RAW sampled position within `maxGapMs` of the instant — no interpolation.
 * Line-of-sight is a topological predicate: an interpolated point between two
 * real samples can sit on the wrong side of a pillar edge that neither real
 * position crossed (2026-07-14 audit: a "go break LoS" suggestion fired at an
 * interpolated in-LoS point while every raw sample was pillar-blocked). Use this
 * for LoS decisions; keep getUnitPositionAtTime for continuous quantities
 * (distance), where interpolation is sound.
 */
export function getUnitRawPositionAtTime(
  unit: ICombatUnit,
  timestampMs: number,
  maxGapMs: number,
): IPosition | null {
  const actions = unit.advancedActions;
  if (actions.length === 0) return null;
  if (isTimeOrdered(actions) && Number.isFinite(timestampMs)) {
    const sample = nearestFirstSample(actions, timestampMs);
    if (!sample || Math.abs(sample.timestamp - timestampMs) > maxGapMs) return null;
    return { x: sample.advancedActorPositionX, y: sample.advancedActorPositionY };
  }
  // Keep the historical scan for malformed streams where bisection is invalid.
  let best: (typeof actions)[number] | null = null;
  let bestDt = Infinity;
  for (const a of actions) {
    const dt = Math.abs(a.timestamp - timestampMs);
    if (dt < bestDt) {
      bestDt = dt;
      best = a;
    }
    if (a.timestamp > timestampMs && dt > bestDt) break; // sorted — past the minimum
  }
  if (!best || bestDt > maxGapMs) return null;
  return { x: best.advancedActorPositionX, y: best.advancedActorPositionY };
}

/**
 * Line of sight between two units at an instant, read on their nearest RAW
 * samples (`getUnitRawPositionAtTime`) — the topological contract above.
 * null = unknown (no raw sample pair within `maxGapMs`, or `hasLineOfSight`
 * has no answer: an unmapped arena, a unit on an elevated structure); readers
 * treat only `false` as disproven. One of the two readings behind
 * `losBlockedOnBothReadings` / `losBlockedOnEitherReading`; since pipeline
 * T635 (ruling R189) no product reader reads it alone — until then
 * `enemyTargetReaches`, `ccReachAt` and `canReachTargetAt` did.
 */
export function rawLineOfSightAt(
  zoneId: string,
  a: ICombatUnit,
  b: ICombatUnit,
  timestampMs: number,
  maxGapMs: number,
): boolean | null {
  const aRaw = getUnitRawPositionAtTime(a, timestampMs, maxGapMs);
  const bRaw = getUnitRawPositionAtTime(b, timestampMs, maxGapMs);
  if (!aRaw || !bRaw) return null;
  return hasLineOfSight(zoneId, aRaw, bRaw);
}

/**
 * Whether line of sight between two units at an instant is blocked on BOTH
 * readings — their nearest raw samples (`rawLineOfSightAt`) and the points
 * interpolated at the instant (`getUnitPositionAtTime`), each within
 * `maxGapMs`. true = both say blocked; false = either says in sight; null =
 * neither says in sight and one has no answer. The reading behind a claim
 * that something was line-of-sight blocked — the `, LoS blocked` of a
 * `[CC ON TEAM]` line (user ruling R70, 2026-11-18): with samples 0.1–1 s
 * apart on a moving unit either single reading can sit on the wrong side of
 * a pillar edge (605: the interpolated point alone called 9 landed controls
 * blocked, the raw pair alone 6 others, two of them controls that need
 * sight to land), so the claim is made only where the two agree. Its gate
 * (`scan5/t172`) calls this function.
 */
export function losBlockedOnBothReadings(
  zoneId: string,
  a: ICombatUnit,
  b: ICombatUnit,
  timestampMs: number,
  maxGapMs: number,
): boolean | null {
  const { raw, interpolated } = losTwoReadings(
    zoneId,
    a,
    b,
    timestampMs,
    maxGapMs,
  );
  return bothLineOfSightReadingsBlocked(raw, interpolated);
}

function bothLineOfSightReadingsBlocked(
  raw: boolean | null,
  interpolated: boolean | null,
): boolean | null {
  if (raw === true || interpolated === true) return false;
  return raw === false && interpolated === false ? true : null;
}

/**
 * Whether line of sight between two units at an instant is blocked on
 * EITHER reading (the same two as above). true = one of them says blocked;
 * false = both say in sight; null = neither says blocked and one has no
 * answer. The reading behind a claim that needs sight — the death trace's
 * "a teammate had <external> available" (user ruling R72, 2026-11-18:
 * whichever side is the assertion needs both readings in support; 605: a
 * healer passing a pillar edge 21 yd from a dying teammate, blocked on the
 * raw pair 327 ms before the death, in sight on the point interpolated to
 * it). Its scan (`scan5/t172`) calls this function.
 */
export function losBlockedOnEitherReading(
  zoneId: string,
  a: ICombatUnit,
  b: ICombatUnit,
  timestampMs: number,
  maxGapMs: number,
): boolean | null {
  const { raw, interpolated } = losTwoReadings(
    zoneId,
    a,
    b,
    timestampMs,
    maxGapMs,
  );
  if (raw === false || interpolated === false) return true;
  return raw === true && interpolated === true ? false : null;
}

/** The two readings of one unit-to-unit line of sight at an instant: the
 * nearest raw samples and the interpolated points, each within `maxGapMs`. */
function losTwoReadings(
  zoneId: string,
  a: ICombatUnit,
  b: ICombatUnit,
  timestampMs: number,
  maxGapMs: number,
): { raw: boolean | null; interpolated: boolean | null } {
  const aAt = getUnitPositionAtTime(a, timestampMs, maxGapMs);
  const bAt = getUnitPositionAtTime(b, timestampMs, maxGapMs);
  return {
    raw: rawLineOfSightAt(zoneId, a, b, timestampMs, maxGapMs),
    interpolated: aAt && bAt ? hasLineOfSight(zoneId, aAt, bAt) : null,
  };
}

/**
 * Whether two units were in line of sight around an anchor second — the LoS
 * sweep of `[HEALER EXPOSURE]` (`IN LoS:` / `Pillar-blocked:`) and of its
 * gate (`positioningScan` G5), one function for both: the whole seconds
 * within `LOS_SWEEP_SLACK_S` of `flooredMs` (the rendered second), each read
 * on the two units' nearest RAW samples within `LOS_SWEEP_GAP_MS` — the
 * topological contract above (pipeline T38, GH #141 item 4 / #148 item 6b:
 * the sweep read interpolated points, which can sit inside a pillar neither
 * sample is behind, or in the open between two samples both behind one).
 * Since pipeline T635 (user ruling R189, 2026-12-08) each swept second is
 * read on BOTH readings (`losBlockedOnEitherReading` /
 * `losBlockedOnBothReadings`, R70 / R72): a second supports "in
 * sight" only when neither reading says blocked, and "blocked" only when
 * both do.
 * true = some swept second with a raw sample pair has neither reading
 * blocked (unmapped geometry counts as in sight); false = every such second
 * is blocked on both readings; null = no swept second has a sample pair;
 * "disputed" = the two readings disagree on a second and no second is clear
 * on both — neither side is supported, so `[HEALER EXPOSURE]` leaves the
 * enemy off the line and the gate flags a claim that names it.
 */
export function losSweepInSight(
  zoneId: string,
  a: ICombatUnit,
  b: ICombatUnit,
  flooredMs: number,
): boolean | null | "disputed" {
  let sawAny = false;
  let disagreed = false;
  for (let dt = -LOS_SWEEP_SLACK_S; dt <= LOS_SWEEP_SLACK_S; dt++) {
    const ts = flooredMs + dt * 1000;
    const pa = getUnitRawPositionAtTime(a, ts, LOS_SWEEP_GAP_MS);
    const pb = getUnitRawPositionAtTime(b, ts, LOS_SWEEP_GAP_MS);
    if (!pa || !pb) continue;
    sawAny = true;
    if (losBlockedOnEitherReading(zoneId, a, b, ts, LOS_SWEEP_GAP_MS) !== true)
      return true;
    if (losBlockedOnBothReadings(zoneId, a, b, ts, LOS_SWEEP_GAP_MS) !== true)
      disagreed = true;
  }
  return !sawAny ? null : disagreed ? "disputed" : false;
}

// ---------------------------------------------------------------------------
// 2D geometry helpers
// ---------------------------------------------------------------------------

/** Check if line segment AB intersects a circle with center C and radius r. */
function segmentIntersectsCircle(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  r: number,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const fx = ax - cx;
  const fy = ay - cy;

  const a = dx * dx + dy * dy;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;

  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return false;

  const sqrtD = Math.sqrt(discriminant);
  const t1 = (-b - sqrtD) / (2 * a);
  const t2 = (-b + sqrtD) / (2 * a);

  return (t1 >= 0 && t1 <= 1) || (t2 >= 0 && t2 <= 1) || (t1 < 0 && t2 > 1);
}

/** Check if line segment AB intersects a convex polygon. */
function segmentIntersectsPolygon(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  vertices: [number, number][],
): boolean {
  if (vertices.length < 3) return false;
  const n = vertices.length;
  for (let i = 0; i < n; i++) {
    const [px, py] = vertices[i];
    const [qx, qy] = vertices[(i + 1) % n];
    if (segmentsIntersect(ax, ay, bx, by, px, py, qx, qy)) return true;
  }
  // Check if either endpoint is inside the polygon
  return pointInPolygon(ax, ay, vertices) || pointInPolygon(bx, by, vertices);
}

function cross2D(ux: number, uy: number, vx: number, vy: number): number {
  return ux * vy - uy * vx;
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const d1 = cross2D(dx - cx, dy - cy, ax - cx, ay - cy);
  const d2 = cross2D(dx - cx, dy - cy, bx - cx, by - cy);
  const d3 = cross2D(bx - ax, by - ay, cx - ax, cy - ay);
  const d4 = cross2D(bx - ax, by - ay, dx - ax, dy - ay);

  if (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  ) {
    return true;
  }
  return false;
}

export function pointInPolygon(
  px: number,
  py: number,
  vertices: [number, number][],
): boolean {
  let inside = false;
  const n = vertices.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = vertices[i];
    const [xj, yj] = vertices[j];
    const intersects =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function obstacleBlocksSegment(
  obs: ArenaObstacle,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): boolean {
  if (obs.type === "circle") {
    return segmentIntersectsCircle(ax, ay, bx, by, obs.cx, obs.cy, obs.r);
  } else {
    return segmentIntersectsPolygon(ax, ay, bx, by, obs.vertices);
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Returns true if caster has unobstructed line of sight to target (no arena
 * obstacle intersects the line between them).
 *
 * Returns null when:
 *   - the zoneId has no geometry data (arena not yet mapped), or
 *   - either position is unavailable (no advanced logging), or
 *   - the line crosses an `elevated` structure with a unit inside its
 *     outline and nothing else blocks it (height unknown, GH #83).
 *
 * Note: this is a 2D approximation — Z-axis elevation and pillar overhangs
 * are not modelled. Accurate for standard arena play where players stay on
 * the ground level.
 */
// No arena obstacle fully separates two units this close together — approximate
// minimap-derived geometry that claims otherwise is wrong. 100-game sweep
// (2026-07-07): 142 landed CCs carried "LoS blocked", clustered on Dalaran
// Sewers / Tiger's Peak / Lordaeron / Nokhudon, many at <6yd.
const NEAR_RANGE_LOS_EXEMPT_YARDS = 8;

export function hasLineOfSight(
  zoneId: string,
  casterPos: IPosition,
  targetPos: IPosition,
): boolean | null {
  const obstacles = arenaObstacles[zoneId];
  // Unknown arena or no geometry mapped yet
  if (!obstacles || obstacles.length === 0) return null;

  if (distanceBetween(casterPos, targetPos) < NEAR_RANGE_LOS_EXEMPT_YARDS)
    return true;

  let unknown = false;
  for (const obs of obstacles) {
    if (
      !obstacleBlocksSegment(
        obs,
        casterPos.x,
        casterPos.y,
        targetPos.x,
        targetPos.y,
      )
    )
      continue;
    // A walkable structure with a unit inside its outline: that unit may be
    // on top or at its foot, and the log has no height — unknown, unless
    // another obstacle blocks outright (GH #83).
    if (
      obs.type === "polygon" &&
      obs.elevated &&
      (pointInPolygon(casterPos.x, casterPos.y, obs.vertices) ||
        pointInPolygon(targetPos.x, targetPos.y, obs.vertices))
    ) {
      unknown = true;
      continue;
    }
    return false;
  }
  return unknown ? null : true;
}

export type PositionSampleGap = "missing-position" | "stale-position";

type PointEvidence = { point: IPosition | null; gap?: PositionSampleGap };

export interface PositionReadings {
  raw: PointEvidence;
  selected: PointEvidence;
}

/** The legacy audit's two readings, with its caller's own freshness limits. */
export function sampledPositionReadings(
  unit: ICombatUnit,
  atMs: number,
  selectedMaxGapMs: number,
  rawMaxGapMs: number = selectedMaxGapMs,
): PositionReadings {
  return {
    raw: { point: getUnitRawPositionAtTime(unit, atMs, rawMaxGapMs) },
    selected: { point: getUnitPositionAtTime(unit, atMs, selectedMaxGapMs) },
  };
}

/** Read the same geometry at one instant without choosing a sampling policy. */
export function positionPairEvidence(
  zoneId: string | undefined,
  actor: PositionReadings,
  target: PositionReadings,
  measureDistance: (a: IPosition, b: IPosition) => number = distanceBetween,
) {
  const pair = (a: PointEvidence, b: PointEvidence) => {
    const absent = [a, b].filter((sample) => !sample.point);
    const gap: PositionSampleGap | null = absent.some(
      (sample) => sample.gap !== "stale-position",
    )
      ? "missing-position"
      : absent.length
        ? "stale-position"
        : null;
    return {
      distance: a.point && b.point ? measureDistance(a.point, b.point) : null,
      lineOfSight:
        zoneId && a.point && b.point ? hasLineOfSight(zoneId, a.point, b.point) : null,
      gap,
    };
  };
  const selected = pair(actor.selected, target.selected);
  const raw = pair(actor.raw, target.raw);
  return {
    selected,
    raw,
    blockedOnBoth:
      bothLineOfSightReadingsBlocked(raw.lineOfSight, selected.lineOfSight) === true,
  };
}

/**
 * Convenience: compute distance between two positions in game yards.
 */
export function distanceBetween(a: IPosition, b: IPosition): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function distancePointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t =
    lenSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Distance in yards from a position to the EDGE of the nearest arena obstacle
 * (0 when inside one). Returns null when the zone has no geometry mapped.
 * Powers "a pillar was ~Xyd away" coaching hints on exposure windows.
 */
export function distanceToNearestObstacleEdge(
  zoneId: string,
  pos: IPosition,
): number | null {
  const obstacles = arenaObstacles[zoneId];
  if (!obstacles || obstacles.length === 0) return null;

  let best = Infinity;
  for (const obs of obstacles) {
    let d: number;
    if (obs.type === "circle") {
      d = Math.max(0, Math.hypot(pos.x - obs.cx, pos.y - obs.cy) - obs.r);
    } else if (pointInPolygon(pos.x, pos.y, obs.vertices)) {
      d = 0;
    } else {
      d = Infinity;
      const n = obs.vertices.length;
      for (let i = 0; i < n; i++) {
        const [ax, ay] = obs.vertices[i];
        const [bx, by] = obs.vertices[(i + 1) % n];
        d = Math.min(d, distancePointToSegment(pos.x, pos.y, ax, ay, bx, by));
      }
    }
    best = Math.min(best, d);
  }
  return best;
}

export interface ILosBreakOption {
  /** Distance from the healer to the verified LoS-breaking spot (yards). */
  repositionYards: number;
  /** The exposed enemy that spot pillar-blocks. */
  blocksEnemyName: string;
}

/** F194: nearest spot that VERIFIABLY breaks LoS to at least one of the given enemies —
 * directional, unlike distanceToNearestObstacleEdge (bare geometry that may block nobody).
 * Candidates are sampled just behind each obstacle relative to each enemy and validated
 * with hasLineOfSight, so an emitted option always blocks the named enemy. */
export function nearestLosBreakOption(
  zoneId: string,
  healerPos: IPosition,
  enemies: { name: string; pos: IPosition }[],
): ILosBreakOption | null {
  const obstacles = arenaObstacles[zoneId];
  if (!obstacles || obstacles.length === 0 || enemies.length === 0) return null;

  const MARGIN_YARDS = 2;
  const MAX_EXIT_WALK_YARDS = 50;
  let best: ILosBreakOption | null = null;

  for (const obs of obstacles) {
    // Obstacle center: circle center, or polygon vertex centroid.
    const cx =
      obs.type === "circle"
        ? obs.cx
        : obs.vertices.reduce((s, v) => s + v[0], 0) / obs.vertices.length;
    const cy =
      obs.type === "circle"
        ? obs.cy
        : obs.vertices.reduce((s, v) => s + v[1], 0) / obs.vertices.length;

    for (const enemy of enemies) {
      const dx = cx - enemy.pos.x;
      const dy = cy - enemy.pos.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.5) continue; // enemy standing on the obstacle center — degenerate
      const ux = dx / len;
      const uy = dy / len;

      // Exit distance from the center along (ux, uy): analytic for circles, sampled for polygons.
      let exit: number;
      if (obs.type === "circle") {
        exit = obs.r;
      } else {
        exit = MAX_EXIT_WALK_YARDS;
        for (let t = 0.5; t <= MAX_EXIT_WALK_YARDS; t += 0.5) {
          if (!pointInPolygon(cx + ux * t, cy + uy * t, obs.vertices)) {
            exit = t;
            break;
          }
        }
      }

      const candidate: IPosition = {
        x: cx + ux * (exit + MARGIN_YARDS),
        y: cy + uy * (exit + MARGIN_YARDS),
      };
      // Ground truth: the spot must actually break LoS to this enemy (the near-range
      // exemption inside hasLineOfSight correctly rejects unblockable close threats).
      if (hasLineOfSight(zoneId, candidate, enemy.pos) !== false) continue;

      const yards = distanceBetween(healerPos, candidate);
      if (best === null || yards < best.repositionYards) {
        best = { repositionYards: yards, blocksEnemyName: enemy.name };
      }
    }
  }
  return best;
}
