/* eslint-disable @typescript-eslint/no-explicit-any -- scan over raw parse output */
/**
 * scan5/t91.ts — pipeline T91: a burst window whose last effect's end runs
 * past the analysed slice's end measured its damage RATE over seconds the
 * log shows no damage for, so its damage ratio — and the `dangerScore` /
 * `dangerLabel` the POSITIONING and [HEALER EXPOSURE] lines print — read
 * low.
 *
 * Counted, per owner context: every aligned burst window of the owner's
 * timeline (the product's own call:
 * `reconstructEnemyCDTimeline(enemies, combat, owner, friends)`) whose
 * `toSeconds` is past the slice's end. Log truth, read on the raw rows of
 * the slice and no row after its end (a Solo Shuffle round's unit arrays
 * keep the rows after the deciding death).
 *
 * Check `burstRatePastSliceEnd`: the damage the owner's side took from the
 * window's start to the slice's end, over those seconds
 * (`burstWindowRateSpanSeconds`), against the side's average over the
 * slice — clamped as the product's ratio is. Wrong either way (codex
 * 85-tk-G-T91-1 #1: a numerator that kept the damage after the slice's end
 * read HIGH and the one-sided check said nothing). Kinds:
 *  - `label reads low` / `label reads high` — the window's `dangerLabel`
 *    differs from the label of its own score at the log's ratio
 *    (`dangerLabel`, a threshold lookup);
 *  - `ratio off, same label` — out of the total: the ratio is off the
 *    log's by more than 2 %, the label is the same.
 *
 * Check `burstHealerCcPastSliceEnd` (codex #2), healer owners: the share
 * of those same seconds the owner spent under a control aura (rows of
 * `ccSpellIds` on the owner, paired per application and source, a run still
 * open at the slice's end closed there), against the share the window's score carries
 * (`dangerScore / (threatScore × damageRatio)` = 1 + share ×
 * `BURST_HEALER_CC_WEIGHT`). Counted when the log shows any control in the
 * span (a window with none is the product's "cast nothing" reading, which
 * has no log row to check). Kind `coverage off`: the two differ by more
 * than 5 points.
 */
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { supersededAuraBreaks } from "@gladlog/analysis/src/utils/auraIntervals";
import { ccFullDurationForCaster } from "@gladlog/analysis/src/utils/ccDuration";
import { isHealerSpec } from "@gladlog/analysis/src/utils/cooldowns";
import {
  ccRecastBetween,
  matchPendingCcKey,
  reAppliedIsSameApplication,
} from "@gladlog/analysis/src/utils/drAnalysis";
import {
  BURST_DAMAGE_RATIO_MAX,
  BURST_DAMAGE_RATIO_MIN,
  BURST_HEALER_CC_WEIGHT,
  burstWindowRateSpanSeconds,
  reconstructEnemyCDTimeline,
} from "@gladlog/analysis/src/utils/enemyCDs";
import { isRedistributedDamageRow } from "@gladlog/analysis/src/utils/incomingPressure";
import {
  buildRosterSides,
  type RosterSides,
} from "@gladlog/analysis/src/utils/rosterSide";
import { roundDamageEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { dangerLabel } from "@gladlog/analysis/src/utils/spellDanger";

import { APPLIED, ev, fmtS, type IRoundCtx, REFRESH, tsOf } from "./ctx";

export const CHECKS = [
  "burstRatePastSliceEnd",
  "burstHealerCcPastSliceEnd",
] as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  "burstRatePastSliceEnd|ratio off, same label",
]);

const RATIO_TOLERANCE = 0.02;
const COVERAGE_TOLERANCE = 0.05;
const LABEL_RANK = ["Low", "Moderate", "High", "Critical"];

/** the side's damage taken in [fromS, toS] of the slice, and over the
 * slice [0, sliceEndS] — no row after its end, and no row of health a
 * teammate moved onto the unit (`isRedistributedDamageRow`, the product's
 * own test since pipeline T223: B172 stack check, 0 -> 15 label rows — the
 * log truth still summed the Spirit Link / Void Leech / Tempered in Battle
 * rows the window's damage and the slice average leave out) */
export function sideDamage(
  side: readonly any[],
  startMs: number,
  fromS: number,
  toS: number,
  sliceEndS: number,
  sides?: RosterSides,
): { inSpan: number; total: number } {
  let inSpan = 0;
  let total = 0;
  for (const u of side)
    for (const e of (u.damageIn ?? []) as any[]) {
      const t = (e.logLine.timestamp - startMs) / 1000;
      if (t > sliceEndS) continue;
      if (isRedistributedDamageRow(u, e, sides)) continue;
      const amount = Math.abs(e.effectiveAmount ?? 0);
      total += amount;
      if (t >= fromS && t <= toS) inSpan += amount;
    }
  return { inSpan, total };
}

