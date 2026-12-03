/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, the cooldown ledger) */
/**
 * scan5/t440.ts — pipeline ticket T440 (GH #225 E4 + R5, user ruling R5
 * 2026-12-02): a ready baseline defensive the owner never pressed this round
 * (`IMajorCooldownInfo.baselineOnly`, ruling P-W6) counts as available.
 * P-W6 blocks the positive "should have pressed" accusation only.
 *
 *  - `stayedInNoDefensiveWhileReady`: counted — every line of the STAYED IN
 *    block. Truth is the owner's loadout ledger
 *    (`extractMajorCooldowns(…, { withBaselineOnly: true })`, the rows [RES]
 *    prints), its major Defensive rows (`isNotMajorDefensive` false), read
 *    and not under their own lockout debuff (`lockoutDebuffStopsPress`), at
 *    the span's own start: the aligned burst window
 *    (`reconstructEnemyCDTimeline`) that starts in the line's first printed
 *    second; with no single such window, the whole of that second. A line
 *    that says `no defensive CD available` (plain, or `… at the start (X
 *    back at m:ss)`) with a row ready there (1449b795 r0 1:14: Unending
 *    Resolve), a line with no clause at all while the ledger has a major
 *    defensive row (32b6a359 r5 0:12, before the fix), or a line that says
 *    one was available with none ready there, contradicts it; so does a
 *    negative line with a row ready and out of its lockout, sampled every
 *    0.1 s, before the second it says one was back (or before the span's
 *    last second when it prints no return). Kinds: `pressable before the
 *    printed return`, `pressable inside the span, no return printed`, `a
 *    baseline-only row ready`, `an evidence-owned row ready`, `no clause, the
 *    ledger has a defensive`, `says available, none ready`.
 *  - `stayedInMenuDefAvail`: counted — every line of the STAYED IN block the
 *    deep-dive readings (`packRoundReadings(…).ownerPosition`, what the
 *    position item's `defAvail` is written from) hold a STAYED_IN event for
 *    in the same first second. The line's clause and the event's
 *    `ownerDefensiveAvailable` say the same thing (1449b795 r0 1:14: `a
 *    defensive CD was available` beside defAvail=no). Kind: `line <clause>,
 *    menu <value>`.
 *  - `cheaperIgnoresBaselineFlag`: counted — every press of a Defensive row
 *    in the owner's ledger. `findCheaperDefensiveAlternatives` at the press
 *    names the same buttons with the ledger's `baselineOnly` flags as
 *    without them: whether a button is offered never depends on a press
 *    later in the round (e878f487 0:23: Divine Protection). No caller gate
 *    is applied on either side. Kind: `depends on the flag`.
 *  - `cheaperMultiChargeAtStretchStart` (codex 85-tk-L8-T464-1 #2):
 *    counted — every multi-charge alternative the helper names at a press
 *    (no caller gates). A violation when the alternative has no charge at
 *    the press's own instant (`cdAvailableAt(alt, t − CD_INSTANT_SLACK_S)`,
 *    the helper's own second question since T464): its ready stretch is
 *    sampled with the render slack and opens up to that long before the
 *    charge is back. Kinds: whether the trimmed `availableWindows` hold the
 *    press. (wsl2 scan T464-5 counted the looser "press inside the slack of
 *    the stretch's start": 605 7 of 824, 1 under the grace | 1215 8 of
 *    1,405, 0 — the one under the grace, s5/67-1-314 r1, had its charge.)
 *  - `cheaperReadsReadyAtPress` (T464, codex 85-tk-L3-T440-1 #6): counted —
 *    the same presses. The helper names the buttons it names when every
 *    row's `availableWindows` is its `readyWindows` (ready at the press,
 *    however short the stretch: the 3 s grace trim is not asked). Kind: `a
 *    button ready under the grace trim not offered`.
 */
