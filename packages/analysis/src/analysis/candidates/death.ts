/**
 * Death-anchored candidate producers — the precursor chain (`death-setup`),
 * `external-unused` and `questionable-external`.
 *
 * Split out of `candidateFindings.ts` on 2026-08-16 (mechanical split by
 * theme); logic moved verbatim. These share the death window and the
 * free-to-act predicates, which is why they travel together. (The fourth,
 * `death-unused-defensive`, retired 2026-08-29; its emitter was deleted
 * 2026-09-24.)
 */
import { type AtomicArenaCombat, LogEvent } from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../../data/spellEffectData";
import { isAuraCloseEvent } from "../../utils/auraIntervals";
import { CASTER_SIDE_LINK_AURA_IDS } from "../../utils/brokenRowBreaker";
import { isLoggedOutsideAuraRows } from "../../utils/burstLedger";
import { deathLockChain, freeMsBefore } from "../../utils/cannotCastIntervals";
import {
  cdReadinessInTime,
  type IMajorCooldownInfo,
} from "../../utils/cooldowns";
import type { DefensiveState } from "../../utils/defensiveLifecycle";
import {
  externalAuraOf,
  readDefensiveAuraIntervals,
} from "../../utils/enemyDefensives";
import { isResyncBatchAt } from "../../utils/resyncBatch";
import { roundEndMs } from "../../utils/roundEnd";
import {
  RANGE_HITBOX_SLACK_YD,
  spellReachToAccuse,
} from "../../utils/spellRange";
import {
  PROVEN,
  type Say,
  STANDING,
  toldOf,
} from "../../utils/stackReadiness";
import { accusing } from "../accusedButtons";
import type { ExternalStretch } from "../externalStretch";
import { fmtFactNum as fmt, fmtFactTime } from "../factFormat";
import {
  type PhrasePart,
  renderPhraseEn,
  type SaveReach,
} from "../phraseParts";
import type { AccusedButton, CandidateEvent, HandClaim } from "../types";
import { DEATH_CC_LOOKBACK_S, EXTERNAL_FREE_WINDOW_S } from "./deathWindow";

/** "These were ready under the control": without the unproven, the others. */
function readyClaim(
  ready: readonly { name: string; button?: AccusedButton }[],
): HandClaim {
  const buttons = ready.flatMap((r) => r.button ?? []);
  const shown = buttons.filter((b) => b.proven).map((b) => b.name);
  return {
    facts: ["readyDuringControl"],
    buttons,
    ...(shown.length && {
      otherwise: { facts: { readyDuringControl: shown.join(", ") } },
    }),
  };
}

/** death-setup: minimum healer CC duration (seconds) — a short incapacitate
 * does not make the kill window unhealable.
 *
 * GH #34 batch 4 (2026-08-28), 300 matches / 566 friendly deaths: 74.6 % of
 * deaths have a healer CC overlapping the DEATH_CC_LOOKBACK_S window; the
 * longest such CC per death — [0,1) 23 · [1,2) 42 · [2,3) 45 · [3,4) 75 ·
 * [4,5) 65 · [5,6) 78 · [6,8) 86 · ≥ 8 8 (p50 4.2 s). Share clearing the
 * gate: ≥ 2 s 84.6 % · **≥ 3 s 73.9 %** · ≥ 4 s 56.2 % — so "healer-locked"
 * attaches to roughly 55 % of ALL friendly deaths at 3 s (41 % at 4 s). No
 * natural break; editorial. Measured, not official. */
const HEALER_LOCK_MIN_S = 3;

export interface DeathSetupParts {
  deathT: number;
  victim: { id: string; name: string };
  /**
   * Did the victim pay for this healer CC (`mateHitDuringCc`, the `[CONSEQ]`
   * predicate)? Absent = not checked (hand-built fixtures).
   */
  victimHitDuring?: (cc: {
    atSeconds: number;
    durationSeconds: number;
  }) => boolean;
  /** CC summary for the friendly healer (when the healer is not the victim). */
  healerCC?: {
    healerName: string;
    readyDuringControl?: (
      spellId: string,
      fromS: number,
      toS: number,
    ) => Array<string | { name: string; button?: AccusedButton }>;
    ccInstances: Array<{
      atSeconds: number;
      durationSeconds: number;
      /** Optional: real callers pass an ICCInstance that carries the id; test
       * fixtures may omit it (it only feeds the icon). */
      spellId?: string;
      spellName: string;
      sourceName: string;
    }>;
    /**
     * Triage G5 (death-kill F-S1, crisis-external F-AS1 / F-D2): the
     * healer's named cannot-cast intervals (`namedCannotCastIntervals`, epoch
     * ms), its roots (seconds) and the round start. Absent (hand-built
     * fixtures) = no `chain` / `chainFrom` / `lockedS` / `freeBeforeDeathS` /
     * `landedWhileLocked` facts.
     */
    cannotCast?: ReadonlyArray<{
      from: number;
      to: number;
      spellId: string;
      lockout: boolean;
      /** the unit's own flight (`OWN_FLIGHT_AURA_IDS`) */
      self?: true;
    }>;
    roots?: ReadonlyArray<{
      atSeconds: number;
      durationSeconds: number;
      spellName: string;
    }>;
    matchStartMs?: number;
    /**
     * T129: the round end the CC instances and roots are cut at
     * (`roundEndMs`, a Solo Shuffle round's deciding death) — a `chain`
     * entry's printed end is cut there too. Absent = uncut (fixtures).
     */
    roundEndMs?: number;
    /**
     * Advice repair 02 (C4): the healer's own cast rows (epoch ms, English
     * name; `deathSetupHealerCasts`) — what `gaps` lists between two cannot-cast runs.
     * Absent (fixtures) = `gaps` is not printed.
     */
    healerCasts?: ReadonlyArray<{ atMs: number; spellName: string }>;
  };
}

