/**
 * Stasis releases — the Preservation Evoker's stored spells and when Stasis
 * released them.
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`. Output is pinned by the 605-file
 * acceptanceCapture context hash.
 */
import type { ICombatUnit } from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../../data/spellEffectData";
import {
  enemySourceIds,
  namedCannotCastIntervals,
} from "../../utils/cannotCastIntervals";
import { fmtTime } from "../../utils/renderGrid";
import type { TimelineCtx } from "./ctx";

/**
 * The control the Evoker was under at the instant Stasis released — what a
 * stored spell that did not come out is marked with (user ruling 2026-11-29,
 * pipeline T352: `Echo (not cast: under Cyclone)`). The first control aura
 * `namedCannotCastIntervals` names that covers the release ms; a kick's
 * lockout, the unit's own flight and a disarm are no control. Undefined when
 * the Evoker was free. Read by the line and by its scan check
 * (scan5/t352 `stasisNotCastControl`) — one predicate.
 *
 * Why it matters (605 files | the 1215-set, per stored dose): under control
 * at the release, Echo did not come out 34 of 36 | 96 of 112 times and
 * Merithra's Blessing 7 of 8 | 25 of 30, while Dream Breath and Verdant
 * Embrace came out every time but one (0 of 48 | 0 of 128, 0 of 49 | 1 of
 * 119); free, each stays out 1–6 % of the time. The line states the control,
 * not a cause.
 */
export function stasisReleaseControlName(
  owner: ICombatUnit,
  enemies: ReadonlyArray<{ id: string }>,
  units: ReadonlyArray<ICombatUnit>,
  releaseMs: number,
): string | undefined {
  const under = namedCannotCastIntervals(
    owner,
    enemySourceIds(enemies, units),
    units,
  ).find(
    (iv) =>
      !iv.lockout &&
      !iv.self &&
      !iv.disarm &&
      iv.from <= releaseMs &&
      releaseMs < iv.to,
  );
  return under ? getEnglishSpellName(under.spellId, under.spellId) : undefined;
}

export function emitStasisEntries(
  ctx: Pick<TimelineCtx, "stasisEvents" | "addEntry"> &
    Partial<Pick<TimelineCtx, "owner" | "enemies" | "_allUnits">>,
): void {
  const { stasisEvents, addEntry } = ctx;

  for (const stasis of stasisEvents) {
    // Prefer resolved spell names; fall back to the stored-spell count so an
    // unidentified release is never shown as an empty "→ " (which reads as a
    // wasted Stasis). Only skip releases that genuinely stored nothing.
    // a stored spell with no cast row at the release says so, with the
    // control the Evoker was under then (user ruling 2026-11-29)
    const silent = stasis.notCast?.some(Boolean) ?? false;
    const under =
      silent && stasis.releaseMs !== undefined && ctx.owner
        ? stasisReleaseControlName(
            ctx.owner as ICombatUnit,
            ctx.enemies ?? [],
            ctx._allUnits ?? [],
            stasis.releaseMs,
          )
        : undefined;
    const contents =
      stasis.spells.length > 0
        ? stasis.spells
            .map((name, k) =>
              !stasis.notCast?.[k]
                ? name
                : under
                  ? `${name} (not cast: under ${under})`
                  : `${name} (no cast logged)`,
            )
            .join(", ")
        : stasis.storedCount > 0
          ? `${stasis.storedCount} spell(s) stored (contents not identified)`
          : "";
    // stored before the round: its contents are not in this round's log
    if (stasis.storedBeforeRound) {
      const at = stasis.releaseSeconds ?? stasis.storedSeconds;
      addEntry(
        at,
        stasis.releaseSeconds === undefined
          ? `${fmtTime(at)}  [YOU] [STASIS STORED] → stored before this round (not released before the round ended; its contents are not in this round's log)`
          : `${fmtTime(at)}  [YOU] [STASIS RELEASE] → stored before this round (its contents are not in this round's log)`,
      );
      continue;
    }
    if (!contents) continue;
    // FT-T06: the line sits where the spells were REPLAYED (the ready
    // aura's end), not where storing ended. A Stasis that was never replayed
    // inside the round says so at the moment it was stored.
    if (stasis.releaseSeconds === undefined) {
      addEntry(
        stasis.storedSeconds,
        `${fmtTime(stasis.storedSeconds)}  [YOU] [STASIS STORED] → ${contents} (${
          stasis.unreleased === "lost"
            ? "never released: it came off with nothing replayed"
            : "not released before the round ended"
        })`,
      );
      continue;
    }
    addEntry(
      stasis.releaseSeconds,
      `${fmtTime(stasis.releaseSeconds)}  [YOU] [STASIS RELEASE] → ${contents}`,
    );
  }
}
