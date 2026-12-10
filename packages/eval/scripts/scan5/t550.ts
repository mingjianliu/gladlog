/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t550.ts — pipeline T550 (GH #268 E4; 04941e19 D3): a `[pressed while
 * unseen]` line dated at the batch row that re-stated the holder's own aura,
 * although the same caster's copy of that aura on an ally, earlier inside
 * the aura's life, shows the press sooner (Stampeding Roar on an ally from
 * the druid at 0:00.311, the druid's own copy re-listed at 0:03.661, the
 * line at 0:03).
 *
 *  - `unseenPressAfterOwnCopy`: every `[pressed while unseen]` line whose
 *    printed second holds one of the unit's hidden presses of the printed
 *    spell (`hiddenPressReadings` — the producer's reading, both instants:
 *    `batchMs` the re-stating batch, `pressMs` the press, capped by
 *    `sameCasterCopyCapMs`). A violation when the line stands at the
 *    batch's second and the press's second is earlier. Kind = the line's
 *    tag.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  hiddenPressCandidates,
  hiddenPressReadings,
} from "@gladlog/analysis/src/utils/hiddenPress";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import { fmtS, type IRoundCtx } from "./ctx";

export const CHECKS = ["unseenPressAfterOwnCopy"] as const;

const LINE =
  /^\s*(\d+):(\d\d)\s+((?:\[[A-Z ]+\] ?)+?)\s+(.*\[pressed while unseen\].*)$/;
const UNIT = /^(\d+)\([^)]*\)(?: \([^)]*\))?: (.+)$/;

/** the spell a line prints, up to its first ` (` / ` [` */
const spellOf = (rest: string): string =>
  /^(.+?)(?: \(| \[|$)/.exec(rest)?.[1] ?? rest;

export function run(ctx: IRoundCtx): void {
  const memo = new Map<string, { batchMs: number; pressMs: number }[]>();
  for (const line of ctx.lines) {
    const m = LINE.exec(line);
    if (!m) continue;
    const u = UNIT.exec(m[4]!);
    const unit: any = u ? ctx.unitOfPid(u[1]) : ctx.owner;
    if (!unit) continue;
    const name = spellOf(u ? u[2]! : m[4]!);
    const key = `${unit.id}|${name}`;
    let readings = memo.get(key);
    if (!readings) {
      readings = [
        ...hiddenPressCandidates(
          unit,
          (id) => getEnglishSpellName(id, "") === name,
        ),
      ].flatMap((id) =>
        // the producer's window (codex 85-tk-L11-T550-1 #9)
        hiddenPressReadings(unit, id, ctx.start, roundEndMs(ctx.legacy)),
      );
      memo.set(key, readings);
    }
    const t = +m[1]! * 60 + +m[2]!;
    const sec = (ms: number) => Math.floor((ms - ctx.start) / 1000);
    const r =
      readings.find((x) => sec(x.batchMs) === t) ??
      readings.find((x) => sec(x.pressMs) === t);
    if (!r) continue;
    ctx.bump("unseenPressAfterOwnCopy");
    if (sec(r.batchMs) !== t || sec(r.pressMs) >= t) continue;
    ctx.violate(
      "unseenPressAfterOwnCopy",
      m[3]!.trim(),
      r.batchMs,
      `${unit.name}#${name}#${t}`,
      `${unit.name} ${name}: printed at ${fmtS(t)} (the batch), its own copy on an ally shows the press at ${fmtS(sec(r.pressMs))}`,
      line,
    );
  }
}
