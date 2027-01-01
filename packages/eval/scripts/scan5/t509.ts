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
 *    redirected into a Grounding Totem of the owner's side. The control(s)
 *    a line stands for are the producer's own (`groundingRedirectsPerControl`:
 *    whose rows are one, per caster GUID, totem GUID and press; FIX-GROUNDING-CC,
 *    user ruling 2026-12-26: one credit per control), and each needs its own
 *    `[CC AVOIDED?] <that shaman>: <spell> (by <caster>) … Grounding Totem`
 *    line in its second. Until codex on b8cc6feb4 (#4) the check folded by
 *    printed names and seconds, so a second totem, 30 s later, was excused by
 *    the first one's credit. Kind `summon caster` when the line names the
 *    caster as a player's pet / guardian / totem — T509's class. A player
 *    caster's: `hard control, no landing line` (pipeline T512, 5b724629 r5
 *    0:10: a Freezing Trap IMMUNE on the totem lost its credit to the next
 *    trap landing on the shaman inside 60 s) when the spell is a control cast
 *    (`isControlCast`, the credit's own test) and that same control — no
 *    later cast of it, `castAgainAfterGrounded` — did not start on the shaman
 *    within `CC_LANDED_MATCH_WINDOW_MS` of going into the totem. `no control
 *    of the log stands behind the line`: neither rows nor a credit. Outside
 *    the total: `root, no credit (R143)` — user ruling 2026-12-03, only hard
 *    control earns the credit — and `landed on the shaman`. Not mirrored: the
 *    producer also withholds the credit for a standing area the shaman walks
 *    into later (`landedOnPlayer`, `ownTrigger`); such a line would count
 *    here.
 *
 *    Whose rows are one control it takes from the producer, so a press the
 *    producer splits in two passes it when both credits are printed (codex
 *    on 172dd3b4c). The next check bounds that from the other side.
 *  - `groundingCreditsPerCast`: every printed Grounding Totem credit against
 *    the caster's logged casts of the spell, read here and not through the
 *    producer: each credit needs a cast of its own that could still land in
 *    its second (the producer's two lengths, read here: the control's
 *    landing window, else 3 s). It is a bound, not the ownership: two
 *    casts in reach excuse two credits whichever of them went into the
 *    totem, and a credit with no logged cast in reach is not judged.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  CAST_MISS_LEAD_MS,
  isControlCast,
  SAME_PRESS_ROWS_MS,
} from "@gladlog/analysis/src/utils/castMissRows";
import { CC_LANDED_MATCH_WINDOW_MS } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import { playerTalentIdSets } from "@gladlog/analysis/src/utils/cooldowns";
import { aoeCcLandingWindowFor } from "@gladlog/analysis/src/utils/drAnalysis";
import {
  castAgainAfterGrounded,
  GROUNDING_MISS_AFTER_CAST_MS,
  groundingRedirectsPerControl,
  type IGroundedControl,
} from "@gladlog/analysis/src/utils/groundingRedirects";

import { APPLIED, ev, fmtS, type IRoundCtx, REFRESH, secOf, tsOf } from "./ctx";

export const CHECKS = [
  "groundedNoShamanCredit",
  "groundingCreditsPerCast",
] as const;
const OVER = "more credits than casts of it";
const LANDED = "player caster, landed on the shaman";
const ROOT = "player caster, root, no credit (R143)";
const HARD = "player caster, hard control, no landing line";
const NO_ROW = "no control of the log stands behind the line";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `groundedNoShamanCredit|${LANDED}`,
  `groundedNoShamanCredit|${ROOT}`,
]);

const GROUNDED =
  /^\s*(\d+:\d\d)\s+\[GROUNDED\]\s+(.+)'s (.+?) was redirected into (\d+)\([^)]*\)'s Grounding Totem/;
const CREDIT =
  /^\s*(\d+:\d\d)\s+\[CC AVOIDED\?\]\s+(\d+)\([^)]*\): (.+?) \(by (.+?)\) .*; Grounding Totem/;