/** A window's printed ratio and label against the ratio the log gives. The
 * label is compared first, whatever the ratios' distance: the tolerance is
 * for a ratio a hair off that leaves the label standing, never for one that
 * carries the score over a threshold (codex 85-tk-G-T91-1b #1: a score of
 * 4.01 on a ratio read 1 % low is 3.97 — High printed as Moderate, inside
 * the 2 %). */
export function rateVerdict(
  w: { damageRatio: number; dangerScore: number; dangerLabel: string },
  logRatio: number,
): { kind?: string; logLabel: string } {
  const logLabel = dangerLabel((w.dangerScore / w.damageRatio) * logRatio);
  if (logLabel !== w.dangerLabel)
    return {
      kind:
        LABEL_RANK.indexOf(w.dangerLabel) < LABEL_RANK.indexOf(logLabel)
          ? "label reads low"
          : "label reads high",
      logLabel,
    };
  return Math.abs(logRatio - w.damageRatio) <=
    Math.max(logRatio, w.damageRatio) * RATIO_TOLERANCE
    ? { logLabel }
    : { kind: "ratio off, same label", logLabel };
}

/** the ms of [fromMs, toMs] `unit` spent under a control aura, as its rows
 * say: APPLIED opens a run (a REFRESH only continues one), a REMOVED /
 * BROKEN row closes it, a run still open at `toMs` is closed there — or at
 * its official length first, when the log wrote no REMOVED for it: the
 * product's missing-removal rule, `ccFullDurationForCaster` on its caster
 * (`casterOf`), as `ccInstances` closes it (codex 80-PIPE-267-M8 #4: a
 * Polymorph with no REMOVED at 1:30 read to the slice end at 1:40, 100 %
 * against the score's 60 %). A second APPLIED or a REFRESH of an open run
 * from its own source is read with the product's recast-vs-re-send rule
 * (codex 80-PIPE-267-M8-2 #1): a recast (`ccRecastBetween` — the source or
 * its owner cast it) ends the open run there and opens the next; an APPLIED
 * with no recast inside the open run's official length is the game
 * re-sending it (`reAppliedIsSameApplication`) and the run goes on; past
 * that length the open run ends at it; a REFRESH with no recast stays inside
 * the run. */
