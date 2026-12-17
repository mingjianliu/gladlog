/**
 * The one "this unit used its PvP trinket" predicate (triage 2026-09-29
 * enemy-def F-E19 + res-readiness F-C15, G7-P2). Two log shapes:
 *
 *  - Gladiator's Medallion: a SPELL_CAST_SUCCESS of 336126 (the press), timed
 *    at its own self-aura's APPLIED when that is logged just before it;
 *  - Adaptation: no cast at all — the logged trigger is the self-aura
 *    283167 ("PvP Trinket", DB2 0.1 s, CD 120 s; observed), followed by the
 *    lockout debuff 336139. The product used to read Adaptation from
 *    SPELL_CAST_SUCCESS 195756, which occurs 0 times in the corpus (a dead
 *    id): 483f7433's Adaptation priest read "trinket up" through a 60 s
 *    lockout (283167 at 28.783, 336139 28.882 → 88.883).
 *
 * `readyAtMs` is when the trinket is back if the log says so — the matching
 * 336139 REMOVED for Adaptation, read from the log interval rather than a
 * constant (Game-Behaviour Rule: no DB2-checked constant yet); a lockout
 * still up at the round's end reads `Infinity`, and one REMOVED by its
 * holder's death (`removedInDeathTeardown`) before its DB2 length reads to
 * that length — the wipe is no return of the trinket (pipeline T278, 12.1.5
 * audit 15-fc0bed09 r0: 336139 up 3:00.37, REMOVED 3:24.843, UNIT_DIED 2 ms
 * later; "23s left" at 3:02 where ~58 s were, "PvP Trinket available" on
 * the [DEATH] line). Absent = the caller's cooldown constant applies (the
 * Medallion).
 *
 * Consumers: `ccTrinketAnalysis` (the [TRINKET] / [ENEMY TRINKET] lines and
 * every `pvpTrinketRemainingSecondsAt` reader), kill-attempt / kill-window
 * trinket state (`getTrinketStateAtTime`, `attributeFailure`), and
 * `spellOutcomeLines`' self-break test.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { spellEffectData } from "../data/spellEffectData";
import { unitMemo } from "./combatMemo";
import { hiddenAuraLifeMs, hiddenPressMs } from "./hiddenPress";
import { deathTeardownWindowsMs, removedInDeathTeardown } from "./unitDeath";

/** Gladiator's Medallion (active break-CC). */
export const MEDALLION_SPELL_ID = "336126";
/** Adaptation's logged trigger — a self-aura, no cast. */
export const ADAPTATION_TRIGGER_AURA_ID = "283167";
/** Adaptation's lockout debuff: its REMOVED is when the trinket is back. */
export const ADAPTATION_LOCKOUT_AURA_ID = "336139";

export interface IPvpTrinketUse {
  atMs: number;
  /** when it is usable again per the log; undefined = use the cooldown */
  readyAtMs?: number;
  kind: "medallion" | "adaptation";
}

/** How far before its SPELL_CAST_SUCCESS the Medallion's own 336126 aura
 * can be logged and still be that press's (fact3 D23 / D39, corpusFactScan
 * trinketOutOf): 605 new-season files, every 30th — all 6,017 casts have the
 * self-aura before them; gap p99 2 ms, 5 over 50 ms, max 150 ms. */
export const MEDALLION_AURA_BEFORE_CAST_MS = 300;

export function pvpTrinketUses(unit: ICombatUnit): IPvpTrinketUse[] {
  // once per unit object (combatMemo.ts): `ccRemovalCause` asks per control
  return unitMemo(unit, "pvpTrinketUses", () => pvpTrinketUsesUncached(unit));
}

