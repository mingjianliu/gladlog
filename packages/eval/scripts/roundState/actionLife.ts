import { upperBound } from "@gladlog/analysis/src/utils/binarySearch";
import type { vitalTimeline } from "@gladlog/analysis/src/utils/roundState";
import type { ICombatUnit } from "@gladlog/parser-compat";

type Vital = Pick<ReturnType<ReturnType<typeof vitalTimeline>>,
  "dead" | "hp" | "hpEstimate" | "hpHistory" | "sampleMs" | "sampleLine">;
type Point = readonly [string, Vital];

/**
 * A life prerequisite is weaker than an HP reading. An earlier strictly
 * positive own sample can establish continuity under complete incoming
 * damage logging. Do not propagate its percentage, position or resources.
 * Death can lag the zero-HP damage row. A zero alone proves neither a live
 * actor nor a permanent death.
 */
export function actionLife(
  units: Record<string, ICombatUnit>,
  clock: (at: number) => number | null,
  start: number,
) {
  const barriers = new Map<string, number[]>();
  function stopped(id: string, from: number, ms: number) {
    let events = barriers.get(id);
    if (!events) {
      const u = units[id]!;
      events = [
        ...u.damageIn, ...u.deathRecords, ...(u.unconsciousRecords ?? []),
        ...(u.actionIn ?? []).filter((e) =>
          ["SPELL_RESURRECT", "SPELL_INSTAKILL", "PARTY_KILL"].includes(e.logLine.event)),
      ].map((e) => e.timestamp).sort((a, b) => a - b);
      barriers.set(id, events);
    }
    return (events[upperBound(events, ms) - 1] ?? -Infinity) >= from;
  }

  return (ms: number, points: readonly Point[]) => {
    if (points.some(([, u]) => u.dead))
      return { state: "restricted" as const, reason: "Actor or recipient already dead" };
    if (points.some(([, u]) => u.hp === 0))
      return { state: "unknown" as const, reason: "Zero health does not prove a live actor or recipient", code: "zero-health" };
    const missing = points.filter(([, u]) => u.hp === null);
    if (!missing.length)
      return { state: "supported" as const, reason: "Actor and recipient life samples" };
    const since = clock(ms);
    if (since !== null && missing.every(([id, u]) => {
      const source = u.hpEstimate ?? u.hpHistory;
      return source && source.hp > 0 && source.line !== null &&
        source.line === u.sampleLine && u.sampleMs !== null &&
        u.sampleMs === ms - source.ageMs && source.ageMs > 0 &&
        u.sampleMs >= start && u.sampleMs >= since && !stopped(id, u.sampleMs, ms);
    }))
      return {
        state: "supported" as const, code: "life-continuity", since,
        reason: "Positive last own health with continuous history and no intervening damage or life transition; current HP remains unknown",
      };
    return { state: "unknown" as const, reason: "Missing positive life evidence" };
  };
}
