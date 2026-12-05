import {
  decidingDeath,
  finishDeathPick,
  headlineDeath,
  playableEndMs,
} from "@gladlog/analysis";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import type { DeathRecap } from "./deathRecap";
import { toLegacySafe } from "./legacySource";
import type { ReportSource } from "./types";

/**
 * What a death recap already established about a death, split the way the
 * report says it: an immunity the victim left unpressed (not while CC'd), an
 * external a teammate could have given, and one a teammate wanted to give
 * but was CC'd.
 *
 * "Could have given" is analysis's answer, not a reading of the death fact's
 * fields: `couldGive` is the `external-unused` row's own feasibility gate
 * asked of that teammate (`couldHaveGivenExternal`), so an external that
 * came back while its caster was controlled through the death, or one the
 * caster had just given the victim, is not listed (pipeline T460, GH #255
 * M1 / M2). The death fact's own "not CC'd, could pay" still has to hold.
 *
 * One predicate, three consumers: the report headline (VerdictLine, first of
 * each), the replay's GCD lanes (every one, in the caster's lane at the
 * death) and the death card's "could have given" line. All read the same
 * DeathRecap fields through this function, so they can never disagree about
 * what was "available".
 */
export interface DeathReasons {
  unpressed: DeathRecap["availableImmunities"];
  missed: DeathRecap["missedExternals"];
  blocked: DeathRecap["missedExternals"];
}

export function deathReasons(recap: DeathRecap): DeathReasons {
  return {
    unpressed: recap.availableImmunities.filter((i) => !i.wasInCC),
    missed: recap.missedExternals.filter(
      (m) => !m.casterWasInCC && !m.casterCouldNotPay && m.couldGive,
    ),
    blocked: recap.missedExternals.filter((m) => m.casterWasInCC),
  };
}

/** The round's last playable instant, epoch ms (analysis's `playableEndMs`:
 * a Solo Shuffle round's ending death, a 3v3's deciding friendly death), or
 * undefined when nothing cuts the round. */
export function playableEndOfLegacy(
  legacy: ReturnType<typeof toLegacySafe>,
): number | undefined {
  return playableEndMs(legacy, Object.values(legacy.units));
}

/** `playableEndOfLegacy` of a report source; undefined when it cannot be
 * converted (a trimmed fixture). */
export function playableEndOfSource(source: ReportSource): number | undefined {
  try {
    return playableEndOfLegacy(toLegacySafe(source));
  } catch {
    return undefined;
  }
}

/**
 * The recap the report's headline is about (`withFallback` false) and the
 * one it opens on entering a match (`withFallback` true: a round we won
 * falls back to the enemy's death): analysis's `headlineDeath` — our side's
 * last death at or before the last playable instant. The replay's "watch
 * the death" makes the same pick over its tracks (ReplayView). A 3v3's
 * clean-up deaths after the deciding one are never the headline (GH #255
 * M3).
 */
export function headlineRecapOfLegacy(
  recaps: readonly DeathRecap[],
  legacy: ReturnType<typeof toLegacySafe>,
  withFallback: boolean,
): DeathRecap | null {
  return headlineDeath(
    recaps,
    (r) => legacy.startTime + r.deathS * 1000,
    (r) => legacy.units[r.unitId]?.reaction === CombatUnitReaction.Friendly,
    playableEndOfLegacy(legacy),
    withFallback,
  );
}

/** `headlineRecapOfLegacy` of a report source; null when it cannot be
 * converted (a trimmed fixture). */
export function headlineRecap(
  recaps: readonly DeathRecap[],
  source: ReportSource,
  withFallback: boolean,
): DeathRecap | null {
  try {
    return headlineRecapOfLegacy(recaps, toLegacySafe(source), withFallback);
  } catch {
    return null;
  }
}

/** The round's deciding death (analysis's `decidingDeath`: the lone death
 * the round ends at — user ruling R161), or undefined when a leave or
 * nothing ended the round. */
export function decidingDeathOfLegacy(
  legacy: ReturnType<typeof toLegacySafe>,
): { unitId: string; ms: number } | undefined {
  return decidingDeath(legacy, Object.values(legacy.units));
}

/** `decidingDeathOfLegacy` of a report source; undefined when it cannot be
 * converted (a trimmed fixture). */
export function decidingDeathOfSource(
  source: ReportSource,
): { unitId: string; ms: number } | undefined {
  try {
    return decidingDeathOfLegacy(toLegacySafe(source));
  } catch {
    return undefined;
  }
}

/**
 * The death the header's "finish" link replays, over the timeline's death
 * marks: the round's deciding death (user ruling R161, pipeline T521 —
 * `finishDeathPick` over `decidingDeath`), never our side's traded death in
 * a round the enemy's lone death decided; with none (a leave, every death
 * traded), the headline's pick with its fallback (`headlineDeath`). The
 * replay's jump to the death makes the same pick over its tracks. A 3v3's
 * clean-up death after the deciding one is never the finish (GH #255 M3).
 */
export function finishDeathOfLegacy<T extends { t: number; unitId: string }>(
  deaths: readonly T[],
  legacy: ReturnType<typeof toLegacySafe>,
): T | null {
  return finishDeathPick(
    deaths,
    (d) => d.t,
    (d) => d.unitId,
    (d) => legacy.units[d.unitId]?.reaction === CombatUnitReaction.Friendly,
    decidingDeathOfLegacy(legacy),
    playableEndOfLegacy(legacy),
  );
}

/** `finishDeathOfLegacy` of a report source; the last death of anyone when
 * the source cannot be converted (a trimmed fixture: nothing to cut by). */
export function finishDeath<T extends { t: number; unitId: string }>(
  deaths: readonly T[],
  source: ReportSource,
): T | null {
  try {
    return finishDeathOfLegacy(deaths, toLegacySafe(source));
  } catch {
    return headlineDeath(
      deaths,
      (d) => d.t,
      () => true,
      undefined,
      false,
    );
  }
}

/** A note pinned in one player's GCD lane at a death. */
export interface LaneNote {
  tMs: number;
  kind: "unpressed" | "missed" | "blocked";
  spellName: string;
}

/**
 * Lane notes keyed by unitId. `unitIdByName` resolves a recap's caster name
 * to the lane it belongs to; a caster with no lane (not in this replay) is
 * dropped rather than guessed.
 */
export function laneNotesFromRecaps(
  recaps: DeathRecap[],
  startTimeMs: number,
  unitIdByName: Map<string, string>,
): Record<string, LaneNote[]> {
  const out: Record<string, LaneNote[]> = {};
  const push = (unitId: string | undefined, note: LaneNote) => {
    if (!unitId) return;
    (out[unitId] ??= []).push(note);
  };
  for (const r of recaps) {
    const tMs = startTimeMs + r.deathS * 1000;
    const why = deathReasons(r);
    for (const i of why.unpressed)
      push(r.unitId, { tMs, kind: "unpressed", spellName: i.spellName });
    for (const m of why.missed)
      push(unitIdByName.get(m.casterName), {
        tMs,
        kind: "missed",
        spellName: m.spellName,
      });
    for (const m of why.blocked)
      push(unitIdByName.get(m.casterName), {
        tMs,
        kind: "blocked",
        spellName: m.spellName,
      });
  }
  return out;
}
