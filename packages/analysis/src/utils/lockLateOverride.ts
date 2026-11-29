/**
 * A school lock and the spell a buff puts on a button after it landed
 * (pipeline T322).
 *
 * An interrupt locks the spells of the kicked school the unit HAD at that
 * moment. A spell that only reaches the bar through a buff — DB2
 * `SpellEffect` aura 332 (OVERRIDE_ACTIONBAR_SPELLS: the buff's row names
 * the replaced spell, `EffectMiscValue_0` or a class mask, and the one put
 * there, `EffectBasePointsF`) — and whose buff went up after the kicked cast began
 * is not among them: it goes out inside the lock, and its success says
 * nothing about the lock's length.
 *
 * Game-Behaviour Rule — (a) the DB2 rows are in the table below (build
 * 12.1.5.70391); (b) scan5 `t322` asks every aura-332 spell of that build,
 * not this list, for presses of the lock's school inside the lock, split by
 * where the buff's last application sits (wsl2 base capture e479d06d8, the
 * 605 set + the 12.1.5 set, distinct presses):
 *
 *                                        went out   refused "not ready"
 *   buff after the kicked cast began        47            6
 *   buff before the kicked cast              8          144
 *   no buff row (a passive's override)       6          202
 *
 * (Some of the 47 gained the buff during the kicked cast itself: Benediction
 * under a Flash Heal bar, Comet Storm in the first millisecond of a Ray of
 * Frost channel.) Void Shield alone: 25 out, all with the buff after; 34
 * refused, all with it before. Benediction 7 out after, 41 refused before.
 * The six refusals after a late buff are all Heart of the Wild — the only
 * counter-examples, their cause not established (the spell has a 120 s
 * cooldown of its own, but the rounds show no earlier cast of it; codex
 * 85-tk-L9-T322-1e #2); the eight successes
 * behind an early buff are Tempest ×4, Merithra's Blessing ×3 and Hammer of
 * Wrath — not this mechanism, left to `lockedWentOut` (scan5 `t46`).
 * Tempest is not in the table for that reason: its buff was up before the
 * kicked cast every time (a rebroadcast of it after the kick is no new
 * buff). Reaper's Toll is not in it either: its one row is a row another
 * press writes, already in `LOCK_IGNORING_CAST_IDS`.
 *
 * The table is the spells the corpus shows going out that way. `t322`
 * counts a late-buff success of an aura-332 spell this table lacks as a
 * violation, so a missing member is seen (Curated-List Completeness Rule;
 * registered in `curatedIdRegistry`). Direction: a member's success stops
 * proving the lock over — the modelled lockout stands — so a wrong member
 * costs one missed cut, never a shortened lockout.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { castsOfEffectAura } from "../data/castEffectAuras";
import { CHANNELED_SPELL_IDS } from "../data/channeledGenerated";
import { dropAuraRebroadcasts } from "./auraRebroadcast";
import { isResyncBatchAt } from "./resyncBatch";

/** the spell a buff puts on a button → the buffs that put it there */
export const LOCK_LATE_OVERRIDE_BUFFS: Readonly<
  Record<string, readonly string[]>
> = {
  "1262763": ["1262766"], // Benediction ← Flash Heal
  "1253593": ["1253591"], // Void Shield ← Power Word: Shield (Master the Darkness)
  "1242173": ["1242171", "1279437"], // Void Volley ← Voidform
  "434506": ["433891"], // Infernal Bolt ← Shadow Bolt / Incinerate
  "1292321": ["1292323"], // Unbound Flame ← Dragonrage
  "1239123": ["1239525"], // Hungering Slash ← Voidblade
  // a class-mask row (no `EffectMiscValue_0`): 4474203d r6, the buff 1.09 s
  // after a Counterspell on Hex, the totem out at +2.13 s of a 6 s lock
  "1267068": ["1267089"], // Stormstream Totem
  "199786": ["1222865"], // Glacial Spike (4 out, each ending a lock by its bar)
  // 7a404f6a r1, twice: the buff in the millisecond Ray of Frost's channel
  // began, the channel kicked, Comet Storm out at +2.0 s / +2.6 s of 3 s
  "153595": ["1247778"], // Comet Storm ← "Comet Storm!"
};