/**
 * death-setup candidates (reasoning chain): trace a friendly death back to an
 * earlier precursor moment, giving the model a citable "other end of the
 * chain". Pure function (unit-testable with hand-built fixtures):
 *  - healer-locked: healer CC covers the DEATH_CC_LOOKBACK_S window before the
 *    death (same window constant).
 *
 * trinket-early and defensive-early were retired as accusations on
 * 2026-09-25 (reliability audit B2a; user ruling 2026-09-24 「改」 after the
 * codex astra debate): a later death cannot show an earlier trinket / wall
 * was used too early — a wall at 20 % that brings the target back to 80 %
 * before a separate burst kills them was the right press. Both also carried
 * false facts on the 5 audited matches (ccAtDeath named a CC that ended
 * 11.4 s before the death; an Ironbark pre-wall on a 34 % teammate was
 * called "spent early" for the owner). The facts stay in the timeline —
 * [TRINKET] / [YOU] [CD] (target + HP) / [RES] — and the IMMUNITY_BREAKERS
 * feasibility table (GH #18 ruling (c), whose only consumer was
 * defensive-early) went with them.
 */
export { DEATH_CC_LOOKBACK_S };

/**
 * Triage G5 facts on a healer-locked event, from the healer's cannot-cast
 * intervals (`buildCannotCastIntervals`' named form), all on the raw death
 * (codex c1 09-30: not the rendered `deathT`):
 *  - crisis-external F-AS1 (amends death-kill F-S1): `chain` = the CCs of
 *    every contiguous cannot-cast run that touches [death − 12 s, death], not
 *    clipped at the window start, with `chainFrom` = the earliest run's
 *    start; roots overlapping the window are listed `(root)` but count toward
 *    no run; `landedWhileLocked` = the named CC landed inside an earlier
 *    cannot-cast interval;
 *  - death-kill F-S1: `lockedS` = cannot-cast seconds of the 12 s window;
 *  - crisis-external F-D2 (ruling A′5): `freeBeforeDeathS` = free seconds just
 *    before the death (`freeMsBefore`; 0 = still locked at the death).
 */
/** What a `facts.gaps` entry says when the healer completed nothing in it —
 *  one writer, read back by the gate. */
export const DEATH_SETUP_GAP_NO_CAST = "no cast logged";
/** How many casts one `facts.gaps` entry names before "+N more". */
export const DEATH_SETUP_GAP_CAST_CAP = 6;

