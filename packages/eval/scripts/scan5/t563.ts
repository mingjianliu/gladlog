/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (spellCastEvents, damageOut) */
/**
 * scan5/t563.ts — pipeline T563 (GH #268 J5; b7f63b92 D1): a Mortal Coil
 * cast at the DK 0.18 s before his Blood Fury opener landed on him 0.15 s
 * after it. F-B4's pre-opener check read the coil, still in flight at the
 * opener, as expired before the burst, and the `[BURST ANSWERED]` line named
 * only the hunter its Havoc copy landed on.
 *
 *  - `burstAnsweredInFlightTarget`: every `[BURST ANSWERED]` control answer
 *    pressed `before it opened`. Its presses are the answerer's casts of
 *    that name at the latency the line states (± 0.15 s) before the opener
 *    (the opener caster's cast of the opener's name in the line's second).
 *    Kind `in flight, not named`: such a press at an enemy that first
 *    landed (`aimedControlLandingAuras`, the product's reading) at or after
 *    the opener, who hit the unit the line says bottomed in the 15 s from
 *    the opener, and whom the line does not name.
 */
import { aimedControlLandingAuras } from "@gladlog/analysis/src/analysis/burstWindowDecisionPoints";

import { type IRoundCtx, nameOf, secOf, successesOf, tsOf } from "./ctx";

export const CHECKS = ["burstAnsweredInFlightTarget"] as const;

const LINE = /^(\d+:\d{2}) {2}\[BURST ANSWERED\] +enemy opened (.+?) \(/;
const ANSWER =
  /\((\d+)\([^)]*\)\): (\d+)\([^)]*\) answered with (.+?) on (.+?) ([\d.]+)s before it opened/;

export function run(ctx: IRoundCtx): void {
  const C = "burstAnsweredInFlightTarget";
  const units = ctx.units as any[];
  const byId = new Map(units.map((u) => [u.id, u]));
  const friendlyPlayerOf = (src: string) => byId.get(src)?.ownerId as string;
  for (const line of ctx.lines) {
    if (
      !line.includes("[BURST ANSWERED]") ||
      !line.includes("before it opened")
    )
      continue;
    const m = LINE.exec(line);
    const a = ANSWER.exec(line);
    if (!m || !a) continue;
    const opener = ctx.unitOfPid(a[1]);
    const answerer = ctx.unitOfPid(a[2]);
    const pressured = ctx.unitOfPid(
      /; (\d+)\([^)]*\) bottomed at/.exec(line)?.[1],
    );
    if (!opener || !answerer || !pressured) continue;
    const sec = secOf(m[1]!);
    const lead = successesOf(opener).find(
      (c) =>
        nameOf(c.spellId, c.spellName) === m[2] &&
        Math.floor((tsOf(c) - ctx.start) / 1000) === sec,
    );
    if (!lead) continue;
    const openerMs = tsOf(lead);
    const latencyMs = +a[5]! * 1000;
    const named = new Set([...a[4]!.matchAll(/(\d+)\(/g)].map((x) => x[1]!));
    const namedIds = new Set(
      [...named].map((p) => ctx.unitOfPid(p)?.id).filter(Boolean),
    );
    ctx.bump(C);
    for (const c of successesOf(answerer)) {
      const ms = tsOf(c);
      if (nameOf(c.spellId, c.spellName) !== a[3]) continue;
      if (ms >= openerMs || ms < openerMs - latencyMs - 150) continue;
      const dest = byId.get(c.destUnitId);
      if (!dest || namedIds.has(dest.id) || dest.reaction === answerer.reaction)
        continue;
      const landings = aimedControlLandingAuras(
        dest,
        answerer.id,
        String(c.spellId),
        ms,
        friendlyPlayerOf,
      );
      if (landings.length === 0) continue;
      if (Math.min(...landings.map((l) => l.atMs)) < openerMs) continue;
      const hit = units.some(
        (u) =>
          (u.id === dest.id || u.ownerId === dest.id) &&
          ((u.damageOut ?? []) as any[]).some(
            (d) =>
              d.destUnitId === pressured.id &&
              d.timestamp >= openerMs &&
              d.timestamp <= openerMs + 15_000,
          ),
      );
      if (!hit) continue;
      ctx.violate(
        C,
        "in flight, not named",
        openerMs,
        `${answerer.id}#${ms}#${dest.id}`,
        `${a[3]} cast ${openerMs - ms} ms before the opener at ${dest.name}, landed ${Math.min(...landings.map((l) => l.atMs)) - openerMs} ms after it; not named`,
        line.slice(0, 300),
      );
    }
  }
}
