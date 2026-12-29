/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (spellCastEvents, damageOut) */
/**
 * scan5/t563.ts — pipeline T563 (GH #268 J5; b7f63b92 D1): a Mortal Coil
 * cast at the DK 0.18 s before his Blood Fury opener landed on him 0.15 s
 * after it. F-B4's pre-opener check read the coil, still in flight at the
 * opener, as expired before the burst, and the `[BURST ANSWERED]` line named
 * only the hunter its Havoc copy landed on.
 *
 * The in-flight answers of a line: a friendly's control cast (the product's
 * `CONTROL_IDS` less interrupts, `controlAnswersBurstOn` its target) in the
 * `BURST_RESPONSE_PRE_MS` before the opener, at one of the burst's casters
 * (the opener and the `by <enemy>` casters the line names — codex
 * 85-tk-L11-T563-1 #6), first landing (`aimedControlLandingAuras`, the
 * product's reading) at or after the opener, whose target hit the unit the
 * line says bottomed in the 15 s from it. The opener is the opener caster's
 * cast of the opener's name in the line's second, else — a proc the line
 * marks `(no press)` — its aura of that name (codex #5: 605 4cd262af r4
 * Malevolence, 1215 3c66550b r4 Recklessness were skipped).
 *
 *  - `burstAnsweredInFlightTarget`: a line whose control answer was pressed
 *    `before it opened`. Kind `in flight, not named`: an in-flight answer by
 *    that answerer, of that spell, at the latency the line states (± 0.15 s,
 *    both sides — codex #7), at an enemy the line does not name.
 *  - `burstAnsweredInFlightMissed` (codex #4: 605 2b380381 r6 credited Lay on
 *    Hands, the in-flight Mortal Coil came first): every line. Kind
 *    `earlier in-flight answer`: an in-flight answer pressed more than
 *    0.15 s before the answer the line credits, of another answerer or
 *    spell. A window the line left out altogether (at most 2 per round are
 *    listed) is not seen here.
 */