/** how far before the kick the kicked cast's own SPELL_CAST_START — or a
 * channel's press — may sit (the kick-eaten instance's own look-backs,
 * `castStartS` and `CHANNEL_LOOKBACK_MS`) */
export const KICKED_CAST_START_LOOKBACK_MS = 10_000;

/**
 * When the kicked cast began: the unit's last SPELL_CAST_START of the kicked
 * spell at or before the kick. A channel logs none: for an officially
 * channelled spell (`CHANNELED_SPELL_IDS`) it is the channel's press, the
 * last SPELL_CAST_SUCCESS of the spell (or of the cast whose effect it is,
 * `castsOfEffectAura`) — the reading the kick-eaten instance's `channelS`
 * has (7a404f6a r1: Ray of Frost pressed 31.888 s, `Comet Storm!` in the
 * same millisecond, the kick 1.7 s later — codex 85-tk-L9-T322-1b #1).
 * Neither row: the kick itself.
 */
export function kickedCastStartMs(
  unit: Pick<ICombatUnit, "castStartEvents"> &
    Partial<Pick<ICombatUnit, "spellCastEvents">>,
  interruptedSpellId: string,
  kickMs: number,
): number {
  const lastOf = (
    rows: ReadonlyArray<{
      spellId?: string | null;
      logLine: { timestamp: number; event?: string };
    }>,
    ids: ReadonlySet<string>,
    event?: string,
  ): number | undefined => {
    let best: number | undefined;
    for (const e of rows) {
      const t = e.logLine.timestamp;
      if (
        !!e.spellId &&
        ids.has(e.spellId) &&
        (event === undefined || e.logLine.event === event) &&
        t <= kickMs &&
        t >= kickMs - KICKED_CAST_START_LOOKBACK_MS &&
        (best === undefined || t > best)
      )
        best = t;
    }
    return best;
  };
  const started = lastOf(
    unit.castStartEvents ?? [],
    new Set([interruptedSpellId]),
  );
  if (started !== undefined) return started;
  if (!CHANNELED_SPELL_IDS.has(interruptedSpellId)) return kickMs;
  return (
    lastOf(
      unit.spellCastEvents ?? [],
      new Set([interruptedSpellId, ...castsOfEffectAura(interruptedSpellId)]),
      LogEvent.SPELL_CAST_SUCCESS,
    ) ?? kickMs
  );
}

/** one stay of an override's buff on the unit: gained at `from`, removed at
 * `to` (absent: never seen removed) */
interface OverrideBuffGain {
  from: number;
  to?: number;
}

/**
 * When `unit` GAINED the override `buffs` put on its bar, each stay with its
 * end: a SPELL_AURA_APPLIED of one of them while none was up, until the last
 * of them is removed. Not a gain: a REMOVED → APPLIED rebroadcast of a buff
 * that stayed up (`dropAuraRebroadcasts`; 7dc02282 r1: Tempest's buff, up
 * before the kicked Hex began, re-sent 0.5 s after the kick — codex
 * 85-tk-L9-T322-1 #2); an APPLIED while one of the buffs is up — the log
 * stating again a buff it already showed (a761a4b2 r1: Benediction's buff up
 * at 18.4 s, re-stated at 46.5 s with the priest's other auras, Benediction
 * itself kicked at 47.5 s; codex 85-tk-L9-T347-1 #1), or a second buff of a
 * spell that was on the bar already; and an APPLIED inside a batch that
 * re-states the unit after it was unseen (`isResyncBatchAt`: when the log
 * showed the buff again, not when it went up). A refresh or a dose is no
 * gain, and shows a buff up whose application the log does not have. The
 * one reading of the product's predicates and of scan5 `t322`.
 */