function lockChainFacts(
  parts: DeathSetupParts,
  lock: { atSeconds: number },
  repeated: string[],
): Record<string, string> {
  const cc = parts.healerCC;
  if (!cc?.cannotCast || cc.matchStartMs === undefined) return {};
  const start = cc.matchStartMs;
  const deathMs = start + parts.deathT * 1000;
  const { runs, links, lockedMs } = deathLockChain(
    cc.cannotCast,
    deathMs,
    DEATH_CC_LOOKBACK_S * 1000,
  );
  const facts: Record<string, string> = {};
  // WO6 #4 (n25 82a2d681, n15 3df6ccf8): each entry prints its span — with
  // start times alone two runs 4.5 s apart (Hex 162.6; Polymorph 168.1) read
  // as one unbroken chain, and a root running on under the next CC read as
  // a gap
  // T129 (CXA13 D30, 0a13e993 r0): an interval's end is cut at the round end
  // like the CC instance's — `Freezing Trap 72.1-78.1` printed the trap's
  // REMOVED row, logged after the round's deciding death at 75.1, while its
  // [CC ON TEAM] line said it was still on when the round ended
  const endCapS =
    cc.roundEndMs === undefined ? Infinity : (cc.roundEndMs - start) / 1000;
  const span = (fromS: number, toS: number) =>
    `${fmtFactTime(fromS)}-${fmtFactTime(Math.min(toS, endCapS))}`;
  const applications = new Map<string, Set<string>>();
  const chain: Array<{ at: number; text: string }> = links.map((iv) => {
    const at = (iv.from - start) / 1000;
    const name = getEnglishSpellName(iv.spellId);
    const interval = span(at, (iv.to - start) / 1000);
    if (at < endCapS) {
      const key = name.toLowerCase();
      const spans = applications.get(key) ?? new Set<string>();
      spans.add(interval);
      applications.set(key, spans);
    }
    return { at, text: `${name} ${interval}` };
  });
  // agy 40-FT-86: the unit's own flight counts toward the runs (user ruling
  // 2026-10-14) but is no enemy's CC — it is named as what it is, so a run
  // that opens with it does not leave facts.chainFrom before every entry
  for (const iv of cc.cannotCast) {
    if (
      !iv.self ||
      !(iv.from < deathMs) ||
      !runs.some((r) => iv.from < r.to && iv.to > r.from)
    )
      continue;
    const at = (iv.from - start) / 1000;
    chain.push({
      at,
      text: `${getEnglishSpellName(iv.spellId)} (own flight) ${span(at, (iv.to - start) / 1000)}`,
    });
  }
  // agy 40-FT-98 #2 / #3: a kick's school lockout is time the runs count
  // (lockedS) — listed, so a gap between two CCs is not read as free time
  for (const iv of cc.cannotCast) {
    if (
      !iv.lockout ||
      iv.self ||
      !(iv.from < deathMs) ||
      !runs.some((r) => iv.from < r.to && iv.to > r.from)
    )
      continue;
    const at = (iv.from - start) / 1000;
    chain.push({
      at,
      text: `${getEnglishSpellName(iv.spellId)} (school lockout) ${span(at, (iv.to - start) / 1000)}`,
    });
  }
  for (const r of cc.roots ?? []) {
    if (
      r.atSeconds < parts.deathT &&
      r.atSeconds + r.durationSeconds > parts.deathT - DEATH_CC_LOOKBACK_S
    )
      chain.push({
        at: r.atSeconds,
        text: `${r.spellName} (root) ${span(r.atSeconds, r.atSeconds + r.durationSeconds)}`,
      });
  }
  chain.sort((a, b) => a.at - b.at);
  // codex 85-tk-M-T129-1: an interval that starts at or after the round end
  // is not in the round (a later death's row would print `75.5-75`)
  const texts = [
    ...new Set(chain.filter((c) => c.at < endCapS).map((c) => c.text)),
  ];
  for (const [name, spans] of applications) if (spans.size > 1) repeated.push(name);
  if (texts.length) facts.chain = texts.join("; ");
  if (runs.length)
    facts.chainFrom = fmtFactTime((runs[0]!.from - start) / 1000);
  facts.lockedS = fmt(Math.round(lockedMs / 100) / 10);
  const freeMs = freeMsBefore(cc.cannotCast, deathMs);
  if (freeMs !== undefined)
    facts.freeBeforeDeathS = fmt(Math.round(freeMs / 100) / 10);
  // Advice repair 02 (C4): `lockedS` is a total. When it came in separate
  // runs the last unbroken one is printed beside it, and what the healer
  // has a cast row for in each gap between two runs (a8b99ed5 r2: 3.0 s + 0.9 s with a
  // Penance in the 0.4 s between read as "could not cast for 4 s"; 1b3d1698
  // r1: a 0.4 s gap with no cast in it read as time the healer cast in)
  // codex round 6 #1: the runs the chain prints — one that starts at or
  // after the round end is in no entry (a later Shuffle death's row)
  const shownRuns = runs.filter((r) => (r.from - start) / 1000 < endCapS);
  if (shownRuns.length > 1) {
    const runs = shownRuns;
    const last = runs[runs.length - 1]!;
    facts.lastRunS = fmt(
      // cut where the chain's own entries are (codex round 7 P2); lockedS
      // stays on the raw death, so this is never above it
      Math.round(
        (Math.min(last.to, deathMs, cc.roundEndMs ?? Infinity) - last.from) /
          100,
      ) / 10,
    );
    const casts = cc.healerCasts;
    if (casts)
      facts.gaps = runs
        .slice(1)
        .map((r, i) => {
          const from = runs[i]!.to;
          const inGap = casts
            // half-open like the intervals themselves: the earlier run is
            // over in the millisecond it ends (codex round 6 #4)
            .filter((c) => c.atMs >= from && c.atMs < r.from && c.atMs < deathMs)
            .sort((a, b) => a.atMs - b.atMs)
            .map(
              (c) => `${c.spellName} ${fmtFactTime((c.atMs - start) / 1000)}`,
            );
          // "、", not ", ": a facts value never holds a literal ", "
          // (`parseFactsBlock`); a long gap lists its first casts
          const shown = inGap.slice(0, DEATH_SETUP_GAP_CAST_CAP);
          if (inGap.length > shown.length)
            shown.push(`+${inGap.length - shown.length} more`);
          return `${span((from - start) / 1000, (r.from - start) / 1000)}: ${shown.length ? shown.join("、") : DEATH_SETUP_GAP_NO_CAST}`;
        })
        .join("; ");
  }
  // whole ms: the named CC's own aura starts exactly here and is not earlier
  const lockMs = start + Math.round(lock.atSeconds * 1000);
  facts.landedWhileLocked = cc.cannotCast.some(
    (iv) => iv.from < lockMs && iv.to > lockMs,
  )
    ? "true"
    : "false";
  return facts;
}

