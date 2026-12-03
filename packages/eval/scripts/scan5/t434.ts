/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, actionIn) */
/**
 * scan5/t434.ts — pipeline T434 (codex 82-C-bundle-analysis #2): a kick-eaten
 * row's kicker facts hold only when every ready enemy kicker's position at
 * cast start is known. A ready kicker the log has no position sample for was
 * skipped: the count printed exact (a Rogue in range and a Hunter with no
 * sample: `kickersInRange=1`), and the nearest kicker and the longest kick
 * in range were named as if it stood nowhere (codex 85-tk-L2-T434-1 #1, 605
 * 0c0a7854 r1 0:10.699: `nearestKicker` 6.8 yd, `maxKickRangeYd=15`, a
 * Hunter's 40 yd Counter Shot unplaced).
 *
 * `kickerCountExact`: every kick-eaten row that prints `kickersInRange` as a
 * number, a `nearestKicker` or a `maxKickRangeYd`. The row's kick is
 * re-found on its owner — the SPELL_INTERRUPT whose time `fmtFactTime`
 * prints as the row's `t`, of the row's kick, on the row's `interrupted`
 * spell (codex 85-tk-L2-T434-1 #3) —, its cast start through the producer's
 * own lookup (`kickedCastStartOf`), and the kickers through the producer's
 * reading (`kickersAtCastStart` with the kick's source, so the source pet the
 * sweep does not reach is read too — #2; `hostileSourcesOf` over the enemy
 * players and their pets as the producer builds them). Kinds, for a ready
 * kicker (not `late`) with no position:
 *  - `readyKickerNoPosition`: the row prints the count as a number;
 *  - `nearestWithBlindKicker`: the row names a nearest kicker;
 *  - `maxRangeUnderBlindKicker`: the row's `maxKickRangeYd` is shorter than
 *    that kicker's kick;
 *  - `rowUnmatched`: no single kick of the owner answers the row (checked,
 *    so a row is never skipped silently).
 *
 * `blindKickerOutRangeYes` (measured only): every kick-eaten row whose
 * `outRangeable` opens (`yes …`); kind `readyKickerNoPosition` as above.
 */
import { fmtFactTime } from "@gladlog/analysis/src/analysis/factFormat";
import {
  hostileSourcesOf,
  kickedCastStartOf,
  kickersAtCastStart,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { fmtS, type IRoundCtx, nameOf, tsOf } from "./ctx";

export const CHECKS = ["kickerCountExact", "blindKickerOutRangeYes"] as const;
/** a count for the coordinator, out of the total: the out-range verdict
 * does not read a ready kicker with no position (T434 leaves the verdict
 * alone — closing it would need new wording) */
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "blindKickerOutRangeYes",
]);

/** a fact of the row's `facts={…}` block */
const fact = (row: string, k: string): string | undefined =>
  new RegExp(`[{ ]${k}=([^,}]*)`).exec(row.slice(row.indexOf("facts={")))?.[1];

export function run(ctx: IRoundCtx): void {
  const units = Object.values(ctx.legacy.units ?? {}) as ICombatUnit[];
  for (const row of ctx.menu.split("\n")) {
    if (!/type=kick-eaten/.test(row)) continue;
    const count = fact(row, "kickersInRange");
    const exact = count !== undefined && /^\d+$/.test(count);
    const nearest = fact(row, "nearestKicker");
    const maxYd = fact(row, "maxKickRangeYd");
    const yes = /^yes\b/.test(fact(row, "outRangeable") ?? "");
    const kickerFacts = exact || nearest !== undefined || maxYd !== undefined;
    if (!kickerFacts && !yes) continue;
    const guid = /id=kick-eaten:([^:\s]+):/.exec(row)?.[1];
    const owner = units.find((u) => u.id === guid);
    const t = fact(row, "t");
    const kickName = fact(row, "kick");
    const interrupted = fact(row, "interrupted");
    if (!owner || t === undefined) continue;
    const kicks = ((owner.actionIn ?? []) as any[]).filter(
      (a) =>
        a.logLine?.event === LogEvent.SPELL_INTERRUPT &&
        fmtFactTime((tsOf(a) - ctx.start) / 1000) === t &&
        (kickName === undefined ||
          nameOf(String(a.spellId), a.spellName ?? "") === kickName) &&
        (interrupted === undefined ||
          nameOf(String(a.extraSpellId), a.extraSpellName ?? "") ===
            interrupted),
    );
    if (kicks.length !== 1) {
      if (kickerFacts) {
        ctx.bump("kickerCountExact");
        ctx.violate(
          "kickerCountExact",
          "rowUnmatched",
          ctx.start + Number(t) * 1000,
          `${owner.id}|row|${t}`,
          `${kicks.length} kicks of the owner answer the row at ${fmtS(Number(t))}`,
          row.trim().slice(0, 240),
        );
      }
      continue;
    }
    const kick = kicks[0];
    const kickMs = tsOf(kick);
    const start = kickedCastStartOf(
      owner as any,
      String(kick.extraSpellId ?? ""),
      kickMs,
    );
    if (!start) continue;
    if (kickerFacts) ctx.bump("kickerCountExact");
    if (yes) ctx.bump("blindKickerOutRangeYes");
    const enemies = (ctx.players as ICombatUnit[]).filter(
      (u) => u.reaction !== owner.reaction,
    );
    const enemyIds = new Set(enemies.map((e) => e.id));
    const enemyPets = units.filter((u) => u.ownerId && enemyIds.has(u.ownerId));
    const { kickers } = kickersAtCastStart({
      enemies,
      castStartMs: start.logLine.timestamp,
      kickMs,
      roundUnits: units,
      roundCombat: ctx.legacy as AtomicArenaCombat,
      hostileToEnemies: hostileSourcesOf(
        [...enemies, ...enemyPets],
        new Set([...enemies, ...enemyPets].map((u) => u.id)),
      ),
      source: {
        srcUnitId: String(kick.srcUnitId ?? ""),
        kickSpellId: String(kick.spellId ?? ""),
        enemyPets,
      },
    });
    const blind = kickers.filter((k) => !k.late && !k.pos);
    if (blind.length === 0) continue;
    const blindRange = Math.max(...blind.map((k) => k.range));
    const who = blind.map((k) => k.kicker.name).join(", ");
    const kinds = [
      ...(exact ? ["readyKickerNoPosition"] : []),
      ...(nearest !== undefined ? ["nearestWithBlindKicker"] : []),
      ...(maxYd !== undefined && Number(maxYd) < blindRange
        ? ["maxRangeUnderBlindKicker"]
        : []),
    ];
    const v = (check: string, kind: string) =>
      ctx.violate(
        check,
        kind,
        kickMs,
        `${owner.id}|${Math.round(kickMs)}|${kind}`,
        `kickersInRange=${count ?? "-"} nearestKicker=${nearest ?? "-"} maxKickRangeYd=${maxYd ?? "-"} at ${fmtS((kickMs - ctx.start) / 1000)} while ${who} (ready, ${blindRange} yd kick) had no position at cast start`,
        row.trim().slice(0, 240),
      );
    for (const kind of kinds) v("kickerCountExact", kind);
    if (yes) v("blindKickerOutRangeYes", "readyKickerNoPosition");
  }
}
