import {
  type AtomicArenaCombat,
  type ICombatEvent,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { disarmSpellIds } from "../data/spellTags";
import { dropAuraRebroadcasts, isAuraCloseEvent } from "./auraIntervals";
import {
  controlLetsPress,
  isHardCcAura,
  isSilenceEffectAura,
} from "./cannotCastIntervals";
import { isNoPressRow } from "./castPress";
import { renderedCcDuration } from "./ccTrinketAnalysis";
import { isStasisReplayCast } from "./combatStates";
import { playerTalentIdSets } from "./cooldowns";
import { fmtTime } from "./renderGrid";
import {
  ROOT_SPELL_IDS,
  rootedCastsOnOthers,
  rootIntervalsInRound,
  rootSweptSeconds,
} from "./rootReachability";
import { roundEndMs } from "./roundEnd";
import {
  isSilenceableCast,
  isUnsilenceableCast,
  isWeaponRequiredCast,
} from "./spellMechanics";

type ControlKind = "root" | "silence" | "disarm" | "hard control";
type Row = ReturnType<typeof rowEvidence>;

function rowEvidence(e: ICombatEvent) {
  return {
    event: e.logLine.event,
    ms: e.logLine.timestamp,
    lineIndex: e.logLine.lineIndex,
    spellId: e.spellId,
    spellName: getEnglishSpellName(e.spellId, e.spellName),
    source: e.srcUnitId,
    target: e.destUnitId,
  };
}

function kindOf(id: string): ControlKind | undefined {
  if (ROOT_SPELL_IDS.has(id)) return "root";
  if (isSilenceEffectAura(id)) return "silence";
  if (disarmSpellIds.has(id)) return "disarm";
  if (isHardCcAura(id)) return "hard control";
}

export interface ControlApplication {
  kind: ControlKind;
  opening: Row;
  refreshes: Row[];
  close?: Row;
  closeKind?: "removed" | "broken" | "dispelled";
  uncertainAt?: Row;
}

// A raw observation ledger for the offline review. An unpaired application can
// prove its landing, and traffic following it needs a separately observed end.
export function controlApplications(
  unit: ICombatUnit,
  mergeRebroadcasts = true,
): ControlApplication[] {
  const auras = (unit.auraEvents ?? []).filter(
    (e) =>
      e.destUnitId === unit.id && e.auraType === "DEBUFF" && kindOf(e.spellId),
  );
  const auraRows = mergeRebroadcasts ? dropAuraRebroadcasts(auras) : auras;
  const rows = [
    ...auraRows,
    ...(unit.actionIn ?? []).filter(
      (e) =>
        e.destUnitId === unit.id &&
        e.logLine.event === LogEvent.SPELL_DISPEL &&
        e.extraSpellId !== undefined &&
        kindOf(e.extraSpellId),
    ),
  ]
    .map((e) => ({
      ...rowEvidence(e),
      extraSpellId: "extraSpellId" in e ? e.extraSpellId : undefined,
    }))
    .sort((a, b) => a.ms - b.ms || (a.lineIndex ?? 0) - (b.lineIndex ?? 0));
  const all: ControlApplication[] = [];
  const open = new Map<string, ControlApplication[]>();
  for (const row of rows) {
    const id = row.extraSpellId ?? row.spellId;
    const copies = open.get(id) ?? [];
    const index = copies.findIndex((x) => x.opening.source === row.source);
    if (
      row.event === LogEvent.SPELL_AURA_APPLIED ||
      row.event === LogEvent.SPELL_AURA_REFRESH
    ) {
      if (index >= 0 && row.event === LogEvent.SPELL_AURA_REFRESH) {
        copies[index].refreshes.push(row);
        continue;
      }
      if (index >= 0) copies.splice(index, 1)[0].uncertainAt = row;
      const entry = { kind: kindOf(id)!, opening: row, refreshes: [] };
      all.push(entry);
      copies.push(entry);
      open.set(id, copies);
      continue;
    }
    const isDispel = row.event === LogEvent.SPELL_DISPEL;
    if (!isDispel && !isAuraCloseEvent(row.event)) continue;
    const close =
      isDispel || row.event !== LogEvent.SPELL_AURA_REMOVED
        ? copies.length === 1
          ? 0
          : -1
        : index;
    if (close < 0) {
      if (isDispel || row.event !== LogEvent.SPELL_AURA_REMOVED) {
        for (const copy of copies) copy.uncertainAt = row;
        open.delete(id);
      }
      continue;
    }
    const entry = copies.splice(close, 1)[0];
    if (
      row.ms === entry.opening.ms &&
      (row.lineIndex === undefined || entry.opening.lineIndex === undefined)
    ) {
      entry.uncertainAt = row;
      continue;
    }
    entry.close = row;
    entry.closeKind = isDispel
      ? "dispelled"
      : row.event === LogEvent.SPELL_AURA_REMOVED
        ? "removed"
        : "broken";
  }
  return all;
}

/** Whether this particular aura restricts the named spell. Range and movement
 * requirements are separate. Undefined means the cited relation is unknown. */
export function controlRestrictsSpell(
  auraId: string,
  unit: ICombatUnit,
  spellId: string,
  onSelf: boolean,
): boolean | undefined {
  const kind = kindOf(auraId);
  if (kind === "root") return false;
  if (kind === "disarm") return isWeaponRequiredCast(spellId);
  if (kind === "silence") {
    if (isSilenceableCast(spellId)) return true;
    if (isUnsilenceableCast(spellId)) return false;
    return undefined;
  }
  if (kind === "hard control")
    return !controlLetsPress({ spellId: auraId, lockout: false }, spellId, {
      pvpTalentIds: playerTalentIdSets(unit).pvpTalentIds,
      onSelf,
      lifeSavingCounts: true,
    });
}

/** Time-only lookup excludes boundary milliseconds. The answer is for a
 * particular spell, with observed success available separately as evidence. */
export function controlStateAt(
  applications: readonly ControlApplication[],
  unit: ICombatUnit,
  ms: number,
  spellId: string,
  onSelf = true,
) {
  return applications
    .filter(
      (a) =>
        a.opening.ms < ms &&
        (a.close === undefined || ms < a.close.ms) &&
        (a.uncertainAt === undefined || ms < a.uncertainAt.ms),
    )
    .map((application) => {
      const restricted = controlRestrictsSpell(
        application.opening.spellId,
        unit,
        spellId,
        onSelf,
      );
      return {
        application,
        spell:
          application.close === undefined || restricted === undefined
            ? "unknown"
            : restricted
              ? "restricted"
              : "allowed",
      } as const;
    });
}

export interface ControlPressWindow {
  spellId: string;
  sourceId: string | undefined;
  fromMs: number;
  toMs: number;
}

/** A witness for the native timeline. One reader per holder builds the raw
 * ledger once, and only admits casts inside a uniquely closed aura. */
export function makeControlPressWitness(unit: ICombatUnit) {
  const applications = controlApplications(unit);
  const casts = unit.spellCastEvents ?? [];
  return (window: ControlPressWindow): Row | undefined => {
    if (!window.sourceId) return undefined;
    const matching = applications.filter(
      (a) =>
        a.opening.spellId === window.spellId &&
        a.opening.source === window.sourceId &&
        a.opening.ms === window.fromMs &&
        a.close &&
        !a.uncertainAt,
    );
    if (matching.length !== 1) return undefined;
    const [control] = matching;
    const end = Math.min(window.toMs, control.close!.ms);
    const observed = casts.find(
      (e) =>
        e.srcUnitId === unit.id &&
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        e.timestamp > window.fromMs &&
        e.timestamp < end &&
        controlRestrictsSpell(
          window.spellId,
          unit,
          e.spellId,
          e.destUnitId === unit.id,
        ) === false &&
        !isNoPressRow(e, casts) &&
        !isStasisReplayCast(unit, e.spellId, e.timestamp, e.logLine.lineIndex),
    );
    return observed && rowEvidence(observed);
  };
}

interface ControlReviewInput {
  combat: AtomicArenaCombat;
  friends: ICombatUnit[];
  enemies: ICombatUnit[];
  owner: ICombatUnit;
  text: string;
}

interface ReviewEvidence {
  rule: string;
  reason: string;
  unitId: string;
  before: string;
  after?: string;
  rows: unknown[];
}

const TIMELINE =
  /^(\d+:\d\d) +\[(ROOT|SILENCE|DISARM|CC ON TEAM|CC ON ENEMY|CC NOT LANDED)\] +(.*)$/;
const ROOT =
  /^(.*?) \(from .*?\) rooted (?:friendly|enemy) (?:\[YOU\] )?(\d+)\(.*? for ([\d.]+)s — (?:\[YOU\] )?(?:(\d+)\([^)]*\) )?.*?for (\d+)s — could not (attack|be healed)/;
const EFFECT = /^(?:\[YOU\] )?(\d+)\([^)]*\) ← (.+?) \((?:by |reflected back)/;
const PRINTED_DURATION = / \| (<1|\d+)s\b/;

export function reviewControl(input: ControlReviewInput): {
  text: string;
  evidence: ReviewEvidence[];
  checked: number;
} {
  const { combat, friends, enemies, owner, text } = input;
  const players = [
    ...new Map([owner, ...friends, ...enemies].map((u) => [u.id, u])).values(),
  ];
  const playerOf = new Map<string, ICombatUnit>();
  for (const [, pid, name, role] of text.matchAll(
    /<unit id="(\d+)" name="([^"]+)"[^>]*role="([^"]+)"/g,
  )) {
    const roster =
      role === "enemy" ? enemies : role === "log owner" ? [owner] : friends;
    const matches = roster.filter((u) => u.name === name);
    if (matches.length === 1) playerOf.set(pid, matches[0]);
  }
  const endMs = roundEndMs(combat);
  const arms = new Map<ICombatUnit, ControlApplication[]>();
  const applicationsOf = (u: ICombatUnit) => {
    let applications = arms.get(u);
    if (applications === undefined) {
      applications = controlApplications(u);
      arms.set(u, applications);
    }
    return applications;
  };
  const evidence: ReviewEvidence[] = [];
  let checked = 0;
  const lines = text.split("\n").map((line) => {
    const fact = TIMELINE.exec(line);
    if (!fact) return line;
    const [, time, tag, body] = fact;
    const record = (
      rule: string,
      reason: string,
      player: ICombatUnit,
      rows: unknown[],
      after?: string,
    ) => {
      evidence.push({
        rule,
        reason,
        unitId: player.id,
        before: line,
        rows,
        ...(after ? { after } : {}),
      });
      return after ?? line;
    };
    if (tag === "ROOT") {
      const root = ROOT.exec(body);
      const player = root && playerOf.get(root[2]);
      if (!root || !player) return line;
      const spans = rootIntervalsInRound(player, combat).filter(
        (span) =>
          fmtTime(span.fromS) === time &&
          (span.toS - span.fromS).toFixed(1) === root[3] &&
          getEnglishSpellName(span.spellId, span.spellName) === root[1],
      );
      if (spans.length !== 1) return line;
      const [span] = spans;
      checked++;
      const from = combat.startTime + span.fromS * 1000;
      const to = combat.startTime + span.toS * 1000;
      const grid = rootSweptSeconds(span);
      const casts = rootedCastsOnOthers(player, players, from, to).filter(
        (cast) => cast.atMs > from && cast.atMs < to,
      );
      const subject = playerOf.get(root[4]);
      const correctTarget = casts.filter((cast) =>
        root[6] === "be healed"
          ? cast.destId === subject?.id
          : players.some(
              (u) => u.id === cast.destId && u.reaction !== player.reaction,
            ),
      );
      const reached = new Set(
        correctTarget.map((cast) =>
          Math.floor((cast.atMs - combat.startTime) / 1000),
        ),
      );
      const maxUnreachable = grid.filter(
        (second) => !reached.has(second),
      ).length;
      const printed = Number(root[5]);
      const application = applicationsOf(player).find(
        (a) =>
          a.opening.spellId === span.spellId &&
          a.opening.source === span.srcUnitId &&
          Math.abs(a.opening.ms - from) < 0.01,
      );
      const rows = [application, ...correctTarget].filter(
        (row) => row !== undefined,
      );
      if (reached.size && maxUnreachable < printed) {
        return record(
          "root-reach",
          "Targeted success reduces the maximum number of unreachable grid seconds",
          player,
          rows,
          line
            .replace(
              `for ${printed}s — could not ${root[6]}`,
              `in the reach estimate — a successful cast reached the stated target during the root (at most ${maxUnreachable}s unreachable)`,
            )
            .replace(
              /; this stretch worked like hard CC(?: on the healer)?/,
              "",
            ),
        );
      }
      if (!line.includes("; this stretch worked like hard CC")) return line;
      return record(
        "root-mobility",
        "A positional reach observation does not establish a cast lock",
        player,
        rows,
        line.replace(
          /; this stretch worked like hard CC(?: on the healer)?/,
          "; movement was restricted by the root",
        ),
      );
    }
    const effect = EFFECT.exec(body);
    const player = effect && playerOf.get(effect[1]);
    if (!effect || !player) return line;
    if (tag === "CC NOT LANDED") {
      if (!body.includes(" — logged IMMUNE")) return line;
      const misses = (player.missesIn ?? []).filter(
        (e) =>
          e.missType === "IMMUNE" &&
          fmtTime((e.timestamp - combat.startTime) / 1000) === time &&
          getEnglishSpellName(e.spellId, e.spellName) === effect[2],
      );
      if (misses.length !== 1) return line;
      checked++;
      return line;
    }
    const matches = applicationsOf(player).filter(
      (a) =>
        a.opening.spellName === effect[2] &&
        fmtTime((a.opening.ms - combat.startTime) / 1000) === time,
    );
    if (matches.length !== 1) return line;
    checked++;
    const [application] = matches;
    const { opening, close, closeKind } = application;
    if (!close || close.ms > endMs) return line;
    const printed = PRINTED_DURATION.exec(body);
    const observed = renderedCcDuration({
      durationSeconds: (close.ms - opening.ms) / 1000,
    });
    if (
      opening.event === LogEvent.SPELL_AURA_APPLIED &&
      closeKind === "dispelled" &&
      printed &&
      !body.includes(" | dispelled by ") &&
      parseInt(printed[1], 10) >
        (observed === "<1s" ? 0 : parseInt(observed, 10))
    ) {
      return record(
        "control-dispel",
        "Exact target and dispelled aura with a single observed copy",
        player,
        [application],
        line.replace(
          printed[0],
          ` | ${observed} | dispelled by ${close.spellName}`,
        ),
      );
    }
    if (application.kind !== "silence" && application.kind !== "disarm")
      return line;
    const castRows = player.spellCastEvents ?? [];
    const act = castRows.find(
      (e) =>
        e.srcUnitId === player.id &&
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        e.timestamp > opening.ms &&
        e.timestamp < close.ms &&
        !isNoPressRow(e, castRows) &&
        controlStateAt([application], player, e.timestamp, e.spellId).some(
          (s) => s.spell === "allowed",
        ),
    );
    if (!act) return line;
    return record(
      "control-legal-press",
      "The log shows a successful spell permitted by this restriction",
      player,
      [application, rowEvidence(act)],
      `${line} | ${getEnglishSpellName(act.spellId, act.spellName)} successfully cast at ${fmtTime((act.timestamp - combat.startTime) / 1000)} during this ${application.kind}`,
    );
  });
  return { text: lines.join("\n"), evidence, checked };
}
