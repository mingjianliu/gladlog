import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import {
  ccFullDurationSeconds,
  OPPRESSING_ROAR_AURA_IDS,
} from "../data/spellEffectData";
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
  units: Record<string, ICombatUnit> = {},
  /** read a control to its logged removal (the action stack): the last
   * milliseconds before it, and rows without a line, leave a tail too */
  toRemoval = false) {
  const records = controlApplications(unit, false);
  // A lengthening effect is sampled at landing. Its later removal does
  // not restore the ordinary cap. Ignore shortening and DR for this upper
  // bound. A possible tail withholds support, never proves a player locked.
  // The log writes an expiry up to AURA_EXPIRY_LOG_SLACK_MS after the full
  // length (366 of the 369 late removals of 1,283 controls in eleven logs:
  // at most 48 ms). The removal is the end; until it is logged, those last
  // milliseconds are a tail too (`late`), not freedom at the full length.
  // Both only with `toRemoval`: the product's review reads as before the stack.
  // An older archive's rows carry no line: a tail rests on times and lengths,
  // and names the lines there are.
  const tracker = oppressingRoarTracker();
  const rowOf = ({ timestamp: ms, logLine, spellId, srcUnitId: source }: ICombatUnit["auraEvents"][number]) =>
    ({ ms, lineIndex: logLine.lineIndex, spellId, source });
  const landingKey = (r: Omit<ReturnType<typeof rowOf>, "spellId"> & { spellId: string | null }) =>
    r.lineIndex ?? `${r.ms}|${r.spellId}|${r.source}`;
  const roarAt = new Map<number | string, number | undefined>();
  let source: number | undefined;
  const ordered = [...unit.auraEvents].filter((a) =>
    a.destUnitId === unit.id && a.timestamp >= start).sort((a, b) =>
    a.timestamp - b.timestamp || (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0));
  for (let i = 0; i < ordered.length;) {
    const { timestamp } = ordered[i]!;
    const first = i;
    while (ordered[i]?.timestamp === timestamp) i++;
    const batch = ordered.slice(first, i);
    // Rows with a line are read in its order. A Roar that goes up on a row
    // without one may have come before any landing of the millisecond, one
    // that ends on such a row after them all, and a landing without one may
    // have come at any point of it.
    const bare = toRemoval
      ? batch.filter((a) => a.logLine.lineIndex == null)
      : [];
    const bareEnds = bare.filter((a) =>
      OPPRESSING_ROAR_AURA_IDS.has(a.spellId) &&
      a.logLine.event === LogEvent.SPELL_AURA_REMOVED);
    let ever = tracker.onAt(timestamp);
    let rose = false;
    let loose = false;
    for (const aura of batch) {
      if (bareEnds.includes(aura)) continue;
      const roar = tracker.step(aura);
      if (roar) source = aura.logLine.lineIndex;
      const on = tracker.onAt(timestamp);
      ever ||= on;
      if (roar && on) {
        rose = true;
        loose ||= bare.includes(aura);
      }
      if (on || loose) roarAt.set(landingKey(rowOf(aura)), source);
    }
    // one that also went up in it may be the later of the two
    if (!rose) for (const aura of bareEnds) tracker.step(aura);
    if (ever) for (const aura of bare) roarAt.set(landingKey(rowOf(aura)), source);
  }
  const tails = records.flatMap((entry) =>
    [entry.opening, ...entry.refreshes].flatMap((row) => {
      const base = ccFullDurationSeconds(row.spellId);
      if (!base || row.ms < start || (!toRemoval && row.lineIndex == null))
        return [];
      const caster = units[row.source];
      const loadout = caster && { ...caster, spellCastEvents: [] };
      const key = landingKey(row);
      const full = ccFullDurationForApplication(row.spellId, loadout, {
        roar: roarAt.has(key), prismaticBarrier: false,
      });
      const longer = full !== undefined && full > base;
      const end = row.ms + (longer ? full : base) * 1000;
      const refs = (...lines: (number | undefined)[]) =>
        lines.flatMap((l) => (l == null ? [] : ["L" + l]));
      return [
        ...(longer ? [{
          id: row.spellId, from: row.ms + base * 1000, through: end, entry,
          late: false, refs: refs(row.lineIndex, roarAt.get(key)),
        }] : []),
        ...(toRemoval ? [{
          id: row.spellId, from: end, through: end + AURA_EXPIRY_LOG_SLACK_MS,
          entry, late: true, refs: refs(row.lineIndex),
        }] : []),
      ];
    }));
  /** where `extendedAt` can change: past an instant it still holds at, or at
   * a row's own */
  const tailEdges = {
    through: tails.flatMap((t) => [t.from, t.through]),
    at: records.flatMap((r) => (r.close ? [r.close.ms] : [])),
  };
  function extendedAt(ms: number) {
    return tails.filter(({ entry, from, through, late }) =>
      ms > from && ms <= through &&
      (!entry.close || entry.close.ms > ms || (!late && entry.close.ms === ms)) &&
      (!entry.uncertainAt || entry.uncertainAt.ms >= ms))
      .map(({ id, refs, late, entry }) => ({
        id, refs, late, source: entry.opening.source, fromLine: entry.opening.lineIndex,
        fromMs: entry.opening.ms,
        // (its removal is in the round: it was on till then)
        logged: !!entry.close,
      }));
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
