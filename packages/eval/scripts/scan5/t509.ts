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
 *    Totem` line stands in the redirect's second. FIX-GROUNDING-CC (user
 *    ruling 2026-12-26): one credit per control — only a second row of the
 *    SAME control is folded into the first one's (that caster, that spell,
 *    and no cast of it by them between the two lines). Until then any
 *    redirect within 6 s was folded, so the check was blind to the second
 *    control one totem took. Kind `summon caster` when the line names the caster as a
 *    player's pet / guardian / totem — T509's class. A player caster's:
 *    `hard control, no landing line` (pipeline T512, 5b724629 r5 0:10: a
 *    Freezing Trap IMMUNE on the totem lost its credit to the next trap
 *    landing on the shaman inside 60 s) when the spell is a control cast
 *    (`isControlCast`, the credit's own test) and the log has no aura of
 *    that name starting on the shaman within `CC_LANDED_MATCH_WINDOW_MS` of
 *    the row that put it into the totem — the instant the gate calls
 *    certain. Outside the total: `root, no credit (R143)` — user ruling
 *    2026-12-03, only hard control earns the credit — and `landed on the
 *    shaman`. Not mirrored: the producer also withholds the credit for a
 *    standing area the shaman walks into later (`landedOnPlayer`,
 *    `ownTrigger`); such a line would count here.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { isControlCast } from "@gladlog/analysis/src/utils/castMissRows";
import { CC_LANDED_MATCH_WINDOW_MS } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import { isGroundingTotemTarget } from "@gladlog/analysis/src/utils/groundingRedirects";

import {
  APPLIED,
  ev,
  fmtS,
  type IRoundCtx,
  REFRESH,
  secOf,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = ["groundedNoShamanCredit"] as const;
const LANDED = "player caster, landed on the shaman";
const ROOT = "player caster, root, no credit (R143)";
const HARD = "player caster, hard control, no landing line";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `groundedNoShamanCredit|${LANDED}`,
  `groundedNoShamanCredit|${ROOT}`,
]);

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

/** the rows that put the spell the line names into a totem in the line's
 * second: a cast aimed at one, an IMMUNE row on one */
function rowsIntoTotem(
  ctx: IRoundCtx,
  sec: number,
  spell: string,
): Array<{ r: any; casterId: string }> {
  const out: Array<{ r: any; casterId: string }> = [];
  for (const u of ctx.units as any[])
    for (const r of [
      ...successesOf(u),
      ...((u.missesOut ?? []) as any[]).filter((m) => m.missType === "IMMUNE"),
    ])
      if (
        Math.floor((tsOf(r) - ctx.start) / 1000) === sec &&
        !!r.spellId &&
        getEnglishSpellName(String(r.spellId), r.spellName ?? "") === spell &&
        isGroundingTotemTarget(r.destUnitId, r.destUnitName)
      )
        out.push({ r, casterId: u.id as string });
  return out;
}

/** did a caster of the spell into the totem in second `to` press it again
 * after second `from`? */
function castBetween(
  ctx: IRoundCtx,
  spell: string,
  from: number,
  to: number,
): boolean {
  const casterIds = new Set(
    rowsIntoTotem(ctx, to, spell).map((x) => x.casterId),
  );
  return (ctx.units as any[]).some(
    (u) =>
      casterIds.has(u.id) &&
      successesOf(u).some((c: any) => {
        const sec = Math.floor((tsOf(c) - ctx.start) / 1000);
        return (
          !!c.spellId &&
          getEnglishSpellName(String(c.spellId), c.spellName ?? "") === spell &&
          sec > from &&
          sec <= to
        );
      }),
  );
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
      // a later row of the control an earlier line has the credit of
      grounded.some(
        (o) =>
          o !== g &&
          o.pid === g.pid &&
          o.caster === g.caster &&
          o.spell === g.spell &&
          o.sec <= sec &&
          credited(o) &&
          !castBetween(ctx, g.spell, o.sec, sec),
      )
    )
      continue;
    const l = g.line;
    const caster = m[2]!;
    // the same instant, off the log's own timestamps (branch review
    // 85-tk-L5-T512-1 #2: the printed second and the next misread a
    // landing 0.2 s before the redirect and one 1.8 s after it)
    const rows = rowsIntoTotem(ctx, sec, g.spell);
    const landed = ((shaman.auraEvents ?? []) as any[]).some(
      (a) =>
        (ev(a) === APPLIED || ev(a) === REFRESH) &&
        !!a.spellId &&
        getEnglishSpellName(String(a.spellId), a.spellName ?? "") === g.spell &&
        // that caster's, or its summon's (branch review 85-tk-L5-T512-1c:
        // another caster's landing excused a missing credit)
        rows.some(
          (x) =>
            Math.abs(tsOf(a) - tsOf(x.r)) <= CC_LANDED_MATCH_WINDOW_MS &&
            (a.srcUnitId === x.casterId ||
              (ctx.units as any[]).some(
                (u) => u.id === a.srcUnitId && u.ownerId === x.casterId,
              )),
        ),
    );
    const hard = rows.some((x) => isControlCast(String(x.r.spellId)));
    ctx.violate(
      "groundedNoShamanCredit",
      /\)'s /.test(caster)
        ? "summon caster"
        : landed
          ? LANDED
          : hard
            ? HARD
            : ROOT,
      ctx.start + sec * 1000,
      `${ctx.roundKey}|${m[4]}|${sec}|${m[3]}`,
      `${fmtS(sec)} ${caster}'s ${m[3]} into ${m[4]}'s Grounding Totem: no [CC AVOIDED?] credit on that shaman`,
      l.trim(),
    );
  }
}
