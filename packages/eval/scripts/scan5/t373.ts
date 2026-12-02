/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t373.ts — pipeline T373 (GH #225 comment D, Fable deep audit
 * 2026-11-28): a SPELL_CAST_FAILED of the spell after the unit pressed
 * something a cast bar cannot outlive (T148's press) is a later, separate
 * press, not the bar's refusal (`CastBarOutcome.laterPress`). 2c47e3d5: a
 * Polymorph bar begun 112.48 s, Counterspell 0.70 s in, a line-of-sight
 * refusal 2.0 s in.
 *
 * Over the product's own reading (`ownerCastBarOutcomes`) of the unit that
 * recorded the log (SPELL_CAST_FAILED rows exist for it alone):
 *
 *  - `refusedAfterPress` (from the printed line): every `[CAST STOPPED]
 *    <spell> — refused N.Ns in` line. A violation: a bar of that spell begun
 *    in that second set a row N.N s in aside as a later press's
 *    (any of `laterPress.rows`, to the line's one decimal) and no bar of it there is
 *    refused at N.N — the line states a later press's refusal as the bar's
 *    end. Kind = the refusal's words.
 *  - `castBarRowSorting` (inventory, out of the total; once per round): every
 *    recorder bar begun inside the round that the product reads `refused` or
 *    that set a row aside. Kinds: `refused`; `set aside, was refused →
 *    <end>` (the reading before T373 took the row as the bar's refusal);
 *    `set aside, other row → <end>` (only a not-ready / busy row came after
 *    the press — before T373 such a bar was `none`, not superseded); `<end>`
 *    = `superseded` / `no end row`.
 */
import type { CastBarOutcome } from "@gladlog/analysis/src/utils/castBarOutcomes";
import { ownerCastBarOutcomes } from "@gladlog/analysis/src/utils/castCancels";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import { fmtS, type IRoundCtx, nameOf } from "./ctx";

export const CHECKS = ["refusedAfterPress", "castBarRowSorting"] as const;

export const OUT_OF_TOTAL: ReadonlySet<string> = new Set(
  [
    "refused",
    ...["superseded", "no end row"].flatMap((end) => [
      `set aside, was refused → ${end}`,
      `set aside, other row → ${end}`,
    ]),
  ].map((k) => `castBarRowSorting|${k}`),
);

/** `m:ss  [CAST STOPPED]   <spell> — refused N.Ns in…` */
const REFUSED_LINE =
  /^\s*(\d+):(\d\d)\s+\[CAST STOPPED\]\s+(.+?) — refused (\d+\.\d)s in(.*)$/;

/** the line's one decimal (`toFixed(1)` of the elapsed seconds) */
const sameTenth = (stated: number, elapsedS: number) =>
  Math.max(0, elapsedS).toFixed(1) === stated.toFixed(1);

export function run(ctx: IRoundCtx): void {
  // the inventory once per round; the printed lines in every owner's context
  // that has one (the recorder's own context prints them)
  const refusedLines = ctx.lines.filter((l) => REFUSED_LINE.test(l));
  if (!ctx.firstOwnerOfRound && refusedLines.length === 0) return;
  const streams = ctx.rawStreams();
  if (!streams.available || streams.castFailed.length === 0) return;
  const recorderId = streams.castFailed[0]!.unitGuid;
  const rec = ctx.players.find((p: any) => p.id === recorderId);
  if (!rec) return;
  const combat = ctx.legacy as AtomicArenaCombat;
  const enemies = ctx.players.filter(
    (p: any) => p.reaction !== rec.reaction,
  ) as ICombatUnit[];
  const bars: CastBarOutcome[] =
    ownerCastBarOutcomes({
      owner: rec as ICombatUnit,
      startMs: combat.startTime,
      rawStreams: streams,
      enemies,
      allUnits: Object.values(combat.units),
      roundEndAtMs: roundEndMs(combat),
    }) ?? [];
  const roundEndS = (roundEndMs(combat) - combat.startTime) / 1000;
  // the scan's clock is the round's start (`ctx.start`), the reader's the
  // combat's
  const offS = (combat.startTime - ctx.start) / 1000;

  for (const o of ctx.firstOwnerOfRound ? bars : []) {
    if (o.t < 0 || o.t > roundEndS) continue;
    if (o.end.kind !== "refused" && !o.laterPress) continue;
    ctx.bump("castBarRowSorting");
    const label = `${nameOf(o.id, o.id)} begun ${fmtS(o.t + offS)}`;
    const atMs = combat.startTime + o.t * 1000;
    if (o.end.kind === "refused") {
      ctx.violate(
        "castBarRowSorting",
        "refused",
        atMs,
        `${label}:refused`,
        `${label}: refused ${(o.end.atS - o.t).toFixed(3)} s in (${o.end.row.reason.trim()})`,
      );
      continue;
    }
    const later = o.laterPress!;
    const end =
      o.end.kind === "none" && o.end.superseded ? "superseded" : "no end row";
    ctx.violate(
      "castBarRowSorting",
      later.readAsRefusal
        ? `set aside, was refused → ${end}`
        : `set aside, other row → ${end}`,
      atMs,
      `${label}:later`,
      `${label}: a press ${(later.afterPressS - o.t).toFixed(3)} s in, then a row ${(later.row.tSeconds - o.t).toFixed(3)} s in (${later.row.reason.trim()}); now ${end}`,
    );
  }

  for (const line of refusedLines) {
    const m = REFUSED_LINE.exec(line)!;
    ctx.bump("refusedAfterPress");
    const sec = +m[1]! * 60 + +m[2]!;
    const spell = m[3]!;
    const stated = +m[4]!;
    const ofLine = bars.filter(
      (o) =>
        Math.floor(o.t + offS) === sec &&
        nameOf(o.id, o.id).toLowerCase() === spell.toLowerCase(),
    );
    // any row the bar set aside, not only the representative one (codex
    // 85-tk-L4-T373-2 #4: 7b14969f R3, two line-of-sight rows after Quell)
    const setAside = ofLine.find((o) =>
      o.laterPress?.rows.some((r) => sameTenth(stated, r.tSeconds - o.t)),
    );
    if (!setAside) continue;
    if (
      ofLine.some(
        (o) => o.end.kind === "refused" && sameTenth(stated, o.end.atS - o.t),
      )
    )
      continue;
    const words = m[5]!.replace(/^:\s*/, "").replace(/\s*\(.*$/, "") || "-";
    ctx.violate(
      "refusedAfterPress",
      words,
      ctx.start + sec * 1000,
      line.trim(),
      `${spell} refused ${stated}s in, after a press ${(setAside.laterPress!.afterPressS - setAside.t).toFixed(2)} s in the bar cannot outlive`,
      line,
    );
  }
}