export function deathSetupEvents(parts: DeathSetupParts): CandidateEvent[] {
  const { deathT, victim } = parts;
  const out: CandidateEvent[] = [];
  // Seconds of the CC inside [death − DEATH_CC_LOOKBACK_S, death].
  const overlapS = (cc: { atSeconds: number; durationSeconds: number }) =>
    Math.min(cc.atSeconds + cc.durationSeconds, deathT) -
    Math.max(cc.atSeconds, deathT - DEATH_CC_LOOKBACK_S);

  // healer-locked: the healer was CC'd for ≥ HEALER_LOCK_MIN_S INSIDE the
  // kill window (not merely a ≥ 3 s CC touching its edge), and the victim
  // paid for it. Reliability round 2 W1c: a Binding Shot that ended 10.7 s
  // before the death overlapped the window by 1.4 s (61740741), a Cyclone
  // 0.4 s (b12bfef4), a backlash 0.95 s inside the healer's own GCD
  // (eb8041ce); a Kidney Shot with the victim 84 % → 80 % during it, the
  // lethal dive after the healer was free (be835950).
  //
  // death-kill F-S1 (ruling A16, 2026-09-30): of the qualifying CCs, name the
  // one that ends latest — the lock nearest the death, not the first in list
  // order (9c6ab747: Storm Bolt → Song of Chi-Ji, which covers the death).
  const endOf = (cc: { atSeconds: number; durationSeconds: number }) =>
    cc.atSeconds + cc.durationSeconds;
  const lock = parts.healerCC?.ccInstances
    .filter(
      (cc) =>
        cc.atSeconds < deathT &&
        overlapS(cc) >= HEALER_LOCK_MIN_S &&
        (parts.victimHitDuring?.(cc) ?? true),
    )
    .reduce<
      | NonNullable<DeathSetupParts["healerCC"]>["ccInstances"][number]
      | undefined
    >(
      (best, cc) =>
        !best ||
        endOf(cc) > endOf(best) ||
        (endOf(cc) === endOf(best) && cc.atSeconds > best.atSeconds)
          ? cc
          : best,
      undefined,
    );
  if (lock) {
    const repeated: string[] = [];
    const chainFacts = lockChainFacts(parts, lock, repeated);
    // (a caller that knows no holders names the buttons alone)
    const ready = lock.spellId
      ? parts.healerCC
          ?.readyDuringControl?.(
            lock.spellId,
            Math.max(0, lock.atSeconds, deathT - DEATH_CC_LOOKBACK_S),
            Math.min(deathT, endOf(lock)),
          )
          .map((r) => (typeof r === "string" ? { name: r } : r))
      : undefined;
    out.push({
      ...(repeated.length ? { repeatedControls: repeated } : {}),
      id: `death-setup:${victim.id}:${Math.round(deathT)}:healer-locked`,
      type: "death-setup",
      t: lock.atSeconds,
      unitNames: [parts.healerCC!.healerName, victim.name],
      spell: lock.spellName,
      spellId: lock.spellId,
      facts: {
        t: fmtFactTime(lock.atSeconds),
        kind: "healer-locked",
        // Render-grid fix (2026-08-30, same bug/fix as kick-eaten): deathT
        // names the SAME instant the later "death" candidate's own t names,
        // and must floor onto the same [DEATH] marker second -- 10/129
        // (7.8%) death-setup deathT facts on the 2026-08-30 A/B corpus
        // rounded up past it before this.
        deathT: fmtFactTime(deathT),
        victim: victim.name,
        healer: parts.healerCC!.healerName,
        cc: lock.spellName,
        duration: lock.durationSeconds.toFixed(1),
        ...chainFacts,
        ...(ready?.length
          ? { readyDuringControl: ready.map((r) => r.name).join(", ") }
          : {}),
      },
      ...(ready?.some((r) => "button" in r && r.button) && {
        handClaims: [readyClaim(ready)],
      }),
    });
  }

  return out;
}

/** external-unused: lookback window before the death (seconds) and the owner's
 * minimum free gap (seconds). Threshold provenance: arenacoach DEATH-003's
 * "you were free to cast it" (the 1.5s reaction allowance matches theirs
 * site-wide); the 5s window is the near-end sub-window of
 * DEATH_CC_LOOKBACK_S. */
// 2026-08-20 接地登记(GH #16,用户裁定保留):171 次可指控死亡实测,
// free-gap p50=3.9s、1.5–2.5s 边界带仅 9.9%(1.5 线不承重);窗宽敏感性
// 3s→62.6% / 5s→69.6% / 8s→87.1% 指控率 —— 以死亡为锚无法用结果选窗
// (循环),5/1.5 居中稳健,维持。数字在 issue #16 的三小件接地评论。
export { EXTERNAL_FREE_WINDOW_S };

/**
 * Caster-centred zone externals: the protected ally must stand inside this
 * radius around the CASTER (the reach table carries no radius for them —
 * spellReachGenerated has Darkness at 0/0/0, its area is an AreaTrigger).
 * Tooltip (wowhead spell=196718, read 2026-09-26): "Summons darkness around
 * you in an 8 yd radius". Reliability round 3 W1f (4446): external-unused
 * named Darkness for a hunter who died 20+ yd from the Demon Hunter.
 * Registered in curatedIdRegistry.
 */
export const ZONE_EXTERNAL_RADIUS_YD: Readonly<Record<string, number>> = {
  "196718": 8, // Darkness
};
export const EXTERNAL_FREE_MIN_GAP_S = 1.5;

/** How far the owner's external reaches, for "could NOT reach" (the
 * accusing side): a zone external's radius around its caster
 * (`ZONE_EXTERNAL_RADIUS_YD`), else the cast's reach
 * (`spellReachToAccuse`), each with the hitbox slack. null — no reach
 * known, so no reach claim — when the table has none. */
export function externalReachYd(
  owner: Parameters<typeof spellReachToAccuse>[0],
  spellId: string,
): number | null {
  const zone = ZONE_EXTERNAL_RADIUS_YD[spellId];
  const reach =
    zone !== undefined
      ? zone + RANGE_HITBOX_SLACK_YD
      : spellReachToAccuse(owner, spellId);
  return reach === null || reach <= RANGE_HITBOX_SLACK_YD ? null : reach;
}

/** How often the reach of an external is sampled over the free window. */
export const EXTERNAL_REACH_SAMPLE_S = 0.5;

/**
 * The spans of [deathT − EXTERNAL_FREE_WINDOW_S, deathT] in which a sample
 * says `reachYd` did not cover the owner → victim distance: each sample of
 * the `EXTERNAL_REACH_SAMPLE_S` grid stands for the half step either side
 * of it. A sample with no distance (no position for one of them) is not out
 * of reach — missing data makes no claim either way, and the row then rests
 * on the other covers as it did before positions were read at all.
 * `distanceAt(t)`: yards at t seconds, or null. One function for the
 * producer and scan5 `t171.ts`.
 */
