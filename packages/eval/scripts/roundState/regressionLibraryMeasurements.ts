import { burstWindowDecisionPoints } from "@gladlog/analysis/src/analysis/burstWindowDecisionPoints";
import { channelEndSeconds } from "@gladlog/analysis/src/utils/castCommitSpans";
import { hpAtPress, hpTroughInWindow } from "@gladlog/analysis/src/utils/cooldowns";
import { sumIncomingPressure } from "@gladlog/analysis/src/utils/incomingPressure";
import { buildRosterSides } from "@gladlog/analysis/src/utils/rosterSide";
import { LogEvent } from "@gladlog/parser-compat";

import type { IContext } from "../verify/rounds";

export type MeasurementSpec =
  | { type: "press-hp"; actor: string; spell: string; atMs: number }
  | { type: "lock-hp-bound"; target: string; fromMs: number; toMs: number }
  | { type: "channel-damage"; actor: string; target: string; spell: string; atMs: number; auraEndMs: number }
  | { type: "burst-trough"; target: string; opener: string; atSecond: number };

export interface AuditMeasurement {
  value: number;
  fromMs: number;
  toMs: number;
  rawAtMs?: number;
  subject: string;
}

export function measureRegressionFact(context: IContext, rule: MeasurementSpec): AuditMeasurement | null {
  if (rule.type === "burst-trough") {
    const points = burstWindowDecisionPoints(context.legacy, { friendlyReaction: context.owner.reaction })
      .filter((point) => point.tSec === rule.atSecond && point.leadCd.casterName === rule.opener &&
        point.pressured?.name === rule.target);
    const result = points.length === 1 ? points[0] : undefined;
    const pct = result?.pressured?.troughHpPct;
    if (pct === null || pct === undefined) return null;
    return { value: Number(pct.toFixed(0)), fromMs: result!.tSec * 1000,
      toMs: (result!.pressured?.troughReadToSec ?? result!.outcomeEndSec) * 1000, subject: rule.target };
  }
  if (rule.type === "lock-hp-bound") {
    const target = context.byName.get(rule.target);
    if (!target || rule.fromMs >= rule.toMs) return null;
    const trough = hpTroughInWindow(target, context.start, Math.floor(rule.fromMs / 1000),
      Math.floor(rule.toMs / 1000), undefined,
      { fromMs: context.start + rule.fromMs, toMs: context.start + rule.toMs });
    return trough ? { value: Number(trough.pct.toFixed(0)), fromMs: rule.fromMs,
      toMs: rule.toMs, rawAtMs: trough.atMs - context.start, subject: rule.target } : null;
  }
  const actor = context.byName.get(rule.actor);
  if (!actor) return null;
  const pressMs = context.start + rule.atMs;
  const matches = (actor.spellCastEvents ?? []).filter(
    (row: { spellId: string; logLine: { timestamp: number; event: LogEvent } }) =>
      row.spellId === rule.spell && row.logLine.timestamp === pressMs &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );
  if (matches.length !== 1) return null;
  if (rule.type === "press-hp") {
    const pct = hpAtPress(actor, pressMs, { spellId: rule.spell, srcUnitId: actor.id,
      presser: actor, pressLineIndex: matches[0].logLine.lineIndex });
    return pct === null ? null : { value: Number(pct.toFixed(0)), fromMs: rule.atMs,
      toMs: rule.atMs, subject: rule.actor };
  }
  const target = context.byName.get(rule.target);
  if (!target) return null;
  const end = channelEndSeconds(actor, rule.spell, rule.atMs / 1000, rule.auraEndMs / 1000,
    context.start, matches[0].spellName);
  if (!Number.isFinite(end) || end * 1000 < rule.atMs) return null;
  const toMs = Math.min(Math.round(end * 1000), context.roundEndAt - context.start);
  const amount = sumIncomingPressure(target, pressMs, context.start + toMs, buildRosterSides(context.units));
  return { value: Math.round(amount / 1000), fromMs: rule.atMs, toMs, subject: rule.target };
}
