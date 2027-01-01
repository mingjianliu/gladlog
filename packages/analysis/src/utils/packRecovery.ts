import { type AtomicArenaCombat, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { chargeStateAt } from "./cooldowns";
import { uniqueOpeningRoster } from "./openingHistory";
import type { RechargeTrace } from "./replayCooldown";
import { recoveryEffects } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";

const source = "472358";
export const beasts = new Set(["471878", "472324", "472325"]);
// DB2 12.1.7.71319 effect rows 1190445/1190446, checked by packRecovery.test.ts.
// SimC consume_howl_of_the_pack_leader selects effect 3 in bug mode.
const tooltip = 4, simulation = 6;

export function packRecovery(
  combat: AtomicArenaCombat, unit: ICombatUnit, trace: RechargeTrace, since: number | null,
) {
  const { startMs, atMs, capacity, recoverySeconds } = trace;
  if (trace.id !== "217200" || unit.spec !== "253" || capacity !== 2 ||
      trace.pending || trace.clockUncertain || startMs !== combat.startTime || atMs > combat.endTime ||
      !trace.spendsMs.length || since == null || since > trace.spendsMs[0]! ||
      trace.adjustments?.some(e => e.source === source) || talentRankOf(unit, source) !== 1) return;
  const roster = uniqueOpeningRoster(combat, unit, atMs);
  const picks = roster?.info.talents.filter(t => t[0] === 94985);
  if (!roster || roster.info.specId !== 253 || picks?.length !== 1 ||
      picks[0]![1] !== 117582 || picks[0]![2] !== 1) return;

  const casts = unit.spellCastEvents.filter(c => c.srcUnitId === unit.id && c.timestamp >= startMs &&
    c.timestamp <= atMs && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
  const commands = casts.filter(c => c.spellId === "34026");
  const open = new Map<string, { ms: number; line: number }>();
  const receipts: { aura: string; atMs: number; lines: number[] }[] = [];
  const first = trace.spendsMs[0]!;
  // Even an unpriceable application can hide a consumption. Track it
  // independently so that refreshes and relists cannot erase a command.
  const outstanding = new Map<string, number>();
  const hasCommand = (from: number, to: number) =>
    commands.some(c => c.timestamp >= first && c.timestamp >= from && c.timestamp <= to);
  let removals = 0;
  for (const e of unit.auraEvents) {
    const { timestamp: t, spellId: aura, logLine: { lineIndex: line, event } } = e;
    if (e.destUnitId !== unit.id || !beasts.has(aura) || t > atMs) continue;
    if (event === LogEvent.SPELL_AURA_REMOVED) {
      if (t >= first) removals++;
      outstanding.delete(aura);
    } else {
      const prior = outstanding.get(aura);
      if (prior !== undefined && hasCommand(prior, t)) return;
      outstanding.set(aura, t);
    }
    const gain = open.get(aura);
    open.delete(aura);
    if (e.srcUnitId !== unit.id || t !== e.logLine.timestamp || line == null || t < since ||
        t <= startMs + 1000 || t + RESYNC_BATCH_SPAN_MS >= atMs || isResyncBatchAt(unit, t)) continue;
    if (event === LogEvent.SPELL_AURA_APPLIED) {
      open.set(aura, { ms: t, line });
      continue;
    }
    if (!gain || event !== LogEvent.SPELL_AURA_REMOVED || t < first) continue;
    const matching = commands.filter(c => c.timestamp >= gain.ms && c.timestamp <= t);
    const cmd = matching[0], index = cmd?.logLine.lineIndex;
    if (!cmd || matching.length !== 1 || index == null || index <= gain.line || index >= line ||
        cmd.timestamp !== cmd.logLine.timestamp || cmd.timestamp <= gain.ms + RESYNC_BATCH_SPAN_MS ||
        t - cmd.timestamp > 100 || isResyncBatchAt(unit, cmd.timestamp) ||
        casts.some(c => c.spellId === trace.id && c.timestamp >= cmd.timestamp && c.timestamp <= t)) continue;
    receipts.push({ aura, atMs: t, lines: [gain.line, index, line] });
  }
  // An unmatched removal can change the charge bank inherited by every
  // later spend. Never present a partial set of receipts as a full replay.
  if (!receipts.length || receipts.length !== removals ||
      [...outstanding.values()].some(t => hasCommand(t, atMs))) return;

  const elapsed = (t: number) => (t - startMs) / 1000;
  const paid = (trace.paidMs ?? trace.spendsMs).map(elapsed);
  const baseline = [
    ...trace.resetsMs.map(t => ({ atSeconds: elapsed(t), seconds: Infinity })),
    ...trace.credits.map(c => ({ atSeconds: elapsed(c.atMs), seconds: c.seconds ?? Infinity, oneCharge: c.oneCharge })),
    ...recoveryEffects(trace.adjustments ?? [], startMs),
  ];
  function estimate(delta: number) {
    const reductions = delta ? [...baseline, ...receipts.map(r => ({ atSeconds: elapsed(r.atMs), seconds: delta }))] : baseline;
    const state = chargeStateAt(paid, recoverySeconds, capacity, elapsed(atMs), { reductions });
    const next = Number.isFinite(state.nextRecharge) && state.charges < capacity
      ? Math.round(startMs + state.nextRecharge * 1000) : null;
    return { charges: state.charges, next, remaining: state.charges ? 0 : (next ?? atMs) - atMs };
  }
  const base = estimate(0);
  if (base.charges !== trace.modeledCharges || base.next !== trace.modeledNextMs) return;
  return { source, rosterRow: roster.row, receipts, baselineMs: base.remaining,
    tooltipMs: estimate(tooltip).remaining, simulationMs: estimate(simulation).remaining };
}
