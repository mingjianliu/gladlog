import {
  type CastBarOutcome,
  castBarOutcomesOf,
  COMPLETED_BAR_MIN_S,
} from "@gladlog/analysis/src/utils/castBarOutcomes";
import { companionLeadMs, filterRealPresses } from "@gladlog/analysis/src/utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { type historyClock } from "@gladlog/analysis/src/utils/openingHistory";
import { isNoPlayerPressRow } from "@gladlog/analysis/src/utils/pressRow";
import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import { stasisCastKind } from "@gladlog/analysis/src/utils/rescueState";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { parseLine } from "@gladlog/parser";
import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

type Line = { line: number; atMs: number };
type CompletedCast = { targetId: string; start: Line; success: Line; heal: Line };
export type DirectHealRepeat = {
  actorId: string;
  spellId: string;
  confirmedThroughMs: number;
  closedBy: Line;
  first: CompletedCast;
  second: CompletedCast;
};
type Raw = ReturnType<typeof parseLine>;
const noTarget = (target: string | undefined) => !target || /^(?:nil|0+)$/.test(target);
const ordered = (a: Line, b: Line) => a.line < b.line && a.atMs <= b.atMs;

function bind(
  unit: ICombatUnit, target: ICombatUnit, cast: ISpellEvent,
  bars: CastBarOutcome[], roundStart: number, raw: (line: number) => Raw,
): CompletedCast | undefined {
  const spell = cast.spellId;
  const castLine = cast.logLine.lineIndex;
  if (castLine == null || cast.timestamp !== cast.logLine.timestamp) return;
  const matching = bars.filter(bar => bar.id === spell && bar.end.kind === "completed" &&
    !bar.earlierFailure && bar.end.atS - bar.t > COMPLETED_BAR_MIN_S &&
    roundStart + Math.round(bar.end.atS * 1000) === cast.timestamp);
  const [bar] = matching;
  if (matching.length !== 1 || bar.line == null) return;
  const nearest = unit.healOut.filter(h => h.srcUnitId === unit.id &&
    h.destUnitId === target.id && h.spellId === spell &&
    h.logLine.event === LogEvent.SPELL_HEAL &&
    Math.abs(h.timestamp - cast.timestamp) <= CAST_ROW_LAG_MAX_MS);
  const [heal] = nearest;
  if (nearest.length !== 1 || heal.logLine.lineIndex == null ||
      heal.timestamp !== heal.logLine.timestamp) return;
  const result = {
    targetId: target.id,
    start: { line: bar.line, atMs: roundStart + Math.round(bar.t * 1000) },
    success: { line: castLine, atMs: cast.timestamp },
    heal: { line: heal.logLine.lineIndex, atMs: heal.timestamp },
  };
  if (!ordered(result.start, result.success) || !ordered(result.success, result.heal)) return;
  const start = raw(result.start.line), success = raw(result.success.line), delivery = raw(result.heal.line);
  if (!start || !success || !delivery ||
      start.eventName !== LogEvent.SPELL_CAST_START ||
      success.eventName !== LogEvent.SPELL_CAST_SUCCESS ||
      delivery.eventName !== LogEvent.SPELL_HEAL || !(delivery.heal && delivery.heal.amount > 0) ||
      start.timestamp !== result.start.atMs || success.timestamp !== result.success.atMs ||
      delivery.timestamp !== result.heal.atMs ||
      [start, success, delivery].some(r => r.params[0] !== unit.id || r.params[8] !== spell) ||
      !noTarget(start.params[4]) && start.params[4] !== target.id ||
      success.params[4] !== target.id || delivery.params[4] !== target.id) return;
  return result;
}

function closePrefix(
  index: number, success: number, through: number, until: number,
  lines: readonly string[], raw: (line: number) => Raw,
): Line | undefined {
  let prior = success;
  for (let line = index; line < lines.length; line++) {
    const row = raw(line);
    if (!row || row.timestamp < prior || row.timestamp >= until) return;
    if (row.timestamp > through) return { line, atMs: row.timestamp };
    prior = row.timestamp;
  }
}

