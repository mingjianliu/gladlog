/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, cast and miss rows) */
/**
 * scan5/evasionRanged.ts — FIX-EVASION-RANGED (user ruling C, 2026-12-26):
 * the clause ` | N ranged attacks fired into it by X: 3 dodged, 1 hit` of an
 * Evasion's `[ENEMY DEF]` line against the round.
 *
 * `checkRangedIntoEvasion` (promptQualityCheck) reads the text alone: with
 * the dodged and hit counts swapped, or the clause and its legend both gone,
 * the text still agrees with itself (codex on 791188d2f, P2).
 *
 *  - `rangedIntoEvasion`: the producer's structured shots
 *    (`buildOffensiveWasteSummary(…).rangedIntoEvasion`) against the parsed
 *    text, shooter by shooter and outcome by outcome. `missing` = the round
 *    has them and no line of that Evasion states them; `differs` = other
 *    counts; `extra` = a clause the round has no shots for; `legend` = the
 *    legend without a clause to explain, or a clause without it.
 *  - `rangedIntoEvasionOwnRow`: the structured outcome against the log's
 *    rows, read here and not through the producer: where every direct row
 *    of the press's own spell id on that target agrees and no other press of
 *    it is near, that is its outcome. A channel has one only when refused at
 *    the press (`CHANNEL_REFUSAL_MS`) with no aura of it on target or
 *    shooter; any other is `unread`.
 *    It reads the press's OWN id alone: a result logged under another id
 *    (`RANGED_SHOT_DAMAGE_IDS`) is not held against the log here, and a pair
 *    missing from that table does not show.
 */
import { CHANNELED_SPELL_IDS } from "@gladlog/analysis/src/data/channeledGenerated";
import { pressMatchesAuraStart } from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  CHANNEL_REFUSAL_MS,
  EVASION_SPELL_ID,
  type IRangedIntoEvasion,
  RANGED_INTO_EVASION_LEGEND,
  type RangedShotOutcome,
  readRangedIntoEvasionClauses,
  tallyRangedShots,
} from "@gladlog/analysis/src/utils/evasionRangedShots";
import { buildOffensiveWasteSummary } from "@gladlog/analysis/src/utils/offensiveWasteAnalysis";

