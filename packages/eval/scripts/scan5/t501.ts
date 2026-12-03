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
 *    names its spell, and more such lines stand in that second than the
 *    owner has presses of that name in it (a press prints at most one
 *    line). Kind: the line's tag and the spell. With no more lines than
 *    presses the lines are the presses' own: kind `a press of it beside
 *    the replay`, out of the total.
 *  - `stasisReplayInFold`: counted, every folded owner cast line
 *    (`Name (xN over Ms)`, `Name (xN)`) whose span holds a replay row of
 *    that name. A violation when N is more than the rows of that name in
 *    the span that are presses.
 *  - `stasisReplayRowNoLineIndex`: counted, every replay row; a violation
 *    when the row carries no log line index (the predicate then cannot
 *    tell two rows of one spell in one millisecond apart).
 *  - `stasisReplayInMinorDispels`: counted, every replay row whose spell
 *    has a deliberate part on the owner's `[MINOR DISPELS]` line; a
 *    violation when the part lists the replay's second among the casts.
 *  - `stasisReplayInNoHealCast`: counted, every replay row inside a
 *    `[YOU] [NO HEAL CAST]` stretch; a violation when the stretch names
 *    the replayed spell among what was pressed.
 */
import { HEALER_CAST_SPELL_ID_TO_NAME } from "@gladlog/analysis/src/context/timelineHelpers";
import { isStasisReplayCast } from "@gladlog/analysis/src/utils/combatStates";
import type { ICombatUnit } from "@gladlog/parser-compat";

import { fmtS, type IRoundCtx, nameOf, secOf, successesOf, tsOf } from "./ctx";

export const CHECKS = [
  "stasisReplayPrintedAsPress",
  "stasisReplayInFold",
  "stasisReplayRowNoLineIndex",
  "stasisReplayInMinorDispels",
  "stasisReplayInNoHealCast",
] as const;
const BESIDE = "a press of it beside the replay";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `stasisReplayPrintedAsPress|${BESIDE}`,
]);

const LINE_RE = /^\s*(\d+:\d\d)\s+\[YOU\] \[(CD|CAST|CC)\]\s+(.+)$/;
const NO_HEAL_RE =
  /^\s*(\d+:\d\d)–(\d+:\d\d)\s+\[YOU\] \[NO HEAL CAST\][^(]*\(([^)]*)\)/;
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
    const sec = Math.floor(r.s);
    const printed = lines.filter(
      (x) => x.sec === sec && names(x.body, r.name) && !FOLD_RE.test(x.body),
    );
    if (printed.length === 0) continue;
    // a press prints at most one line, in its own second: more lines of the
    // name there than presses of it and one of them is the replay's (codex
    // 85-tk-L5-T501-1 #4, 6f35784a r5 2:24: an Echo pressed on one ally and
    // the replay on another, both printed)
    const presses = rows.filter(
      (o) => !o.replay && o.name === r.name && Math.floor(o.s) === sec,
    ).length;
    const line = printed[printed.length - 1]!;
    ctx.violate(
      C,
      printed.length <= presses ? BESIDE : `[YOU] [${line.tag}] | ${r.name}`,
      tsOf(r.c),
      `${ctx.roundKey}|${owner.id}|${r.c.spellId}|${tsOf(r.c)}`,
      `${r.name} ${r.c.spellId} replayed at ${r.s.toFixed(3)}s; ${printed.length} line(s), ${presses} press(es) in that second`,
      line.l,
    );
  }

  const F = "stasisReplayInFold";
  for (const [at, x] of lines.entries()) {
    const m = FOLD_RE.exec(x.body);
    if (!m) continue;
    const name = m[1]!;
    const n = Number(m[2]);
    // `over Ms` is the rounded span from the fold's first cast; a fold of
    // consecutive casts prints no span (codex 85-tk-L5-T501-1 #5) and runs
    // to the next owner cast line of the name (-1b: a later press with a
    // line of its own is not the fold's)
    const nextLine = lines.find(
      (y, k) => k > at && y.sec >= x.sec && names(y.body, name),
    );
    const to =
      m[3] !== undefined
        ? x.sec + Number(m[3]) + 1.5
        : nextLine
          ? nextLine.sec
          : Infinity;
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

  // codex 85-tk-L5-T501-1 #1: without the row's log line the predicate
  // cannot tell two rows of one spell in one millisecond apart
  for (const r of replays) {
    ctx.bump("stasisReplayRowNoLineIndex");
    if (r.c.logLine?.lineIndex === undefined)
      ctx.violate(
        "stasisReplayRowNoLineIndex",
        r.name,
        tsOf(r.c),
        `${ctx.roundKey}|${owner.id}|${r.c.spellId}|${tsOf(r.c)}`,
        `${r.name} at ${r.s.toFixed(3)}s`,
      );
  }

  // codex 85-tk-L5-T501-1 #2: a `[MINOR DISPELS]` deliberate part that
  // lists the replay's second among the spell's casts
  const D = "stasisReplayInMinorDispels";
  const pid = ctx.pidOf(owner.name);
  const dispelLines = ctx.lines.filter(
    (l) => l.includes("[MINOR DISPELS]") && l.includes(`  ${pid}(`),
  );
  for (const r of replays) {
    const part = new RegExp(
      `${r.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} ×\\d+ \\(([^)]*)\\)`,
    );
    for (const l of dispelLines) {
      const m = part.exec(l);
      if (!m) continue;
      ctx.bump(D);
      if (new RegExp(`(?:^|; )${fmtS(r.s)} `).test(m[1]!))
        ctx.violate(
          D,
          r.name,
          tsOf(r.c),
          `${ctx.roundKey}|${owner.id}|${r.c.spellId}|${tsOf(r.c)}`,
          `${r.name} replayed at ${r.s.toFixed(3)}s is listed as a cast`,
          l,
        );
    }
  }

  // codex 85-tk-L5-T501-1 #3: a `[YOU] [NO HEAL CAST]` stretch that names
  // a replay among what the owner pressed
  const N = "stasisReplayInNoHealCast";
  for (const l of ctx.lines) {
    const m = NO_HEAL_RE.exec(l);
    if (!m) continue;
    const from = secOf(m[1]!);
    const to = secOf(m[2]!) + 1;
    // `; pressed A, B ×2` — or `; nothing else pressed`: no names
    const pressed = (/(?:^|; )pressed ([^;]+)/.exec(m[3]!)?.[1] ?? "")
      .split(", ")
      .map((p) => p.replace(/ ×\d+$/, ""));
    for (const r of replays) {
      if (r.s < from || r.s >= to) continue;
      ctx.bump(N);
      if (pressed.includes(r.name))
        ctx.violate(
          N,
          r.name,
          tsOf(r.c),
          `${ctx.roundKey}|${owner.id}|${r.c.spellId}|${tsOf(r.c)}`,
          `${r.name} replayed at ${r.s.toFixed(3)}s is named as pressed`,
          l,
        );
    }
  }
}
