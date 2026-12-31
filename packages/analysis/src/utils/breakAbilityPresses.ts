/**
 * breakAbilityPresses.ts — the presses of CC-break abilities off a unit's own
 * rows. A module of its own: the kill-opportunity tier reads them too, and
 * `ccTrinketAnalysis.ts` (which re-exports them) loads half the analysis.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import {
  AURA_KEYED_BREAK_RACIALS,
  CC_BREAK_CAST_IDS,
} from "../data/ccBreakAbilities";
import { buffFullDurationForCaster } from "./buffDuration";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "./castRowLag";
import { unitMemo } from "./combatMemo";

/**
 * Every press of a CC-break ability other than the PvP trinket, in time order:
 * a logged cast of `CC_BREAK_CAST_IDS`, or — for the racials the game never
 * logs as a cast (Stoneform, Fireblood) — their buff going up on the player
 * (`AURA_KEYED_BREAK_RACIALS`). One reader for the break binding and the
 * trinket lock. (The kill-opportunity tier does not read the lock — ruling
 * P-b7, see `getTrinketStateAtTime`.)
 */
export function breakAbilityPresses(
  player: Pick<ICombatUnit, "id" | "spellCastEvents" | "auraEvents">,
): Array<{ ts: number; spellId: string }> {
  // once per unit object (combatMemo.ts): `ccRemovalCause` asks per control
  return unitMemo(player, "breakAbilityPresses", () =>
    breakAbilityPressesUncached(player),
  );
}

/** `breakAbilityPresses` without the per-unit memo (the equality test reads
 * both). */
export function breakAbilityPressesUncached(
  player: Pick<ICombatUnit, "id" | "spellCastEvents" | "auraEvents">,
): Array<{ ts: number; spellId: string }> {
  return breakAbilityPressEvidence(player).map(({ ts, spellId }) => ({
    ts,
    spellId,
  }));
}

/**
 * `breakAbilityPresses` with the instant the log first shows each press
 * (`seenMs`): the cast row for a cast-logged ability — its `ts` may be the
 * self-aura logged up to `AURA_BEFORE_CAST_ROW_MAX_MS` before that row, and
 * a reader that must not look past its query instant (the replay cooldown
 * reader, the opening probe) cannot count the press until the row exists —
 * and the buff's application for a racial logged only as a buff.
 *
 * `sinceMs` is the start of the span the reader counts presses in (its round
 * start). A buff row before it is not read at all, so a buff that went up
 * just before the span and is listed again inside it still gives the span
 * its one press — at the first row the span holds, at most the buff's own
 * duration after the real press. Without it the earlier row would be the
 * press, the re-listing none, and a reader that drops rows before its span
 * would see no press at all (codex 85-tk-advice-F5-2).
 */
export function breakAbilityPressEvidence(
  player: Pick<ICombatUnit, "id" | "spellCastEvents" | "auraEvents">,
  sinceMs = -Infinity,
): Array<{ ts: number; spellId: string; seenMs: number }> {
  const out: Array<{ ts: number; spellId: string; seenMs: number }> = [];
  // corpusFactScan trinketOutOf (2026-10-21): a press is timed at its own
  // self-aura when that is logged just before the cast row — the aura lands
  // in the ms the control came off, the row up to 150 ms later
  // (`AURA_BEFORE_CAST_ROW_MAX_MS`; 82-4 0:25: Will to Survive out of Axe
  // Toss bound nothing), as the Medallion is (`pvpTrinketUses`)
  const ownAuraMs = (spellId: string, castMs: number) =>
    (player.auraEvents ?? []).find(
      (a) =>
        a.spellId === spellId &&
        (a.logLine.event as string) === LogEvent.SPELL_AURA_APPLIED &&
        a.srcUnitId === player.id &&
        a.destUnitId === player.id &&
        a.logLine.timestamp <= castMs &&
        castMs - a.logLine.timestamp <= AURA_BEFORE_CAST_ROW_MAX_MS,
    )?.logLine.timestamp;
  for (const e of player.spellCastEvents ?? []) {
    if (e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    if (e.spellId && CC_BREAK_CAST_IDS.has(e.spellId))
      out.push({
        ts: ownAuraMs(e.spellId, e.logLine.timestamp) ?? e.logLine.timestamp,
        spellId: e.spellId,
        seenMs: e.logLine.timestamp,
      });
  }
  // A buff-keyed racial's APPLIED is a press only when the buff was not
  // already up: a resync batch lists a live buff again (APPLIED, no REMOVED
  // between), and that second row is not a second press — it moved the
  // trinket lock on by the gap between the two rows. "Up" is bounded by the
  // buff's own duration, so a lost REMOVED cannot hide the next press.
  const liveSince = new Map<string, number>();
  const ownBuffRows = (player.auraEvents ?? [])
    .filter(
      (a) =>
        !!a.spellId &&
        AURA_KEYED_BREAK_RACIALS[a.spellId] !== undefined &&
        a.destUnitId === player.id &&
        a.srcUnitId === player.id &&
        a.logLine.timestamp >= sinceMs,
    )
    .map((a, index) => ({ a, index }))
    .sort(
      (x, y) =>
        x.a.logLine.timestamp - y.a.logLine.timestamp || x.index - y.index,
    );
  for (const { a } of ownBuffRows) {
    const buffId = a.spellId!;
    const ms = a.logLine.timestamp;
    const event = a.logLine.event as string;
    if (event === LogEvent.SPELL_AURA_REMOVED) {
      liveSince.delete(buffId);
      continue;
    }
    if (event !== LogEvent.SPELL_AURA_APPLIED) continue;
    const since = liveSince.get(buffId);
    const lifeMs =
      (buffFullDurationForCaster(buffId, player as ICombatUnit, ms) ?? 0) *
      1000;
    if (since !== undefined && ms - since <= lifeMs) continue;
    liveSince.set(buffId, ms);
    out.push({
      ts: ms,
      spellId: AURA_KEYED_BREAK_RACIALS[buffId]!,
      seenMs: ms,
    });
  }
  return out.sort((x, y) => x.ts - y.ts);
}
