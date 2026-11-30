/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t280.ts — ticket T280 (12.1.5 targeted audit 16-6cc00636 D2): a
 * `[CC ON TEAM] … | Nyd from caster` distance read off a straight line the
 * log never showed. The rogue had no position rows between 0:01.080 and
 * 0:08.266 (stealth); Sap landed at 0:07.057, 1.2 s before the next sample,
 * so the nearest-sample guard passed and the point was interpolated across
 * the whole 7.2 s span — "33.7yd from caster" for a ~10 yd control.
 *
 * `ccDistanceLongSpan` — a line that prints a distance where the caster or
 * the holder, at the control's landing, sits between two samples further
 * apart than `MAX_INTERPOLATION_SPAN_MS` (`positionSampleSpanMs`, the span
 * `getUnitPositionAtTime` reads across). The line's control instance is the
 * producer's own (`analyzePlayerCCAndTrinket`, taken in order per holder,
 * name and rendered second, as scan5/t172). Checked = every printed distance
 * whose instance and caster are found. Kinds:
 *  - `interpolated across a long span`: the printed distance is not the one
 *    between the units' readings — the producer's own guarded read
 *    (`getUnitPositionAtTime`, the guard `CC_POSITION_MAX_GAP_MS`), which
 *    takes the nearer sample across a long span (bundle B review
 *    80-WSL-BWB-1 #7: a raw sampler picks another of two same-ms samples);
 *  - `beyond the control's reach across a long span`: the printed distance
 *    exceeds the caster's reach for the control (`spellReachForCaster`) by
 *    more than `RANGE_HITBOX_SLACK_YD` while a unit may have left its read
 *    sample by more than that slack (`ccLongSpanDriftYd`, the producer's own
 *    predicate) — a distance only a stale spot gives (position F-D1).
 */
import {
  analyzePlayerCCAndTrinket,
  CC_POSITION_MAX_GAP_MS,
  ccLongSpanDriftYd,
  type ICCInstance,
  rendersCcOnTeamLine,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  distanceBetween,
  getUnitPositionAtTime,
  positionSampleSpanMs,
} from "@gladlog/analysis/src/utils/losAnalysis";
import { MAX_INTERPOLATION_SPAN_MS } from "@gladlog/analysis/src/utils/positionSampling";
import {
  RANGE_HITBOX_SLACK_YD,
  spellReachForCaster,
} from "@gladlog/analysis/src/utils/spellRange";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["ccDistanceLongSpan"] as const;
const KINDS = [
  "interpolated across a long span",
  "beyond the control's reach across a long span",
] as const;

const ANY_CC_LINE = /^(\d+:\d\d)\s+\[CC ON TEAM\]\s+(\d+)\([^)]*\) ← (.+?) \(/;
const DISTANCE = /\| ([\d.]+)yd from caster/;

export function run(ctx: IRoundCtx): void {
  const byId = new Map<string, any>(ctx.units.map((u) => [u.id, u]));
  const players = ctx.players as any[];
  const instancesByHolder = new Map<string, ICCInstance[]>();
  const instancesOf = (holder: any): ICCInstance[] => {
    let list = instancesByHolder.get(holder.id);
    if (!list) {
      const opponents = players.filter((o) => o.reaction !== holder.reaction);
      const oppIds = new Set(opponents.map((o) => o.id));
      list = [
        ...analyzePlayerCCAndTrinket(
          holder,
          opponents,
          ctx.legacy as never,
          ctx.units.filter((u: any) => u.ownerId && oppIds.has(u.ownerId)),
        ).ccInstances,
      ]
        .filter(rendersCcOnTeamLine)
        .sort((a, b) => a.atSeconds - b.atSeconds);
      instancesByHolder.set(holder.id, list);
    }
    return list;
  };
  for (const line of ctx.lines) {
    const any = ANY_CC_LINE.exec(line);
    if (!any) continue;
    const holder = ctx.unitOfPid(any[2]);
    if (!holder) continue;
    const atS = secOf(any[1]!);
    // every line takes its instance, one with no distance too
    const instances = instancesOf(holder);
    const at = instances.findIndex(
      (c) => Math.floor(c.atSeconds) === atS && c.spellName === any[3],
    );
    if (at < 0) continue;
    const [inst] = instances.splice(at, 1);
    const d = DISTANCE.exec(line);
    if (!d) continue;
    const caster = byId.get(inst!.sourceId);
    if (!caster || caster.id === holder.id) continue;
    const ms = Math.round((ctx.start + inst!.atSeconds * 1000) * 10) / 10;
    ctx.bump("ccDistanceLongSpan");
    const longSpan = (u: any): boolean => {
      const span = positionSampleSpanMs(u, ms);
      return span !== null && span > MAX_INTERPOLATION_SPAN_MS;
    };
    const wide = [caster, holder].filter(longSpan);
    if (wide.length === 0) continue;
    const printed = +d[1]!;
    // the producer's own guarded read (across a long span it takes the
    // nearer sample): a raw sampler picks another of two same-ms samples
    // (bundle B review 80-WSL-BWB-1 #7)
    const readOf = (u: any) =>
      getUnitPositionAtTime(u, ms, CC_POSITION_MAX_GAP_MS);
    const a = readOf(caster);
    const b = readOf(holder);
    const read =
      a && b ? Math.round(distanceBetween(a, b) * 10) / 10 : undefined;
    const reach = spellReachForCaster(caster, inst!.spellId);
    const who = wide.map((u) => (u === caster ? "caster" : "holder")).join("+");
    const fact = `${ctx.roundKey}:${holder.id}:${inst!.spellId}:${ms}`;
    const spans = wide
      .map(
        (u) =>
          `${u === caster ? "caster" : "holder"} samples ${((positionSampleSpanMs(u, ms) ?? 0) / 1000).toFixed(1)} s apart`,
      )
      .join(", ");
    if (read === undefined || Math.abs(read - printed) > 0.05)
      ctx.violate(
        "ccDistanceLongSpan",
        KINDS[0],
        ms,
        fact,
        `${any[3]} on ${holder.name}: ${printed} yd printed, ${read ?? "no"} yd on the nearer samples (${who}; ${spans})`,
        line.trim().slice(0, 240),
      );
    const driftYd = ccLongSpanDriftYd(
      caster,
      holder,
      inst!.spellId,
      ms,
      ms + inst!.durationSeconds * 1000,
    );
    if (
      reach !== null &&
      printed > reach + RANGE_HITBOX_SLACK_YD &&
      driftYd > RANGE_HITBOX_SLACK_YD
    )
      ctx.violate(
        "ccDistanceLongSpan",
        KINDS[1],
        ms,
        fact,
        `${any[3]} on ${holder.name}: ${printed} yd printed, reach ${reach} yd, a sample up to ${driftYd.toFixed(1)} yd stale (${who}; ${spans})`,
        line.trim().slice(0, 240),
      );
  }
}