export function controlledMs(
  unit: any,
  fromMs: number,
  toMs: number,
  casterOf: (unitId: string) => any = () => undefined,
): number {
  // one run per application and source: a REMOVED closes its own caster's
  // run, a BROKEN row (its source is the breaker) the oldest open one — the
  // product's pairing (`matchPendingCcKey`); keyed by spell alone, the first
  // of two casters' stuns closed both (codex 85-tk-L6-T371-1 #3)
  const open = new Map<
    string,
    { applyMs: number; spellId: string; srcUnitId: string }
  >();
  const officialS = (run: { spellId: string; srcUnitId: string }) =>
    ccFullDurationForCaster(run.spellId, casterOf(run.srcUnitId));
  // where a run the log never closed ends: its official length, never past
  // `cap` (a re-application of its source, or the span's end)
  const unclosedEnd = (
    run: { applyMs: number; spellId: string; srcUnitId: string },
    cap: number,
  ): number => {
    const full = officialS(run);
    return full === undefined ? cap : Math.min(cap, run.applyMs + full * 1000);
  };
  // the product's recast reading (`castBackedRefresh` in ccInstances): the
  // source, or its owner for a pet, cast it since the open run began
  const recast = (
    run: { applyMs: number; spellId: string; srcUnitId: string },
    atMs: number,
  ): boolean => {
    const src = casterOf(run.srcUnitId);
    const owner = src?.ownerId ? casterOf(String(src.ownerId)) : undefined;
    return ccRecastBetween(
      [src, owner],
      run.spellId,
      String(unit.id ?? ""),
      run.applyMs,
      atMs,
    );
  };
  const spans: Array<[number, number]> = [];
  // a BROKEN row its aura's own REMOVED follows is not the end — the
  // product's predicate, the same set (`supersededAuraBreaks`, FT-T08; codex
  // 85-tk-G-T91-1b #2: Polymorph broken at 99.90 s and removed at 99.94 s
  // read 80 % against the engine's 88 %)
  const notTheEnd = supersededAuraBreaks((unit.auraEvents ?? []) as never);
  for (const a of (unit.auraEvents ?? []) as any[]) {
    const id = String(a.spellId);
    if (!ccSpellIds.has(id) || notTheEnd.has(a)) continue;
    const t = tsOf(a);
    const key = `${id}:${String(a.srcUnitId ?? "")}`;
    const next = {
      applyMs: t,
      spellId: id,
      srcUnitId: String(a.srcUnitId ?? ""),
    };
    if (ev(a) === APPLIED) {
      const prev = open.get(key);
      // the game re-sent the open application: it goes on, its start stays
      if (
        prev &&
        reAppliedIsSameApplication(
          prev.applyMs,
          t,
          officialS(prev),
          recast(prev, t),
        )
      )
        continue;
      // a recast, or past the open one's length: the open run ends at its
      // official length, or here, and this one opens
      if (prev) spans.push([prev.applyMs, unclosedEnd(prev, t)]);
      open.set(key, next);
    } else if (ev(a) === REFRESH) {
      // a REFRESH opens no run (codex 85-tk-L6-T371-2: a second caster's
      // REFRESH opened a run the producer never counts); its own source's
      // recast ends the open run here and opens the next (ruling A51)
      const prev = open.get(key);
      if (prev && recast(prev, t)) {
        spans.push([prev.applyMs, t]);
        open.set(key, next);
      }
      continue;
    } else if (/REMOVED$|BROKEN/.test(String(ev(a)))) {
      const k = matchPendingCcKey(open, id, key);
      if (k === undefined) continue;
      spans.push([open.get(k)!.applyMs, t]);
      open.delete(k);
    }
  }
  for (const run of open.values())
    spans.push([run.applyMs, unclosedEnd(run, toMs)]);
  const cut = spans
    .map(([a, b]) => [Math.max(a, fromMs), Math.min(b, toMs)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let sum = 0;
  let reach = -Infinity;
  for (const [a, b] of cut) {
    if (b <= reach) continue;
    sum += b - Math.max(a, reach);
    reach = b;
  }
  return sum;
}

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  const friends = (ctx.players as any[]).filter(
    (p) => p.reaction === owner.reaction,
  );
  const enemies = (ctx.players as any[]).filter(
    (p) => p.reaction !== owner.reaction,
  );
  // a control's caster, as the product's `ccInstances` looks it up: the
  // enemies and their pets (its official length; a pet's recast reads its
  // owner's cast too)
  const enemySide = (Object.values(ctx.legacy?.units ?? {}) as any[]).filter(
    (u) => u.reaction !== owner.reaction,
  );
  const combat = {
    ...ctx.legacy,
    startTime: ctx.start,
    endTime: ctx.end,
  };
  // the round's end the burst readers stop at (`roundDamageEndMs`, T237)
  const dmgEnd = roundDamageEndMs({
    ...(ctx.legacy as any),
    endTime: ctx.end,
  });
  const sliceEndS = (dmgEnd - ctx.start) / 1000;
  if (!(sliceEndS > 0)) return;
  // the product's own sides: `reconstructEnemyCDTimeline` builds them from
  // `combat.units`
  const sides = combat.units
    ? buildRosterSides(Object.values(combat.units) as never)
    : undefined;
  const timeline = reconstructEnemyCDTimeline(
    enemies as never,
    combat as never,
    owner as never,
    friends as never,
  );
  for (const w of timeline.alignedBurstWindows) {
    if (!(w.toSeconds > sliceEndS + 0.05)) continue;
    const at = ctx.start + w.fromSeconds * 1000;
    const id = `${owner.name}#${Math.round(w.fromSeconds * 1000)}`;
    const span = `window ${fmtS(w.fromSeconds)}–${fmtS(w.toSeconds)} (slice ends ${fmtS(sliceEndS)})`;

    // the healer's control over the seconds the slice shows
    const shownMs = dmgEnd - at;
    if (isHealerSpec(owner.spec) && shownMs > 0) {
      const ccMs = controlledMs(owner, at, dmgEnd, (id) =>
        enemySide.find((e) => e.id === id),
      );
      if (ccMs > 0 && w.threatScore > 0 && w.damageRatio > 0) {
        ctx.bump("burstHealerCcPastSliceEnd");
        const logShare = ccMs / shownMs;
        const share =
          (w.dangerScore / (w.threatScore * w.damageRatio) - 1) /
          BURST_HEALER_CC_WEIGHT;
        if (Math.abs(share - logShare) > COVERAGE_TOLERANCE)
          ctx.violate(
            "burstHealerCcPastSliceEnd",
            "coverage off",
            at,
            id,
            `${span}: healer control share ${(share * 100).toFixed(0)} % in the score, ${(logShare * 100).toFixed(0)} % of the ${(shownMs / 1000).toFixed(1)} s the log shows`,
          );
      }
    }

    ctx.bump("burstRatePastSliceEnd");
    const { inSpan, total } = sideDamage(
      friends,
      ctx.start,
      w.fromSeconds,
      sliceEndS,
      sliceEndS,
      sides,
    );
    const avgRate = total / sliceEndS;
    if (!(avgRate > 0) || !(w.damageRatio > 0)) continue;
    const shownS = burstWindowRateSpanSeconds(
      w.fromSeconds,
      w.toSeconds,
      sliceEndS,
    );
    const logRatio = Math.min(
      BURST_DAMAGE_RATIO_MAX,
      Math.max(inSpan / shownS / avgRate, BURST_DAMAGE_RATIO_MIN),
    );
    const { kind, logLabel } = rateVerdict(w, logRatio);
    if (!kind) continue;
    ctx.violate(
      "burstRatePastSliceEnd",
      kind,
      at,
      id,
      `${span}: ratio ${w.damageRatio.toFixed(2)} [${w.dangerLabel}], over the ${shownS.toFixed(1)} s the log shows ${logRatio.toFixed(2)} [${logLabel}]`,
    );
  }
}
