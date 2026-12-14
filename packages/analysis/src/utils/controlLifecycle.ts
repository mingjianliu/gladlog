import {
  type ICombatEvent,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { disarmSpellIds } from "../data/spellTags";
import {
  auraBreaksBeforeRemoved,
  dropAuraRebroadcasts,
  isAuraCloseEvent,
  supersededAuraBreaks,
} from "./auraIntervals";
import {
  controlLetsPress,
  isHardCcAura,
  isSilenceEffectAura,
} from "./cannotCastIntervals";
import { isAutoEffectRow, isNoPressRow } from "./castPress";
import { isStasisReplayCast } from "./combatStates";
import { isPassiveProcCast, playerTalentIdSets } from "./cooldowns";
import { ROOT_SPELL_IDS } from "./rootReachability";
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
  // Only review can use a later named REMOVED to measure how long a
  // damage-breakable control stayed up after the reported hit.
  const followup = new Map<number, { source: string; line: number }>();
  if (mergeRebroadcasts && supersededAuraBreaks(auraRows).size > 0)
    for (const end of auraRows) {
      const line = end.logLine.lineIndex;
      if (line === undefined) continue;
      for (const hit of auraBreaksBeforeRemoved(auraRows, end)) {
        const breakLine = hit.logLine.lineIndex;
        if (breakLine !== undefined)
          followup.set(breakLine, { source: end.srcUnitId, line });
      }
    }
  const breakEnds = new Set<number>();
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
    const isDispel = row.event === LogEvent.SPELL_DISPEL;
    // DISPEL has the removed aura in extraSpellId. A BROKEN_SPELL row
    // already carries the broken aura in spellId.
    const id = isDispel ? (row.extraSpellId ?? row.spellId) : row.spellId;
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
    if (!isDispel && !isAuraCloseEvent(row.event)) continue;
    const ending =
      row.lineIndex === undefined ? undefined : followup.get(row.lineIndex);
    // A same-name hit on overlapping controls has no source of its own.
    // Only the immediate next raw row can identify that copy unambiguously.
    if (
      ending &&
      (copies.length === 1 || row.lineIndex === ending.line - 1) &&
      copies.some((copy) => copy.opening.source === ending.source)
    ) {
      breakEnds.add(ending.line);
      continue;
    }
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
        ? row.lineIndex !== undefined && breakEnds.has(row.lineIndex)
          ? "broken"
          : "removed"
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

function isControlPress(
  unit: ICombatUnit,
  cast: ICombatUnit["spellCastEvents"][number],
  rows: readonly ICombatUnit["spellCastEvents"][number][],
): boolean {
  return (
    cast.srcUnitId === unit.id &&
    cast.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    !isNoPressRow(cast, rows) &&
    !isAutoEffectRow(cast, rows) &&
    !isPassiveProcCast(cast) &&
    !isStasisReplayCast(
      unit,
      cast.spellId,
      cast.timestamp,
      cast.logLine.lineIndex,
    )
  );
}

/** A witness for the native timeline. One reader per holder builds the raw
 * ledger once, and only admits casts inside a uniquely closed aura. */
export function makeControlPressWitness(
  unit: ICombatUnit,
  applications: readonly ControlApplication[] = controlApplications(unit),
) {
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
        e.timestamp > window.fromMs &&
        e.timestamp < end &&
        controlRestrictsSpell(
          window.spellId,
          unit,
          e.spellId,
          e.destUnitId === unit.id,
        ) === false &&
        isControlPress(unit, e, casts),
    );
    return observed && rowEvidence(observed);
  };
}