export function externalOutOfReachSpans(
  deathT: number,
  reachYd: number,
  distanceAt: (tSeconds: number) => number | null,
  /** how far back from the death to sample; the gate's own window unless a
   * reader that lists the earlier seconds asks for more */
  windowS: number = EXTERNAL_FREE_WINDOW_S,
): Array<{ atSeconds: number; durationSeconds: number }> {
  const from = Math.max(0, deathT - windowS);
  const half = EXTERNAL_REACH_SAMPLE_S / 2;
  const out: Array<{ atSeconds: number; durationSeconds: number }> = [];
  const steps = Math.round((deathT - from) / EXTERNAL_REACH_SAMPLE_S);
  for (let i = 0; i <= steps; i++) {
    const t = Math.min(deathT, from + i * EXTERNAL_REACH_SAMPLE_S);
    const d = distanceAt(t);
    if (d === null || d <= reachYd) continue;
    const a = Math.max(from, t - half);
    const b = Math.min(deathT, t + half);
    const last = out[out.length - 1];
    if (last && last.atSeconds + last.durationSeconds >= a - 1e-9)
      last.durationSeconds = b - last.atSeconds;
    else out.push({ atSeconds: a, durationSeconds: b - a });
  }
  return out;
}

/** How far back from a teammate's death the press-opportunity list reads
 * (`pressOpportunityDecisions`; user ruling 2026-12-26, question 18 B: every
 * real chance of the last 10 s, the ones before the gate's stretch too). The
 * gate keeps `EXTERNAL_FREE_WINDOW_S`. */
export const EXTERNAL_PRESS_WINDOW_S = 10;

/**
 * The spans of the window in which `externalOutOfReachSpans` had no distance
 * to read (no position for one of the two): the same samples, the same half
 * step either side. The gate makes no claim there; a reader that lists each
 * moment says the reach was not read.
 */
export function externalReachNotReadSpans(
  deathT: number,
  distanceAt: (tSeconds: number) => number | null,
  windowS: number = EXTERNAL_FREE_WINDOW_S,
): Array<{ atSeconds: number; durationSeconds: number }> {
  const from = Math.max(0, deathT - windowS);
  const half = EXTERNAL_REACH_SAMPLE_S / 2;
  const out: Array<{ atSeconds: number; durationSeconds: number }> = [];
  const steps = Math.round((deathT - from) / EXTERNAL_REACH_SAMPLE_S);
  for (let i = 0; i <= steps; i++) {
    const t = Math.min(deathT, from + i * EXTERNAL_REACH_SAMPLE_S);
    if (distanceAt(t) !== null) continue;
    const a = Math.max(from, t - half);
    const b = Math.min(deathT, t + half);
    const last = out[out.length - 1];
    if (last && last.atSeconds + last.durationSeconds >= a - 1e-9)
      last.durationSeconds = b - last.atSeconds;
    else out.push({ atSeconds: a, durationSeconds: b - a });
  }
  return out;
}

/** What `external-unused` asks of one death: the victim, the teammate who
 * holds the externals (`owner`) and that teammate's covers. */
export interface IExternalUnusedInput {
  /** Sampled restrictions, never a guarantee of castability. */
  reachEvidence?: (spellId: string) => SaveReach | undefined;
  deathT: number;
  victim: { id: string; name: string };
  owner: { id: string; name: string };
  ownerExternals: Array<
    Pick<
      IMajorCooldownInfo,
      "spellId" | "spellName" | "cooldownSeconds" | "casts" | "neverUsed"
    >
  >;
  ownerCC: Array<{ atSeconds: number; durationSeconds: number }>;
  /** T147: the owner's cannot-PRESS time for one external — a stun does not
   * stop an external the game lets a stunned player press (Pain
   * Suppression), and that exemption is the asked external's alone (codex
   * 85-tk-KICK-T147-1 #1: read over the whole set, a spent Pain Suppression
   * freed a stunned priest's Barrier). Absent ⇒ `ownerCC`. */
  ownerBlockedFor?: (
    spellId: string,
    say?: Say,
  ) => Array<{ atSeconds: number; durationSeconds: number }>;
  ownerAliveAt: (t: number, say?: Say) => boolean;
  /** The spans of the window in which the owner's external could NOT reach
   * the victim (reliability round 3 W1f; `externalOutOfReachSpans`, built by
   * the caller from positions and the external's reach). They are time the
   * owner was not free to give it, like control and an unpaid cost: the free
   * gap has to sit inside the reach (T171, round 14 D20, a036aff5 r1 0:30:
   * Darkness, an 8 yd zone, read `freeGapS=5` with the owner 21–43 yd from
   * the healer for all of it but the death's own sample). Absent or no
   * positions ⇒ reachable throughout. */
  outOfReach?: (
    spellId: string,
    say?: Say,
  ) => Array<{ atSeconds: number; durationSeconds: number }>;
  /** codex R6C-04 #1 / #2: could the owner press this external for the
   * victim at all — no lockout debuff on them just before the death
   * (`lockoutDebuffStopsPressAtDeath`: Forbearance, Hypothermia) and it
   * covers what was killing them (`saveCoversPressureOn`). Absent ⇒ yes. */
  pressable?: (spellId: string) => boolean;
  /** fact3 D12: the seconds the owner could not PAY for this external (mana
   * under its cost, `unaffordableIntervals`) — not free to cast it either;
   * absent ⇒ none */
  unaffordable?: (
    spellId: string,
  ) => Array<{ atSeconds: number; durationSeconds: number }>;
  /** fact3 D12: the owner pressed this external inside the window and the
   * game refused it (no mana, frozen …) — tried, not held; absent ⇒ never */
  attempted?: (spellId: string, fromS: number, toS: number) => boolean;
}

