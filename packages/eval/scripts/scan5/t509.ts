/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy parse objects are untyped */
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
 *    when no `[CC AVOIDED?] <that shaman>: <spell> (by <caster>) … Grounding
 *    Totem` line stands in the redirect's second, and no other redirect
 *    into that shaman's totem in the `GROUNDING_DEDUPE_S` before it has
 *    its own (one placement takes one spell: a second redirect that close
 *    is folded into the first credit). Rendered
 *    text only. Kind `summon caster` when the line names the caster as a
 *    player's pet / guardian / totem — T509's class. A player caster's:
 *    `hard control, no landing line` (pipeline T512, 5b724629 r5 0:10: a
 *    Freezing Trap IMMUNE on the totem lost its credit to the next trap
 *    landing on the shaman inside 60 s) when the spell is a control cast
 *    (`isControlCast`, the credit's own test) and no `[CC ON TEAM] <shaman>
 *    ← <spell>` line stands in the redirect's second or the next. Outside
 *    the total: `root, no credit (R143)` — user ruling 2026-12-03, only
 *    hard control earns the credit — and `landed on the shaman` (the
 *    credit asks `landedOnPlayer`).
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { isControlCast } from "@gladlog/analysis/src/utils/castMissRows";
import { isGroundingTotemTarget } from "@gladlog/analysis/src/utils/groundingRedirects";

import { fmtS, type IRoundCtx, secOf, successesOf, tsOf } from "./ctx";

export const CHECKS = ["groundedNoShamanCredit"] as const;
const LANDED = "player caster, landed on the shaman";
const ROOT = "player caster, root, no credit (R143)";
const HARD = "player caster, hard control, no landing line";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `groundedNoShamanCredit|${LANDED}`,
  `groundedNoShamanCredit|${ROOT}`,
]);

/** the producer's fold of two credits on one placement
 * (`GROUNDING_DEDUPE_SECONDS`, rendering only, not exported) */
const GROUNDING_DEDUPE_S = 6;

const GROUNDED =
  /^\s*(\d+:\d\d)\s+\[GROUNDED\]\s+(.+)'s (.+?) was redirected into (\d+)\([^)]*\)'s Grounding Totem/;
const CREDIT =
  /^\s*(\d+:\d\d)\s+\[CC AVOIDED\?\]\s+(\d+)\([^)]*\): (.+?) \(by (.+?)\) .*; Grounding Totem/;

interface IGroundedLine {
  line: string;
  sec: number;
  caster: string;
  spell: string;
  pid: string;
}

/** is the spell the line names a control cast — by the ids of the rows
 * that put it into a totem in the line's second (a cast aimed at one, an
 * IMMUNE row on one) */
function hardControl(ctx: IRoundCtx, sec: number, spell: string): boolean {
  const inSec = (r: any) => Math.floor((tsOf(r) - ctx.start) / 1000) === sec;
  const named = (r: any) =>
    !!r.spellId &&
    getEnglishSpellName(String(r.spellId), r.spellName ?? "") === spell &&
    isGroundingTotemTarget(r.destUnitId, r.destUnitName);
  for (const u of ctx.units as any[]) {
    for (const r of [
      ...successesOf(u),
      ...((u.missesOut ?? []) as any[]).filter((m) => m.missType === "IMMUNE"),
    ])
      if (inSec(r) && named(r) && isControlCast(String(r.spellId))) return true;
  }
  return false;
}

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const credits: {
    sec: number;
    pid: string;
    spell: string;
    caster: string;
  }[] = [];
  const grounded: IGroundedLine[] = [];
  for (const l of ctx.lines) {
    const c = CREDIT.exec(l);
    if (c)
      credits.push({
        sec: secOf(c[1]!),
        pid: c[2]!,
        spell: c[3]!,
        // `(by X [cast m:ss])`: the caster's label alone
        caster: c[4]!.replace(/ \[.*$/, ""),
      });
    const g = GROUNDED.exec(l);
    if (g)
      grounded.push({
        line: l,
        sec: secOf(g[1]!),
        caster: g[2]!,
        spell: g[3]!,
        pid: g[4]!,
      });
  }
  // the line's own credit: that shaman, that spell, that caster, that second
  const credited = (g: IGroundedLine): boolean =>
    credits.some(
      (c) =>
        c.pid === g.pid &&
        c.sec === g.sec &&
        c.spell === g.spell &&
        c.caster === g.caster,
    );
  for (const g of grounded) {
    const m = [g.line, "", g.caster, g.spell, g.pid] as const;
    const sec = g.sec;
    const shaman = ctx.unitOfPid(g.pid);
    if (!shaman || shaman.reaction !== ctx.owner.reaction) continue;
    ctx.bump("groundedNoShamanCredit");
    if (
      credited(g) ||
      // folded into the credit of an earlier redirect on the same placement
      grounded.some(
        (o) =>
          o !== g &&
          o.pid === g.pid &&
          o.sec <= sec &&
          o.sec >= sec - GROUNDING_DEDUPE_S &&
          credited(o),
      )
    )
      continue;
    const l = g.line;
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
      /\)'s /.test(caster)
        ? "summon caster"
        : landed
          ? LANDED
          : hardControl(ctx, sec, g.spell)
            ? HARD
            : ROOT,
      ctx.start + sec * 1000,
      `${ctx.roundKey}|${m[4]}|${sec}|${m[3]}`,
      `${fmtS(sec)} ${caster}'s ${m[3]} into ${m[4]}'s Grounding Totem: no [CC AVOIDED?] credit on that shaman`,
      l.trim(),
    );
  }
}
