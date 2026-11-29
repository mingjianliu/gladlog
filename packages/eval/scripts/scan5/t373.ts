/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t373.ts — pipeline T373 (GH #225 comment D, Fable deep audit
 * 2026-11-28): a SPELL_CAST_FAILED of the spell later than the bar can have
 * run is a later, separate press, not the bar's refusal (`castBarLastEndS`:
 * DB2 cast time before haste, or the unit's longest completed bar of the
 * spell when longer, plus `BAR_END_ROW_SLACK_S`). 2c47e3d5: a Polymorph bar
 * begun 112.48 s, a line-of-sight refusal 2.0 s in; DB2 1.7 s.
 *
 * Once per round, for the unit that recorded the log (SPELL_CAST_FAILED rows
 * exist for it alone), over the product's own reading (`ownerCastBarOutcomes`):
 *
 *  - `refusedPastBar` (from the printed line): every `[CAST STOPPED] <spell>
 *    — refused N.Ns in` line. A violation: no bar of the recorder begun in
 *    that second can still have been running N.N s in (`castBarLastEndS` of
 *    each such bar, to the line's one decimal) — the line states a later
 *    press's refusal as the bar's end. Kind = the refusal's words.
 *  - `castBarRowSorting` (inventory, out of the total): every recorder bar
 *    begun inside the round that the product reads `refused`, or for which it
 *    set a later row aside (`laterPress`). Kinds:
 *      `refused, <d>` — the refusal row d past the DB2 cast time
 *        (`≤ 0`, `0–0.1 s`, `0.1–0.25 s`, `raised by a longer completed bar`,
 *        `no DB2 cast time`);
 *      `set aside, was refused → <end>, <d>` — the reading before T373 took
 *        the row as the bar's refusal; `<end>` = what the bar is now
 *        (`superseded` / `no end row`); d past the DB2 cast time
 *        (`0.25–0.5 s`, `0.5–1 s`, `1–2 s`, `> 2 s`);
 *      `set aside, other row → <end>` — only a not-ready / busy row came
 *        late (the reading before T373 left such a bar `none` unsuperseded).
 */
import { officialCastTimeS } from "@gladlog/analysis/src/data/spellCastTimes";
import {
  BAR_END_ROW_SLACK_S,
  castBarLastEndS,
  type CastBarOutcome,
} from "@gladlog/analysis/src/utils/castBarOutcomes";
import { ownerCastBarOutcomes } from "@gladlog/analysis/src/utils/castCancels";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import { fmtS, type IRoundCtx, nameOf } from "./ctx";

export const CHECKS = ["refusedPastBar", "castBarRowSorting"] as const;

const SORTING_KINDS = [
  "refused, ≤ 0",
  "refused, 0–0.1 s",
  "refused, 0.1–0.25 s",
  "refused, raised by a longer completed bar",
  "refused, no DB2 cast time",
  ...["superseded", "no end row"].flatMap((end) => [
    ...["0.25–0.5 s", "0.5–1 s", "1–2 s", "> 2 s"].map(
      (d) => `set aside, was refused → ${end}, ${d}`,
    ),
    `set aside, other row → ${end}`,
  ]),
];
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set(
  SORTING_KINDS.map((k) => `castBarRowSorting|${k}`),
);

/** `m:ss  [CAST STOPPED]   <spell> — refused N.Ns in…` */
const REFUSED_LINE =
  /^\s*(\d+):(\d\d)\s+\[CAST STOPPED\]\s+(.+?) — refused (\d+\.\d)s in(.*)$/;

const pastDb2 = (d: number) =>
  d <= 0.5 ? "0.25–0.5 s" : d <= 1 ? "0.5–1 s" : d <= 2 ? "1–2 s" : "> 2 s";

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
    const ct = officialCastTimeS(o.id);
    const atMs = combat.startTime + o.t * 1000;
    const label = `${nameOf(o.id, o.id)} begun ${fmtS(o.t + offS)}`;
    if (o.end.kind === "refused") {
      ctx.bump("castBarRowSorting");
      const d = o.end.atS - o.t - (ct ?? 0);
      const kind =
        ct === null
          ? "refused, no DB2 cast time"
          : d > BAR_END_ROW_SLACK_S
            ? "refused, raised by a longer completed bar"
            : d <= 0
              ? "refused, ≤ 0"
              : d <= 0.1
                ? "refused, 0–0.1 s"
                : "refused, 0.1–0.25 s";
      ctx.violate(
        "castBarRowSorting",
        kind,
        atMs,
        `${label}:refused`,
        `${label}: refused ${(o.end.atS - o.t).toFixed(3)} s in (${o.end.row.reason.trim()}), DB2 ${ct ?? "-"} s`,
      );
    } else if (o.laterPress) {
      ctx.bump("castBarRowSorting");
      const end =
        o.end.kind === "none" && o.end.superseded ? "superseded" : "no end row";
      const d = o.laterPress.row.tSeconds - o.t - (ct ?? 0);
      const kind = o.laterPress.readAsRefusal
        ? `set aside, was refused → ${end}, ${pastDb2(d)}`
        : `set aside, other row → ${end}`;
      ctx.violate(
        "castBarRowSorting",
        kind,
        atMs,
        `${label}:later`,
        `${label}: a row ${(o.laterPress.row.tSeconds - o.t).toFixed(3)} s in (${o.laterPress.row.reason.trim()}), DB2 ${ct ?? "-"} s, now ${o.end.kind}${o.end.kind === "none" && o.end.superseded ? " superseded" : ""}`,
      );
    }
  }

  for (const line of refusedLines) {
    const m = REFUSED_LINE.exec(line)!;
    ctx.bump("refusedPastBar");
    const sec = +m[1]! * 60 + +m[2]!;
    const inSecond = bars.filter((o) => Math.floor(o.t + offS) === sec);
    const statedS = +m[4]!;
    // the line's one decimal: a bar whose last instant reaches the stated
    // N.N (to the rounding) can have been refused then
    const fits = inSecond.some(
      (o) => statedS - 0.05 <= castBarLastEndS(bars, o.id, o.t) - o.t,
    );
    if (fits) continue;
    const words = m[5]!.replace(/^:\s*/, "").replace(/\s*\(.*$/, "") || "-";
    ctx.violate(
      "refusedPastBar",
      words,
      ctx.start + sec * 1000,
      line.trim(),
      inSecond.length
        ? `${m[3]} refused ${statedS}s in, the bar can have run ${inSecond
            .map((o) => (castBarLastEndS(bars, o.id, o.t) - o.t).toFixed(2))
            .join(" / ")} s`
        : `${m[3]} refused ${statedS}s in, no recorder bar begun in that second`,
      line,
    );
  }
}
