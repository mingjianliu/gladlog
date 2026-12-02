import {
  CombatUnitReaction,
  getUnitReaction,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { dropAuraRebroadcasts } from "./auraRebroadcast";
import { isControlledPlayerFlags } from "./charmedPlayer";

/**
 * rosterSide.ts — the single predicate for "is this event's source on the
 * victim's own team".
 *
 * The per-event reaction flags cannot answer it: while a player is charmed
 * (Mind Control) the log writes that player with the OTHER side's flags, and
 * while the log's own recorder is charmed it flips everyone's. A flag test
 * then read the enemy's damage as "same team" and dropped it from the Top
 * sources line (triage 2026-09-29, death-kill F-T1: ba8c0510, 113k of a 199k
 * Ray of Frost missing), or kept a teammate's redistribution as enemy
 * pressure. The side is a roster fact, so it is read from the source's GUID:
 * a unit's `reaction` is the vote over the whole round (parser `roster.ts`),
 * and a summon takes its owner's.
 *
 * One thing the roster cannot see: a CHARM. A charmed player keeps its GUID
 * and is flagged as a controlled player on its own rows
 * (`isControlledPlayerFlags`: PET type — the recorder too, 0x1118), and
 * while it lasts nothing that damages across it is "same team":
 *  - a charmed SOURCE acts for the other team (a Mind-Controlled teammate's
 *    Consecration ticking on the victim);
 *  - a charmed VICTIM is attacked by its own team (90c57b63 r3 75.9 s:
 *    Scourge Strike from the charmed recorder's own Death Knight) while the
 *    other team's DoTs on it keep ticking.
 * Those rows stay in the pressure total (user ruling A22: "mind-controlled
 * teammates stay in"), so they stay in Top sources too. 605-file slice
 * (`fix-T1015/mcprobe.ts`): 429 rows / 577k from a charmed source in 107
 * rounds; 166 rows / 1.13M from teammates on a charmed recorder.
 *
 * Consumers: `getTopDamageSourcesInWindow` (Top sources, final-5 s, the
 * `[KILL]` line) and `incomingPressureEvents` (the redistribution rule).
 * A DoT the source applied while charmed keeps that application's flags
 * for every tick (`attributedSrcFlags`, ruling B12) — read by
 * `getTopDamageSourcesInWindow` and `opposingHitsOnUnit`. The
 * flags are the fallback for a GUID the roster does not know and for a unit
 * whose roster vote came out Neutral (it decides nothing).
 */
export type RosterSides = ReadonlyMap<string, CombatUnitReaction>;

/** unit GUID → roster side, for every unit; a summon → its owner's side. */
export function buildRosterSides(
  units: Iterable<Pick<ICombatUnit, "id" | "ownerId" | "reaction">>,
): RosterSides {
  const all = [...units];
  const byId = new Map(all.map((u) => [u.id, u]));
  const out = new Map<string, CombatUnitReaction>();
  for (const u of all) {
    const owner =
      u.ownerId && u.ownerId !== "0000000000000000"
        ? byId.get(u.ownerId)
        : undefined;
    out.set(u.id, owner && owner.id !== u.id ? owner.reaction : u.reaction);
  }
  return out;
}

const decided = (
  side: CombatUnitReaction | undefined,
): side is CombatUnitReaction.Friendly | CombatUnitReaction.Hostile =>
  side === CombatUnitReaction.Friendly || side === CombatUnitReaction.Hostile;

/** True when the source of an event on `victim` acts for the victim's own
 * side. The roster decides, unless this row flags the source
 * (`srcUnitFlags`) or the victim (`destUnitFlags`) as a charmed player —
 * then the row is an attack across the charm, never same-side. The source's
 * flags are also the fallback for a source the roster lacks or left
 * undecided (Neutral). */
export function isSameSideSource(
  victim: Pick<ICombatUnit, "id" | "reaction">,
  srcUnitId: string | undefined,
  srcUnitFlags: number | undefined,
  sides?: RosterSides,
  destUnitFlags?: number,
): boolean {
  if (
    isControlledPlayerFlags(srcUnitId, srcUnitFlags) ||
    isControlledPlayerFlags(victim.id, destUnitFlags)
  )
    return false;
  const victimSide = sides?.get(victim.id) ?? victim.reaction;
  const srcSide = srcUnitId ? sides?.get(srcUnitId) : undefined;
  if (decided(srcSide)) return srcSide === victimSide;
  return (
    srcUnitFlags !== undefined && getUnitReaction(srcUnitFlags) === victimSide
  );
}

/** A damage or absorb row as `attributedSrcFlags` reads it. */
export interface IAttributedRow {
  spellId?: string;
  srcUnitId?: string;
  srcUnitFlags?: number;
  /** the row's ms */
  atMs: number;
  /** the row's log line (`logLine.lineIndex`), when known: orders it against
   * an aura row of its own ms */
  line?: number;
  /** true for a periodic damage tick; undefined when the row cannot say
   * (an absorb row) — then the aura being up decides alone */
  periodic?: boolean;
}

type AppRow = {
  ms: number;
  line: number | undefined;
  flags: number | undefined;
  removed: boolean;
};
const charmAppsCache = new WeakMap<object, Map<string, AppRow[]> | null>();

/** The victim's aura rows by `${spellId}|${srcUnitId}`, in log order, a
 * REMOVED/APPLIED rebroadcast dropped (`dropAuraRebroadcasts`: one continuous
 * aura, so it keeps its application's charm — codex 85-tk-L7-T375-1 #9) —
 * null when no application on it came from a charmed source (the common
 * case: then no row changes). */
function charmApps(
  victim: Pick<ICombatUnit, "id" | "auraEvents">,
): Map<string, AppRow[]> | null {
  const evs = victim.auraEvents ?? [];
  const hit = charmAppsCache.get(evs);
  if (hit !== undefined) return hit;
  let any = false;
  const out = new Map<string, AppRow[]>();
  for (const a of dropAuraRebroadcasts(evs)) {
    if (a.destUnitId !== victim.id || !a.spellId || !a.srcUnitId) continue;
    const ev = a.logLine.event;
    const app =
      ev === LogEvent.SPELL_AURA_APPLIED || ev === LogEvent.SPELL_AURA_REFRESH;
    if (!app && ev !== LogEvent.SPELL_AURA_REMOVED) continue;
    if (app && isControlledPlayerFlags(a.srcUnitId, a.srcUnitFlags)) any = true;
    const k = `${a.spellId}|${a.srcUnitId}`;
    const list = out.get(k) ?? [];
    list.push({
      ms: a.logLine.timestamp,
      line: a.logLine.lineIndex,
      flags: a.srcUnitFlags,
      removed: !app,
    });
    out.set(k, list);
  }
  const res = any ? out : null;
  charmAppsCache.set(evs, res);
  return res;
}

/**
 * The source flags a damage row on `victim` is judged by (side, label):
 * its own — except a tick of an aura the source put on the victim while it
 * was charmed, which keeps that application's flags for every tick, after
 * the charm ended too, until the aura is applied again or comes off. User
 * ruling 2026-11-29 (GH #225 B12, under A22): key it on the aura's
 * application, not on the tick's flags. 95d4affb 6:31–6:41: a Shadow
 * Word: Pain cast by the charmed Shadow Priest on its own teammate ticked
 * on after the charm ended at 6:33.243 (19,493 in all), and the ticks past
 * that read as a teammate's — out of the death's Top damage. A damage row
 * counts when periodic (`periodic`), an absorb row when the aura is up.
 */
export function attributedSrcFlags<F extends number | undefined>(
  victim: Pick<ICombatUnit, "id" | "auraEvents">,
  row: IAttributedRow & { srcUnitFlags: F },
): F {
  if (row.periodic === false || !row.spellId || !row.srcUnitId)
    return row.srcUnitFlags;
  if (isControlledPlayerFlags(row.srcUnitId, row.srcUnitFlags))
    return row.srcUnitFlags;
  const apps = charmApps(victim)?.get(`${row.spellId}|${row.srcUnitId}`);
  if (!apps) return row.srcUnitFlags;
  let last: AppRow | undefined;
  for (const a of apps) {
    // an aura row of the tick's own ms is ordered by log line when both
    // carry one (codex 85-tk-L7-T375-1 #8); without, a removal there is
    // logged after its last tick and an application before it
    const before =
      a.ms < row.atMs ||
      (a.ms === row.atMs &&
        (a.line !== undefined && row.line !== undefined
          ? a.line < row.line
          : !a.removed));
    if (!before) break;
    last = a;
  }
  return last &&
    !last.removed &&
    isControlledPlayerFlags(row.srcUnitId, last.flags)
    ? (last.flags as F)
    : row.srcUnitFlags;
}