function overrideBuffGains(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  buffs: readonly string[],
): OverrideBuffGain[] {
  const gains: OverrideBuffGain[] = [];
  // the buffs that are up, and the stay they make — a gain, or null for one
  // whose start the log does not give
  const up = new Set<string>();
  let stay: OverrideBuffGain | null = null;
  for (const e of dropAuraRebroadcasts(
    (unit.auraEvents ?? []).filter(
      (a) => a.destUnitId === unit.id && buffs.includes(a.spellId ?? ""),
    ),
  )) {
    const t = e.logLine.timestamp;
    const buff = e.spellId ?? "";
    const event = e.logLine.event;
    if (event === LogEvent.SPELL_AURA_REMOVED) {
      if (!up.delete(buff) || up.size > 0) continue;
      if (stay) stay.to = t;
      stay = null;
    } else if (
      event === LogEvent.SPELL_AURA_APPLIED ||
      event === LogEvent.SPELL_AURA_REFRESH ||
      event === LogEvent.SPELL_AURA_APPLIED_DOSE
    ) {
      if (up.size === 0) {
        stay =
          event === LogEvent.SPELL_AURA_APPLIED && !isResyncBatchAt(unit, t)
            ? { from: t }
            : null;
        if (stay) gains.push(stay);
      }
      up.add(buff);
    }
  }
  return gains;
}

/**
 * When `unit` last gained one of `buffs` at or before `atMs`
 * (`overrideBuffGains`), whether or not that buff is still up at `atMs`.
 */
export function lastOverrideBuffAppliedMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  buffs: readonly string[],
  atMs: number,
): number | undefined {
  let last: number | undefined;
  for (const g of overrideBuffGains(unit, buffs))
    if (g.from <= atMs && (last === undefined || g.from > last)) last = g.from;
  return last;
}

/** a stretch of a lock in which a late override sat on the unit's bar */
export interface LateOverrideSpan {
  from: number;
  to: number;
}

/**
 * The stretches of one kick's lock, `[kick.atMs, lockEndMs)`, in which each
 * table spell was on the unit's bar through a buff gained after the kicked
 * cast began: from that buff's gain (`overrideBuffGains`: a re-sent or
 * re-stated buff is the same one) to its removal — the press that spends the
 * buff takes the spell off the bar again. Spell id → spans, only spells with
 * one. The reading `isLockLateOverrideCast` has for a cast, as intervals,
 * for the readers that ask whether the lock stopped the spell
 * (`intervalBlocksSpellAt`, pipeline T347).
 */
export function lateOverrideSpansInLock(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "castStartEvents"> &
    Partial<Pick<ICombatUnit, "spellCastEvents">>,
  kick: { atMs: number; interruptedSpellId: string },
  lockEndMs: number,
): Map<string, LateOverrideSpan[]> {
  const out = new Map<string, LateOverrideSpan[]>();
  if (!unit.auraEvents?.length) return out;
  let castFrom: number | undefined;
  for (const [spellId, buffs] of Object.entries(LOCK_LATE_OVERRIDE_BUFFS)) {
    const gains = overrideBuffGains(unit, buffs);
    if (gains.length === 0) continue;
    castFrom ??= kickedCastStartMs(unit, kick.interruptedSpellId, kick.atMs);
    const spans: LateOverrideSpan[] = [];
    for (const g of gains) {
      if (g.from < castFrom) continue;
      const from = Math.max(g.from, kick.atMs);
      // the removal's own millisecond is inside: the press that spends the
      // buff shares it, logged before or after the removal (fc0bed09 r1:
      // Void Shield's SUCCESS two rows before the REMOVED; codex
      // 85-tk-L9-T347-1 #4, 1b #7)
      const to = Math.min(g.to === undefined ? lockEndMs : g.to + 1, lockEndMs);
      if (to > from) spans.push({ from, to });
    }
    if (spans.length > 0)
      out.set(
        spellId,
        spans.sort((x, y) => x.from - y.from),
      );
  }
  return out;
}

/**
 * True when `spellId`, cast (or started) by `unit` at `castMs`, is a spell a
 * buff put on the button after the kicked cast began — a spell the kick's
 * lock does not hold (`lastOverrideBuffAppliedMs` against
 * `kickedCastStartMs`).
 */
export function isLockLateOverrideCast(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "castStartEvents"> &
    Partial<Pick<ICombatUnit, "spellCastEvents">>,
  spellId: string,
  castMs: number,
  kick: { atMs: number; interruptedSpellId: string },
): boolean {
  const buffs = LOCK_LATE_OVERRIDE_BUFFS[spellId];
  if (!buffs) return false;
  const last = lastOverrideBuffAppliedMs(unit, buffs, castMs);
  return (
    last !== undefined &&
    last >= kickedCastStartMs(unit, kick.interruptedSpellId, kick.atMs)
  );
}
