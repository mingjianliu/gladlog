import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type IHpEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { rejectKindOf } from "../context/spellOutcomeLines";
import { getEnglishSpellName } from "../data/spellEffectData";
import { ALLY_COPY_PAIR_MS, allyCopyEvidence } from "../utils/allyCopyWall";
import { buildAuraIntervals } from "../utils/auraIntervals";
import type { RawStreams } from "../utils/rawStreams";
import { roundEndMs } from "../utils/roundEnd";
import { CD_HOARD_RESPONSE_S } from "./candidates/cooldownTiming";
import { DEATH_CC_LOOKBACK_S } from "./candidates/death";
import { refusalReasonWords } from "./candidates/shared";
import { RESPONSE_PRE_MS } from "./crisisDecisionPoints";
import { type DecisionEvidence, type DecisionObservation, readyKitNames, rejectionCode } from "./decisionEvidence";
import type { CandidateEvent } from "./types";

// The cast, damage-reduction aura, and redistribution pulse have distinct
// log IDs. See the Spirit Link Totem entry in MITIGATION_TABLE and 98021
// in REDISTRIBUTION_DAMAGE_IDS.
const LINK_AURA = "325174";
export const LINK_TRANSFER = "98021";
// A separately labelled look-forward for a ready CD's next logged press.
// This does not extend the crisis response window or price saving the CD.
const LATER_CAST_LOOKAHEAD_S = 20;
const LATER_REFUSAL_LOOKBACK_S = 1;
/** A chosen spell with more landed heals than this is sampled, and labelled. */
export const HEAL_ROWS_PER_SPELL = 3;
export const OBSERVED_RESPONSES = "Observed responses — ";
// Unit names carry no space and no semicolon, in the log or as aliases.
const HEAL_ROW =
  /^((?:(?! (?:heal|tick) by |;).)+) (heal|tick) by (\S+) on (\S+) at (\d+(?:\.\d+)?)s \(\+(\d+) HP(?:, (first|largest|first and largest) of (\d+) landed in this window)?\)$/;
const UNLISTED =
  /^(?:sample only, (\d+) more landed heals? on \S+ in this window (?:is|are) not listed|no heal row listed, (\d+) heals? landed on \S+ in this window)$/;
// A part that reads like a heal row or a count and fits neither grammar.
const HEAL_LIKE = / (?:heal|tick) by |landed heal|heals? landed on/;

export interface ObservedHealRow {
  spell: string; tick: boolean; source: string; recipient: string;
  atS: number; hp: number; landed?: number; first: boolean; largest: boolean;
}
/** Reads the heal rows and the unlisted count back from a rendered note.
 * The gate (`checkObservedResponseSampling`) re-parses with this, so the
 * grammar has one owner. Other observations in the note are skipped. */
export function observedHealRows(
  note: string,
): { rows: ObservedHealRow[]; unlisted: number | undefined; noRowListed: boolean; countClauses: number; unread: string[] } | undefined {
  if (!note.startsWith(OBSERVED_RESPONSES)) return undefined;
  const rows: ObservedHealRow[] = [];
  const unread: string[] = [];
  let unlisted: number | undefined;
  let noRowListed = false;
  let countClauses = 0;
  for (const part of note.slice(OBSERVED_RESPONSES.length).split("; ")) {
    const count = UNLISTED.exec(part);
    const m = HEAL_ROW.exec(part);
    if (count) {
      countClauses += 1;
      unlisted = Number(count[1] ?? count[2]);
      noRowListed = count[2] !== undefined;
    }
    else if (m)
      rows.push({
        spell: m[1]!, tick: m[2] === "tick", source: m[3]!, recipient: m[4]!,
        atS: Number(m[5]), hp: Number(m[6]),
        ...(m[8] ? { landed: Number(m[8]) } : {}),
        first: !!m[7]?.includes("first"), largest: !!m[7]?.includes("largest"),
      });
    else if (HEAL_LIKE.test(part)) unread.push(part);
  }
  return { rows, unlisted, noRowListed, countClauses, unread };
}

const seconds = (s: number) => s.toFixed(3).replace(/\.?0+$/, "") + "s";
const spell = (row: { spellId: string; spellName: string }) =>
  getEnglishSpellName(row.spellId, row.spellName);
const combatTime = (row: { logLine: { timestamp: number } }) =>
  row.logLine.timestamp;
