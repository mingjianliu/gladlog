import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { ccFullDurationSeconds } from "../data/spellEffectData";
import { disarmSpellIds } from "../data/spellTags";
import { AURA_EXPIRY_LOG_SLACK_MS } from "../data/talentScriptedCooldowns";
import { isHardCcAura, isSilenceEffectAura } from "../utils/cannotCastIntervals";
import { oppressingRoarTracker } from "../utils/ccBreakAnalysis";
import { ccFullDurationForApplication } from "../utils/ccDuration";
import { controlApplications } from "../utils/controlLifecycle";
import { getDRCategory } from "../utils/drAnalysis";
import { INTERP_MAX_GAP_MS } from "../utils/positionSampling";
import { ROOT_SPELL_IDS } from "../utils/rootReachability";
import { auraHoldsInPlace } from "../utils/spellMechanics";

// A removable effect need not have prevented the proposed follow-up.
// Keep the spell-specific check in controlRestrictsSpell independent.
export function medallionRemovesControl(auraId: string): boolean {
  return isHardCcAura(auraId) || isSilenceEffectAura(auraId) ||
    auraHoldsInPlace(auraId) || ROOT_SPELL_IDS.has(auraId) || disarmSpellIds.has(auraId);
}

type Presence = {
  sampleMs: number | null;
  sampleLine: number | null;
  controls: readonly unknown[];
};

/**
 * Negative evidence for the intervention "remove a recorded control" only.
 * A usable button can still have a different purpose (e.g. movement).
 * An empty live list is insufficient: timed-out or ambiguous openings can
 * disappear from it. Require continuous logging and raw, closed applications.
 * No retrospective rebroadcast merging or look-ahead at a later close.
 */
