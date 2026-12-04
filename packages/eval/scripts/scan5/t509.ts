/**
 * scan5/t509.ts — pipeline T509 (codex 85-tk-L3-T481-1 #6; 533229d9 r4
 * 0:17 and 0:58): a Warlock pet's Seduction went into a Restoration
 * Shaman's Grounding Totem — `[GROUNDED] 4(DWarlock)'s pet's Seduction was
 * redirected into 3(RShaman)'s Grounding Totem` — and the shaman's
 * `[CC AVOIDED?]` redirect credit was missing: the credit reader walked the
 * shared redirect predicate (`groundingRedirects`) over enemy players only,
 * the `[GROUNDED]` line over every unit.
 *
 *  - `groundedNoShamanCredit`: every `[GROUNDED]` line of a control
 *    redirected into a Grounding Totem of the owner's side. A violation
 *    when no `[CC AVOIDED?] <that shaman>: … Grounding Totem` line stands in
 *    the redirect's second, the one before it, or the
 *    `GROUNDING_DEDUPE_S` before it (one placement takes one spell: a
 *    second redirect that close is folded into the first credit). Rendered
 *    text only. Kind `summon caster` when the line names the caster as a
 *    player's pet / guardian / totem — the ticket's class. A player
 *    caster's is out of the total, an inventory of what the credit leaves
 *    out by its own rules: `player caster, landed on the shaman` when a
 *    `[CC ON TEAM] <shaman> ← <spell>` line stands in the redirect's second
 *    or the next (the credit asks `landedOnPlayer`), else `player caster,
 *    no landing line` (a root: the credit is for hard control,
 *    `isControlCast`; a trap).
 */
import { fmtS, type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["groundedNoShamanCredit"] as const;
const LANDED = "player caster, landed on the shaman";
const NO_LANDING = "player caster, no landing line";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `groundedNoShamanCredit|${LANDED}`,
  `groundedNoShamanCredit|${NO_LANDING}`,
]);

/** the producer's fold of two credits on one placement
 * (`GROUNDING_DEDUPE_SECONDS`, rendering only, not exported) */
const GROUNDING_DEDUPE_S = 6;

const GROUNDED =
  /^\s*(\d+:\d\d)\s+\[GROUNDED\]\s+(.+)'s (.+?) was redirected into (\d+)\([^)]*\)'s Grounding Totem/;
const CREDIT =
  /^\s*(\d+:\d\d)\s+\[CC AVOIDED\?\]\s+(\d+)\([^)]*\): .*; Grounding Totem/;

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const credits: { sec: number; pid: string }[] = [];
  for (const l of ctx.lines) {
    const m = CREDIT.exec(l);
    if (m) credits.push({ sec: secOf(m[1]!), pid: m[2]! });
  }
  for (const l of ctx.lines) {
    const m = GROUNDED.exec(l);
    if (!m) continue;
    const sec = secOf(m[1]!);
    const shaman = ctx.unitOfPid(m[4]);
    if (!shaman || shaman.reaction !== ctx.owner.reaction) continue;
    ctx.bump("groundedNoShamanCredit");
    if (
      credits.some(
        (c) =>
          c.pid === m[4] &&
          c.sec <= sec &&
          c.sec >= sec - GROUNDING_DEDUPE_S - 1,
      )
    )
      continue;
    const caster = m[2]!;
    const landed = ctx.lines.some((x) => {
      const t =
        /^\s*(\d+:\d\d)\s+\[CC ON TEAM\]\s+(\d+)\([^)]*\) ← (.+?) \(by /.exec(
          x,
        );
      return (
        !!t &&
        t[2] === m[4] &&
        t[3] === m[3] &&
        secOf(t[1]!) >= sec &&
        secOf(t[1]!) <= sec + 1
      );
    });
    ctx.violate(
      "groundedNoShamanCredit",
      /\)'s /.test(caster) ? "summon caster" : landed ? LANDED : NO_LANDING,
      ctx.start + sec * 1000,
      `${ctx.roundKey}|${m[4]}|${sec}|${m[3]}`,
      `${fmtS(sec)} ${caster}'s ${m[3]} into ${m[4]}'s Grounding Totem: no [CC AVOIDED?] credit on that shaman`,
      l.trim(),
    );
  }
}