import {
  extractMajorCooldowns,
  reconstructEnemyCDTimeline,
} from "@gladlog/analysis";
import { packRoundReadings } from "@gladlog/analysis/src/analysis/deepDive";
import { isNotMajorDefensive } from "@gladlog/analysis/src/data/abilityProfile";
import {
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  findCheaperDefensiveAlternatives,
  lockoutDebuffStopsPress,
} from "@gladlog/analysis/src/utils/cooldowns";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = [
  "stayedInNoDefensiveWhileReady",
  "stayedInMenuDefAvail",
  "cheaperIgnoresBaselineFlag",
  "cheaperReadsReadyAtPress",
  "cheaperMultiChargeAtStretchStart",
] as const;

const HEADER = /^ {2}STAYED IN during enemy burst/;
const LINE = /^ {4}(\d+:\d\d)–(\d+:\d\d) \[[^\]]+\] .*/;
const NO_DEF = / — no defensive CD available(?: at the start \(.*?\))?/;
const BACK_AT =
  / — no defensive CD available at the start \(.* back at (\d+:\d\d)\)/;
/** the grid a negative line's span is sampled on for a row that became
 * pressable before the line says one was back */
const BACK_SAMPLE_S = 0.1;
const AVAILABLE = / — a defensive CD was available/;

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  let ledger: any[];
  try {
    ledger = extractMajorCooldowns(owner, ctx.legacy, {
      withBaselineOnly: true,
    });
  } catch {
    return;
  }
  const majors = ledger.filter(
    (cd) => cd.tag === "Defensive" && !isNotMajorDefensive(cd.spellId),
  );
  const windowsOf = (cd: any): any[] => cd.readyWindows ?? cd.availableWindows;
  // ready and not under its own lockout debuff (Forbearance, Hypothermia),
  // the product's predicate
  const free = (cd: any, t: number): boolean =>
    !lockoutDebuffStopsPress(
      owner as never,
      cd.spellId,
      owner as never,
      ctx.units as never,
      t,
      ctx.start,
    );
  const readyAt = (cd: any, t: number): boolean =>
    windowsOf(cd).some((w: any) => t >= w.fromSeconds && t <= w.toSeconds) &&
    free(cd, t);
  const readyThrough = (cd: any, from: number, to: number): boolean =>
    windowsOf(cd).some(
      (w: any) => w.fromSeconds <= from && w.toSeconds >= to,
    ) && free(cd, from);
  const readyWithin = (cd: any, from: number, to: number): boolean =>
    windowsOf(cd).some((w: any) => w.fromSeconds <= to && w.toSeconds >= from);
  // the spans' own starts, read lazily: most rounds print no STAYED IN line
  let starts: number[] | undefined;
  const spanStartIn = (sec: number): number | undefined => {
    if (!starts) {
      const friends = (ctx.players as any[]).filter(
        (p) => p.reaction === owner.reaction,
      );
      const enemies = (ctx.players as any[]).filter(
        (p) => p.reaction !== owner.reaction,
      );
      try {
        starts = reconstructEnemyCDTimeline(
          enemies as never,
          { ...ctx.legacy, startTime: ctx.start, endTime: ctx.end } as never,
          owner as never,
          friends as never,
        ).alignedBurstWindows.map((w: any) => w.fromSeconds as number);
      } catch {
        starts = [];
      }
    }
    const inSec = starts.filter((t) => Math.floor(t) === sec);
    return inSec.length === 1 ? inSec[0] : undefined;
  };
  // the deep-dive menu's reading of the same spans, lazily too
  let menu: any[] | undefined;
  const menuEventIn = (sec: number): any | undefined => {
    if (!menu) {
      const players = ctx.players as any[];
      try {
        menu = (
          packRoundReadings(
            { ...ctx.legacy, startTime: ctx.start, endTime: ctx.end } as never,
            ctx.units as never,
            players.filter((p) => p.reaction === owner.reaction) as never,
            players.filter((p) => p.reaction !== owner.reaction) as never,
          ).ownerPosition(owner as never) as any[]
        ).filter((e) => e.type === "STAYED_IN");
      } catch {
        menu = [];
      }
    }
    const inSec = menu.filter((e) => Math.floor(e.atSeconds) === sec);
    return inSec.length === 1 ? inSec[0] : undefined;
  };
  const A = "stayedInNoDefensiveWhileReady";
  const M = "stayedInMenuDefAvail";
  let inBlock = false;
  for (const l of ctx.lines) {
    if (HEADER.test(l)) {
      inBlock = true;
      continue;
    }
    const m = inBlock ? LINE.exec(l) : null;
    if (!m) {
      if (inBlock && !l.startsWith("    ")) inBlock = false;
      continue;
    }
    ctx.bump(A);
    const a = secOf(m[1]!);
    const t0 = spanStartIn(a);
    const says = NO_DEF.test(l) ? "none" : AVAILABLE.test(l) ? "one" : "";
    const ready = majors.filter((cd) =>
      t0 !== undefined
        ? readyAt(cd, t0)
        : says === "one"
          ? readyWithin(cd, a, a + 1)
          : readyThrough(cd, a, a + 1),
    );
    const menuEvent = menuEventIn(a);
    if (menuEvent) {
      ctx.bump(M);
      const menuSays =
        menuEvent.ownerDefensiveAvailable === undefined
          ? ""
          : menuEvent.ownerDefensiveAvailable
            ? "one"
            : "none";
      if (menuSays !== says)
        ctx.violate(
          M,
          `line ${says || "no clause"}, menu ${menuSays || "no value"}`,
          ctx.start + a * 1000,
          `${owner.id}:${a}`,
          `STAYED IN ${m[1]}–${m[2]}: the line's defensive clause is "${says || "absent"}", the deep-dive reading's ownerDefensiveAvailable is ${String(menuEvent.ownerDefensiveAvailable)}`,
          l.trim().slice(0, 220),
        );
    }
    // a negative line: no row pressable before the second it says one was
    // back (or, with no return printed, before the span's last second) —
    // 605 4254fa9a r0 1:29: Forbearance off at 1:35.0 with Blessing of
    // Protection ready, the line said `Lay on Hands back at 1:36`
    if (says === "none" && ready.length === 0) {
      const backM = BACK_AT.exec(l);
      const until = backM ? secOf(backM[1]!) : secOf(m[2]!);
      let early: { cd: any; t: number } | undefined;
      for (
        let t = (t0 ?? a + 1) + BACK_SAMPLE_S;
        t < until && !early;
        t += BACK_SAMPLE_S
      ) {
        const cd = majors.find((x) => readyAt(x, t));
        if (cd) early = { cd, t };
      }
      if (early) {
        ctx.violate(
          A,
          backM
            ? "pressable before the printed return"
            : "pressable inside the span, no return printed",
          ctx.start + a * 1000,
          `${owner.id}:${a}`,
          `STAYED IN ${m[1]}–${m[2]} says ${backM ? `a defensive was back at ${backM[1]}` : "no defensive CD available"}; ${early.cd.spellName} was ready and out of its lockout at ${early.t.toFixed(1)}s`,
          l.trim().slice(0, 220),
        );
        continue;
      }
    }
    const kind =
      says === "one"
        ? ready.length === 0
          ? "says available, none ready"
          : undefined
        : says === ""
          ? majors.length > 0
            ? "no clause, the ledger has a defensive"
            : undefined
          : ready.length === 0
            ? undefined
            : ready.some((cd) => !cd.baselineOnly)
              ? "an evidence-owned row ready"
              : "a baseline-only row ready";
    if (!kind) continue;
    ctx.violate(
      A,
      kind,
      ctx.start + a * 1000,
      `${owner.id}:${a}`,
      `STAYED IN ${m[1]}–${m[2]} ${says === "one" ? "says a defensive CD was available" : says === "" ? "has no defensive clause" : "says no defensive CD available"}; ${t0 !== undefined ? `at the span's start ${t0.toFixed(1)}s` : `through ${m[1]}`} ready: ${ready.map((cd) => cd.spellName).join(", ") || "none"}; major defensive rows: ${majors.map((cd) => cd.spellName).join(", ") || "none"}`,
      l.trim().slice(0, 220),
    );
  }
  const B = "cheaperIgnoresBaselineFlag";
  const stripped = ledger.map((cd) => {
    const { baselineOnly: _flag, ...rest } = cd;
    return rest;
  });
  for (const cd of ledger) {
    if (cd.tag !== "Defensive") continue;
    for (const cast of cd.casts) {
      ctx.bump(B);
      const withFlag = findCheaperDefensiveAlternatives(
        cd,
        ledger,
        cast.timeSeconds,
      );
      const without = findCheaperDefensiveAlternatives(
        cd,
        stripped as any,
        cast.timeSeconds,
      );
      const lost = without.filter((n) => !withFlag.includes(n));
      if (lost.length === 0) continue;
      ctx.violate(
        B,
        "depends on the flag",
        ctx.start + cast.timeSeconds * 1000,
        `${owner.id}:${cd.spellId}:${Math.floor(cast.timeSeconds)}`,
        `${cd.spellName} at ${cast.timeSeconds.toFixed(1)}s: ${lost.join(", ")} offered only once pressed in the round`,
        "",
      );
    }
  }
  const R = "cheaperReadsReadyAtPress";
  const MC = "cheaperMultiChargeAtStretchStart";
  /** every row with its untrimmed ready stretches as the only windows */
  const untrimmed = ledger.map((cd) => {
    const { readyWindows, ...rest } = cd;
    return { ...rest, availableWindows: readyWindows ?? cd.availableWindows };
  });
  for (let i = 0; i < ledger.length; i++) {
    const cd = ledger[i];
    if (cd.tag !== "Defensive") continue;
    for (const cast of cd.casts) {
      ctx.bump(R);
      const named = findCheaperDefensiveAlternatives(
        cd,
        ledger,
        cast.timeSeconds,
      );
      const ready = findCheaperDefensiveAlternatives(
        untrimmed[i] as any,
        untrimmed as any,
        cast.timeSeconds,
      );
      // codex 85-tk-L8-T464-1 #2: a multi-charge alternative named inside
      // the render slack of its ready stretch's start — the stretch is
      // sampled with `cdAvailableAt`, which answers for t +
      // `CD_INSTANT_SLACK_S`, so it opens up to that long before the
      // charge is back.
      for (const n of ready) {
        const alt = ledger.find(
          (o: any) => o.spellName === n && o.spellId !== cd.spellId,
        );
        if (!alt || !((alt.charges ?? alt.maxChargesDetected ?? 1) > 1))
          continue;
        ctx.bump(MC);
        const w = (alt.readyWindows ?? alt.availableWindows).find(
          (x: any) =>
            cast.timeSeconds >= x.fromSeconds &&
            cast.timeSeconds <= x.toSeconds,
        );
        // …asked at the press's own instant, the producer's reading since
        // T464 (`cdAvailableAt(alt, t − CD_INSTANT_SLACK_S)`)
        if (!w || cdAvailableAt(alt, cast.timeSeconds - CD_INSTANT_SLACK_S))
          continue;
        ctx.violate(
          MC,
          // by the trimmed windows themselves: at the head both helper
          // calls read the untrimmed ones (codex 85-tk-L8-T464-1b #1,
          // 605 s5/67-1-314 r1 read "before T464 too")
          alt.availableWindows.some(
            (x: any) =>
              cast.timeSeconds >= x.fromSeconds &&
              cast.timeSeconds <= x.toSeconds,
          )
            ? "stretch over the grace (offered before T464 too)"
            : "stretch under the grace (offered since T464)",
          ctx.start + cast.timeSeconds * 1000,
          `${owner.id}:${cd.spellId}:${alt.spellId}:${Math.floor(cast.timeSeconds)}`,
          `${cd.spellName} at ${cast.timeSeconds.toFixed(1)}s: ${n} named, its ready stretch opened at ${w.fromSeconds.toFixed(1)}s`,
          "",
        );
      }
      const lost = ready.filter((n) => !named.includes(n));
      if (lost.length === 0) continue;
      ctx.violate(
        R,
        "a button ready under the grace trim not offered",
        ctx.start + cast.timeSeconds * 1000,
        `${owner.id}:${cd.spellId}:${Math.floor(cast.timeSeconds)}`,
        `${cd.spellName} at ${cast.timeSeconds.toFixed(1)}s: ${lost.join(", ")} ready at the press`,
        "",
      );
    }
  }
}
