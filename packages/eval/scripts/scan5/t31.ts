/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, advancedActions) */
/**
 * scan5/t31.ts — pipeline T31 (codex review of batch B5): a control
 * suggestion's reach instant read in line of sight on interpolated points.
 * `[PEEL OPTION]` and `[CC BOOKMARK]` print `at M:SS: Nyd` — the first second
 * the control was usable and reached the target (`ccSamplerFor` →
 * `ccReachAt`). "This control could land" is the assertion, so it stands
 * down when EITHER reading of the line of sight says blocked — the two
 * units' nearest raw position rows, or the points interpolated at the
 * second, each within the sampler's `INTERP_MAX_GAP_MS` (pipeline T635,
 * rulings R189 / R72; the raw pair alone from T31 until then).
 * Truth = `losBlockedOnEitherReading` — the producer's own reading, called,
 * never re-implemented (FIX-CONTRACT §7, 2026-11-08).
 *
 * Check `ccReachRawLos` (the name is T31's), kinds `peel` / `bookmark`: at
 * the printed instant one of the two readings says the pair is blocked.
 */
import {
  getUnitRawPositionAtTime,
  losBlockedOnEitherReading,
  rawLineOfSightAt,
} from "@gladlog/analysis/src/utils/losAnalysis";
import { INTERP_MAX_GAP_MS } from "@gladlog/analysis/src/utils/positionSampling";

import type { IRoundCtx } from "./ctx";

export const CHECKS = ["ccReachRawLos"] as const;

const PEEL =
  /^(\d+):(\d\d)–\d+:\d\d\s+\[PEEL OPTION\]\s+(\d+)\([^)]*\) (.+?) → (\d+)\([^)]*\).*\| at (\d+):(\d\d): ([\d.]+)yd/;
const BOOKMARK =
  /^(\d+):(\d\d)–\d+:\d\d\s+\[CC BOOKMARK\]\s+(.+?) → (\d+)\([^)]*\).*\| at (\d+):(\d\d): ([\d.]+)yd/;
export function run(ctx: IRoundCtx): void {
  const zone = String(ctx.legacy?.startInfo?.zoneId ?? "");
  if (!zone) return;
  for (const line of ctx.lines) {
    let kind: "peel" | "bookmark";
    let caster: any;
    let target: any;
    let sec: number;
    let spell: string;
    const p = PEEL.exec(line);
    const b = p ? null : BOOKMARK.exec(line);
    if (p) {
      kind = "peel";
      caster = ctx.unitOfPid(p[3]);
      spell = p[4]!;
      target = ctx.unitOfPid(p[5]);
      sec = Number(p[6]) * 60 + Number(p[7]);
    } else if (b) {
      kind = "bookmark";
      caster = ctx.owner;
      spell = b[3]!;
      target = ctx.unitOfPid(b[4]);
      sec = Number(b[5]) * 60 + Number(b[6]);
    } else continue;
    if (!caster || !target) continue;
    ctx.bump("ccReachRawLos");
    const ms = ctx.start + sec * 1000;
    if (
      losBlockedOnEitherReading(zone, caster, target, ms, INTERP_MAX_GAP_MS) !==
      true
    )
      continue;
    // which reading says so, with the raw pair when it is that one
    const rawBlocked =
      rawLineOfSightAt(zone, caster, target, ms, INTERP_MAX_GAP_MS) === false;
    const a = getUnitRawPositionAtTime(caster, ms, INTERP_MAX_GAP_MS);
    const t = getUnitRawPositionAtTime(target, ms, INTERP_MAX_GAP_MS);
    ctx.violate(
      "ccReachRawLos",
      kind,
      ms,
      `${kind}:${caster.id}:${target.id}:${sec}`,
      `${spell} → ${target.name} at ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}: ${
        rawBlocked && a && t
          ? `the raw samples (${a.x.toFixed(1)}, ${a.y.toFixed(1)}) → (${t.x.toFixed(1)}, ${t.y.toFixed(1)}) are line-of-sight blocked`
          : "the points interpolated at that second are line-of-sight blocked"
      }`,
      line,
    );
  }
}
