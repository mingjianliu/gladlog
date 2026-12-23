import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";

export const pyrocosmRecharge = {
  spec: "63", key: "1260673", glorious: "449394", target: "108853",
  fireball: "133", meteorite: "449569", phoenix: "448659", combustion: "190319",
  incandescence: "451073", seconds: 0.5,
} as const;

// 71319: 449560 travels for 1 second. Clean Fireball pairs can write the
// impact a few dozen milliseconds later than that nominal arrival.
const TRAVEL_MS = 1000;
const ARRIVAL_SLACK_MS = 50;
// Glorious Incandescence can place several meteors after a Fire Blast.
// Stand down for that possibility instead of identifying its projectiles.
const NEARBY_FIRE_BLAST_MS = 2000;

type Cast = ICombatUnit["spellCastEvents"][number];
type Row = Pick<Cast, "logLine" | "timestamp" | "srcUnitId" | "destUnitId" | "spellId">;

export function indexPyrocosmRecharge(
  unit: ICombatUnit,
  opening: ICombatUnit,
  casts: readonly Cast[],
  start: number,
) {
  const rule = pyrocosmRecharge;
  if (String(opening.spec) !== rule.spec || talentRankOf(opening, rule.key) !== 1 ||
      talentRankOf(opening, rule.glorious) !== 1) return;

  const own = (row: Row) => row.srcUnitId === unit.id &&
    row.logLine.timestamp === row.timestamp && Number.isSafeInteger(row.logLine.lineIndex);
  const damage = (unit.damageOut ?? []).filter(r =>
    (r.spellId === rule.fireball || r.spellId === rule.meteorite) &&
    own(r) && r.logLine.event === LogEvent.SPELL_DAMAGE && Number.isFinite(r.amount) && r.amount !== 0);
  const fireballs = damage.filter(r => r.spellId === rule.fireball && r.timestamp > start + 1000);
  if (!fireballs.length) return;
  const meteors = [
    ...damage.filter(r => r.spellId === rule.meteorite),
    ...(unit.missesOut ?? []).filter(r => r.spellId === rule.meteorite &&
      own(r) && r.logLine.event === LogEvent.SPELL_MISSED),
  ];
  if (!meteors.length) return;

  const auras = (unit.auraEvents ?? []).filter(a => own(a) && a.destUnitId === unit.id);
  const possiblePhoenix = [
    ...(unit.actionOut ?? []).filter(row => row.spellId === rule.phoenix && own(row) &&
      row.logLine.event === LogEvent.SPELL_SUMMON),
    ...auras.filter(row => row.spellId === rule.combustion || row.spellId === rule.phoenix),
    ...casts.filter(row => row.spellId === rule.combustion && own(row) &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS),
  ];
  const possibleStorm = [
    ...casts.filter(row => row.spellId === rule.target && own(row) &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS),
    ...auras.filter(row => row.spellId === rule.incandescence &&
      (row.logLine.event === LogEvent.SPELL_AURA_REMOVED || row.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE)),
  ];

  return (end: number, beforeLine?: number): RechargeEvidence[] => {
    const visible = (r: Row) => r.timestamp <= end &&
      (beforeLine === undefined || r.logLine.lineIndex! < beforeLine);
    const impacts = meteors.filter(visible);
    const receipts = fireballs.filter(visible);
    const holder = beforeLine === undefined ? unit : {
      id: unit.id, auraEvents: (unit.auraEvents ?? []).filter(visible),
    };
    return receipts.flatMap((fireball): RechargeEvidence[] => {
      const arrive = fireball.timestamp + TRAVEL_MS;
      const close = arrive + ARRIVAL_SLACK_MS + RESYNC_BATCH_SPAN_MS;
      if (close >= end ||
          possiblePhoenix.some(r => visible(r) && r.timestamp <= close) ||
          isResyncBatchAt(holder, fireball.timestamp)) return [];
      const cluster = impacts.filter(r =>
        r.timestamp >= arrive - RESYNC_BATCH_SPAN_MS && r.timestamp <= close);
      const [hit] = cluster;
      if (cluster.length !== 1 || !hit || hit.logLine.event !== LogEvent.SPELL_DAMAGE ||
          hit.timestamp < arrive || hit.timestamp > arrive + ARRIVAL_SLACK_MS ||
          !hit.destUnitId || hit.destUnitId === unit.id || hit.destUnitId !== fireball.destUnitId ||
          hit.logLine.lineIndex! <= fireball.logLine.lineIndex! ||
          possibleStorm.some(r => visible(r) && r.timestamp >= hit.timestamp - NEARBY_FIRE_BLAST_MS &&
            r.timestamp <= hit.timestamp + RESYNC_BATCH_SPAN_MS) ||
          receipts.some(r => r !== fireball && hit.timestamp - r.timestamp >= TRAVEL_MS &&
            hit.timestamp - r.timestamp <= TRAVEL_MS + ARRIVAL_SLACK_MS) ||
          isResyncBatchAt(holder, hit.timestamp)) return [];
      return [{
        kind: "talent", source: rule.key, atMs: hit.timestamp, seconds: rule.seconds,
        visibleAtMs: close + 1, lines: [fireball.logLine.lineIndex!, hit.logLine.lineIndex!],
      }];
    });
  };
}
