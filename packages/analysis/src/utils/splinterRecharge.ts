import {
  type AtomicArenaCombat,
  decodeAdvanced,
  type ICombatUnit,
  LogEvent,
  parseTimestamp,
  splitLine,
} from "@gladlog/parser-compat";

import type { RecoveryRule } from "../data/replayRechargeRules";
import { landedHitRows } from "../data/talentScriptedCooldowns";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";

type Hit = ReturnType<typeof landedHitRows>[number];
type SplinterEvidence = RechargeEvidence & { estimateOnly?: true };

type RawRound = Pick<AtomicArenaCombat, "rawLines" | "timezone">;

function hpSnapshot(hit: Hit, params: string[]) {
  // The observed advanced SPELL_DAMAGE layout has the spell triple, the
  // target's advanced info and the 11-field damage tail ending in ST.
  if (hit.logLine.event !== LogEvent.SPELL_DAMAGE || params.length !== 41) return;
  const { actorGuid, hp, maxHp } = decodeAdvanced(params, 11);
  const damage = Number(params.at(-11));
  const overkill = Number(params.at(-9));
  if (actorGuid !== hit.destUnitId || ![hp, maxHp, damage, overkill].every(Number.isSafeInteger) ||
      hp <= 0 || hp > maxHp || damage <= 0 || damage !== -hit.amount || overkill > 0) return;
  return { hp, maxHp, damage };
}

function readPhysicalHit(hit: Hit, round: RawRound | undefined) {
  const line = round?.rawLines?.[hit.logLine.lineIndex!];
  const raw = line && splitLine(line);
  // The parser records "local" when no explicit zone was supplied.
  const timezone = round?.timezone === "local" ? undefined : round?.timezone;
  if (!raw || raw.eventName !== hit.logLine.event ||
      parseTimestamp(raw.datePart, { timezone }) !== hit.timestamp) return;
  const { params } = raw;
  if (params[0] !== hit.srcUnitId || params[4] !== hit.destUnitId || params[8] !== hit.spellId ||
      params.at(-1) !== "ST" || (hit.logLine.event === LogEvent.SPELL_MISSED && params[11] !== "ABSORB")) return;
  return { health: hpSnapshot(hit, params) };
}

function adjacentDamage(previous: Hit, hit: Hit, physical: Map<Hit, NonNullable<ReturnType<typeof readPhysicalHit>>>) {
  if (hit.logLine.lineIndex !== previous.logLine.lineIndex! + 1) return false;
  const old = physical.get(previous)?.health;
  const next = physical.get(hit)?.health;
  return !!old && !!next && old.maxHp === next.maxHp && old.hp - next.hp === next.damage;
}

// Only the two direct Spellfrost Teachings triggers call this reader.
// The ordinary first hit still works on older logs without the raw tail.
export function indexSplinterRecharge(
  unit: ICombatUnit, rule: RecoveryRule, start: number, units?: Record<string, ICombatUnit>, round?: RawRound,
) {
  const rows = landedHitRows(unit, rule.triggers).filter((hit) =>
    hit.srcUnitId === unit.id && hit.destUnitId && hit.destUnitId !== unit.id &&
    hit.destUnitId !== "0000000000000000" && hit.timestamp === hit.logLine.timestamp &&
    hit.timestamp > start + 1000 && Number.isSafeInteger(hit.logLine.lineIndex) && hit.logLine.lineIndex! >= 0,
  ).sort((a, b) => a.timestamp - b.timestamp || a.logLine.lineIndex! - b.logLine.lineIndex!);
  if (!rows.length) return;
  // Compat damage and miss rows retain only slim params. Resolve raw
  // identity at the physical address, only where another hit might be
  // credited. Retain decoded proof fields without retaining any raw text.
  const physical = new Map<Hit, NonNullable<ReturnType<typeof readPhysicalHit>>>();
  for (const [i, hit] of rows.entries()) {
    if (rows[i - 1]?.timestamp !== hit.timestamp && rows[i + 1]?.timestamp !== hit.timestamp) continue;
    const proof = readPhysicalHit(hit, round);
    if (proof) physical.set(hit, proof);
  }

  function collect(end: number, beforeLine?: number) {
    const visible = rows.filter(hit => hit.timestamp + RESYNC_BATCH_SPAN_MS < end &&
      (beforeLine === undefined || hit.logLine.lineIndex! < beforeLine));
    const copies = new Map<number, number>();
    for (const hit of visible) {
      const line = hit.logLine.lineIndex!;
      copies.set(line, (copies.get(line) ?? 0) + 1);
    }
    const visibleActors = new Map<string, Pick<ICombatUnit, "id" | "auraEvents">>();
    const inRelist = (actor: ICombatUnit, ms: number) => {
      if (beforeLine === undefined) return isResyncBatchAt(actor, ms);
      let holder = visibleActors.get(actor.id);
      if (!holder) {
        holder = { id: actor.id, auraEvents: actor.auraEvents.filter(a => a.timestamp <= end &&
          a.logLine.lineIndex != null && a.logLine.lineIndex < beforeLine) };
        visibleActors.set(actor.id, holder);
      }
      return isResyncBatchAt(holder, ms);
    };
    const isPhysicalSingle = (hit: Hit) => {
      const target = units?.[hit.destUnitId];
      return copies.get(hit.logLine.lineIndex!) === 1 && physical.has(hit) &&
        !(target && inRelist(target, hit.timestamp));
    };
    const result: SplinterEvidence[] = [];
    const lastByTarget = new Map<string, Hit>();
    let time: number | undefined;
    let first: Hit | undefined;
    let relist = false;
    for (const hit of visible) {
      const t = hit.timestamp;
      if (t !== time) {
        time = t;
        first = undefined;
        lastByTarget.clear();
        relist = inRelist(unit, t);
      }
      if (relist) continue;
      const proof = isPhysicalSingle(hit);
      let lines = [hit.logLine.lineIndex!];
      if (!first) {
        first = hit;
      } else {
        const previous = lastByTarget.get(hit.destUnitId);
        if (!proof || !isPhysicalSingle(first) || (previous && !adjacentDamage(previous, hit, physical))) continue;
        lines = [(previous ?? first).logLine.lineIndex!, hit.logLine.lineIndex!];
      }
      if (proof) lastByTarget.set(hit.destUnitId, hit);
      result.push({
        kind: "talent", source: rule.source, seconds: rule.seconds, atMs: t,
        visibleAtMs: t + RESYNC_BATCH_SPAN_MS + 1, rawPrefix: true, lines,
        ...(lines.length > 1 && { estimateOnly: true }),
      });
    }
    return result;
  }
  const history = collect(Infinity);
  return (end: number, beforeLine?: number) => beforeLine === undefined
    ? history.filter(row => row.visibleAtMs! <= end)
    : collect(end, beforeLine);
}
