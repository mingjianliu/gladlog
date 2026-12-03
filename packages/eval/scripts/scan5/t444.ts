/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, advancedActions) */
/**
 * scan5/t444.ts — pipeline ticket T444 (GH #225 R1, user ruling
 * 2026-12-02): a unit that leaves the arena is reset to full; that row and
 * what follows are no HP of the fight (`arenaLeaveCutIndex`, the producer's
 * own cut — one predicate for the reading and the check).
 *
 *  - `hpReadAfterArenaLeave`: a number printed for a unit on a `[STATE]`
 *    tick or the `[MATCH END]` line at or after the unit's cut is the
 *    unit's last row BEFORE the cut (within the sampler's 3 s), not a row
 *    from the cut on (ba983780: `4(FDruid):100%` on `[MATCH END]` for a
 *    unit last read at 8 %; d2f4b973 r0 4:56). Counted: every printed
 *    number of a unit that left, at or after its cut. Kinds: `[STATE]`,
 *    `[MATCH END]`; `… with no reading left` when the last real row is more
 *    than 3 s back and a number is printed all the same; `[STATE] left
 *    out` when a living unit that left is missing from a printed half of a
 *    tick while its last real reading is below 100 — the tick's own way of
 *    saying "at full health" (codex 85-tk-L3-T444-1 #2: d0689eab 4:07, the
 *    reset read 100 and the Hunter was left out; 61 %). A unit the tick
 *    reads `dead` is not asked.
 *  - out of the total, `inventory | units that left inside the round`.
 */
import {
  arenaLeaveCutIndex,
  getSortedAdvancedActions,
  hpReadingMaxHp,
} from "@gladlog/analysis/src/utils/advancedActions";
import {
  HP_SAMPLE_RADIUS_MS,
  isDeadAtRenderSecond,
} from "@gladlog/analysis/src/utils/cooldowns";

import { type IRoundCtx, tsOf } from "./ctx";

export const CHECKS = ["hpReadAfterArenaLeave"] as const;
const INVENTORY = "units that left inside the round";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `hpReadAfterArenaLeave|${INVENTORY}`,
]);

const STATE = /^(\d+):(\d{2})\s+\[STATE\]\s+(.*)$/;
const MATCH_END = /\[MATCH END\]/;

export function run(ctx: IRoundCtx): void {
  const C = "hpReadAfterArenaLeave";
  const cutOf = new Map<
    string,
    { cutMs: number; want: (t: number) => number | null }
  >();
  const leaveOf = (unit: any) => {
    const hit = cutOf.get(unit.id);
    if (hit !== undefined || cutOf.has(unit.id)) return hit;
    const rows = getSortedAdvancedActions(unit) as any[];
    const cut = arenaLeaveCutIndex(unit);
    if (cut >= rows.length || tsOf(rows[cut]) > ctx.end) return undefined;
    const before = rows
      .slice(0, cut)
      .filter((a) => a.advancedActorId === unit.id && a.advancedActorMaxHp > 0);
    const last = before[before.length - 1];
    const out = {
      cutMs: tsOf(rows[cut]),
      want: (t: number): number | null =>
        last && t - tsOf(last) <= HP_SAMPLE_RADIUS_MS
          ? // the sampler's own bounds, both of them (branch review
            // 85-tk-L3-T486-1b: an overkill row reads 0 %, not −20)
            Math.max(
              0,
              Math.min(
                100,
                Math.round(
                  (last.advancedActorCurrentHp / hpReadingMaxHp(unit, last)) *
                    100,
                ),
              ),
            )
          : null,
    };
    cutOf.set(unit.id, out);
    if (ctx.firstOwnerOfRound)
      ctx.violate(
        C,
        INVENTORY,
        out.cutMs,
        `${unit.name}#left`,
        `${unit.name} left at ${((out.cutMs - ctx.start) / 1000).toFixed(2)}s; the round ends ${((ctx.end - ctx.start) / 1000).toFixed(2)}s`,
      );
    return out;
  };
  const check = (
    kind: string,
    tMs: number,
    pid: string,
    printed: number,
    at: string,
    line: string,
  ) => {
    const unit = ctx.unitOfPid(pid);
    if (!unit) return;
    const leave = leaveOf(unit);
    if (!leave || tMs < leave.cutMs) return;
    if (deadAt(unit, tMs)) return;
    ctx.bump(C);
    const want = leave.want(tMs);
    if (want === printed) return;
    ctx.violate(
      C,
      want === null ? `${kind} with no reading left` : kind,
      tMs,
      `${unit.name}#${at}`,
      `${kind} ${at} ${unit.name} printed ${printed}; it left at ${((leave.cutMs - ctx.start) / 1000).toFixed(2)}s, its last reading before that is ${want ?? "more than 3 s back"}`,
      line.slice(0, 200),
    );
  };
  const deadAt = (unit: any, tMs: number): boolean =>
    isDeadAtRenderSecond(unit, ctx.start, Math.floor((tMs - ctx.start) / 1000));
  const endGridMs = ctx.start + Math.floor((ctx.end - ctx.start) / 1000) * 1000;
  for (const l of ctx.lines) {
    const m = STATE.exec(l);
    if (m) {
      const tMs = ctx.start + (Number(m[1]) * 60 + Number(m[2])) * 1000;
      for (const x of m[3]!.matchAll(/(\d+)\([^)]*\):(\d+)\b/g))
        check("[STATE]", tMs, x[1]!, Number(x[2]), `${m[1]}:${m[2]}`, l);
      // a unit that left, missing from a half the tick prints
      if (!ctx.owner) continue;
      const halves = m[3]!.split(" / ");
      const printed = (half: string | undefined) =>
        new Set(
          [...(half ?? "").matchAll(/(\d+)\([^)]*\):/g)].map((x) => x[1]!),
        );
      const friends = halves.find((h) => h.trimStart().startsWith("friends"));
      const enemies = halves.find((h) => h.trimStart().startsWith("enemies"));
      for (const unit of ctx.players) {
        const half = unit.reaction === ctx.owner.reaction ? friends : enemies;
        if (half === undefined) continue;
        const leave = leaveOf(unit);
        if (!leave || tMs < leave.cutMs || deadAt(unit, tMs)) continue;
        const pid = ctx.pidOf(unit.name);
        if (!pid || printed(half).has(pid)) continue;
        const want = leave.want(tMs);
        ctx.bump(C);
        if (want === null || want >= 100) continue;
        ctx.violate(
          C,
          "[STATE] left out",
          tMs,
          `${unit.name}#${m[1]}:${m[2]}`,
          `[STATE] ${m[1]}:${m[2]} leaves ${unit.name} out (= at full health); it left at ${((leave.cutMs - ctx.start) / 1000).toFixed(2)}s and its last reading before that is ${want}`,
          l.slice(0, 200),
        );
      }
      continue;
    }
    // the roster row under `[MATCH END]`: either half alone too
    if (MATCH_END.test(l) || /^\s+(?:friends|enemies) /.test(l))
      for (const x of l.matchAll(/(\d+)\([^)]*\):(\d+)%/g))
        // the line reads the grid at its own printed second (T486)
        check("[MATCH END]", endGridMs, x[1]!, Number(x[2]), "end", l);
  }
}
