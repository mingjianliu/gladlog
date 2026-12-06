/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t380.ts — ticket T380 (codex 85-tk-L1-T325-4 #4): which damage
 * schools a KILL ATTEMPTS immunity covers. No gate read it: a line's
 * `forced a full immunity` resting on a Blessing of Protection, Blessing of
 * Spellwarding or Cloak of Shadows was accepted by id and time, whatever was
 * aimed at the target (605 493 lines / 175 facts, 1215 474 / 158 at
 * 806d1e28e).
 *
 *  - `killAttemptImmunityCoverage`: a FAILED line of an attempt the
 *    producer's own bounds place (`extractKillAttempts` over the capture's
 *    `splitTeams` sides, the unique attempt of the printed bracket on that
 *    target — its `targetUnitId`, its [from, `killCreditEndMs`]) reads
 *    `forced a full immunity` exactly when the attempt's own attribution
 *    says so (`attributeFailure`'s `immunityBaited` — the producer's
 *    selection, never re-derived: codex 85-tk-L1-T380-1 #2). A line that
 *    disagrees is named by what the window holds, read through the
 *    producer's predicates: its immunities (`saveAuraIntervals` with the
 *    enemies as the team, a logged application, `isImmunitySaveAura`,
 *    `killAttemptImmunityInWindow`), whether each covers the attempt's
 *    damage (`killAttemptImmunityUpTimeReadingOf`, A30 as R133 reads it:
 *    over the immunity's own up-time inside the attempt, its schools at least
 *    `SCHOOL_SAVE_MIN_SHARE` of the damage aimed at the target, landed and
 *    absorbed, an attack it refused no cover of its own, R162; with nothing
 *    landed it covers only when it refused an attack there, R165) and
 *    whether it held (a stealth-kind one a hit, `stealthEndedByHitInRound`,
 *    or its holder's own action, `stealthOwnActionEndS`, ended inside the
 *    round did not). Kinds:
 *     - `forced, no immunity in the window` / `forced, uncovered` (every
 *       immunity there is a school-limited one that does not cover) /
 *       `forced, none held` (every one that covers broke) / `forced, not
 *       baited` (one held, the attribution still has none): the line reads
 *       forced, the attribution does not;
 *     - `held, not forced`: the attribution forced an immunity, the line
 *       does not read so;
 *     - `forced, names not the held immunities` (R162): both read forced,
 *       and the immunities the clause names are not the ones that cover
 *       and held.
 *  - `killAttemptImmunityEmptyShare` (R165, measured only): the attempts
 *    with an immunity nothing landed under, split by whether it refused an
 *    attack there (`refused ≥ 1 (covers)` / `none refused (no cover)`).
 *    fact11's `immunityBaitedSelfBroken` reads the stealth side of the same
 *    fact. Counted: every FAILED line with a unique attempt that reads
 *    forced, is baited, or whose window holds an immunity. A bracket two
 *    attempts on the target share is not placed and not counted.
 */
import {
  isImmunitySaveAura,
  limitedImmunitySchoolMask,
  saveAuraIntervals,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  extractKillAttempts,
  killAttemptDamageBySchoolOf,
  killAttemptImmunityInWindow,
  killAttemptImmunityUpTimeReadingOf,
  killCreditEndMs,
  stealthEndedByHitInRound,
  stealthOwnActionEndS,
} from "@gladlog/analysis/src/utils/killAttempts";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import { splitTeams } from "../../src/explore/storeAccess";
import { type IRoundCtx, nameOf, secOf } from "./ctx";

export const CHECKS = [
  "killAttemptImmunityCoverage",
  "killAttemptImmunityEmptyShare",
] as const;
/** R165 (user ruling 2026-12-05): an inventory of the attempts whose
 * immunity had nothing land over its up-time — the ones R165 decides by a
 * refusal. No row of it says a line is false. */
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "killAttemptImmunityEmptyShare",
]);

