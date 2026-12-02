/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (summary rows) are read untyped */
/**
 * scan5/t297.ts — pipeline T297 (the friendly mirror of codex
 * 85-tk-L4-T252-1 #1, and its 1b #1): a disarm or root the round ended on
 * (the summary's own `stillOnAtRoundEnd`: its removal was logged after the
 * round's end, or never) was not removed by a press in the round. The CC
 * binder already says so (`findBrokenCC` skips such a CC); the disarm / root
 * binder (`findBrokenDisarm`, `findBrokenRoot`) did not, so a Medallion
 * pressed after the round's end printed `out of <disarm>`, and our team's
 * `[DISARM]` line took `trinket broke this disarm`.
 *
 * `roundEndedBreak`, kinds by side (`friendly ` / `enemy `):
 *  - `disarmTail`: a round-ended disarm's `[DISARM]` line carries the
 *    trinket tail;
 *  - `trinketOutOf disarm` / `trinketOutOf root`: a `[TRINKET]` /
 *    `[ENEMY TRINKET]` PvP-trinket line at a press names a round-ended
 *    disarm / root that was on the unit at the press, and no other row of
 *    that name ended within a second of the press.
 * Rows are the producer's (`analyzePlayerCCAndTrinket`, the summary the
 * lines print from).
 */
import {
  analyzePlayerCCAndTrinket,
  DISARM_TRINKET_BROKE_HEAD,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";

import { fmtS, type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["roundEndedBreak"] as const;

const DISARM_LINE =
  /^(\d+:\d\d) {2}\[DISARM\] {3}(\d+)\([^()]*\) ← (.+?) \(by /;
const TRINKET_LINE =
  /^(\d+:\d\d) {2}\[(?:ENEMY )?TRINKET\] {3}(\d+)\([^()]*\) used PvP trinket out of (.+?) \((?:by |reflected back)/;

export function run(ctx: IRoundCtx): void {
  const C = "roundEndedBreak";
  if (!ctx.owner) return;
  const lines = ctx.lines.map((l) => l.trim());
  for (const u of ctx.players) {
    const pid = ctx.pidOf(u.name);
    if (!pid) continue;
    const side = u.reaction === ctx.owner.reaction ? "friendly " : "enemy ";
    const opponents = ctx.players.filter((p: any) => p.reaction !== u.reaction);
    const oppIds = new Set(opponents.map((p: any) => p.id));
    const oppPets = ctx.units.filter(
      (x: any) => x.ownerId && oppIds.has(x.ownerId),
    );
    const summary = analyzePlayerCCAndTrinket(
      u,
      opponents,
      ctx.legacy as any,
      oppPets,
    ) as any;
    const rows: Array<{ cls: "disarm" | "root"; d: any }> = [
      ...((summary.disarmInstances ?? []) as any[]).map((d) => ({
        cls: "disarm" as const,
        d,
      })),
      ...((summary.rootInstances ?? []) as any[]).map((d) => ({
        cls: "root" as const,
        d,
      })),
    ];
    // a round-ended disarm's own line
    for (const { cls, d } of rows) {
      if (cls !== "disarm" || !d.stillOnAtRoundEnd || d.atSeconds < 0) continue;
      ctx.bump(C);
      const s = Math.floor(d.atSeconds);
      const line = lines.find((l) => {
        const m = DISARM_LINE.exec(l);
        return (
          !!m &&
          secOf(m[1]!) === s &&
          m[2] === pid &&
          m[3] === d.spellName &&
          l.includes(DISARM_TRINKET_BROKE_HEAD)
        );
      });
      if (line)
        ctx.violate(
          C,
          `${side}disarmTail`,
          ctx.start + d.atSeconds * 1000,
          `${u.id}|${d.spellId}|${Math.round(d.atSeconds * 1000)}`,
          `${d.spellName} on ${u.name} at ${fmtS(s)} was on at the round's end: its line says a trinket broke it`,
          line,
        );
    }
    // a trinket line naming a round-ended disarm / root
    for (const t of (summary.trinketUseTimes ?? []) as number[]) {
      const s = Math.floor(t);
      for (const l of lines) {
        const m = TRINKET_LINE.exec(l);
        if (!m || secOf(m[1]!) !== s || m[2] !== pid) continue;
        const named = rows.filter(
          ({ d }) => d.spellName === m[3] && d.atSeconds <= t,
        );
        if (named.length === 0) continue;
        ctx.bump(C);
        // another row of that name that came off at the press explains it
        if (
          named.some(
            ({ d }) =>
              !d.stillOnAtRoundEnd &&
              Math.abs(d.atSeconds + d.durationSeconds - t) <= 1,
          )
        )
          continue;
        const ended = named.find(({ d }) => d.stillOnAtRoundEnd);
        if (!ended) continue;
        ctx.violate(
          C,
          `${side}trinketOutOf ${ended.cls}`,
          ctx.start + t * 1000,
          `${u.id}|${ended.d.spellId}|${Math.round(t * 1000)}`,
          `${u.name}'s Medallion at ${t.toFixed(3)}s is printed out of ${ended.d.spellName} (${ended.cls}, ${ended.d.atSeconds.toFixed(3)}s), which was on at the round's end`,
          l,
        );
      }
    }
  }
}