// Log order: the row's millisecond, then its line inside that millisecond.
const logOrder = (
  a: { logLine: { timestamp: number; lineIndex?: number } },
  b: { logLine: { timestamp: number; lineIndex?: number } },
) => combatTime(a) - combatTime(b) || (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0);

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
  // whole milliseconds first: the note and the evidence print one value
  const rel = (ms: number) => seconds(Math.round(ms - start) / 1000);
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
    const landed = (target.healIn ?? [])
      .filter((r) =>
        r.destUnitId === target.id &&
        r.spellId !== LINK_TRANSFER &&
        r.effectiveAmount > 0 &&
        within(combatTime(r)),
      )
      .sort(logOrder);
    const heals = landed.filter((r) => r.srcUnitId === owner.id || r.srcUnitId === target.id);
    // At most two spells per source, chosen by their largest landed heal.
    // The largest heal is not the first one: each chosen spell keeps its
    // first landed heal, its first at or after the anchor and its largest,
    // and says so when that leaves others out. These are landing times.
    // They establish no press, no reaction time and no outcome. A periodic
    // heal remains a tick, with no press inferred from it.
    const healing = [owner.id, ...(target.id === owner.id ? [] : [target.id])]
      .flatMap((id) => {
        const mine = heals.filter((r) => r.srcUnitId === id);
        const ranked = [...mine].sort((a, b) => b.effectiveAmount - a.effectiveAmount);
        const top = ranked[0];
        if (!top) return [];
        const second = ranked.find((r) => r.spellId !== top.spellId);
        // A reader tells spells apart by name, so a chosen spell's rows
        // are every heal of that name from this source, whatever ids the
        // log filed them under (a direct heal and its periodic twin).
        const names = [...new Set((second ? [top, second] : [top]).map(spell))];
        return names.flatMap((name) => {
          const rows = mine.filter((r) => spell(r) === name);
          const first = rows[0]!;
          const after = rows.find((r) => combatTime(r) >= anchor);
          const largest = rows.reduce((a, b) => (b.effectiveAmount > a.effectiveAmount ? b : a));
          const kept = rows.length <= HEAL_ROWS_PER_SPELL
            ? rows
            : rows.filter((r) => r === first || r === after || r === largest);
          const sampled = kept.length < rows.length;
          return kept.map((row) => ({
            row,
            ...(sampled ? { landed: rows.length } : {}),
            ...(sampled && row === first ? { first: true as const } : {}),
            ...(sampled && row === largest ? { largest: true as const } : {}),
          }));
        });
      })
      .sort((a, b) => logOrder(a.row, b.row));
    for (const { row: r, ...sample } of healing) {
      const who = r.srcUnitId === owner.id ? owner.name : target.name;
      const kind = r.logLine.event === LogEvent.SPELL_PERIODIC_HEAL ? "tick" : "heal";
      evidence.push({
        kind: "heal", source: who, recipient: target.name, spellId: r.spellId,
        // whole milliseconds, as the note prints them (a 4-decimal log)
        atS: Math.round(combatTime(r) - start) / 1000, tick: kind === "tick", hp: r.effectiveAmount,
        ...sample,
      });
      const role = [sample.first && "first", sample.largest && "largest"].filter(Boolean).join(" and ");
      const of = role ? `, ${role} of ${sample.landed} landed in this window` : "";
      parts.push(`${spell(r)} ${kind} by ${who} on ${target.name} at ${rel(combatTime(r))} (+${r.effectiveAmount} HP${of})`);
    }
    const unlisted = landed.length - healing.length;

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
        parts.push(`${name} rejected at ${seconds(r.tSeconds)} (${refusalReasonWords(r.reason, r.obscuredBy)}; target unknown)`);
      }
      const readyNames = new Set(readyKitNames(event));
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
          // the reason in the prompt's words (`refusalReasonWords`, user ruling
          // 2026-10-14): the client's "not ready" answer is "not ready yet" —
          // `refusalWhy` alone has no word for it and printed "client reason not
          // translated" (advice repair N10: 4 of the 8 refusals in 30 rounds)
          parts.push(`later ${spell(later)} rejected at ${seconds(refusedBefore.tSeconds)} (${refusalReasonWords(refusedBefore.reason, refusedBefore.obscuredBy)}; target unknown)`);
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
    // Said even when no row is listed: a teammate's heals are not absent.
    if (unlisted > 0) {
      // A sample can omit most of the effective HP before a friendly death.
      // Use the same landed rows and bounds. Never infer a pet's owner or
      // treat an unidentified source as a teammate.
      const totals = event.type === "death" ? deathHealingTotals(landed, friends, from - start, to - start) : undefined;
      evidence.push({ kind: "healsUnlisted", recipient: target.name, count: unlisted, ...(totals ? { totals } : {}) });
      const s = unlisted === 1 ? "" : "s";
      parts.push(healing.length
        ? `sample only, ${unlisted} more landed heal${s} on ${target.name} in this window ${unlisted === 1 ? "is" : "are"} not listed`
        : `no heal row listed, ${unlisted} heal${s} landed on ${target.name} in this window`);
      if (totals) {
        const sources = totals.bySource.map(({ source, hp }) => `${source ?? "other sources"} +${hp}`);
        parts.push(`Effective healing on ${target.name} from ${seconds(totals.fromS)} to ${seconds(totals.throughS)} including listed rows: ${totals.hp} HP (${sources.join(", ")})`);
      }
    }
    if (parts.length > 0)
      notes.push({ eventId: event.id, evidence, note: OBSERVED_RESPONSES + parts.join("; ") });
  }
  return notes;
}

function deathHealingTotals(
  landed: readonly IHpEvent[],
  friends: readonly ICombatUnit[],
  fromMs: number,
  throughMs: number,
) {
  const sources = new Map(friends.map(u => [u.id, u.name]));
  const amounts = new Map<string | undefined, number>();
  let hp = 0;
  for (const row of landed) {
    const name = sources.get(row.srcUnitId);
    const source = name && friends.filter(u => u.name === name).length === 1 ? name : undefined;
    amounts.set(source, (amounts.get(source) ?? 0) + row.effectiveAmount);
    hp += row.effectiveAmount;
  }
  const bySource = Array.from(amounts, ([source, hp]) => source ? { source, hp } : { hp })
    .sort((a, b) => b.hp - a.hp);
  return { fromS: Math.round(fromMs) / 1000, throughS: Math.round(throughMs) / 1000, hp, bySource };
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
