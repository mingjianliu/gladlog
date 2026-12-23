import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import {
  EVENT_COOLDOWN_REDUCTIONS,
  EVENT_HIT_SAME_USE_MS,
  eventReductionSecondsAt,
  landedHitRows,
} from "../data/talentScriptedCooldowns";
import { isAutomaticCastRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { talentRankOf } from "./talentOwnership";

export const thunderlordRecovery = { key: "385840", spec: "73", target: "1160" } as const;
const rule = EVENT_COOLDOWN_REDUCTIONS[thunderlordRecovery.key]!;
type Cast = ICombatUnit["spellCastEvents"][number];

export function indexThunderlordRecharge(
  unit: ICombatUnit,
  opening: ICombatUnit,
  casts: readonly Cast[],
  start: number,
) {
  const { key, spec } = thunderlordRecovery;
  if (String(opening.spec) !== spec || talentRankOf(opening, key) <= 0) return;
  const ids = rule.triggerHitIds!;
  const own = (row: Pick<Cast, "logLine" | "srcUnitId" | "timestamp">) =>
    row.srcUnitId === unit.id && row.timestamp > start + 1000 &&
    row.timestamp === row.logLine.timestamp && Number.isSafeInteger(row.logLine.lineIndex);
  const presses = casts.filter(row => own(row) && ids.includes(row.spellId) &&
    row.logLine.event === LogEvent.SPELL_CAST_SUCCESS && !isAutomaticCastRow(row));
  if (!presses.length) return;
  const receipts = landedHitRows(unit, ids).filter(own)
    .sort((a, b) => a.logLine.lineIndex! - b.logLine.lineIndex!)
    .flatMap(hit => {
      const target = hit.destUnitId;
      if (!target || target === unit.id) return [];
      const owners = presses.filter(press => press.spellId === hit.spellId &&
        press.logLine.lineIndex! < hit.logLine.lineIndex! &&
        press.timestamp <= hit.timestamp && hit.timestamp - press.timestamp <= EVENT_HIT_SAME_USE_MS);
      if (owners.length !== 1) return [];
      return [{ target, atMs: hit.timestamp, press: owners[0]!.logLine.lineIndex!, line: hit.logLine.lineIndex! }];
    });
  return (end: number, beforeLine?: number) => {
    const targets = new Map<number, Set<string>>();
    return receipts.flatMap(({ target, atMs, press, line }): RechargeEvidence[] => {
      if (atMs > end || (beforeLine !== undefined && line >= beforeLine)) return [];
      const hit = targets.get(press) ?? new Set<string>();
      if (hit.has(target) || hit.size >= rule.maxHitsPerUse!) return [];
      hit.add(target);
      targets.set(press, hit);
      return [{ kind: "talent", source: key, atMs, lines: [press, line],
        seconds: eventReductionSecondsAt(rule, spec, atMs) }];
    });
  };
}
