import { upperBound } from "@gladlog/analysis/src/utils/binarySearch";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import type { vitalTimeline } from "@gladlog/analysis/src/utils/roundState";
import { hpTailSlice, parseLine } from "@gladlog/parser";
import type { ICombatUnit } from "@gladlog/parser-compat";

type Vital = Pick<ReturnType<ReturnType<typeof vitalTimeline>>,
  "dead" | "hp" | "hpEstimate" | "hpHistory" | "sampleMs" | "sampleLine">;
type Point = readonly [string, Vital];

// The current own sample is the only candidate. Never search forward for a
// death record, or carry the restriction across another health sample.
function lethalSample(
  unit: ICombatUnit, v: Vital, lines: readonly string[], ms: number, since: number,
) {
  const { sampleLine: line, sampleMs: t } = v;
  if (line === null || t === null || !(since < t && t < ms) ||
      !unit.id.startsWith("Player-") || !lines[line]) return;
  const row = parseLine(lines[line]);
  if (!row || row.timestamp !== t || !row.damage || !row.advanced ||
      !["SWING_DAMAGE_LANDED", "SPELL_DAMAGE", "SPELL_PERIODIC_DAMAGE", "RANGE_DAMAGE"].includes(row.eventName)) return;
  const { params: p, advanced, damage } = row;
  const block = row.eventName === "SWING_DAMAGE_LANDED" ? 8 : 11;
  const tail = hpTailSlice(row.eventName, p);
  if (!tail || tail.offset < block + 19 || !/^(Player|Pet|Creature)-.+/.test(p[0] ?? "") ||
      p[4] !== unit.id || advanced.actorGuid !== unit.id ||
      (block === 11 && !/^[1-9]\d*$/.test(p[8] ?? "")) ||
      advanced.hp !== 0 || p[block + 2] !== "0" ||
      !(advanced.maxHp > 0 && Number.isSafeInteger(advanced.maxHp)) ||
      p[block + 3] !== String(advanced.maxHp) ||
      !(damage.amount > 0 && Number.isSafeInteger(damage.amount)) ||
      p[tail.offset] !== String(damage.amount) || !Number.isSafeInteger(damage.overkill) ||
      p[tail.offset + 2] !== String(damage.overkill)) return;

  let killLine: number | undefined;
  if (damage.overkill <= 0) {
    const text = lines[line - 1];
    const prior = text?.includes("  PARTY_KILL,") && parseLine(text);
    if (!prior || prior.eventName !== "PARTY_KILL" || prior.timestamp !== t ||
        prior.params[0] !== p[0] || prior.params[4] !== unit.id) return;
    killLine = line - 1;
  }

  // A relisting, possible feign or contrary life evidence defeats this
  // inference. Only the visible prefix can veto the hit.
  const visible = unit.auraEvents.filter(e => e.timestamp <= ms);
  const intervenes = (e: {timestamp: number}) => t <= e.timestamp && e.timestamp <= ms;
  if (isResyncBatchAt({ id: unit.id, auraEvents: visible }, t) ||
      visible.some(e => e.spellId === "5384" && e.destUnitId === unit.id &&
        e.logLine.event !== "SPELL_AURA_REMOVED") ||
      unit.unconsciousRecords?.some(e => e.timestamp <= ms) ||
      unit.actionIn?.some(e => intervenes(e) && e.logLine.event === "SPELL_RESURRECT") ||
      unit.spellCastEvents.some(intervenes) || unit.castStartEvents?.some(intervenes) ||
      unit.advancedActions.some(e => e.advancedActorId === unit.id &&
        e.timestamp === t && e.logLine.lineIndex !== line && e.advancedActorCurrentHp === 0)) return;
  return {
    state: "restricted" as const, since,
    lethal: { atMs: ms, victim: unit.id, line, hitMs: t, since, killLine: killLine ?? null },
    code: killLine === undefined ? "lethal-overkill" : "lethal-party-kill",
    reason: "Recipient or actor at zero on own damage sample with " +
      (killLine === undefined ? "positive overkill" : "adjacent matching PARTY_KILL"),
  };
}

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
  lines: readonly string[] = [],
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
    if (points.some(([, u]) => u.hp === 0)) {
      const since = clock(ms);
      if (since !== null && since >= start) {
        for (const [id, v] of points) {
          if (v.hp !== 0 || !units[id]) continue;
          const hit = lethalSample(units[id], v, lines, ms, since);
          if (hit) return hit;
        }
      }
      return { state: "unknown" as const, reason: "Zero health does not prove a live actor or recipient", code: "zero-health" };
    }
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