import {
  aimedControlLandingAuras,
  aimedControlLandingEndMs,
  BURST_RESPONSE_PRE_MS,
  CONTROL_IDS,
  controlAnswersBurstOn,
  INTERRUPT_IDS,
} from "@gladlog/analysis/src/analysis/burstWindowDecisionPoints";
import { NO_PRESS_SUFFIX } from "@gladlog/analysis/src/analysis/phraseParts";
import { parseBurstAnsweredLine } from "@gladlog/analysis/src/context/burstAnswered";
import { roundDamageEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import {
  APPLIED,
  ev,
  type IRoundCtx,
  nameOf,
  secOf,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "burstAnsweredInFlightTarget",
  "burstAnsweredInFlightMissed",
] as const;

const LINE = /^(\d+:\d{2}) {2}\[BURST ANSWERED\] +enemy opened (.+?) \(/;
const OPENER_PID = /\((\d+)\([^)]*\)\): \d+\(/;
const SLACK_MS = 150;

export function run(ctx: IRoundCtx): void {
  const units = ctx.units as any[];
  const byId = new Map(units.map((u) => [u.id, u]));
  const friendlyPlayerOf = (src: string) => byId.get(src)?.ownerId as string;
  // no landing after the round's end, as the product reads it (codex -1b
  // #3: `roundDamageEndMs`, T237 / T431)
  const roundEndMs = roundDamageEndMs({
    ...(ctx.legacy as any),
    endTime: ctx.end,
  });
  for (const line of ctx.lines) {
    if (!line.includes("[BURST ANSWERED]")) continue;
    const m = LINE.exec(line);
    const o = OPENER_PID.exec(line);
    // the product's own reader (codex 85-tk-L11-T563-1b #4: a bare regex
    // split `Lay on Hands` at ` on `)
    const a = parseBurstAnsweredLine(line);
    if (!m || !o || !a) continue;
    const opener = ctx.unitOfPid(o[1]);
    const answerer = ctx.unitOfPid(/^(\d+)\(/.exec(a.answerer)?.[1]);
    const pressured = ctx.unitOfPid(
      /; (\d+)\([^)]*\) bottomed at/.exec(line)?.[1],
    );
    if (!opener || !answerer || !pressured) continue;
    const sec = secOf(m[1]!);
    const openerName = m[2]!.endsWith(NO_PRESS_SUFFIX)
      ? m[2]!.slice(0, -NO_PRESS_SUFFIX.length)
      : m[2]!;
    const inSec = (ms: number) => Math.floor((ms - ctx.start) / 1000) === sec;
    const press = successesOf(opener).find(
      (c) => nameOf(c.spellId, c.spellName) === openerName && inSec(tsOf(c)),
    );
    const aura = press
      ? undefined
      : ((opener.auraEvents ?? []) as any[]).find(
          (x) =>
            ev(x) === APPLIED &&
            x.destUnitId === opener.id &&
            nameOf(x.spellId, x.spellName) === openerName &&
            inSec(tsOf(x)),
        );
    const lead = press ?? aura;
    if (!lead) continue;
    const openerMs = tsOf(lead);
    // the burst's casters: the opener and the `by <enemy>` ones
    const casterIds = new Set<string>([opener.id]);
    for (const b of line
      .slice(0, line.indexOf("): "))
      .matchAll(/ by (\d+)\(/g)) {
      const id = ctx.unitOfPid(b[1])?.id;
      if (id) casterIds.add(id);
    }
    const hitPressured = (destId: string) =>
      units.some(
        (u) =>
          (u.id === destId || u.ownerId === destId) &&
          ((u.damageOut ?? []) as any[]).some(
            (d) =>
              d.destUnitId === pressured.id &&
              d.timestamp >= openerMs &&
              d.timestamp <= openerMs + 15_000,
          ),
      );
    // every in-flight answer of the window
    const inFlight: Array<{ by: any; c: any; ms: number; dest: any }> = [];
    for (const f of ctx.players as any[]) {
      if (f.reaction !== pressured.reaction) continue;
      for (const c of successesOf(f)) {
        const ms = tsOf(c);
        if (ms >= openerMs || ms < openerMs - BURST_RESPONSE_PRE_MS) continue;
        const id = String(c.spellId);
        if (!CONTROL_IDS.has(id) || INTERRUPT_IDS.has(id)) continue;
        const dest = byId.get(c.destUnitId);
        if (!dest || !casterIds.has(dest.id)) continue;
        if (!controlAnswersBurstOn(id, dest)) continue;
        const landings = aimedControlLandingAuras(
          dest,
          f.id,
          id,
          ms,
          friendlyPlayerOf,
          // the product's bound: the round's end, or the same caster's next
          // cast of it at this target (advice repair 01b, C2)
          aimedControlLandingEndMs(f, id, dest.id, ms, roundEndMs),
        );
        if (landings.length === 0) continue;
        if (Math.min(...landings.map((l) => l.atMs)) < openerMs) continue;
        if (!hitPressured(dest.id)) continue;
        inFlight.push({ by: f, c, ms, dest });
      }
    }
    // the line's own direction: `0.0s before it opened` is a pre-opener
    // answer too (B297-1 #1; its latency reads -0)
    const before = a.beforeOpener;
    if (before) {
      const C = "burstAnsweredInFlightTarget";
      ctx.bump(C);
      const latencyMs = -a.latencySec * 1000;
      const named = new Set(
        a.controlOn
          .map((x) => ctx.unitOfPid(/^(\d+)\(/.exec(x.target)?.[1])?.id)
          .filter(Boolean),
      );
      for (const x of inFlight) {
        if (x.by.id !== answerer.id) continue;
        if (nameOf(x.c.spellId, x.c.spellName) !== a.spellName) continue;
        if (Math.abs(openerMs - x.ms - latencyMs) > SLACK_MS) continue;
        if (named.has(x.dest.id)) continue;
        ctx.violate(
          C,
          "in flight, not named",
          openerMs,
          `${answerer.id}#${x.ms}#${x.dest.id}`,
          `${a.spellName} cast ${openerMs - x.ms} ms before the opener at ${x.dest.name}; not named`,
          line.slice(0, 300),
        );
      }
    }
    const C2 = "burstAnsweredInFlightMissed";
    ctx.bump(C2);
    const creditedMs = openerMs + a.latencySec * 1000;
    const first = inFlight
      .filter(
        (x) =>
          x.ms < creditedMs - SLACK_MS &&
          !(
            x.by.id === answerer.id &&
            nameOf(x.c.spellId, x.c.spellName) === a.spellName
          ),
      )
      .sort((p, q) => p.ms - q.ms)[0];
    if (!first) continue;
    ctx.violate(
      C2,
      "earlier in-flight answer",
      openerMs,
      `${opener.id}#${openerMs}`,
      `${nameOf(first.c.spellId, first.c.spellName)} by ${first.by.name} at ${first.dest.name} ${openerMs - first.ms} ms before the opener, landed after it; the line credits ${a.spellName}`,
      line.slice(0, 300),
    );
  }
}