/**
 * The spans of `[fromS, deathT]` in which the ledger reads an external as
 * not ready (`cdReadinessInTime`, sampled every 0.1 s) — every such span, not
 * only the one before it first was. One reading for the free-gap gate
 * (`givableExternalsAtDeath`) and the press-opportunity list
 * (`externalCoversBeforeDeath`).
 */
export function externalNotReadySpans(
  cd: IExternalUnusedInput["ownerExternals"][number],
  fromS: number,
  deathT: number,
  target?: string,
  say: Say = STANDING,
): Array<{ atSeconds: number; durationSeconds: number }> {
  const out: Array<{ atSeconds: number; durationSeconds: number }> = [];
  let openAt: number | null = null;
  const steps = Math.round((deathT - fromS) / 0.1);
  for (let i = 0; i <= steps; i++) {
    const t = Math.min(deathT, fromS + i * 0.1);
    const ready = say.ready(cdReadinessInTime(cd, t, { target }));
    if (!ready && openAt === null) openAt = t;
    if (ready && openAt !== null) {
      out.push({ atSeconds: openAt, durationSeconds: t - openAt });
      openAt = null;
    }
  }
  if (openAt !== null)
    out.push({ atSeconds: openAt, durationSeconds: deathT - openAt });
  return out;
}

/** Why the owner could not have given an external over a span: the four
 * restrictions the free-gap gate subtracts. */
export type ExternalCoverReason = "blocked" | "cost" | "reach" | "cooldown";
/**
 * The spans of `[fromS, deathT]` the free-gap gate would subtract for one
 * external, each with its reason — the same four readings, from the same
 * input (`ownerBlockedFor ?? ownerCC`, `unaffordable`, `outOfReach`,
 * `externalNotReadySpans`), clipped to the span. For a reader that lists
 * what stood in the way second by second; the gate itself is unchanged.
 * The input has to have been built for a window that reaches `fromS`
 * (`externalUnusedInputOf`'s `windowS`).
 */
export function externalCoversBeforeDeath(
  input: IExternalUnusedInput,
  cd: IExternalUnusedInput["ownerExternals"][number],
  fromS: number,
  /** what an unknown counts as (`stackReadiness.ts`) */
  say: Say = STANDING,
): Array<{ fromS: number; toS: number; reason: ExternalCoverReason }> {
  const { deathT } = input;
  const groups: Array<
    [ExternalCoverReason, Array<{ atSeconds: number; durationSeconds: number }>]
  > = [
    ["blocked", input.ownerBlockedFor?.(cd.spellId, say) ?? input.ownerCC],
    ["cost", input.unaffordable?.(cd.spellId) ?? []],
    ["reach", input.outOfReach?.(cd.spellId, say) ?? []],
    [
      "cooldown",
      externalNotReadySpans(cd, fromS, deathT, input.victim.id, say),
    ],
  ];
  return groups
    .flatMap(([reason, spans]) =>
      spans.map((c) => ({
        fromS: Math.max(fromS, c.atSeconds),
        toS: Math.min(deathT, c.atSeconds + c.durationSeconds),
        reason,
      })),
    )
    .filter((c) => c.toS > c.fromS)
    .sort((a, b) => a.fromS - b.fromS);
}

/**
 * The externals `owner` could have given `victim` before the death at
 * `deathT`, each with its free gap — the one feasibility gate of the
 * `external-unused` row (its first entry) and of the desktop death recap's
 * "could have given" (every entry, asked of each living teammate; pipeline
 * T460, GH #255 M2). Ready at the death (`cdReadinessInTime`), pressable for
 * this victim, not pressed-and-refused, and a contiguous stretch of at least
 * `EXTERNAL_FREE_MIN_GAP_S` inside the last `EXTERNAL_FREE_WINDOW_S` in which
 * the owner was at once free to press it, able to pay for it, in reach and
 * had it off cooldown. Empty when the owner was dead at `deathT`.
 * `firstOnly` stops at the first one, asking nothing of the externals after
 * it.
 */
