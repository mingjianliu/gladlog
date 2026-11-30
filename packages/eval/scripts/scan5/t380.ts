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
 *    producer's own bounds place (`extractKillAttempts`, the unique attempt
 *    of the printed bracket on that target — its `targetUnitId`, its
 *    [from, `killCreditEndMs`]), against the immunities the producer
 *    reads (`saveAuraIntervals` with the owner's enemies as the team, a
 *    logged application, `isImmunitySaveAura`) in the attempt's immunity
 *    window (`killAttemptImmunityInWindow`), each asked whether it covers
 *    the attempt's damage (`killAttemptImmunityCovers` over
 *    `killAttemptDamageBySchoolOf`, A30: its schools at least
 *    `SCHOOL_SAVE_MIN_SHARE` of the damage aimed at the target, landed and
 *    absorbed; with no damage it covers). Kinds:
 *     - `forced, no immunity in the window`: the line reads `forced a full
 *       immunity` and the window holds none;
 *     - `forced, uncovered`: it reads so and every immunity in the window is
 *       a school-limited one that does not cover;
 *     - `forced, none held`: it reads so, and every immunity in the window
 *       that covers did not hold (below) — with a school-limited one that
 *       does not cover beside it, fact11's `immunityBaitedSelfBroken` takes
 *       the other one for the forced immunity (85-tk-L1-T380 mutation
 *       probe: 36 such lines on 605 + 1215 passed both gates);
 *     - `held, not forced`: it does not, and an immunity in the window
 *       covers and held — the producer's own break test: a stealth-kind one
 *       a hit (`stealthEndedByHitInRound`) or its holder's own action
 *       (`stealthOwnActionEndS`) ended inside the round did not hold, every
 *       other one did (a school-limited one counts as the full immunity
 *       once it covers, A30).
 *    The line reads `forced a full immunity` exactly when an immunity in
 *    the window held (the producer's `immunityBaited`). fact11's
 *    `immunityBaitedSelfBroken` reads the stealth side of the same fact. Counted: every FAILED line
 *    with a unique attempt whose window holds an immunity or that reads
 *    `forced a full immunity`. A bracket two attempts on the target share is
 *    not placed and not counted.
 */
import {
  isImmunitySaveAura,
  limitedImmunitySchoolMask,
  saveAuraIntervals,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  extractKillAttempts,
  killAttemptDamageBySchoolOf,
  killAttemptImmunityCovers,
  killAttemptImmunityInWindow,
  killCreditEndMs,
  stealthEndedByHitInRound,
  stealthOwnActionEndS,
} from "@gladlog/analysis/src/utils/killAttempts";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { type IRoundCtx, nameOf, secOf } from "./ctx";

export const CHECKS = ["killAttemptImmunityCoverage"] as const;

/** 1 = from m:ss, 2 = to m:ss, 3 = target, 4 = the FAILED segment */
const KILL_ATTEMPT_FAILED =
  /^\s*\[(\d+:\d\d)–(\d+:\d\d)\] on (\S.*?) — .*? \| FAILED: ([^|]*)/;
const FORCED = "forced a full immunity";

export function run(ctx: IRoundCtx): void {
  const C = "killAttemptImmunityCoverage";
  const owner = ctx.owner;
  // the capture's own sides: the owner's reaction and the opposite one
  const other =
    owner.reaction === CombatUnitReaction.Friendly
      ? CombatUnitReaction.Hostile
      : CombatUnitReaction.Friendly;
  const friends = ctx.players.filter((p: any) => p.reaction === owner.reaction);
  const enemies = ctx.players.filter((p: any) => p.reaction === other);
  let attempts: ReturnType<typeof extractKillAttempts> | undefined;
  let roundEnd: number | undefined;
  let units: any[] | undefined;
  for (const l of ctx.lines) {
    const m = KILL_ATTEMPT_FAILED.exec(l);
    if (!m) continue;
    attempts ??= extractKillAttempts(friends, enemies, ctx.legacy);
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
    if (!target) continue;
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
    if (!forced && immunities.length === 0) continue;
    ctx.bump(C);
    let damage: Record<string, number> | undefined;
    const damageBySchool = (): Record<string, number> =>
      (damage ??= killAttemptDamageBySchoolOf(
        target,
        fromMs,
        creditToMs,
        ctx.legacy,
      ));
    const covers = immunities.filter((iv) =>
      killAttemptImmunityCovers(iv.spellId, damageBySchool),
    );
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
    else if (!forced && held.length > 0)
      ctx.violate(
        C,
        "held, not forced",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: ${named(held)} held${held.some((iv) => limitedImmunitySchoolMask(iv.spellId) !== undefined) ? ` and covers the attempt's damage (${schools()})` : ""}; the line does not read ${FORCED}`,
        l,
      );
  }
}