export function breakLedger(unit: ICombatUnit, start: number,
  units: Record<string, ICombatUnit> = {}) {
  const records = controlApplications(unit, false);
  // A lengthening effect is sampled at landing. Its later removal does
  // not restore the ordinary cap. Ignore shortening and DR for this upper
  // bound. A possible tail withholds support, never proves a player locked.
  // The log writes an expiry up to AURA_EXPIRY_LOG_SLACK_MS after the full
  // length (366 of the 369 late removals of 1,283 controls in eleven logs:
  // at most 48 ms). The removal is the end; until it is logged, those last
  // milliseconds are a tail too (`late`), not freedom at the full length.
  const tracker = oppressingRoarTracker();
  const roarAt = new Map<number, number | undefined>();
  let source: number | undefined;
  const ordered = [...unit.auraEvents].sort((a, b) =>
    a.timestamp - b.timestamp || (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0));
  for (const aura of ordered) {
    if (aura.destUnitId !== unit.id || aura.timestamp < start) continue;
    if (tracker.step(aura)) source = aura.logLine.lineIndex;
    else if (aura.logLine.lineIndex != null && tracker.onAt(aura.timestamp))
      roarAt.set(aura.logLine.lineIndex, source);
  }
  const tails = records.flatMap((entry) =>
    [entry.opening, ...entry.refreshes].flatMap((row) => {
      const base = ccFullDurationSeconds(row.spellId);
      if (!base || row.lineIndex == null || row.ms < start) return [];
      const caster = units[row.source];
      const loadout = caster && { ...caster, spellCastEvents: [] };
      const full = ccFullDurationForApplication(row.spellId, loadout, {
        roar: roarAt.has(row.lineIndex), prismaticBarrier: false,
      });
      const roar = roarAt.get(row.lineIndex);
      const longer = full !== undefined && full > base;
      const end = row.ms + (longer ? full : base) * 1000;
      const ref = "L" + row.lineIndex;
      return [
        ...(longer ? [{
          id: row.spellId, from: row.ms + base * 1000, through: end, entry,
          late: false, refs: [ref, ...(roar == null ? [] : ["L" + roar])],
        }] : []),
        { id: row.spellId, from: end, through: end + AURA_EXPIRY_LOG_SLACK_MS,
          entry, late: true, refs: [ref] },
      ];
    }));
  /** the instants `extendedAt` can change at */
  const tailEdges = tails.flatMap((t) => [
    t.from + 1, t.through + 1,
    ...(t.entry.close ? [t.entry.close.ms + 1] : []),
  ]);
  function extendedAt(ms: number) {
    return tails.filter(({ entry, from, through, late }) =>
      ms > from && ms <= through &&
      (!entry.close || entry.close.ms > ms || (!late && entry.close.ms === ms)) &&
      (!entry.uncertainAt || entry.uncertainAt.ms >= ms))
      .map(({ id, refs, late }) => ({ id, refs, late }));
  }
  // The raw ledger pairs a break only when the target has a unique
  // instance. The source on BROKEN_SPELL is the breaker, not the caster.
  // End the action restriction for a broken disorient or incapacitate,
  // without changing the underlying aura interval or trusting root hits.
  const removals = unit.auraEvents.filter(
    (e) => e.destUnitId === unit.id && e.auraType === "DEBUFF" &&
      e.logLine.event === LogEvent.SPELL_AURA_REMOVED,
  ).sort((a, b) => a.timestamp - b.timestamp);
  const observations = records
    .flatMap((a) => [a.opening.ms, ...a.refreshes.map((r) => r.ms)])
    .sort((a, b) => a - b);
  function ledgerAt(ms: number, since: number | null, actor: Presence, skipRoots: boolean) {
    if (
      since !== start || ms <= start ||
      actor.sampleLine === null || actor.sampleMs === null ||
      actor.sampleMs < start || actor.sampleMs > ms ||
      ms - actor.sampleMs > INTERP_MAX_GAP_MS
    ) return;
    let rootLine: number | undefined;
    let last: number | undefined;
    let lastLine: number | undefined;
    for (const entry of records) {
      if (entry.opening.ms > ms) break;
      // A root only affects movement, even if its own end is ambiguous.
      // No root can account for an unrelated open cast restriction.
      if (skipRoots && entry.kind === "root") {
        if (entry.opening.lineIndex != null) rootLine = entry.opening.lineIndex;
        continue;
      }
      const close = entry.close;
      if (!close || close.ms >= ms || close.lineIndex == null ||
          (entry.uncertainAt && entry.uncertainAt.ms <= ms)) return;
      let end = close.ms;
      let line = close.lineIndex;
      if (entry.closeKind === "broken") {
        const opening = entry.opening;
        const category = getDRCategory(opening.spellId);
        const brokenControl = entry.kind === "hard control" &&
          (category === "Disorient" || category === "Incapacitate") &&
          opening.event === LogEvent.SPELL_AURA_APPLIED &&
          opening.lineIndex != null && opening.lineIndex < close.lineIndex &&
          opening.ms < close.ms && close.event === LogEvent.SPELL_AURA_BROKEN_SPELL;
        if (!brokenControl) {
          const exact = removals.find((r) =>
            r.timestamp >= close.ms && r.timestamp < ms &&
            r.spellId === entry.opening.spellId && r.srcUnitId === entry.opening.source &&
            (r.timestamp !== close.ms || (r.logLine.lineIndex ?? -1) > close.lineIndex!),
          );
          if (exact?.logLine.lineIndex == null) return;
          end = exact.timestamp;
          line = exact.logLine.lineIndex;
        }
      }
      if (last === undefined || end > last) {
        last = end;
        lastLine = line;
      }
    }
    if (skipRoots && rootLine === undefined) return;
    return [
      ...(rootLine === undefined ? [] : ["root:L" + rootLine, "L" + rootLine]),
      "history:" + start,
      "L" + actor.sampleLine,
      ...(lastLine === undefined ? [] : ["L" + lastLine]),
    ];
  }
  function clearAt(ms: number, since: number | null, actor: Presence) {
    if (!actor.controls.length) return ledgerAt(ms, since, actor, false);
  }
  function rootsOnlyAt(
    ms: number,
    since: number | null,
    actor: Omit<Presence, "controls"> & { controls: readonly { id: string; fromLine?: number | null }[] },
  ) {
    if (actor.controls.some((c) => c.fromLine == null || !records.some((entry) =>
      entry.kind === "root" && entry.opening.ms <= ms &&
      entry.opening.spellId === c.id && entry.opening.lineIndex === c.fromLine,
    ))) return;
    return ledgerAt(ms, since, actor, true);
  }
  return { observations, clearAt, rootsOnlyAt, extendedAt, tailEdges };
}