export function givableExternalsAtDeath(
  input: IExternalUnusedInput,
  firstOnly = false,
  /** what an unknown counts as (`stackReadiness.ts`) */
  say: Say = STANDING,
): Array<{
  cd: IExternalUnusedInput["ownerExternals"][number];
  freeGapS: number;
  /** the stretch `freeGapS` is the length of, seconds from the round's start */
  freeGap: { fromS: number; toS: number };
}> {
  const { deathT } = input;
  if (!input.ownerAliveAt(deathT, say)) return [];

  // Owner's free gap for one external: the largest contiguous gap left in
  // the window [deathT-5, deathT] after subtracting CC coverage and the time
  // the owner could not pay for it
  const from = Math.max(0, deathT - EXTERNAL_FREE_WINDOW_S);
  // …and before the external was back (codex 60-POSTHOC-04c #2: readiness
  // read at the death and freedom over the whole window — Pain Suppression
  // back at 180 s, the priest Cycloned 179–182 s, read free 177–179 s while
  // it was still on cooldown). Ready ∧ free at the same time.
  // every span it was not ready, not only the one before it first was
  // (codex 20-F17-07 #2: a charge back at 117 s and spent on another ally
  // at 118 s read "free 5 s" for a death at 122 s)
  const freeGapFor = (
    spellId: string,
    cd?: (typeof input.ownerExternals)[number],
  ): { fromS: number; toS: number } => {
    const covers = [
      ...(input.ownerBlockedFor?.(spellId, say) ?? input.ownerCC),
      ...(input.unaffordable?.(spellId) ?? []),
      ...(input.outOfReach?.(spellId, say) ?? []),
      ...(cd
        ? externalNotReadySpans(cd, from, deathT, input.victim.id, say)
        : []),
    ]
      .map((c) => [c.atSeconds, c.atSeconds + c.durationSeconds] as const)
      .filter(([a, b]) => b > from && a < deathT)
      .sort((a, b) => a[0] - b[0]);
    let cursor = from;
    let best = { fromS: from, toS: from };
    for (const [a, b] of covers) {
      if (a - cursor > best.toS - best.fromS) best = { fromS: cursor, toS: a };
      cursor = Math.max(cursor, b);
    }
    // the stretch that runs up to the death wins a tie
    if (deathT - cursor >= best.toS - best.fromS && deathT > cursor)
      best = { fromS: cursor, toS: deathT };
    return best;
  };

  const out: ReturnType<typeof givableExternalsAtDeath> = [];
  for (const cd of input.ownerExternals) {
    const atDeath = cdReadinessInTime(cd, deathT, { target: input.victim.id });
    if (!say.ready(atDeath)) continue;
    if (!(input.pressable?.(cd.spellId) ?? true)) continue;
    if (input.attempted?.(cd.spellId, from, deathT)) continue;
    const freeGap = freeGapFor(cd.spellId, cd);
    const gap = Math.max(0, freeGap.toS - freeGap.fromS);
    if (gap < EXTERNAL_FREE_MIN_GAP_S) continue;
    out.push({ cd, freeGapS: gap, freeGap });
    if (firstOnly) break;
  }
  return out;
}

/**
 * external-unused: a teammate died while the owner (usually the healer) had an
 * external damage reduction available (the isAllyCastableDefensive whitelist)
 * and never gave it (arenacoach DEATH-003). "Owner was free" verdict: within
 * the EXTERNAL_FREE_WINDOW_S seconds before the death, after subtracting CC
 * coverage there was still a contiguous gap of >=EXTERNAL_FREE_MIN_GAP_S
 * seconds — purely a reaction-time allowance; the owner is not expected to
 * press exactly at the moment of death. If the owner was already dead at that
 * point (e.g. a double death), nothing is reported.
 */
export function externalUnusedEvents(
  input: IExternalUnusedInput,
  /** told the stretch behind the event's `freeGapS`, for its decision
   * evidence (`externalStretchDecisions`) */
  onStretch?: (stretch: ExternalStretch) => void,
): CandidateEvent[] {
  const { deathT, victim, owner } = input;
  const first = givableExternalsAtDeath(input, true)[0];
  const avail = first?.cd;
  const maxGap = first?.freeGapS ?? 0;
  if (!avail || !first) return [];
  // the stretch the card prints: told where it is the same whichever way what
  // nothing is said of was (`untold`)
  const gap = toldOf(
    (say) =>
      givableExternalsAtDeath(
        { ...input, ownerExternals: [avail] },
        true,
        say,
      )[0]?.freeGap,
  );
  const lastUse = avail.casts
    .filter((c) => c.timeSeconds <= deathT)
    .sort((a, b) => b.timeSeconds - a.timeSeconds)[0];
  onStretch?.({
    eventId: `external-unused:${owner.id}:${victim.id}:${Math.round(deathT)}`,
    spellId: avail.spellId,
    spellName: avail.spellName,
    deathT,
    fromS: first.freeGap.fromS,
    toS: first.freeGap.toS,
    ...(!gap && { untold: true as const }),
    ...(lastUse
      ? {
          lastUseS: lastUse.timeSeconds,
          ...(lastUse.timedAtLatest ? { lastUseAtLatest: true as const } : {}),
        }
      : {}),
  });
  const reading = input.reachEvidence?.(avail.spellId);
  const rangePart: PhrasePart | undefined = reading
    ? { kind: "saveReach", params: { items: [{ reading }] } }
    : undefined;
  return [
    {
      id: `external-unused:${owner.id}:${victim.id}:${Math.round(deathT)}`,
      type: "external-unused",
      t: deathT,
      unitNames: [owner.name, victim.name],
      spell: avail.spellName,
      spellId: avail.spellId,
      ...accusing(() => [
        {
          holderId: owner.id,
          spellId: avail.spellId,
          name: avail.spellName,
          targetId: victim.id,
          atS: deathT,
          proven:
            givableExternalsAtDeath(
              { ...input, ownerExternals: [avail] },
              true,
              PROVEN,
            ).length > 0,
        },
      ]),
      facts: {
        // Render-grid fix (2026-08-30, same bug/fix as kick-eaten): t IS the
        // death instant, matched against the [DEATH] marker.
        t: fmtFactTime(deathT),
        victim: victim.name,
        owner: owner.name,
        external: avail.spellName,
        ...(gap && { freeGapS: fmt(maxGap) }),
        ...(rangePart ? { rangeEvidence: renderPhraseEn(rangePart) } : {}),
      },
      ...(rangePart ? { factParts: { rangeEvidence: rangePart } } : {}),
    },
  ];
}

type ExternalEvidenceCombat = Pick<
  AtomicArenaCombat,
  "startTime" | "endTime" | "units" | "startInfo"
>;

