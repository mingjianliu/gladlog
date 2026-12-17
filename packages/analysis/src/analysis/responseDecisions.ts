import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type IHpEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { refusalWhy, rejectKindOf } from "../context/spellOutcomeLines";
import { getEnglishSpellName } from "../data/spellEffectData";
import { ALLY_COPY_PAIR_MS, allyCopyEvidence } from "../utils/allyCopyWall";
import { buildAuraIntervals } from "../utils/auraIntervals";
import type { RawStreams } from "../utils/rawStreams";
import { roundEndMs } from "../utils/roundEnd";
import { CD_HOARD_RESPONSE_S } from "./candidates/cooldownTiming";
import { DEATH_CC_LOOKBACK_S } from "./candidates/death";
import { RESPONSE_PRE_MS } from "./crisisDecisionPoints";
import { type DecisionEvidence, type DecisionObservation, rejectionCode } from "./decisionEvidence";
import type { CandidateEvent } from "./types";

// The cast, damage-reduction aura, and redistribution pulse have distinct
// log IDs. See the Spirit Link Totem entry in MITIGATION_TABLE and 98021
// in REDISTRIBUTION_DAMAGE_IDS.
const LINK_AURA = "325174";
const LINK_TRANSFER = "98021";
// A separately labelled look-forward for a ready CD's next logged press.
// This does not extend the crisis response window or price saving the CD.
const LATER_CAST_LOOKAHEAD_S = 20;
const LATER_REFUSAL_LOOKBACK_S = 1;

const seconds = (s: number) => s.toFixed(3).replace(/\.?0+$/, "") + "s";
const spell = (row: { spellId: string; spellName: string }) =>
  getEnglishSpellName(row.spellId, row.spellName);
const combatTime = (row: { logLine: { timestamp: number } }) =>
  row.logLine.timestamp;

function targetFor(
  event: CandidateEvent,
  friends: readonly ICombatUnit[],
): ICombatUnit | undefined {
  const name =
    event.type === "cd-hoarded" ? event.facts.crisisUnit
      : event.type === "external-unused" ? event.facts.victim
      : event.type === "death" && event.facts.side === "friendly"
        ? event.facts.unit
        : undefined;
  return name === undefined ? undefined : friends.find((u) => u.name === name);
}

/** Actual healing and defensive effects alongside an existing candidate.
 * These observations establish neither intended targets nor feasible
 * alternatives. Missing rows are left unknown. */