import { splitTeams } from "../../src/explore/storeAccess";
import {
  APPLIED,
  ev,
  fmtS,
  type IRoundCtx,
  nameOf,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = ["rangedIntoEvasion", "rangedIntoEvasionOwnRow"] as const;

/** 1 = m:ss, 2 = the rogue's pid */
const EVASION_LINE =
  /^\s*(\d+:\d{2})\s+\[ENEMY DEF\]\s+(\d+)\([^)]*\) .*?: Evasion \(/;

const OUTCOMES = Object.keys(tallyRangedShots([])) as RangedShotOutcome[];
const countsText = (t: Record<RangedShotOutcome, number>): string =>
  OUTCOMES.filter((k) => t[k] > 0)
    .map((k) => `${t[k]} ${k}`)
    .join(", ");

/** A hit is read this long after its press, and an effect row can lead it by
 * a few milliseconds. */
const ROW_AFTER_MS = 1500;
const ROW_BEFORE_MS = 50;

/** What the log's own rows say of one press; undefined = not plain. */
function outcomeByOwnRows(
  shooter: any,
  target: any,
  spellId: string,
  castMs: number,
): RangedShotOutcome | undefined {
  const near = (ms: number) =>
    ms >= castMs - ROW_BEFORE_MS && ms <= castMs + ROW_AFTER_MS;
  const mine = (r: any) =>
    r.srcUnitId === shooter.id &&
    r.destUnitId === target.id &&
    r.spellId === spellId &&
    !(ev(r) ?? "").includes("PERIODIC");
  const samePress = successesOf(shooter).filter(
    (c) => c.spellId === spellId && Math.abs(tsOf(c) - castMs) <= ROW_AFTER_MS,
  );
  if (samePress.length !== 1) return undefined;
  const channel = CHANNELED_SPELL_IDS.has(spellId);
  const aura = (channel ? [target, shooter] : [target]).some((u) =>
    (u.auraEvents ?? []).some(
      (a: any) =>
        a.srcUnitId === shooter.id &&
        a.spellId === spellId &&
        ev(a) === APPLIED &&
        near(tsOf(a)),
    ),
  );
  if (aura) return channel ? "unread" : undefined;
  const kinds = new Set<RangedShotOutcome>();
  for (const d of shooter.damageOut ?? [])
    if (mine(d) && ev(d) !== "SPELL_ABSORBED" && near(tsOf(d)))
      kinds.add(channel ? "unread" : "hit");
  for (const m of shooter.missesOut ?? [])
    if (mine(m) && near(tsOf(m)))
      kinds.add(
        channel && Math.abs(tsOf(m) - castMs) > CHANNEL_REFUSAL_MS
          ? "unread"
          : m.missType === "DODGE"
            ? "dodged"
            : m.missType === "ABSORB"
              ? "absorbed"
              : "missed",
      );
  if (channel && kinds.size !== 1) return "unread";
  return kinds.size === 1 ? [...kinds][0] : undefined;
}

/** Each structured outcome against the rows of its own spell id. */
export function checkOwnRows(
  ctx: IRoundCtx,
  shots: readonly IRangedIntoEvasion[],
): void {
  const { friends, enemies } = splitTeams(ctx.legacy);
  for (const s of shots) {
    const shooter = friends.find((f: any) => f.name === s.casterName);
    const target = enemies.find((e: any) => e.id === s.targetId);
    for (const c of s.casts) {
      const castMs = ctx.start + c.firedAtSeconds * 1000;
      const plain = outcomeByOwnRows(shooter, target, c.spellId, castMs);
      if (plain === undefined) continue;
      ctx.bump("rangedIntoEvasionOwnRow");
      if (plain !== c.outcome)
        ctx.violate(
          "rangedIntoEvasionOwnRow",
          `${plain} read as ${c.outcome}`,
          castMs,
          `${c.spellId}|${Math.round(castMs)}`,
          `${nameOf(c.spellId)}: its own rows say ${plain}`,
        );
    }
  }
}

/** The seconds an Evasion's line can print: its aura's, or its press's when
 * the two rows straddle a second. */
function lineSeconds(ctx: IRoundCtx, target: any, fromSeconds: number) {
  const presses = successesOf(target)
    .filter((c) => c.spellId === EVASION_SPELL_ID)
    .map((c) => (tsOf(c) - ctx.start) / 1000)
    .filter((s) => pressMatchesAuraStart(s, fromSeconds));
  return new Set([fromSeconds, ...presses].map(fmtS));
}

export function run(ctx: IRoundCtx): void {
  const C = "rangedIntoEvasion";
  const { friends, enemies } = splitTeams(ctx.legacy);
  // no Evasion, nothing to state: the producer is not asked
  const evaded = enemies.some((e: any) =>
    (e.auraEvents ?? []).some((a: any) => a.spellId === EVASION_SPELL_ID),
  );
  const shots: IRangedIntoEvasion[] = evaded
    ? buildOffensiveWasteSummary(ctx.legacy, friends, enemies).rangedIntoEvasion
    : [];
  const stated = new Set<IRangedIntoEvasion>();
  let clauses = 0;
  for (const line of ctx.lines) {
    const read = readRangedIntoEvasionClauses(line);
    if (read.length === 0) continue;
    const head = EVASION_LINE.exec(line);
    const target = ctx.unitOfPid(head?.[2]);
    for (const c of read) {
      clauses++;
      ctx.bump(C);
      const shooter = ctx.unitOfPid(/^\d+/.exec(c.who)?.[0]);
      const s = shots.find(
        (x) =>
          !stated.has(x) &&
          x.casterName === shooter?.name &&
          x.targetId === target?.id &&
          lineSeconds(ctx, target, x.fromSeconds).has(head?.[1] ?? ""),
      );
      if (!s) {
        ctx.violate(
          C,
          "extra",
          ctx.start,
          `${head?.[1]}|${c.who}`,
          "the round has no such shots",
          line,
        );
        continue;
      }
      stated.add(s);
      const want = tallyRangedShots(s.casts.map((x) => x.outcome));
      if (
        c.total !== s.casts.length ||
        OUTCOMES.some((k) => c.counts[k] !== want[k])
      )
        ctx.violate(
          C,
          "differs",
          ctx.start + s.fromSeconds * 1000,
          `${head?.[1]}|${c.who}`,
          `printed ${c.total}: ${countsText(c.counts)} — the round has ${s.casts.length}: ${countsText(want)}`,
          line,
        );
    }
  }
  for (const s of shots) {
    if (!stated.has(s))
      ctx.violate(
        C,
        "missing",
        ctx.start + s.fromSeconds * 1000,
        `${fmtS(s.fromSeconds)}|${s.casterName}`,
        `${s.casts.length} shots of ${ctx.pidOf(s.casterName)} at the Evasion of ${fmtS(s.fromSeconds)} are on no line`,
      );
  }
  checkOwnRows(ctx, shots);
  const legend = RANGED_INTO_EVASION_LEGEND.filter((l) =>
    ctx.lines.includes(l),
  ).length;
  if (legend !== (shots.length > 0 ? RANGED_INTO_EVASION_LEGEND.length : 0))
    ctx.violate(
      C,
      "legend",
      ctx.start,
      "legend",
      `${legend}/${RANGED_INTO_EVASION_LEGEND.length} legend lines, ${clauses} clauses, ${shots.length} in the round`,
    );
}