export function directHealRepeats({
  unit, team, rows, recorded, rawLines, roundStart, fromMs, toMs, clock, failures = [],
}: {
  unit: ICombatUnit; team: readonly ICombatUnit[]; rows: readonly ISpellEvent[];
  recorded: readonly ISpellEvent[]; rawLines: readonly string[];
  roundStart: number; fromMs: number; toMs: number; clock: ReturnType<typeof historyClock>;
  failures?: readonly CastFailedEvent[];
}): DirectHealRepeat[] {
  if (!rawLines.length || !unit.castStartEvents?.length || !unit.healOut.length) return [];
  const actors = new Map(team.map(member => [member.id, member]));
  const kept = new Set(recorded.map(c => c.logLine.lineIndex));
  const presses = rows.filter(c => c.timestamp < toMs).sort((a, b) =>
    a.timestamp - b.timestamp || (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0));
  const previous = new Map<string, ISpellEvent>();
  const memo = new Map<number, Raw>();
  const raw = (line: number) => {
    if (!memo.has(line)) memo.set(line,
      Number.isSafeInteger(line) && line >= 0 && line < rawLines.length ? parseLine(rawLines[line]) : null);
    return memo.get(line) ?? null;
  };
  const results: DirectHealRepeat[] = [];
  for (const second of presses) {
    const spellId = second.spellId;
    const first = previous.get(spellId);
    previous.set(spellId, second);
    if (!first || second.timestamp < fromMs || second.timestamp <= first.timestamp ||
        kept.has(second.logLine.lineIndex) || filterRealPresses([first, second]).includes(second)) continue;
    const from = actors.get(first.destUnitId), to = actors.get(second.destUnitId);
    if (!from || !to || !unit.id.startsWith("Player-") ||
        !from.id.startsWith("Player-") || !to.id.startsWith("Player-")) continue;
    // Let an immediate heal, its restatement batch and any known competing
    // companion become visible. Later rows do not participate in the proof.
    const at = second.timestamp + Math.max(companionLeadMs(spellId),
      CAST_ROW_LAG_MAX_MS + RESYNC_BATCH_SPAN_MS);
    const secondLine = second.logLine.lineIndex;
    if (secondLine == null || at >= toMs) continue;
    const closedBy = closePrefix(secondLine, second.timestamp, at, toMs, rawLines, raw);
    if (!closedBy) continue;
    const since = clock(at);
    if (since === null) continue;
    const visible = (r: { logLine: { timestamp: number; lineIndex?: number } }) =>
      r.logLine.timestamp <= at && (r.logLine.lineIndex ?? Infinity) < closedBy.line;
    const prefix: ICombatUnit = {
      ...unit,
      spellCastEvents: unit.spellCastEvents.filter(visible),
      castStartEvents: unit.castStartEvents.filter(visible),
      actionIn: unit.actionIn.filter(visible),
      auraEvents: unit.auraEvents.filter(visible),
      healOut: unit.healOut.filter(visible),
      damageIn: unit.damageIn.filter(visible),
      deathRecords: unit.deathRecords.filter(r => r.timestamp <= at),
    };
    const visiblePresses = presses.filter(visible);
    if ([first, second].some(c => isNoPlayerPressRow(c, visiblePresses) ||
        stasisCastKind(prefix, c, "live") !== "cast" ||
        visiblePresses.filter(r => r.spellId === spellId && r.timestamp === c.timestamp).length !== 1)) continue;
    const bars = castBarOutcomesOf({ unit: prefix, startMs: roundStart, failed: failures.filter(f =>
      f.unitGuid === unit.id && roundStart + Math.round(f.tSeconds * 1000) <= at) });
    const one = bind(prefix, from, first, bars, roundStart, raw);
    const two = bind(prefix, to, second, bars, roundStart, raw);
    if (!one || !two || one.start.atMs < Math.max(since, roundStart) ||
        two.start.atMs < fromMs || !ordered(one.success, two.start) ||
        !ordered(one.heal, two.success)) continue;
    const restated = [prefix, ...[from, to].map(member =>
      ({ id: member.id, auraEvents: member.auraEvents.filter(visible) }))];
    if (restated.some(member => [one, two].some(c =>
      [c.start, c.success, c.heal].some(r => isResyncBatchAt(member, r.atMs))))) continue;
    if ([unit, from, to].some(member => member.deathRecords.some(r => r.timestamp >= one.start.atMs &&
        r.timestamp <= two.heal.atMs))) continue;
    results.push({ actorId: unit.id, spellId, confirmedThroughMs: at, closedBy, first: one, second: two });
  }
  return results;
}
