import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";

type Cast = ICombatUnit["spellCastEvents"][number];
type Row = Pick<Cast, "logLine" | "timestamp">;
export type InstantCast = { id: string; line: number; expiresMs: number };

// 12.1.7.71319: 77762 effect 68171 covers 51505. Passive 77756
// resets on a Flame Shock tick. SimC trigger_lava_surge() restores
// ONE charge outside a cast. During a cast the reset is deferred.
// A timing witness never identifies the press that spent the proc.
export function indexSurge(unit: ICombatUnit, casts: Cast[], start: number) {
  if (String(unit.spec) !== "262" && String(unit.spec) !== "264") return;
  const own = unit.id;
  const auras = (unit.auraEvents ?? []).filter(a => a.destUnitId === own &&
    (a.spellId === "77762" || a.spellId === "1219480" || a.spellId === "443454" ||
      a.spellId === "378081" || a.spellId === "336065"));
  if (!auras.some(a => a.spellId === "77762")) return;
  const ticks = [...(unit.damageOut ?? []), ...(unit.missesOut ?? [])].filter(t =>
    t.spellId === "188389" && t.srcUnitId === own && t.destUnitId && t.destUnitId !== own &&
    (t.logLine.event === LogEvent.SPELL_PERIODIC_DAMAGE || t.logLine.event === LogEvent.SPELL_PERIODIC_MISSED));
  const bars = (unit.castStartEvents ?? []).filter(c => c.spellId === "51505" && c.srcUnitId === own);
  const uses = casts.filter(c => c.spellId === "51505" && c.srcUnitId === own);
  const span = RESYNC_BATCH_SPAN_MS;
  const ascensions = casts.filter(c => c.srcUnitId === own && c.spellId === "114050");
  return (end: number, beforeLine?: number) => {
    const refunds: RechargeEvidence[] = [];
    let instantCast: InstantCast | undefined;
    const visible = (r: Row) => r.timestamp >= start && r.timestamp <= end &&
      (beforeLine === undefined || r.logLine.lineIndex == null || r.logLine.lineIndex < beforeLine);
    const valid = (r: Row) => r.logLine.timestamp === r.timestamp && r.logLine.lineIndex != null;
    const seen = auras.filter(visible);
    // At t + span + 1 the entire timestamp neighbourhood is visible.
    // A line cut can be stricter than the clock.
    const holder = beforeLine === undefined ? unit : { id: own, auraEvents: unit.auraEvents.filter(visible) };
    const active = new Set<string>();
    const successes = uses.filter(visible);
    const starts = bars.filter(visible);
    let prior: Row | undefined;
    for (const a of seen) {
      if (!valid(a) || (prior && (a.timestamp < prior.timestamp || a.logLine.lineIndex! <= prior.logLine.lineIndex!)))
        return { refunds: [] as RechargeEvidence[], instantCast: undefined };
      prior = a;
      const id = a.spellId;
      instantCast = undefined;
      if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
        if (a.srcUnitId === own) active.delete(id);
        continue;
      }
      const repeated = active.has(id);
      active.add(id);
      const t = a.timestamp;
      if (id !== "77762" || repeated || a.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
          a.srcUnitId !== own || a.auraType !== "BUFF" || t <= start + 1000 ||
          end <= t + span || isResyncBatchAt(holder, t) ||
          active.has("1219480") || active.has("336065") ||
          seen.some(r => r !== a && Math.abs(r.timestamp - t) <= span &&
            (r.spellId === id || r.spellId === "1219480" || r.spellId === "336065")) ||
          ascensions.some(c => visible(c) && Math.abs(c.timestamp - t) <= span) ||
          successes.some(c => Math.abs(c.timestamp - t) <= span)) continue;
      // A cancelled or interrupted bar has no reliable completion here.
      // Do not apply an immediate refund to an unresolved earlier start.
      const bar = starts.filter(b => b.timestamp <= t + span).at(-1);
      if (bar && (!valid(bar) || !successes.some(c => valid(c) && c.timestamp > bar.timestamp &&
        c.timestamp < t && c.logLine.lineIndex! > bar.logLine.lineIndex! && c.logLine.lineIndex! < a.logLine.lineIndex!))) continue;
      const line = a.logLine.lineIndex!;
      const died = unit.deathRecords?.some(d => d.timestamp >= t && visible({ logLine: d, timestamp: d.timestamp }));
      if (!died && !active.has("443454") && !active.has("378081") && end < t + 10000 &&
          ![...successes, ...starts].some(c => c.timestamp >= t))
        instantCast = { id, line, expiresMs: t + 10000 };
      const matches = ticks.filter(r => visible(r) && valid(r) && Math.abs(r.timestamp - t) <= span &&
        r.logLine.lineIndex !== line && (r.timestamp === t || (r.timestamp > t) === (r.logLine.lineIndex! > line)));
      if (matches.length !== 1) continue;
      refunds.push({ kind: "refund", source: id, atMs: t, visibleAtMs: t + span + 1,
        lines: [line, matches[0]!.logLine.lineIndex!] });
    }
    return { refunds, instantCast };
  };
}
