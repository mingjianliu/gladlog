/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, spellCastEvents) */
/**
 * scan5/t437.ts — pipeline T437 (GH #225 A7, user ruling 2026-12-01, GH
 * #239): an owner's enemy pressing Impending Victory prints
 * `[ENEMY DEF] <pid> (<spec>): Impending Victory (heal Nk)`, N what its own
 * heal row healed. A fact only: no wall, KILL ATTEMPTS or failure-reason
 * reader counts it.
 *
 * `healFactLine`: every `HEAL_FACT_LINE_IDS` SUCCESS of a player of the
 * owner's other side inside the round (`isPastRoundEnd` against
 * `roundEndMs`, the timeline's own cut), with the heal the producer reads
 * (`healFactAmount`) worded by the producer's label (`enemyDefHealLabel`).
 * Kinds:
 *  - `noLine`: no `[ENEMY DEF]` line of that caster naming the spell in the
 *    press's second;
 *  - `wrongHeal`: such a line, but its parenthesis is not `(heal Nk)` with
 *    the log's N;
 *  - `pressHp`: the line's `(at N% HP)` is not the press HP cut at the
 *    press's own paired heal row (`hpAtPress` with `healFactCutRow`, ruling
 *    fact8 D14 — codex 85-tk-L2-T437-1 #2).
 * Each line answers one press (codex 85-tk-L2-T437-1 #5).
 */
import { hpAtPress } from "@gladlog/analysis/src/utils/cooldowns";
import {
  enemyDefHealLabel,
  HEAL_FACT_LINE_IDS,
  healFactAmount,
  healFactCutRow,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  isPastRoundEnd,
  roundEndMs,
} from "@gladlog/analysis/src/utils/roundEnd";

import { fmtS, type IRoundCtx, nameOf, secOf, successesOf, tsOf } from "./ctx";

export const CHECKS = ["healFactLine"] as const;

/** 1 = m:ss, 2 = the caster's pid, 3 = the rest after `(<spec>): ` */
const ENEMY_DEF =
  /^\s*(\d+:\d\d)\s+\[ENEMY DEF\]\s+(\d+)\([^)]*\) \([^)]*\): (.*)$/;

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const endS = (roundEndMs(ctx.legacy as any) - ctx.start) / 1000;
  const lines = ctx.lines
    .map((l) => ENEMY_DEF.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ s: secOf(m[1]!), pid: m[2]!, rest: m[3]! }));
  const used = new Set<(typeof lines)[number]>();
  for (const u of ctx.players) {
    if (u.reaction === ctx.owner.reaction) continue;
    const pid = ctx.pidOf(u.name);
    for (const c of successesOf(u)) {
      const id = String(c.spellId ?? "");
      if (!HEAL_FACT_LINE_IDS.has(id)) continue;
      const at = tsOf(c);
      const s = (at - ctx.start) / 1000;
      if (s < 0 || isPastRoundEnd(s, endS)) continue;
      ctx.bump("healFactLine");
      const name = nameOf(id, c.spellName ?? "");
      const want = `${name} (${enemyDefHealLabel(healFactAmount(u, id, at) ?? 0)})`;
      const mine = lines.filter(
        (l) =>
          l.s === Math.floor(s) &&
          l.pid === pid &&
          l.rest.startsWith(`${name} (`),
      );
      const hit = mine.find((l) => !used.has(l) && l.rest.startsWith(want));
      if (hit) {
        used.add(hit);
        const printed = /\(at (\d+)% HP\)/.exec(hit.rest)?.[1];
        const hp = hpAtPress(u, at, {
          spellId: id,
          srcUnitId: u.id,
          presser: u,
          ownHeal: healFactCutRow(u, id, at),
        });
        // presence too: a printed HP with no reading behind it, or a
        // reading the line left out (codex 85-tk-L2-T437-1b)
        if (
          (printed === undefined) !== (hp === null) ||
          (printed !== undefined &&
            hp !== null &&
            Number(printed) !== Number(hp.toFixed(0)))
        )
          ctx.violate(
            "healFactLine",
            "pressHp",
            at,
            `${u.id}|${id}|${Math.round(at)}`,
            `${u.name} ${name} at ${fmtS(s)}: printed ${printed ?? "no"} HP, the press HP is ${hp === null ? "unread" : `${hp.toFixed(0)}%`}`,
            hit.rest,
          );
        continue;
      }
      ctx.violate(
        "healFactLine",
        mine.some((l) => !used.has(l)) ? "wrongHeal" : "noLine",
        at,
        `${u.id}|${id}|${Math.round(at)}`,
        `${u.name} ${name} at ${fmtS(s)}: want \`${want}\``,
        mine[0]?.rest,
      );
    }
  }
}