interface ICredit {
  line: string;
  sec: number;
  pid: string;
  spell: string;
  caster: string;
}

interface IGroundedLine {
  line: string;
  sec: number;
  caster: string;
  spell: string;
  pid: string;
}

/** The units a printed caster label can be: the player, or — `4(DWarlock)'s
 * pet` — that player's summons. */
const isLabelled = (ctx: IRoundCtx, label: string, unit: any): boolean => {
  const m = /^(\d+)\([^)]*\)(.*)$/.exec(label);
  const named = ctx.unitOfPid(m?.[1]);
  return m?.[2]
    ? !!named && unit.ownerId === named.id
    : unit.id === named?.id || unit.name === label;
};

/** How long after its cast a control can still go into a totem. */
const reachMs = (unit: any, spellId: string): number => {
  const window = aoeCcLandingWindowFor(
    spellId,
    playerTalentIdSets(unit).pvpTalentIds,
  );
  return window === null
    ? Infinity
    : window
      ? window.toS * 1000
      : GROUNDING_MISS_AFTER_CAST_MS;
};

/** `groundingCreditsPerCast`: earliest credit, earliest cast still in reach —
 * the pairing that answers the most credits, all reaches being one length. */
function checkCreditsPerCast(ctx: IRoundCtx, credits: ICredit[]): void {
  const groups = new Map<string, ICredit[]>();
  for (const c of credits) {
    const k = `${c.caster}|${c.spell}`;
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  for (const group of groups.values()) {
    const { caster, spell } = group[0]!;
    const casts: { unit: any; spellId: string; ms: number }[] = [];
    for (const unit of (ctx.units as any[]).filter((u) =>
      isLabelled(ctx, caster, u),
    )) {
      let last = -Infinity;
      for (const c of [...(unit.spellCastEvents ?? [])].sort(
        (a: any, b: any) => tsOf(a) - tsOf(b),
      )) {
        if (
          ev(c) !== "SPELL_CAST_SUCCESS" ||
          !c.spellId ||
          getEnglishSpellName(String(c.spellId), c.spellName ?? "") !== spell
        )
          continue;
        // a press can write its row twice
        if (tsOf(c) - last > SAME_PRESS_ROWS_MS)
          casts.push({ unit, spellId: String(c.spellId), ms: tsOf(c) });
        last = tsOf(c);
      }
    }
    casts.sort((a, b) => a.ms - b.ms);
    const used = new Set<(typeof casts)[number]>();
    for (const c of [...group].sort((a, b) => a.sec - b.sec)) {
      const fromMs = ctx.start + c.sec * 1000;
      const inReach = casts.filter(
        (p) =>
          p.ms < fromMs + 1000 + CAST_MISS_LEAD_MS &&
          p.ms + reachMs(p.unit, p.spellId) >= fromMs,
      );
      if (inReach.length === 0) continue;
      ctx.bump("groundingCreditsPerCast");
      const own = inReach.find((p) => !used.has(p));
      if (own) used.add(own);
      else
        ctx.violate(
          "groundingCreditsPerCast",
          OVER,
          fromMs,
          `${ctx.roundKey}|${c.pid}|${c.sec}|${c.spell}|${c.caster}`,
          `${fmtS(c.sec)} ${c.caster}'s ${c.spell}: ${inReach.length} cast(s) in reach, each already credited`,
          c.line.trim(),
        );
    }
  }
}

type Grounded = { unit: any; control: IGroundedControl };

/** Every control that went into a Grounding Totem, by the producer's own
 * reading of whose rows are one (`groundingRedirectsPerControl`). */
const groundedOf = (ctx: IRoundCtx): Grounded[] =>
  (ctx.units as any[]).flatMap((unit) =>
    groundingRedirectsPerControl(unit, ctx.units as any[]).map((control) => ({
      unit,
      control,
    })),
  );

const secondOf = (ctx: IRoundCtx, ms: number): number =>
  Math.floor((ms - ctx.start) / 1000);

/** The controls a `[GROUNDED]` line stands for: that caster (or its summon,
 * when the line says so), that spell, a totem of that shaman, and a row of
 * it on the totem in the line's second. */
function controlsOf(
  ctx: IRoundCtx,
  all: readonly Grounded[],
  g: IGroundedLine,
  shaman: any,
): Grounded[] {
  return all.filter(({ unit, control }) => {
    const owner = (ctx.units as any[]).find(
      (u) => u.id === control.totemId,
    )?.ownerId;
    return (
      isLabelled(ctx, g.caster, unit) &&
      getEnglishSpellName(control.spellId, control.spellName) === g.spell &&
      (owner === undefined || owner === shaman.id) &&
      control.rowsMs.some((ms) => secondOf(ctx, ms) === g.sec)
    );
  });
}

/** Did this very control — no later cast of it — start on the shaman at the
 * redirect's own instant, by that caster or its summon? */
const landedToo = (
  ctx: IRoundCtx,
  { unit, control }: Grounded,
  shaman: any,
): boolean =>
  ((shaman.auraEvents ?? []) as any[]).some(
    (a) =>
      (ev(a) === APPLIED || ev(a) === REFRESH) &&
      !!a.spellId &&
      getEnglishSpellName(String(a.spellId), a.spellName ?? "") ===
        getEnglishSpellName(control.spellId, control.spellName) &&
      Math.abs(tsOf(a) - control.timestampMs) <= CC_LANDED_MATCH_WINDOW_MS &&
      (a.srcUnitId === unit.id ||
        (ctx.units as any[]).some(
          (u) => u.id === a.srcUnitId && u.ownerId === unit.id,
        )) &&
      !castAgainAfterGrounded(unit.spellCastEvents, control, tsOf(a)),
  );

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const credits: ICredit[] = [];
  const grounded: IGroundedLine[] = [];
  for (const l of ctx.lines) {
    const c = CREDIT.exec(l);
    if (c)
      credits.push({
        line: l,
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
  checkCreditsPerCast(ctx, credits);
  const all = grounded.length > 0 ? groundedOf(ctx) : [];
  // one credit answers one control
  const spent = new Set<(typeof credits)[number]>();
  const creditFor = (g: IGroundedLine, sec: number): boolean => {
    const c = credits.find(
      (x) =>
        !spent.has(x) &&
        x.pid === g.pid &&
        x.sec === sec &&
        x.spell === g.spell &&
        x.caster === g.caster,
    );
    if (c) spent.add(c);
    return c !== undefined;
  };
  const judged = new Set<IGroundedControl>();
  for (const g of grounded) {
    const shaman = ctx.unitOfPid(g.pid);
    if (!shaman || shaman.reaction !== ctx.owner.reaction) continue;
    ctx.bump("groundedNoShamanCredit");
    const controls = controlsOf(ctx, all, g, shaman);
    const violate = (kind: string) =>
      ctx.violate(
        "groundedNoShamanCredit",
        kind,
        ctx.start + g.sec * 1000,
        `${ctx.roundKey}|${g.pid}|${g.sec}|${g.spell}|${g.caster}`,
        `${fmtS(g.sec)} ${g.caster}'s ${g.spell} into ${g.pid}'s Grounding Totem: no [CC AVOIDED?] credit on that shaman`,
        g.line.trim(),
      );
    // no row of the log explains the line: its own second is all there is
    if (controls.length === 0 && !creditFor(g, g.sec)) violate(NO_ROW);
    for (const c of controls) {
      // a later row of a control an earlier line stood for
      if (judged.has(c.control)) continue;
      judged.add(c.control);
      if (creditFor(g, secondOf(ctx, c.control.timestampMs))) continue;
      violate(
        /\)'s /.test(g.caster)
          ? "summon caster"
          : landedToo(ctx, c, shaman)
            ? LANDED
            : isControlCast(c.control.spellId)
              ? HARD
              : ROOT,
      );
    }
  }
}
