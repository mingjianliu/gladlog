/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy parse objects are untyped */
/**
 * scan5/t352.ts — ticket T352 (user ruling 2026-11-29): a stored spell of a
 * released Stasis that has no cast row at the release is printed
 * `X (not cast: under <control>)` when the Evoker was under a control at the
 * release instant, `X (no cast logged)` when it was free, and plainly when a
 * row came out.
 *
 * THIS SCAN READS THE PRINTED LINE and asks the producer's own predicates
 * (`extractStasisEvents`' `notCast`, `stasisReleaseControlName`) about the release the line
 * stands on.
 *
 *  - `stasisNotCastControl`: per `[STASIS RELEASE]` line that names spells.
 *    Violations: the control printed is not the one the predicate names at
 *    the release ms; `(no cast logged)` printed while the predicate names a
 *    control; a spell marked not cast for which a row came out; a spell
 *    printed plainly for which no row came out; a spell printed at another
 *    place than the release stored it; no released Stasis of the
 *    owner at the line's second. Counted: every stored spell on such a line.
 *  - `stasisReleaseForm` (an inventory, out of the total): how many stored
 *    spells are printed in each form, by spell.
 */
import { stasisReleaseControlName } from "@gladlog/analysis/src/context/timelineSections/stasis";
import {
  extractStasisEvents,
  type IStasisEvent,
} from "@gladlog/analysis/src/utils/combatStates";
import type { ICombatUnit } from "@gladlog/parser-compat";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["stasisNotCastControl", "stasisReleaseForm"] as const;
export const outOfTotalKind = (check: string): boolean =>
  check === "stasisReleaseForm";

const LINE_RE = /^\s*(\d+:\d\d)\s+\[YOU\] \[STASIS RELEASE\] → (.+)$/;
const PART_RE = /^(.+?)(?: \((not cast: under (.+)|no cast logged)\))?$/;

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const C = "stasisNotCastControl";
  let events: IStasisEvent[] | undefined;
  for (const line of ctx.lines) {
    const m = LINE_RE.exec(line);
    if (!m || m[2]!.startsWith("stored before this round")) continue;
    if (/spell\(s\) stored \(contents not identified\)/.test(m[2]!)) continue;
    const sec = secOf(m[1]!);
    events ??= extractStasisEvents(ctx.owner as ICombatUnit, ctx.legacy);
    const walk = events
      .filter((e) => e.releaseMs !== undefined && e.notCast !== undefined)
      .map((e) => ({
        releasedMs: e.releaseMs!,
        notCast: e.notCast!,
        spells: e.spells,
      }))
      .find((w) => Math.floor((w.releasedMs - ctx.start) / 1000) === sec);
    const parts = m[2]!.split(", ").map((p) => PART_RE.exec(p)!);
    const id = `${ctx.roundKey}|${ctx.owner.id}|${sec}`;
    if (!walk) {
      ctx.bump(C, parts.length);
      ctx.violate(
        C,
        "no released Stasis at the line's second",
        ctx.start + sec * 1000,
        id,
        m[2]!,
        line,
      );
      continue;
    }
    const enemies = (ctx.players as any[]).filter(
      (p) => p.reaction !== ctx.owner.reaction,
    );
    const control = stasisReleaseControlName(
      ctx.owner as ICombatUnit,
      enemies,
      ctx.units as ICombatUnit[],
      walk.releasedMs,
    );
    const named =
      walk.notCast.length === parts.length
        ? walk.notCast.map((silent) => !silent)
        : undefined;
    if (!named)
      ctx.violate(
        C,
        "the line names another number of spells than the release stored",
        walk.releasedMs,
        id,
        m[2]!,
        line,
      );
    parts.forEach((p, k) => {
      ctx.bump(C);
      const marked = p[2] !== undefined;
      const form = !marked
        ? "cast"
        : p[3] !== undefined
          ? "not cast: under a control"
          : "no cast logged";
      ctx.bump("stasisReleaseForm");
      ctx.violate(
        "stasisReleaseForm",
        `${form} | ${p[1]}`,
        walk.releasedMs,
        `${id}|${k}`,
        p[0]!,
      );
      const bad = (kind: string) =>
        ctx.violate(C, kind, walk.releasedMs, `${id}|${k}`, p[0]!, line);
      if (p[3] !== undefined && p[3] !== control)
        bad(
          control === undefined
            ? "control printed, the Evoker is free at the release"
            : "control printed is not the one at the release",
        );
      if (marked && p[3] === undefined && control !== undefined)
        bad("no cast logged printed, the Evoker is under a control");
      if (named && walk.spells[k] !== p[1])
        bad("the spell printed is not the one the release stored there");
      if (named && marked && named[k]) bad("marked not cast, a row came out");
      if (named && !marked && !named[k])
        bad("printed as cast, no row came out");
    });
  }
}