/** 1 = from m:ss, 2 = to m:ss, 3 = target, 4 = the FAILED segment */
const KILL_ATTEMPT_FAILED =
  /^\s*\[(\d+:\d\d)–(\d+:\d\d)\] on (\S.*?) — .*? \| FAILED: ([^|]*)/;
const FORCED = "forced a full immunity";
/** R162: `forced a full immunity[ [up since m:ss]] (A/B, a win — …)` — 1 =
 * the immunities it names */
const IMMUNITY_NAMES =
  /forced a full immunity(?: \[up since \d+:\d\d\])? \(([^()]*?), a win — /;

export function run(ctx: IRoundCtx): void {
  const C = "killAttemptImmunityCoverage";
  // the capture's own sides (`splitTeams`, what acceptanceCapture hands
  // `buildMatchContext`), not a reading of `ctx.owner` (codex
  // 85-tk-L1-T380-1 #3: a hostile pet named like the owner)
  let sides: ReturnType<typeof splitTeams> | undefined;
  let attempts: ReturnType<typeof extractKillAttempts> | undefined;
  let roundEnd: number | undefined;
  let units: any[] | undefined;
  for (const l of ctx.lines) {
    const m = KILL_ATTEMPT_FAILED.exec(l);
    if (!m) continue;
    sides ??= splitTeams(ctx.legacy);
    const { enemies } = sides;
    attempts ??= extractKillAttempts(sides.friends, enemies, ctx.legacy);
    const fromSec = secOf(m[1]!);
    const toSec = secOf(m[2]!);
    const same = attempts.filter(
      (a) =>
        a.targetName === m[3] &&
        Math.floor(a.fromSeconds) === fromSec &&
        Math.floor(a.toSeconds) === toSec,
    );
    if (same.length !== 1) continue;
    const attempt = same[0]!;
    const target = enemies.find((u: any) => u.id === attempt.targetUnitId);
    if (!target || !attempt.attribution) continue;
    // the verdict is the producer's own (`attributeFailure`'s
    // `immunityBaited`, codex 85-tk-L1-T380-1 #2); the window's immunities,
    // their coverage and the break test below only name the kind
    const baited = attempt.attribution.immunityBaited;
    const fromMs = ctx.start + attempt.fromSeconds * 1000;
    const creditToMs = killCreditEndMs(
      ctx.legacy,
      ctx.start,
      attempt.toSeconds,
    );
    const immunities = saveAuraIntervals(target, enemies, ctx.legacy).filter(
      (iv) =>
        !iv.inferredStart &&
        isImmunitySaveAura(iv.spellId) &&
        killAttemptImmunityInWindow(iv, ctx.start, fromMs, creditToMs),
    );
    const forced = m[4]!.includes(FORCED);
    if (!forced && !baited && immunities.length === 0) continue;
    ctx.bump(C);
    let damage: Record<string, number> | undefined;
    const damageBySchool = (): Record<string, number> =>
      (damage ??= killAttemptDamageBySchoolOf(
        target,
        fromMs,
        creditToMs,
        ctx.legacy,
      ));
    // R133 / R162 / R165: each immunity over its own up-time inside the
    // attempt — the share of what landed, or with nothing landed a refusal
    const readings = new Map(
      immunities.map((iv) => [
        iv,
        killAttemptImmunityUpTimeReadingOf(
          iv,
          target,
          sides!.friends,
          fromMs,
          creditToMs,
          ctx.legacy,
        ),
      ]),
    );
    const covers = immunities.filter((iv) => readings.get(iv)!.covers);
    const empty = immunities.filter((iv) => readings.get(iv)!.emptyShare);
    if (empty.length > 0) {
      ctx.bump("killAttemptImmunityEmptyShare");
      const refused = empty.filter((iv) => readings.get(iv)!.refused);
      ctx.violate(
        "killAttemptImmunityEmptyShare",
        refused.length > 0 ? "refused ≥ 1 (covers)" : "none refused (no cover)",
        Math.round(fromMs),
        `${target.name}:${m[1]}`,
        `${target.name} [${m[1]}–${m[2]}]: nothing landed while ${empty.map((iv) => `${nameOf(iv.spellId, iv.spellName ?? "")} ${iv.fromS.toFixed(3)}`).join(", ")} was up; refused an attack: ${refused.length > 0 ? "yes" : "no"}`,
        l,
      );
    }
    // the producer's own break test (`attributeFailure`'s `brokeItself`):
    // a stealth-kind immunity a hit or its holder's own action ended
    // inside the round; every other immunity holds
    roundEnd ??= roundEndMs(ctx.legacy);
    units ??= Object.values(ctx.legacy.units ?? {});
    const held = covers.filter(
      (iv) =>
        !stealthEndedByHitInRound(iv, ctx.start, roundEnd!) &&
        stealthOwnActionEndS(target, iv, ctx.start, roundEnd!, units!) ===
          undefined,
    );
    const named = (ivs: typeof immunities): string =>
      ivs
        .map(
          (iv) =>
            `${nameOf(iv.spellId, iv.spellName ?? "")} ${iv.fromS.toFixed(3)}`,
        )
        .join(", ");
    const schools = (): string =>
      Object.entries(damageBySchool())
        .filter(([, v]) => v > 0)
        .map(([k, v]) => `${k}:${Math.round(v)}`)
        .join(" ");
    const factId = `${target.name}:${m[1]}`;
    if (forced && baited) {
      // R162: the clause names the immunities that counted — the ones that
      // cover and held (codex 85-tk-L9-T505-4 #1)
      const printed = (IMMUNITY_NAMES.exec(m[4]!)?.[1] ?? "")
        .split("/")
        .filter(Boolean);
      const want = [
        ...new Set(held.map((iv) => nameOf(iv.spellId, iv.spellName ?? ""))),
      ];
      const key = (xs: string[]) => [...new Set(xs)].sort().join("/");
      if (key(printed) !== key(want))
        ctx.violate(
          C,
          "forced, names not the held immunities",
          Math.round(fromMs),
          factId,
          `${target.name} [${m[1]}–${m[2]}]: names ${printed.join("/") || "no immunity"}; the immunities that cover and held: ${want.join("/") || "none"}`,
          l,
        );
      continue;
    }
    if (!forced && !baited) continue;
    if (forced && immunities.length === 0)
      ctx.violate(
        C,
        "forced, no immunity in the window",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: reads ${FORCED}, no immunity applied in [${attempt.fromSeconds.toFixed(3)}, ${((creditToMs - ctx.start) / 1000).toFixed(3)}] or up at its start`,
        l,
      );
    else if (forced && covers.length === 0)
      ctx.violate(
        C,
        "forced, uncovered",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: reads ${FORCED}; ${named(immunities)} cover too little of the attempt's damage (${schools()})`,
        l,
      );
    else if (forced && held.length === 0)
      ctx.violate(
        C,
        "forced, none held",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: reads ${FORCED}; ${named(covers)} covers but did not hold (a hit or its holder's own action ended it)${covers.length < immunities.length ? `, the rest cover too little (${schools()})` : ""}`,
        l,
      );
    else if (forced)
      ctx.violate(
        C,
        "forced, not baited",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: reads ${FORCED}; the producer's attribution has no forced immunity (${named(held)} in the window held)`,
        l,
      );
    else
      ctx.violate(
        C,
        "held, not forced",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: the producer's attribution forced ${(attempt.attribution.immunityNames ?? []).join(", ") || "an immunity"}${held.some((iv) => limitedImmunitySchoolMask(iv.spellId) !== undefined) ? ` (covers the attempt's damage: ${schools()})` : ""}; the line does not read ${FORCED}`,
        l,
      );
  }
}