/** A split row goes from the protected unit to the owner of the link. */
function questionableExternalRedirectedHits(
  combat: ExternalEvidenceCombat | undefined,
  casterId: string,
  spellId: string,
  cast: IMajorCooldownInfo["casts"][number],
  defensiveState?: DefensiveState,
): number {
  if (!combat || !CASTER_SIDE_LINK_AURA_IDS.has(spellId)) return 0;
  const caster = combat.units?.[casterId];
  if (!caster) return 0;
  const castMs = Math.round(combat.startTime + cast.timeSeconds * 1000);
  const targetIds = new Set(
    (caster.spellCastEvents ?? [])
      .filter(
        (row) =>
          row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          row.logLine.timestamp === castMs &&
          row.spellId === spellId &&
          row.srcUnitId === casterId,
      )
      .map((row) => row.destUnitId),
  );
  const [targetId] = targetIds;
  const target = targetId && combat.units[targetId];
  if (
    targetIds.size !== 1 ||
    !target ||
    target.id === casterId ||
    target.reaction !== caster.reaction ||
    target.name !== cast.targetName
  )
    return 0;

  const effect = externalAuraOf(
    spellId,
    cast.timeSeconds,
    readDefensiveAuraIntervals(
      target,
      [caster, target],
      combat,
      defensiveState,
    ),
    casterId,
  );
  if (!effect || effect.inferredStart || effect.inferredEnd) return 0;
  const fromMs = Math.round(combat.startTime + effect.fromS * 1000);
  const toMs = Math.round(combat.startTime + effect.toS * 1000);
  if (isResyncBatchAt(target, fromMs)) return 0;
  const auraRows = (target.auraEvents ?? []).filter(
    (row) =>
      row.spellId === effect.spellId &&
      row.srcUnitId === casterId &&
      row.destUnitId === target.id &&
      fromMs <= row.logLine.timestamp &&
      row.logLine.timestamp <= toMs,
  );
  const applications = auraRows.filter(
    ({ logLine }) =>
      logLine.event === LogEvent.SPELL_AURA_APPLIED ||
      logLine.event === LogEvent.SPELL_AURA_REFRESH,
  );
  const closes = auraRows.filter(({ logLine }) =>
    isAuraCloseEvent(logLine.event),
  );
  const open = applications[0]?.logLine;
  const close = closes[0]?.logLine;
  if (
    applications.length !== 1 ||
    open?.event !== LogEvent.SPELL_AURA_APPLIED ||
    open.timestamp !== fromMs ||
    open.lineIndex === undefined ||
    closes.length !== 1 ||
    close?.timestamp !== toMs ||
    close.lineIndex === undefined
  )
    return 0;

  const openRow = { ms: fromMs, lineIndex: open.lineIndex };
  const closeRow = { ms: toMs, lineIndex: close.lineIndex };
  const roundEnd = roundEndMs(combat);
  return (caster.damageIn ?? []).filter((row) => {
    const { timestamp, lineIndex, event } = row.logLine;
    return (
      event === LogEvent.DAMAGE_SPLIT &&
      row.spellId === spellId &&
      row.srcUnitId === target.id &&
      row.destUnitId === casterId &&
      fromMs <= timestamp &&
      timestamp <= toMs &&
      timestamp < roundEnd &&
      (lineIndex !== undefined || (fromMs < timestamp && timestamp < toMs)) &&
      !isLoggedOutsideAuraRows(row, openRow, closeRow)
    );
  }).length;
}

/**
 * questionable-external (17a): the consumer of annotateDefensiveTimings' sixth
 * tier ("Unnecessary") — an external (EXTERNAL_DEFENSIVE_IDS /
 * isAllyCastableDefensive whitelist) handed out in a no-pressure window
 * (target at high HP + no damage spike + no burst alignment; all three
 * conditions are already decided inside annotate, so here we only filter on
 * timingLabel). For the corpus-measured occurrence rate see the task-3 report
 * (the pre-gate numbers).
 * Filed under category "cooldowns"; its deep dive is the survival pack —
 * "spending what you should have saved" is a survival-discipline issue, not
 * an offensive one.
 *
 * nearestBurstGapS is read straight off cast.nearestBurstGapS —
 * annotateDefensiveTimings already computed it while deciding Unnecessary,
 * holding enemyCDTimeline.alignedBurstWindows; we do not re-derive the window
 * geometry here (single-source predicate).
 */
export function questionableExternalEvents(
  cds: Pick<IMajorCooldownInfo, "spellId" | "spellName" | "casts">[],
  caster: { id: string; name: string },
  combat?: ExternalEvidenceCombat,
  defensiveState?: DefensiveState,
): CandidateEvent[] {
  const out: CandidateEvent[] = [];
  for (const cd of cds) {
    for (const cast of cd.casts) {
      if (cast.timingLabel !== "Unnecessary") continue;
      const t = cast.timeSeconds;
      const redirectedHits = questionableExternalRedirectedHits(
        combat,
        caster.id,
        cd.spellId,
        cast,
        defensiveState,
      );
      out.push({
        id: `questionable-external:${caster.id}:${Math.round(t)}`,
        type: "questionable-external",
        t,
        unitNames: [caster.name, cast.targetName ?? caster.name],
        spell: cd.spellName,
        spellId: cd.spellId,
        facts: {
          t: fmtFactTime(t),
          spell: cd.spellName,
          ...(redirectedHits > 0
            ? { redirectedHits: String(redirectedHits) }
            : {}),
          caster: caster.name,
          target: cast.targetName ?? caster.name,
          targetHp:
            cast.targetHpPct !== undefined ? fmt(cast.targetHpPct) : "n/a",
          nearestBurstGapS:
            cast.nearestBurstGapS !== undefined
              ? fmt(cast.nearestBurstGapS)
              : "n/a",
        },
      });
    }
  }
  return out;
}