export function responseDecisions(
  combat: AtomicArenaCombat,
  owner: ICombatUnit,
  events: readonly CandidateEvent[],
  rawStreams?: RawStreams,
): DecisionObservation[] {
  const units = Object.values(combat.units ?? {});
  const friends = units.filter((u) => u.info && u.reaction === owner.reaction);
  const start = combat.startTime;
  const end = roundEndMs(combat);
  const rel = (ms: number) => seconds((ms - start) / 1000);
  const succeeded = (owner.spellCastEvents ?? [])
    .filter((r) => r.logLine.event === LogEvent.SPELL_CAST_SUCCESS && r.srcUnitId === owner.id)
    .sort((a, b) => combatTime(a) - combatTime(b));
  const fails = rawStreams?.available
    ? rawStreams.castFailed.filter((r) => r.unitGuid === owner.id)
    : [];
  const notes: DecisionObservation[] = [];
  for (const event of events) {
    const target = targetFor(event, friends);
    if (!target) continue;
    const crisis = event.type === "cd-hoarded";
    const anchor = start + Math.round(event.t * 1000);
    const from = Math.max(
      start,
      anchor - (crisis ? RESPONSE_PRE_MS : DEATH_CC_LOOKBACK_S * 1000),
    );
    const to = Math.min(
      end,
      target.deathRecords?.[0]?.timestamp ?? Infinity,
      anchor + (crisis ? Number(event.facts.windowS ?? CD_HOARD_RESPONSE_S) * 1000 : 0),
    );
    const within = (ms: number) => ms >= from && ms <= to;
    const parts: string[] = [];
    const evidence: DecisionEvidence[] = [];
    const heals = (target.healIn ?? [])
      .filter((r) =>
        r.destUnitId === target.id &&
        (r.srcUnitId === owner.id || r.srcUnitId === target.id) &&
        r.spellId !== LINK_TRANSFER &&
        r.effectiveAmount > 0 &&
        within(combatTime(r)),
      );
    // Keep at most two spells per source, ranked by their largest landed
    // heal. A periodic heal remains a tick, with no press inferred from it.
    const healing = [owner.id, ...(target.id === owner.id ? [] : [target.id])]
      .flatMap((id) => {
        const ranked = heals
          .filter((r) => r.srcUnitId === id)
          .sort((a, b) => b.effectiveAmount - a.effectiveAmount);
        const first = ranked[0];
        if (!first) return [];
        const second = ranked.find((r) => r.spellId !== first.spellId);
        return second ? [first, second] : [first];
      })
      .sort((a, b) => combatTime(a) - combatTime(b));
    for (const r of healing) {
      const who = r.srcUnitId === owner.id ? owner.name : target.name;
      const kind = r.logLine.event === LogEvent.SPELL_PERIODIC_HEAL ? "tick" : "heal";
      evidence.push({
        kind: "heal", source: who, recipient: target.name, spellId: r.spellId,
        atS: (combatTime(r) - start) / 1000, tick: kind === "tick", hp: r.effectiveAmount,
      });
      parts.push(`${spell(r)} ${kind} by ${who} on ${target.name} at ${rel(combatTime(r))} (+${r.effectiveAmount} HP)`);
    }

    if (crisis) {
      const names = new Set(heals.map(spell));
      const refused = fails.filter((r) =>
        r.tSeconds >= event.t &&
        within(start + Math.round(r.tSeconds * 1000)) &&
        rejectKindOf(r.reason) !== undefined &&
        names.has(getEnglishSpellName(String(r.spellId), r.spellName)),
      );
      for (const r of refused.slice(0, 3)) {
        const name = getEnglishSpellName(String(r.spellId), r.spellName);
        evidence.push({
          kind: "refusal", spell: name, spellId: String(r.spellId), atS: r.tSeconds,
          target: null, later: false, sourceUnitId: r.unitGuid, reason: rejectionCode(rejectKindOf(r.reason)),
          rawReason: r.reason, ...(r.obscuredBy ? {obscuredBy: r.obscuredBy} : {}),
        });
        parts.push(`${name} rejected at ${seconds(r.tSeconds)} (${refusalWhy(r.reason, r.obscuredBy)}; target unknown)`);
      }
      // Same kit labels as the candidate producer, before localization or joining.
      const ready = event.factParts?.readyCds;
      const readyNames = new Set(ready?.kind === "names" ? ready.params.items : []);
      const later = succeeded.find((r) =>
        combatTime(r) > to &&
        combatTime(r) <= Math.min(end, target.deathRecords?.[0]?.timestamp ?? Infinity, anchor + LATER_CAST_LOOKAHEAD_S * 1000) &&
        readyNames.has(spell(r)),
      );
      if (later) {
        const at = (combatTime(later) - start) / 1000;
        const refusedBefore = fails.find(
          (r) => String(r.spellId) === later.spellId && r.tSeconds < at && r.tSeconds >= at - LATER_REFUSAL_LOOKBACK_S,
        );
        if (refusedBefore) {
          evidence.push({
            kind: "refusal", spell: spell(later), spellId: later.spellId, atS: refusedBefore.tSeconds,
            target: null, later: true, sourceUnitId: refusedBefore.unitGuid, reason: rejectionCode(rejectKindOf(refusedBefore.reason)),
            rawReason: refusedBefore.reason, ...(refusedBefore.obscuredBy ? {obscuredBy: refusedBefore.obscuredBy} : {}),
          });
          parts.push(`later ${spell(later)} rejected at ${seconds(refusedBefore.tSeconds)} (${refusalWhy(refusedBefore.reason, refusedBefore.obscuredBy)}; target unknown)`);
        }
        const recipient = units.find((u) => u.id === later.destUnitId)?.name ?? null;
        evidence.push({kind: "laterCast", spellId: later.spellId, atS: at, recipient});
        parts.push(`later ${spell(later)} cast at ${seconds(at)} (outside this response window; cast target ${recipient ?? "unknown"})`);
      }
    }

    for (const cast of succeeded) {
      if (!within(combatTime(cast))) continue;
      const copy = allyCopyEvidence(owner.id, cast, friends);
      if (copy?.unit.id !== target.id) continue;
      const applied = (target.auraEvents ?? []).some((r) =>
        r.spellId === cast.spellId && r.srcUnitId === owner.id &&
        r.destUnitId === target.id &&
        (r.logLine.event === LogEvent.SPELL_AURA_APPLIED || r.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
        within(combatTime(r)) && Math.abs(combatTime(r) - combatTime(cast)) <= ALLY_COPY_PAIR_MS,
      );
      if (applied) {
        evidence.push({kind: "allyCopy", spellId: cast.spellId, recipient: target.name, atS: (combatTime(cast) - start) / 1000});
        parts.push(`${spell(cast)} cast at ${rel(combatTime(cast))}; ally copy applied to ${target.name}`);
      }
    }
    const link = linkObservation(combat, owner, units, friends, target, within, rel);
    if (link) {
      evidence.push(link.evidence);
      parts.push(link.note);
    }
    if (parts.length > 0)
      notes.push({ eventId: event.id, evidence, note: `Observed responses — ${parts.join("; ")}` });
  }
  return notes;
}

function linkObservation(
  combat: AtomicArenaCombat,
  owner: ICombatUnit,
  units: readonly ICombatUnit[],
  friends: readonly ICombatUnit[],
  target: ICombatUnit,
  within: (ms: number) => boolean,
  rel: (ms: number) => string,
): {note: string; evidence: DecisionEvidence} | undefined {
  const pets = new Set(
    units.filter((u) => u.ownerId === owner.id).map((u) => u.id),
  );
  if (pets.size === 0) return undefined;
  const isTransfer = (r: IHpEvent, holder: ICombatUnit) =>
    r.spellId === LINK_TRANSFER && pets.has(r.srcUnitId) &&
    r.destUnitId === holder.id && Math.abs(r.effectiveAmount) > 0 &&
    within(combatTime(r));
  const targetRows = [...(target.damageIn ?? []), ...(target.healIn ?? [])];
  const pulse = targetRows.filter((r) => isTransfer(r, target))
    .sort((a, b) => combatTime(a) - combatTime(b))[0];
  if (!pulse) return undefined;
  const ms = combatTime(pulse);
  const samePulse = (r: IHpEvent, holder: ICombatUnit) =>
    isTransfer(r, holder) && r.srcUnitId === pulse.srcUnitId && combatTime(r) === ms;
  const transfers = friends.flatMap((u) => [
    ...(u.healIn ?? []).filter((r) => samePulse(r, u))
      .map((r) => ({unit: u.name, hp: Math.abs(r.effectiveAmount)})),
    ...(u.damageIn ?? []).filter((r) => samePulse(r, u))
      .map((r) => ({unit: u.name, hp: -Math.abs(r.effectiveAmount)})),
  ]);
  const coverage = (target.auraEvents ?? []).length
    ? buildAuraIntervals(target, combat).find((a) =>
        a.spellId === LINK_AURA && a.srcUnitId === pulse.srcUnitId &&
        !a.inferredStart && !a.inferredEnd &&
        a.toS >= (ms - combat.startTime) / 1000 &&
        within(combat.startTime + Math.round(a.fromS * 1000)),
      )
    : undefined;
  const reduction = coverage && within(combat.startTime + Math.round(coverage.toS * 1000))
    ? { recipient: target.name, fromS: coverage.fromS, toS: coverage.toS }
    : undefined;
  const covered = reduction
    ? `; separate observed damage-reduction aura on ${target.name} from ${seconds(reduction.fromS)} to ${seconds(reduction.toS)}`
    : "";
  const labels = transfers.map(({unit, hp}) => `${unit} ${hp > 0 ? "+" : "−"}${Math.abs(hp)} HP`);
  return {
    evidence: {kind: "redistribution", atS: (ms - combat.startTime) / 1000, transfers, ...(reduction ? {reduction} : {})},
    note: `Spirit Link redistribution at ${rel(ms)} (${labels.join(", ")})${covered}`,
  };
}
