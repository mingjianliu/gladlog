/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, spellCastEvents) */
/**
 * What the desktop death recap may say about a death beyond the death fact's
 * own list (`buildDeathOutcomeSummary`): whether a teammate "could have
 * given" a listed external, and which death the report's headline is about.
 * Both are asked of analysis's own predicates (pipeline T460, GH #255
 * M1–M3) — the renderer used to answer them from the death fact's fields
 * alone:
 *
 *  - "could have given" is `givableExternalsAtDeath`, the `external-unused`
 *    row's feasibility gate, asked of each living teammate
 *    (`couldHaveGivenExternal`); and never of an external the teammate had
 *    just given the victim (`externalGivenBeforeDeath`);
 *  - the headline's death is at or before the last playable instant
 *    (`playableEndMs`: a 3v3 is decided at its first friendly death —
 *    `headlineDeath`).
 */
import { LogEvent } from "@gladlog/parser-compat";

import { buildAuraIntervals } from "../../utils/auraIntervals";
import type { IMajorCooldownInfo } from "../../utils/cooldowns";
import type { RawStreams } from "../../utils/rawStreams";
import { isPastRoundEnd } from "../../utils/roundEnd";
import {
  deathTeardownWindowsMs,
  teardownOfRemoval,
} from "../../utils/unitDeath";
import { externalUnusedInputOf } from "../candidateFindings";
import { EXTERNAL_FREE_WINDOW_S, givableExternalsAtDeath } from "./death";

/**
 * Did `caster` give `victim` the external `spellId` just before the death:
 * a successful cast of it on the victim inside the last
 * `EXTERNAL_FREE_WINDOW_S`, or its aura from that caster still on the victim
 * when the death took it off. A second charge then left in hand is no "up, not given"
 * (GH #255 M1: Pain Suppression cast on the victim 2 s before the death).
 * Read from the log's rows by the cast's own spell id: an external whose
 * aura carries another id and whose cast names no target (a zone) is not
 * seen here.
 */
export function externalGivenBeforeDeath(
  caster: any,
  victim: any,
  spellId: string,
  deathMs: number,
  combat: { startTime: number; endTime: number; units?: any },
): boolean {
  const fromMs = deathMs - EXTERNAL_FREE_WINDOW_S * 1000;
  for (const e of (caster.spellCastEvents ?? []) as any[]) {
    if (e.spellId !== spellId) continue;
    if (e.logLine?.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    const t = e.logLine?.timestamp ?? e.timestamp;
    if (t >= fromMs && t <= deathMs && e.destUnitId === victim.id) return true;
  }
  // …or still on the victim when the death took it off: up at the
  // UNIT_DIED, or removed inside the death's teardown (`teardownOfRemoval`:
  // the game strips a dying unit's auras with the lethal hit and can write
  // UNIT_DIED after it — codex 85-tk-L5-T460-1 #1, a Time Dilation cast
  // 5.7 s before the death and stripped 19 ms before its UNIT_DIED)
  const deathS = (deathMs - combat.startTime) / 1000;
  const teardown = deathTeardownWindowsMs(victim).filter(
    (w) => w.deathMs === deathMs,
  );
  return buildAuraIntervals(victim, combat).some(
    (iv) =>
      iv.spellId === spellId &&
      iv.srcUnitId === caster.id &&
      iv.fromS <= deathS &&
      (iv.toS >= deathS ||
        teardownOfRemoval(
          teardown,
          Math.round(combat.startTime + iv.toS * 1000),
        ) !== undefined),
  );
}

/**
 * Could `caster` have given `victim` the external `spellId` before the death
 * at `deathMs` — the `external-unused` row's own gate
 * (`givableExternalsAtDeath` over `externalUnusedInputOf`: the external off
 * cooldown while the caster was free to press it, could pay for it and was
 * in reach, for `EXTERNAL_FREE_MIN_GAP_S` inside the last
 * `EXTERNAL_FREE_WINDOW_S`), and not one just given
 * (`externalGivenBeforeDeath`). `casterCds` is the caster's cooldown ledger
 * (`extractMajorCooldowns`). Without `rawStreams` the gate reads neither the
 * refused presses nor the cost they show. False when the gate cannot be
 * read.
 */
export function couldHaveGivenExternal(p: {
  combat: any;
  units: any[];
  /** the victim's opponents (players) */
  enemies: any[];
  caster: any;
  victim: any;
  deathMs: number;
  spellId: string;
  casterCds: IMajorCooldownInfo[];
  casterCcInstances: () => Array<{
    atSeconds: number;
    durationSeconds: number;
  }>;
  /** the round's raw streams when the caller has them: the presses the game
   * refused and the cost they show, as the `external-unused` row reads them
   * (codex 85-tk-L5-T460-1 #2: five Spirit Link presses refused in a stun) */
  rawStreams?: RawStreams;
}): boolean {
  const start = p.combat.startTime as number;
  try {
    if (
      externalGivenBeforeDeath(
        p.caster,
        p.victim,
        p.spellId,
        p.deathMs,
        p.combat,
      )
    )
      return false;
    return givableExternalsAtDeath(
      externalUnusedInputOf({
        combat: p.combat,
        units: p.units,
        start,
        enemies: p.enemies,
        owner: p.caster,
        victim: p.victim,
        deathT: (p.deathMs - start) / 1000,
        ownerCds: p.casterCds,
        ownerCcInstances: p.casterCcInstances,
        rawStreams: p.rawStreams,
      }),
    ).some((g) => g.cd.spellId === p.spellId);
  } catch {
    return false;
  }
}

/**
 * The death the report's headline, its auto-opened recap and the replay's
 * "watch the death" are about: our side's last death at or before the last
 * playable instant, else — a round we won ends on theirs — the last death of
 * anyone at or before it (`withFallback`). `playableEndMs` (analysis's
 * `playableEndMs`) is a Solo Shuffle round's ending death or a 3v3's
 * deciding friendly death; undefined (2v2, or nobody of ours died) cuts
 * nothing. A death past it is clean-up after the round was decided (GH #255
 * M3; the boundary is `isPastRoundEnd`, strictly after).
 */
export function headlineDeath<T>(
  deaths: readonly T[],
  atMs: (d: T) => number,
  isFriendly: (d: T) => boolean,
  playableEndMs: number | undefined,
  withFallback: boolean,
): T | null {
  const played =
    playableEndMs === undefined
      ? deaths
      : deaths.filter((d) => !isPastRoundEnd(atMs(d), playableEndMs));
  const ours = played.filter(isFriendly);
  const pool = ours.length > 0 || !withFallback ? ours : played;
  return pool.length > 0
    ? pool.reduce((a, b) => (atMs(b) > atMs(a) ? b : a))
    : null;
}
