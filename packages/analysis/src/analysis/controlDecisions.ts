import {
  type AtomicArenaCombat,
  CombatUnitReaction,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { pressBlockedIntervalsForSpells } from "../utils/cannotCastIntervals";
import { filterRealPresses, isAutoEffectRow, noPressForUnit } from "../utils/castPress";
import {
  analyzePlayerCCAndTrinket,
  ccLoggedEnd,
  pvpTrinketStateAt,
} from "../utils/ccTrinketAnalysis";
import { isStasisReplayCast } from "../utils/combatStates";
import {
  type ControlApplication,
  controlApplications,
  controlRestrictsSpell,
} from "../utils/controlLifecycle";
import {
  isAllyCastableDefensive,
  isPassiveProcCast,
  unitCooldownLedger,
} from "../utils/cooldowns";
import { MEDALLION_SPELL_ID } from "../utils/pvpTrinketUses";
import { roundEndMs } from "../utils/roundEnd";
import { DEATH_CC_LOOKBACK_S } from "./candidates/death";
import type { DecisionEvidence, DecisionObservation } from "./decisionEvidence";
import { fmtFactTime } from "./factFormat";
import type { CandidateEvent } from "./types";

// A nearby post-death receipt is context only. It never supports a pre-death action.
const POST_DEATH_RECEIPT_MS = 1000;

/** The unit's own cast rows that are a press's: no replay, no automatic
 *  effect row, no passive trigger. Log order. */
export function ownPressRows(owner: ICombatUnit) {
  const rows = owner.spellCastEvents ?? [];
  const noPress = noPressForUnit(owner, rows);
  return rows.filter((row) =>
    row.srcUnitId === owner.id &&
    row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    !noPress(row) &&
    !isAutoEffectRow(row, rows) &&
    !isPassiveProcCast(row) &&
    !isStasisReplayCast(owner, row.spellId, row.timestamp, row.logLine.lineIndex),
  );
}

function loggedPresses(owner: ICombatUnit) {
  return filterRealPresses(ownPressRows(owner)).sort(
    (a, b) => a.logLine.timestamp - b.logLine.timestamp,
  );
}

function skillRestrictions(
  owner: ICombatUnit,
  units: ICombatUnit[],
  enemyIds: Set<string>,
  skill: string,
  windows: readonly ControlApplication[],
  from: number,
  death: number,
  time: (ms: number) => string,
  start: number,
  evidence: DecisionEvidence[],
): string[] {
  const known = windows.filter((c) => c.close && !c.uncertainAt);
  const blocked = pressBlockedIntervalsForSpells(owner, enemyIds, [skill], units, false, {
    hardCcPerSpell: true,
    lifeSavingCounts: true,
  }).filter((c) => c.from < death && c.to > from);
  const edges = [...new Set([
    from,
    death,
    ...known.flatMap((c) => [Math.max(from, c.opening.ms), Math.min(death, c.close!.ms)]),
    ...blocked.flatMap((c) => [Math.max(from, c.from), Math.min(death, c.to)]),
  ])].sort((a, b) => a - b);
  const rows: string[] = [];
  for (const [i, left] of edges.slice(0, -1).entries()) {
    const right = edges[i + 1]!;
    const active = known.filter((c) => c.opening.ms <= left && c.close!.ms > left);
    const named = new Set(
      active
        .filter((c) => controlRestrictsSpell(c.opening.spellId, owner, skill, false) === true)
        .map((c) => c.opening.spellName),
    );
    for (const c of blocked)
      if ((c.lockout || c.self) && c.from <= left && c.to > left)
        named.add(getEnglishSpellName(c.spellId) + (c.lockout ? " school lockout" : " (own state)"));
    if (!named.size && !active.length) continue;
    const state = named.size
      ? "blocked"
      : active.some((c) => controlRestrictsSpell(c.opening.spellId, owner, skill, false) !== false) ||
          windows.some((c) => (!c.close || c.uncertainAt) && c.opening.ms < right)
        ? "unknown" : "notBlockedByControl";
    const controls = named.size ? [...named] : [...new Set(active.map((c) => c.opening.spellName))];
    evidence.push({kind: "restriction", spellId: skill, fromMs: left - start, toMs: right - start, state, controls});
    const detail = state === "blocked" ? `blocked by ${controls.join(" + ")}`
      : state === "unknown" ? "restriction uncertain" : `${controls.join(" + ")} did not block it`;
    rows.push(`skill restriction: ${getEnglishSpellName(skill)} ${time(left)}–${time(right)} ${detail}`);
  }
  return rows;
}

/** Evidence attached to existing healer-lock candidates, without adding a coaching verdict. */
export function controlDecisions(
  combat: AtomicArenaCombat,
  owner: ICombatUnit,
  events: readonly CandidateEvent[],
): DecisionObservation[] {
  const relevant = events.filter((e) =>
    e.type === "death-setup" &&
    e.facts.kind === "healer-locked" &&
    e.facts.healer === owner.name,
  );
  if (!relevant.length) return [];
  const units = Object.values(combat.units);
  if (!units.some((u) => u.id === owner.id && u.reaction === CombatUnitReaction.Friendly))
    return [];
  const enemies = units.filter((u) => u.info && u.reaction === CombatUnitReaction.Hostile);
  const playerIds = new Set(enemies.map((u) => u.id));
  const pets = units.filter((u) => u.ownerId && playerIds.has(u.ownerId));
  const enemyIds = new Set([...playerIds, ...pets.map((u) => u.id)]);
  const summary = analyzePlayerCCAndTrinket(owner, enemies, combat, pets);
  const start = combat.startTime;
  const end = roundEndMs(combat);
  const time = (ms: number) => `${((ms - start) / 1000).toFixed(3)}s`;
  const controls = controlApplications(owner).filter((c) =>
    c.opening.source !== undefined && enemyIds.has(c.opening.source),
  );
  const presses = loggedPresses(owner);
  const skills = [...new Set(unitCooldownLedger(owner, combat)
    .map((cd) => cd.spellId)
    .filter(isAllyCastableDefensive))];

  return relevant.flatMap((event) => {
    const deaths = units
      .filter((u) => u.id !== owner.id && u.reaction === owner.reaction && u.name === event.facts.victim)
      .flatMap((u) => (u.deathRecords ?? []).map(({ timestamp }) => ({
        unit: u, ms: timestamp, seconds: (timestamp - start) / 1000,
      })))
      .filter(({ unit, ms, seconds }) =>
        ms > start && ms <= end &&
        fmtFactTime(seconds) === event.facts.deathT &&
        `death-setup:${unit.id}:${Math.round(seconds)}:healer-locked` === event.id,
      );
    if (deaths.length !== 1) return [];
    const [{ unit: victim, ms: death }] = deaths;
    const from = Math.max(start, death - DEATH_CC_LOOKBACK_S * 1000);
    const windows = controls.filter((c) =>
      c.opening.ms < death && (c.close?.ms ?? Infinity) > from,
    );
    if (!windows.length) return [];
    const clauses: string[] = [];
    const evidence: DecisionEvidence[] = [];
    for (const c of windows) {
      const to = c.close?.ms;
      const name = c.opening.spellName;
      const application = {
        spell: name, spellId: c.opening.spellId, fromMs: c.opening.ms - start,
        sourceUnitId: c.opening.source, targetUnitId: c.opening.target,
        lineIndex: c.opening.lineIndex,
      };
      if (to === undefined || c.uncertainAt) {
        if (c.opening.ms >= from) {
          evidence.push({kind: "control", ...application, end: "unknown"});
          clauses.push(`control: ${name} landed at ${time(c.opening.ms)}, end unconfirmed`);
        }
        continue;
      }
      evidence.push({kind: "control", ...application,
        end: to > death ? "activeAtDeath" : to - start});
      if (to > death) {
        clauses.push(`control: ${name} landed at ${time(c.opening.ms)}, still recorded at the death`);
        continue;
      }
      clauses.push(`control: ${name} ${time(c.opening.ms)}–${time(to)}`);
      const cc = summary.ccInstances.find((x) =>
        x.spellId === c.opening.spellId &&
        x.sourceId === c.opening.source &&
        start + Math.round(x.atSeconds * 1000) === c.opening.ms &&
        start + Math.round((x.atSeconds + x.durationSeconds) * 1000) === to,
      );
      const release = {
        kind: "release", ...application, atMs: to - start, closeLineIndex: c.close?.lineIndex,
      } as const;
      if (cc?.trinketState === "used") {
        evidence.push({...release, cause: "trinket"});
        clauses.push(`release: ${name} at ${time(to)} by PvP trinket (cut short; had not expired)`);
      } else if (cc?.trinketState === "racial_break" && cc.breakRacialName) {
        evidence.push({...release, cause: "racial", by: cc.breakRacialName});
        clauses.push(`release: ${name} at ${time(to)} by ${cc.breakRacialName} (cut short; had not expired)`);
      } else if (cc) {
        const end = ccLoggedEnd(owner, cc, start);
        evidence.push(end?.kind === "dispelled" || end?.kind === "broken"
          ? {...release, cause: end.kind, by: end.spellName, byUnitId: end.byUnitId}
          : {...release, cause: end?.kind === "death" ? "death" : "unknown"});
        const cause = end?.kind === "dispelled" ? `dispelled by ${end.spellName}`
          : end?.kind === "broken" ? `broken by ${end.spellName}`
          : end?.kind === "death" ? "holder died"
          : "cause not established";
        clauses.push(`release: ${name} at ${time(to)}, ${cause}`);
      }
    }
    const earliest = windows.find((c) => c.opening.ms >= from);
    if (earliest) {
      const state = pvpTrinketStateAt(summary, (earliest.opening.ms - start) / 1000);
      if (state && !(state.state === "uncertain" && state.untold)) {
        evidence.push({kind: "trinketState", state: state.state, atMs: earliest.opening.ms - start});
        clauses.push(`trinket cooldown at ${time(earliest.opening.ms)}: ${state.state === "ready"
          ? "model ready; use there unverified"
          : state.state === "out" ? "on cooldown" : "uncertain"}`);
      }
    }
    for (const press of presses) {
      const ms = press.logLine.timestamp;
      if (ms < from || ms > Math.min(combat.endTime, death + POST_DEATH_RECEIPT_MS)) continue;
      const relation = ms < death
        ? `${death - ms} ms before death`
        : ms > death ? `${ms - death} ms after death` : "same millisecond as death";
      const receipt = {
        spellId: press.spellId, sourceUnitId: press.srcUnitId, targetUnitId: press.destUnitId,
        lineIndex: press.logLine.lineIndex, atMs: ms - start, deathMs: death - start,
      };
      if (press.spellId === MEDALLION_SPELL_ID) {
        evidence.push({kind: "trinket", ...receipt});
        clauses.push(`trinket success: PvP trinket at ${time(ms)} (${relation})`);
      } else if (ms < death && press.destUnitId === victim.id && isAllyCastableDefensive(press.spellId)) {
        const spell = getEnglishSpellName(press.spellId, press.spellName);
        evidence.push({kind: "save", ...receipt, spell, recipient: victim.name});
        clauses.push(`logged press: ${spell} on ${victim.name} at ${time(ms)} (${relation})`);
      }
    }
    const windowControlIds = new Set(windows.map((c) => c.opening.spellId));
    for (const skill of skills) {
      const earlier = presses
        .filter((press) => press.spellId === skill && press.logLine.timestamp >= start && press.logLine.timestamp < from)
        .flatMap((press) => {
          const ms = press.logLine.timestamp;
          const witness = controls.find((c) =>
            windowControlIds.has(c.opening.spellId) &&
            c.close && !c.uncertainAt &&
            c.opening.ms < ms && ms < c.close.ms &&
            controlRestrictsSpell(c.opening.spellId, owner, skill, press.destUnitId === owner.id) === false,
          );
          return witness ? [{ ms, name: witness.opening.spellName }] : [];
        }).at(-1);
      if (earlier) {
        evidence.push({kind: "earlierPress", spellId: skill, atMs: earlier.ms - start, during: earlier.name});
        clauses.push(`earlier same-round press: ${getEnglishSpellName(skill)} at ${time(earlier.ms)} during ${earlier.name}`);
      }
      clauses.push(...skillRestrictions(owner, units, enemyIds, skill, windows, from, death, time, start, evidence));
    }
    return clauses.length
      ? [{
          eventId: event.id,
          evidence,
          note: `Control decision evidence for ${victim.name}'s death at ${time(death)} (round clock): ${clauses.join("; ")}. Skill restrictions describe control only; cooldown (except the separately stated trinket model), GCD, range, and line of sight are unverified here.`,
        }]
      : [];
  });
}