/** `pvpTrinketUses` without the per-unit memo (the equality test reads both). */
export function pvpTrinketUsesUncached(unit: ICombatUnit): IPvpTrinketUse[] {
  const out: IPvpTrinketUse[] = [];
  // the press instant is its own aura's APPLIED — logged in the same ms as
  // the control it broke came off, the cast row up to 150 ms later
  // (3c1a9208 0:12: 85 ms; 8888b780 0:16: 72 ms — the break bound nothing)
  const medallionAuras = (unit.auraEvents ?? []).filter(
    (a) =>
      a.spellId === MEDALLION_SPELL_ID &&
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      a.srcUnitId === unit.id &&
      (a.destUnitId === undefined || a.destUnitId === unit.id),
  );
  const usedAura = new Set<(typeof medallionAuras)[number]>();
  for (const c of unit.spellCastEvents ?? []) {
    if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    if (c.spellId !== MEDALLION_SPELL_ID) continue;
    const castMs = c.logLine.timestamp;
    const aura = medallionAuras.find(
      (a) =>
        !usedAura.has(a) &&
        a.logLine.timestamp <= castMs &&
        castMs - a.logLine.timestamp <= MEDALLION_AURA_BEFORE_CAST_MS,
    );
    if (aura) usedAura.add(aura);
    out.push({
      atMs: aura ? aura.logLine.timestamp : castMs,
      kind: "medallion",
    });
  }
  const auras = (unit.auraEvents ?? []).filter(
    (a) => a.srcUnitId === unit.id || a.destUnitId === unit.id,
  );
  for (const a of auras) {
    if (a.spellId !== ADAPTATION_TRIGGER_AURA_ID) continue;
    if (a.logLine.event !== LogEvent.SPELL_AURA_APPLIED) continue;
    if (a.destUnitId !== undefined && a.destUnitId !== unit.id) continue;
    const t = a.logLine.timestamp;
    // the lockout this trigger started: the first 336139 APPLIED at or
    // after it (≤ 1 s), closed by its REMOVED
    const lockOn = auras.find(
      (x) =>
        x.spellId === ADAPTATION_LOCKOUT_AURA_ID &&
        x.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        x.logLine.timestamp >= t &&
        x.logLine.timestamp - t <= 1000,
    );
    let readyAtMs: number | undefined;
    if (lockOn) {
      const off = auras.find(
        (x) =>
          x.spellId === ADAPTATION_LOCKOUT_AURA_ID &&
          x.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
          x.logLine.timestamp >= lockOn.logLine.timestamp,
      );
      // the lockout's own length: DB2 SpellMisc 336139 DurationIndex 858 =
      // 60 s, no PvP index; every lockout that ran out in the audit ran 60.0
      const lenS = spellEffectData[ADAPTATION_LOCKOUT_AURA_ID]?.durationSeconds;
      const fullEndMs =
        lenS !== undefined ? lockOn.logLine.timestamp + lenS * 1000 : undefined;
      readyAtMs = !off
        ? Number.POSITIVE_INFINITY
        : fullEndMs !== undefined &&
            off.logLine.timestamp < fullEndMs &&
            removedInDeathTeardown(
              deathTeardownWindowsMs(unit),
              off.logLine.timestamp,
              fullEndMs,
            )
          ? fullEndMs
          : off.logLine.timestamp;
    }
    out.push({
      atMs: t,
      ...(readyAtMs !== undefined ? { readyAtMs } : {}),
      kind: "adaptation",
    });
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}

/**
 * The Medallion presses the unit made while unseen (log ms): no cast row,
 * its 336126 self-aura listed new in the batch that re-states the unit — the
 * shared cooldown ledger's own `hiddenPressMs`, so the trinket's readiness
 * and `unitCooldownEntry` read the same presses (GH #159 family 5, pipeline
 * T368; codex 85-tk-L10-T368-1 #1, ccada8e6 r0: the rogue's aura at 13.745 s
 * as it came out of stealth, no cast row; the CC analysis read Scatter Shot
 * at 38.042 s and three later controls "trinket available, unused").
 * Timed at the batch, the latest the press can have been: READINESS only —
 * the trinket readers add them as spends (`pvpTrinketRemainingSecondsAt`,
 * `getTrinketStateAtTime`). They are no `pvpTrinketUses`: every reader of
 * those dates a press (what it broke, the [TRINKET] line, a key moment),
 * which a batch instant cannot.
 */
export function medallionHiddenPressMs(
  unit: ICombatUnit,
  /** the round's start (ms): a batch before it is no press of this round —
   * the ledger's own bound (codex T368-1d #6: a resync at −3 s spent the
   * new round's trinket) */
  roundStartMs: number,
  /** the round's end (ms; `roundEndMs`): the reading's window end, the
   * ledger's own — a Medallion cast logged after a Solo Shuffle round's
   * ending death is no press of the round, and refuses no hidden press
   * inside it (pipeline T423, GH #242; codex 80-WSL-BWC-2 #3). Part of the
   * memo's key. */
  roundEndAtMs: number,
): number[] {
  return unitMemo(unit, `medallionHiddenPressMs|${roundEndAtMs}`, () =>
    hiddenPressMs(
      unit,
      MEDALLION_SPELL_ID,
      Number.NEGATIVE_INFINITY,
      roundEndAtMs,
    ),
  ).filter((ms) => ms >= roundStartMs);
}

/**
 * How long before its re-stated aura a hidden Medallion press can have been
 * (ms): the aura is re-listed while it runs, so within its life
 * (`hiddenAuraLifeMs`: 0.1 s + the lost-REMOVED slack) of the press. A
 * hidden press at `t` lies in [t − lead, t] — the ledger's `timedAtLatest`.
 * Pipeline T368 (codex -1b #2): a reading that claims the trinket SPENT
 * counts the press from `t` and has it back from `t − lead + cd`; one that
 * claims a lock-free READY counts it from `t − lead` and holds it to
 * `t + cd`.
 */
export function medallionHiddenPressLeadMs(): number {
  return hiddenAuraLifeMs(MEDALLION_SPELL_ID);
}

/**
 * Timed trinket locks overlap. The latest end of the locks counted at this
 * instant determines readiness. Use one clock for the query and its windows;
 * their start can differ from the timestamp used to calculate their end.
 */
export function trinketLockReadyAt<Row>(
  rows: readonly Row[],
  at: number,
  window: (row: Row) => { countFrom: number; readyAt: number } | undefined,
): number {
  let readyAt = -Infinity;
  for (const row of rows) {
    const lock = window(row);
    if (lock && lock.countFrom <= at) readyAt = Math.max(readyAt, lock.readyAt);
  }
  return readyAt;
}

/**
 * Seconds until a trinket with these uses is back at round second `atS`
 * (0 = ready). THE one "has this use happened yet, and is it back" rule for
 * `pvpTrinketRemainingSecondsAt` (timeline / death / peel lines) and the
 * kill-attempt trinket state (`getTrinketStateAtTime`). Two modes, chosen by
 * what the caller's line means: `renderGrid` — a use counts from the whole
 * second it prints at (PEEL OPTION / CC BOOKMARK, whose gate re-parses the
 * rendered second); exact time — the state at a raw instant (the kill
 * attempt's start, the [CC ON TEAM] note, the death line).
 */
export function trinketUseRemainingSeconds(
  uses: ReadonlyArray<{ atSeconds: number; readyAtSeconds?: number | null }>,
  cooldownSeconds: number,
  atS: number,
  renderGrid: boolean,
): number {
  const readyAt = trinketLockReadyAt(uses, atS, (use) => ({
    countFrom: renderGrid ? Math.floor(use.atSeconds) : use.atSeconds,
    readyAt: use.readyAtSeconds ?? use.atSeconds + cooldownSeconds,
  }));
  return Math.max(0, readyAt - atS);
}
