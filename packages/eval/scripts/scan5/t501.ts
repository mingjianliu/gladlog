/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy parse objects are untyped */
/**
 * scan5/t501.ts — ticket T501 (GH #257 class 8): a cast row that is Stasis
 * replaying a stored spell is no press. The `[STASIS RELEASE]` line names
 * the copies; an owner cast line of the same row says the Evoker pressed
 * the spell a second time (bae6815f r0 0:57: `[YOU] [CD] Cauterizing Flame`
 * 32 ms after the ready aura came off, free, 38.6 s into its 60 s cooldown).
 *
 * THIS SCAN READS THE PRINTED LINES and asks the release line's own
 * predicate (`isStasisReplayCast`) about the owner's cast rows.
 *
 *  - `stasisReplayPrintedAsPress`: counted, every owner cast row in the
 *    round the predicate calls a replay. A violation when an owner cast
 *    line (`[YOU] [CD]` / `[CAST]` / `[CC]`) stands at the row's second and
 *    names its spell, and the owner has no row of that name there that is a
 *    press (within `OWN_PRESS_S` of the replay). Kind: the line's tag and
 *    the spell. With such a press beside the replay the line may be the
 *    press's own: kind `a press of it beside the replay`, out of the total.
 *  - `stasisReplayInFold`: counted, every folded owner cast line
 *    (`Name (xN over Ms)`) whose span holds a replay row of that name. A
 *    violation when N is more than the rows of that name in the span that
 *    are presses.
 */
import { HEALER_CAST_SPELL_ID_TO_NAME } from "@gladlog/analysis/src/context/timelineHelpers";
import { isStasisReplayCast } from "@gladlog/analysis/src/utils/combatStates";
import type { ICombatUnit } from "@gladlog/parser-compat";

import { type IRoundCtx, nameOf, secOf, successesOf, tsOf } from "./ctx";

export const CHECKS = [
  "stasisReplayPrintedAsPress",
  "stasisReplayInFold",
] as const;
const BESIDE = "a press of it beside the replay";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `stasisReplayPrintedAsPress|${BESIDE}`,
]);

/** a press of the same name this close to the replay may own the line */
const OWN_PRESS_S = 1;

const LINE_RE = /^\s*(\d+:\d\d)\s+\[YOU\] \[(CD|CAST|CC)\]\s+(.+)$/;
const FOLD_RE = /^(.+?) \(x(\d+)(?: over (\d+)s)?\)/;

const displayName = (c: any): string =>
  HEALER_CAST_SPELL_ID_TO_NAME[String(c.spellId)] ??
  nameOf(c.spellId, c.spellName);

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  const rows = successesOf(owner)
    .filter((c) => tsOf(c) >= ctx.start && tsOf(c) <= ctx.end)
    .map((c) => ({
      c,
      name: displayName(c),
      s: (tsOf(c) - ctx.start) / 1000,
      replay: isStasisReplayCast(
        owner as ICombatUnit,
        String(c.spellId),
        tsOf(c),
        c.logLine?.lineIndex,
      ),
    }));
  const replays = rows.filter((r) => r.replay);
  if (replays.length === 0) return;
  const lines = ctx.lines
    .map((l) => ({ l, m: LINE_RE.exec(l) }))
    .filter((x) => x.m)
    .map((x) => ({
      l: x.l,
      sec: secOf(x.m![1]!),
      tag: x.m![2]!,
      body: x.m![3]!,
    }));
  const names = (body: string, name: string) =>
    body === name ||
    (body.startsWith(name) && /^[ ([→]/.test(body.slice(name.length).trim()));

  const C = "stasisReplayPrintedAsPress";
  for (const r of replays) {
    ctx.bump(C);
    const line = lines.find(
      (x) =>
        x.sec === Math.floor(r.s) &&
        names(x.body, r.name) &&
        !FOLD_RE.test(x.body),
    );
    if (!line) continue;
    const pressBeside = rows.some(
      (o) =>
        !o.replay && o.name === r.name && Math.abs(o.s - r.s) <= OWN_PRESS_S,
    );
    ctx.violate(
      C,
      pressBeside ? BESIDE : `[YOU] [${line.tag}] | ${r.name}`,
      tsOf(r.c),
      `${ctx.roundKey}|${owner.id}|${r.c.spellId}|${tsOf(r.c)}`,
      `${r.name} ${r.c.spellId} replayed at ${r.s.toFixed(3)}s`,
      line.l,
    );
  }

  const F = "stasisReplayInFold";
  for (const x of lines) {
    const m = FOLD_RE.exec(x.body);
    if (!m) continue;
    const name = m[1]!;
    const n = Number(m[2]);
    // `over Ms` is the rounded span from the fold's first cast
    const to = x.sec + Number(m[3] ?? 0) + 1.5;
    const inSpan = rows.filter(
      (r) => r.name === name && r.s >= x.sec && r.s < to,
    );
    if (!inSpan.some((r) => r.replay)) continue;
    ctx.bump(F);
    const presses = inSpan.filter((r) => !r.replay).length;
    if (n > presses)
      ctx.violate(
        F,
        name,
        ctx.start + x.sec * 1000,
        `${ctx.roundKey}|${owner.id}|${name}|${x.sec}`,
        `x${n} printed, ${presses} presses and ${inSpan.length - presses} replays in the span`,
        x.l,
      );
  }
}
