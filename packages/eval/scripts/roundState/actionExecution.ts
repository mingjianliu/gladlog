// Independent observations: a dense batch does not erase a success,
// a success does not date an input, and a button edge is not a timer.
import { dropAuraRebroadcasts } from "@gladlog/analysis/src/utils/auraRebroadcast";
import { CAST_QUEUE_TOLERANCE_MS, castBarOutcomesOf } from "@gladlog/analysis/src/utils/castBarOutcomes";
import { CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { decodeFlags } from "@gladlog/parser/src/l3/flags";
import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { overrideIndex } from "./actionOverrideFacts";
import catalog from "./actionOverrides.json";

type Aura = ICombatUnit["auraEvents"][number];
const span = RESYNC_BATCH_SPAN_MS;
function ordered(a: ISpellEvent, b: ISpellEvent) {
  return a.timestamp === a.logLine.timestamp && b.timestamp === b.logLine.timestamp &&
    a.timestamp <= b.timestamp && a.logLine.lineIndex != null && b.logLine.lineIndex != null &&
    a.logLine.lineIndex < b.logLine.lineIndex;
}

// Only rows unambiguously outside the interval are harmless. Either
// clock can put a transition between the selected observation and cast.
function intervenes(row: Aura, from: Aura, cast: ISpellEvent) {
  if (row === from || row.spellId !== from.spellId ||
      ordered(row, from) || ordered(cast, row)) return false;
  const line = row.logLine.lineIndex;
  return (line != null && line >= from.logLine.lineIndex! && line <= cast.logLine.lineIndex!) ||
    (row.timestamp >= from.timestamp && row.timestamp <= cast.timestamp);
}

// A neighbouring success is corroboration, never attribution by itself.
export function priorGrantSuccess(u: ICombatUnit, grant: Aura, since: number, before: number,
  matches: (id: string) => boolean) {
  if (grant.srcUnitId !== u.id || grant.destUnitId !== u.id ||
      grant.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      grant.timestamp + span >= before) return;
  const prior = u.spellCastEvents.filter(r =>
    r.srcUnitId === u.id && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    r.timestamp >= since && r.timestamp <= grant.timestamp &&
    grant.timestamp - r.timestamp <= span && matches(r.spellId));
  if (prior.length === 1 && ordered(prior[0], grant)) return prior[0];
}

// Only a separate later application can establish a new form independently
// of an earlier dense spend. Do not reuse its timestamp to price recovery.
export function separateGrant(u: ICombatUnit, past: ISpellEvent, grant: Aura, since: number,
  before: number, matches: (id: string) => boolean) {
  const cause = priorGrantSuccess(u, grant, since, before, matches);
  if (!cause || !ordered(past, cause) || past.srcUnitId !== u.id ||
      past.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || past.timestamp < since ||
      cause.timestamp <= past.timestamp + 2 * span ||
      isResyncBatchAt(u, grant.timestamp) || isResyncBatchAt(u, cause.timestamp)) return;
  const transitions = u.auraEvents.filter(e => e.destUnitId === u.id &&
    e.spellId === grant.spellId && e.timestamp >= past.timestamp && e.timestamp < before &&
    (e.timestamp !== past.timestamp || e.logLine.lineIndex == null ||
      e.logLine.lineIndex > past.logLine.lineIndex!));
  const [off, on] = transitions;
  if (transitions.length !== 2 || on !== grant || off.srcUnitId !== u.id ||
      off.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
      !ordered(past, off) || off.timestamp - past.timestamp > span || !ordered(off, cause) ||
      dropAuraRebroadcasts(transitions).length !== 2) return;
  return { off, cause };
}

// Retrospective only. Do not feed these rows back into a live decision.
// Report individual DB2 edges, including mask-only edges with unknown base.
export function executionFacts(u: ICombatUnit, start: number, end: number,
  failed: readonly CastFailedEvent[] | null, { byCarrier: edges, ambiguous } = overrideIndex(start)) {
  const successes = u.spellCastEvents.filter(e => e.srcUnitId === u.id &&
    e.timestamp >= start && e.timestamp <= end && e.timestamp === e.logLine.timestamp &&
    e.logLine.event === LogEvent.SPELL_CAST_SUCCESS && e.logLine.lineIndex != null);
  const applications = u.auraEvents.filter(e => e.destUnitId === u.id &&
    e.timestamp >= start && e.timestamp <= end && e.timestamp === e.logLine.timestamp);
  const own = applications.filter(a => a.srcUnitId === u.id && edges.has(a.spellId))
    .sort((a,b) => (a.logLine.lineIndex ?? 0)-(b.logLine.lineIndex ?? 0));
  const grants = dropAuraRebroadcasts(own);
  // A foreign or unattributed removal can veto continuity, never establish it.
  const changes = grants.concat(applications.filter(r => r.srcUnitId !== u.id &&
    edges.has(r.spellId) && r.logLine.event === LogEvent.SPELL_AURA_REMOVED));
  const bars = failed && castBarOutcomesOf({ unit: u, startMs: start,
    failed: failed.filter(f => f.unitGuid === u.id) });
  const completed = new Map<string, { line: number; queued: boolean } | null>();
  for (const bar of bars ?? []) {
    if (bar.end.kind !== "completed" || bar.line == null) continue;
    const key = bar.id + "@" + (start + Math.round(bar.end.atS*1000));
    completed.set(key, completed.has(key) ? null : { line: bar.line, queued: !!bar.end.queued });
  }
  function owner(row: ISpellEvent) {
    const match = completed.get(row.spellId + "@" + row.timestamp);
    if (match?.queued) {
      // Other players' interrupted bars may have no visible failure row.
      const flags = decodeFlags(row.srcUnitFlags);
      if (flags.kind !== "Player" || flags.affiliation !== "Mine") return;
    }
    return match && match.line < row.logLine.lineIndex! &&
      !successes.some(e => e !== row && e.spellId === row.spellId && e.timestamp === row.timestamp)
      ? match : undefined;
  }
  return successes.flatMap(cast => {
    const at = cast.timestamp;
    const batch = isResyncBatchAt(u, at);
    const links = grants.flatMap(a => {
      if (a.logLine.event !== LogEvent.SPELL_AURA_APPLIED || !ordered(a, cast) ||
          at-a.timestamp > CAST_QUEUE_TOLERANCE_MS) return [];
      const relations = edges.get(a.spellId)!.filter(e => e.variant === cast.spellId || e.base === cast.spellId);
      // A missing/reversed line on a transition cannot prove continuity.
      if (!relations.length || changes.some(r => intervenes(r, a, cast))) return [];
      const prior = priorGrantSuccess(u, a, start, end, id => id !== cast.spellId);
      const bar = prior && owner(prior);
      return [{ carrier: a.spellId, line: a.logLine.lineIndex, relations,
        deltaMs: at-a.timestamp, dense: isResyncBatchAt(u,a.timestamp),
        prior: prior ? { id: prior.spellId, line: prior.logLine.lineIndex,
          deltaMs: at-prior.timestamp, barLine: bar?.line,
          queuedCompletion: bar?.queued } : undefined }];
    });
    // An override can disappear before its success row arrives. Preserve
    // both observations without asserting causality, stock or a live grant.
    const removals = grants.flatMap(r => {
      if (r.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
          Math.abs(r.timestamp-at) > CAST_ROW_LAG_MAX_MS ||
          !edges.get(r.spellId)?.some(e => e.variant === cast.spellId)) return [];
      const order = ordered(r,cast) ? "before" : ordered(cast,r) ? "after" : null;
      return order ? [{ carrier:r.spellId, line:r.logLine.lineIndex, deltaMs:r.timestamp-at,
        relations:edges.get(r.spellId)!.filter(e => e.variant === cast.spellId),
        order, dense:isResyncBatchAt(u,r.timestamp) }] : [];
    });
    const completion = owner(cast);
    // For a variant with competing original buttons, list the last raw
    // observations, including removals. Never extend the 400 ms grant link.
    const history = ambiguous.get(cast.spellId)?.map(relation => {
      let aura: Aura | undefined;
      for (let i = own.length - 1; i >= 0; i--) {
        if (own[i].spellId === relation.carrier && ordered(own[i], cast)) {
          aura = own[i];
          break;
        }
      }
      // Do not silently present an older self event as unopposed when an
      // intervening change has no reliable timestamp or removal owner.
      const selected = aura;
      const carrierConflict = !!selected && u.auraEvents.some(e =>
        e.destUnitId === u.id &&
        (e.srcUnitId === u.id || e.logLine.event === LogEvent.SPELL_AURA_REMOVED) &&
        intervenes(e, selected, cast));
      const base = successes.reduce<ISpellEvent | undefined>((last, row) =>
        row.spellId === relation.base && ordered(row, cast) &&
        (!last || last.logLine.lineIndex! < row.logLine.lineIndex!) ? row : last, undefined);
      return {
        relation, carrierConflict,
        carrierEvent: aura ? { line: aura.logLine.lineIndex, event: aura.logLine.event,
          ageMs: at - aura.timestamp } : null,
        baseSuccess: base ? { line: base.logLine.lineIndex, ageMs: at - base.timestamp } : null,
      };
    });
    if (!batch && !links.length && !removals.length && !completion?.queued &&
        !history?.some(h => h.carrierEvent || h.baseSuccess)) return [];
    const nearby = batch ? applications.filter(e => e.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      Math.abs(e.timestamp-at) <= span).map(e => {
      const last = applications.filter(p => p.destUnitId === e.destUnitId &&
        p.srcUnitId === e.srcUnitId && p.spellId === e.spellId && ordered(p,e))
        .sort((a,b) => b.logLine.lineIndex! - a.logLine.lineIndex!)[0];
      return { id: e.spellId, line: e.logLine.lineIndex, source: e.srcUnitId,
        priorLine: last?.logLine.lineIndex, priorEvent: last?.logLine.event };
    }) : undefined;
    return [{ actorId: u.id, actorSpec: u.spec == null ? null : String(u.spec), spellId: cast.spellId, line: cast.logLine.lineIndex, at,
      build: catalog.build, inputMs: null, completion, links, removals, history, batch: nearby }];
  });
}
