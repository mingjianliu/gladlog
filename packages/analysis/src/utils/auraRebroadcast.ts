import { type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { SHAPESHIFT_FORM_AURA_IDS } from "../data/shapeshiftFormsGenerated";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "./castRowLag";

/**
 * auraRebroadcast.ts -- the two row-level readings every aura consumer
 * filters through before pairing APPLIED / REMOVED: a re-broadcast pair is
 * one aura (`dropAuraRebroadcasts`), and a BROKEN line its REMOVED follows is
 * not the aura's end (`supersededAuraBreaks`). A leaf module (imports only
 * parser-compat and one generated data set) so `buffDuration.ts` can read them without the
 * buffDuration ↔ auraIntervals import cycle; `auraIntervals.ts` re-exports
 * them for its existing importers.
 */

/** The 50 ms SPELL_DISPEL ↔ SPELL_AURA_REMOVED pairing tolerance, shared by
 * every removal matcher (`dispelAnalysis.ts` B11, `auraEndFromLog`, the
 * stack walk in `buffDuration.ts`). */
export const ALLY_DISPEL_MATCH_TOLERANCE_S = 0.05;

/**
 * How far apart the REMOVED and the APPLIED of one re-broadcast can sit, in
 * the parsed (whole-millisecond) timestamps. The log writes four decimals, so
 * the two lines of one re-broadcast straddle a millisecond boundary about one
 * time in ten (f4da82c5: one Sleep Walk cast, REMOVED 10.1853 / APPLIED
 * 10.1863 — two `(0s)` CC lines and an extra DR step). Measured on the 60 raw
 * logs of the 2026-10-08 re-eval, REMOVED → APPLIED of one aura with no cast of
 * it in between, on players: 7,032 at 0 ms, 666 at 1 ms, 72 at 2–5 ms, then
 * 2,541 at 6–50 ms. Every CC among them is at 0 or 1 ms (Sleep Walk, Chaos
 * Nova, Void Nova, Oppressing Roar, Mighty Bash); the 2–5 ms band is poisons
 * and proc stacks re-applying, the band beyond it ground effects pulsing
 * (Consecration) — real ends and re-applications.
 */
export const AURA_REBROADCAST_GAP_MS = 1;

/**
 * Pipeline T417: the re-broadcast gap of a shapeshift form's own aura
 * (`SHAPESHIFT_FORM_AURA_IDS`, DB2 EffectAura 36). A form is re-sent while it
 * runs — Ancient of Lore 473909 around the druid's own presses of the form's
 * spells (Blossom Burst, Mass Blooming) — and the two lines can sit 2–3 ms
 * apart (352b7bd2 r5 / r6: a false `[BUFF FADED] … ended after 11.1 of 12s`
 * and a `(no press)` line). Measured on the raw 605 | 1215 logs, REMOVED →
 * APPLIED of one aura 2–5 ms apart: 683 | 550 pairs, of which form auras are
 * 4 | 0 (Ancient of Lore 3, Cat Form 1 — around an Incarnation: Avatar of
 * Ashamane press, the form never dropped); every other one is the band
 * above (poisons, proc stacks: real re-applications) and keeps
 * `AURA_REBROADCAST_GAP_MS`.
 */
export const FORM_AURA_REBROADCAST_GAP_MS = 5;

/** The REMOVED → APPLIED gap within which one aura's two lines are a
 * re-broadcast: `FORM_AURA_REBROADCAST_GAP_MS` for a shapeshift form's own
 * aura, `AURA_REBROADCAST_GAP_MS` for every other. The pairing sees aura rows
 * only, so a form re-pressed inside 5 ms reads as continuing for every
 * reader that relies on the pairing alone (`dropAuraRebroadcasts`). Where
 * casts are read, `castBacksReapplication` (T331) re-anchors a cast-backed
 * pair as a re-press only when the cast row names the aura's unit — and a
 * form's press does not: Ancient of Lore's SPELL_CAST_SUCCESS rows carry a
 * zero destination GUID (352b7bd2), so that re-anchoring never fires for it
 * either (codex 85-tk-L3-T417-1 #1, recorded). Corpus: form pairs 2–5 ms
 * apart with a cast of the form between, 0 | 0 on 605 | 1215 (T417; the
 * foreman's ruling 2026-11-30: not threading casts into the pairing). */
export function auraRebroadcastGapMs(
  spellId: string | null | undefined,
): number {
  return spellId && SHAPESHIFT_FORM_AURA_IDS.has(spellId)
    ? FORM_AURA_REBROADCAST_GAP_MS
    : AURA_REBROADCAST_GAP_MS;
}

/**
 * An aura the game RE-BROADCASTS — `SPELL_AURA_REMOVED` and then
 * `SPELL_AURA_APPLIED` of the same spell, source and target within
 * `AURA_REBROADCAST_GAP_MS` (a Dracthyr visage swap, leaving stealth, Sleep
 * Walk's two phases) — is one continuous aura, not an end and a new press.
 * Reliability rounds 2–3 (W2e / N6: d78f a second CC, 3306 "Obsidian Scales
 * ended early", ba44 one Ironbark rendered as two); FT-T08 widened "the same
 * millisecond" to the gap above. Returns the events with every such
 * REMOVED/APPLIED pair dropped, order preserved. The one predicate every aura
 * consumer filters through.
 */
export function dropAuraRebroadcasts<
  T extends {
    spellId?: string | null;
    srcUnitId?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(
  events: readonly T[],
  /** a REMOVED → APPLIED pair this says is a NEW application is kept (the
   * control path: a recast its source logged — fact1215 112-1) */
  isNewApplication?: (removed: T, applied: T) => boolean,
): T[] {
  const pairs = rebroadcastPairs(events, isNewApplication);
  if (pairs.length === 0) return [...events];
  const drop = new Set<T>();
  for (const [applied, removed] of pairs) {
    drop.add(applied);
    drop.add(removed);
  }
  return events.filter((a) => !drop.has(a));
}

/** The REMOVED → APPLIED pairs `dropAuraRebroadcasts` drops, each APPLIED
 * with its REMOVED, in log order: the one pairing, shared with
 * `withReapplicationRefreshes` (codex 85-tk-L8-T331-1 #3). */
function rebroadcastPairs<
  T extends {
    spellId?: string | null;
    srcUnitId?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(
  events: readonly T[],
  /** a REMOVED → APPLIED pair this says is a NEW application is kept (the
   * control path: a recast its source logged — fact1215 112-1) */
  isNewApplication?: (removed: T, applied: T) => boolean,
  gapOf = auraRebroadcastGapMs,
): Array<[applied: T, removed: T]> {
  const key = (a: T) =>
    `${a.spellId}|${a.srcUnitId ?? ""}|${a.destUnitId ?? ""}`;
  // A rebroadcast is a REMOVED FOLLOWED BY an APPLIED (log order). An APPLIED
  // then a REMOVED at the same ms is a duplicate application and then the
  // real end — codex review of batch 9: Ironbark applied at 10 s, a duplicate
  // APPLIED and its actual REMOVED at 14 s read as [10, 22].
  const pendingRemoved = new Map<string, T[]>();
  /** each paired APPLIED with its REMOVED, in log order — a list, not a
   * map: an APPLIED object passed twice pairs twice (codex
   * 85-tk-L8-T331-1b) */
  const pairs: Array<[T, T]> = [];
  for (const a of events) {
    if (!a.spellId) continue;
    const k = key(a);
    if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      pendingRemoved.set(k, [...(pendingRemoved.get(k) ?? []), a]);
    } else if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      // only a REMOVED no older than the gap is this APPLIED's other half.
      // One stamped AFTER this APPLIED (the log's timestamps step back now
      // and then) is not its half, but stays pending for the APPLIED that
      // follows it — codex post-hoc review of FT-T08 step 1.
      const pending = (pendingRemoved.get(k) ?? []).filter(
        (r) => a.timestamp - r.timestamp <= gapOf(a.spellId),
      );
      const at = pending.findIndex(
        (r) =>
          a.timestamp >= r.timestamp && !(isNewApplication?.(r, a) ?? false),
      );
      if (at >= 0) {
        pairs.push([a, pending[at]!]);
        pending.splice(at, 1);
      }
      pendingRemoved.set(k, pending);
    }
  }
  return pairs;
}

/**
 * pipeline T331: how far before a re-broadcast pair's APPLIED the source's
 * own cast of the aura (same id or same name) on that unit can be logged
 * for the pair to be that cast re-applying it. The game writes a DoT
 * pressed again on its own copy as REMOVED + APPLIED inside one
 * millisecond, with no REFRESH row (Garrote 833 of 834 | 331 of 331
 * re-presses with neither a stating row nor a miss, Wither 482 of 483 |
 * 471 of 473; jobs T331-1..3, 605 | 12.1.5).
 */
export const REAPPLY_CAST_LEAD_MS = 500;

/**
 * Pipeline T343: an aura another spell of its source re-applies — the keys
 * are the aura, the values that source's cast ids. The pair such a cast
 * leads is written like a re-press of the aura itself (REMOVED + APPLIED
 * inside one millisecond, no REFRESH row), on the cast's own target and on
 * the units around it, so the cast's target is not compared.
 *
 *  - Flame Shock 188389 ← Lava Lash 60103 (Molten Assault 334033: "Lava
 *    Lash will spread Flame Shock from your target to nearby targets";
 *    every source of the measured pairs holds it — a row cannot ask, and
 *    without the talent the press writes no pair). Fresh stretches whose
 *    last dropped pair has Lava Lash in the 0.5 s before, 605 | 1215
 *    (scan5/t290, job T343-5): 89 | 69, the cast 0–100 ms ahead; of those a
 *    closing row ended, on the first application's end 0 | 0, on pair +
 *    length + the pandemic share 20 | 11, on pair + length 0 | 2.
 *
 * Measured and NOT here (job T343-8, the split as corrected after codex
 * 85-tk-L8-T343-1 / -1b; the DB2 text names a re-application, the ends do
 * not gather on a full length from the pair — Game-Behaviour rule 7
 * patches upward on evidence only). Stretches by the producer's cast in
 * the 3 s before the last dropped pair or its hit beside it; ended on
 * pair + length, + the pandemic share, or every pair re-applying:
 * Voltaic Blaze 470057 (cast 0.4–0.6 s ahead) 221 | 280; 3 | 3.
 * Ascendance 114050 71 | 85; 2 | 0. Soul Fire 6353 → Wither 445474
 * 47 | 72; 0 | 0. Conflagrate 17962 with Roaring Blaze 1244310 → Wither
 * 177 | 156; 2 | 0. Tentacle Slam 1227280 → Vampiric Touch 34914 (cast
 * 0.9–1.3 s ahead) 410 | 242; 3 | 2 — and its pairs with no cast at all
 * (186 | 64; 1 | 2) end the same way. Many of these stretches do outlive
 * the first application's end (Voltaic Blaze: on it 3 | 4, ticking past
 * it with no closing row 91 | 105); where they end is not read here.
 */
export const REAPPLYING_CAST_IDS_BY_AURA: Readonly<
  Record<string, readonly string[]>
> = {
  "188389": ["60103"],
};

/**
 * Pipeline T540 (GH #251 item 7): an aura a HIT of its source re-applies —
 * no cast row leads the pair, the hit's own row stands beside it. The keys
 * are the aura, the values that source's hit ids.
 *
 *  - Rune of Lingering 1287663 (8 s) ← Rune of Unleashed Fire 1286970 and
 *    Rune of Void-Touched Orbs 1286716, on the unit they strike. Read on
 *    the raw rows (634eaf20 r3): every APPLIED and every native REFRESH of
 *    the rune has the source's 1286970 hit on that unit in its
 *    millisecond. The issue's count, 1,863 raw logs: 133 REMOVED → APPLIED
 *    pairs of one source on one unit, 117 with an Unleashed Fire hit or
 *    absorbed hit beside them, 8 with a Void-Touched Orbs hit (those 8
 *    also carry a native REFRESH), 8 with neither; one pair at 96.944 s
 *    with its hit at 96.945 s ticked to 103.948 s and closed at 104.954 s,
 *    8 s from the pair. A pair with no hit beside it stays one aura.
 *
 * `hitBacksReapplication` reads it; `withReapplicationRefreshes` applies
 * it for a caller that passes the hits (the interval builder does). Hand
 * list: registered in curatedIdRegistry.
 */
export const REAPPLYING_HIT_IDS_BY_AURA: Readonly<
  Record<string, readonly string[]>
> = {
  "1287663": ["1286970", "1286716"],
};

/** How far from a pair's APPLIED the hit that re-applied the aura is
 * logged, either side (`REAPPLYING_HIT_IDS_BY_AURA`; observed 0–1 ms). */
export const REAPPLY_HIT_PAIR_MS = 50;

/**
 * T540: is a re-broadcast pair's APPLIED a re-application by a hit — a
 * landed hit (SPELL_DAMAGE, or a SPELL_MISSED a shield ABSORBed) of a
 * `REAPPLYING_HIT_IDS_BY_AURA` spell from the aura's source on that unit
 * within `REAPPLY_HIT_PAIR_MS`. `hits` are that source's hit rows.
 */
export function hitBacksReapplication(
  applied: {
    spellId?: string | null;
    destUnitId?: string;
    timestamp: number;
  },
  hits:
    | ReadonlyArray<{
        spellId?: string | null;
        destUnitId?: string;
        missType?: string;
        logLine: { event: string; timestamp: number };
      }>
    | undefined,
): boolean {
  const ids = applied.spellId
    ? REAPPLYING_HIT_IDS_BY_AURA[applied.spellId]
    : undefined;
  if (!ids || !hits) return false;
  return hits.some(
    (h) =>
      !!h.spellId &&
      ids.includes(h.spellId) &&
      h.destUnitId === applied.destUnitId &&
      (h.logLine.event === LogEvent.SPELL_DAMAGE ||
        (h.logLine.event === LogEvent.SPELL_MISSED &&
          h.missType === "ABSORB")) &&
      Math.abs(h.logLine.timestamp - applied.timestamp) <= REAPPLY_HIT_PAIR_MS,
  );
}

/**
 * A unit's rows of what each source landed on it, as `hitsOf` for
 * `withReapplicationRefreshes`: one reading for the interval builder and
 * the duration scans that normalise the same rows (scan5/t290,
 * buffDurationScan, durationTalentScan — codex 85-tk-L13-T540-1 #4: without
 * the hits the scans kept a pair the builder reads as a refresh).
 */
export function landedHitsOn(unit: {
  damageIn?: ReadonlyArray<
    NonNullable<Parameters<typeof hitBacksReapplication>[1]>[number] & {
      srcUnitId?: string;
    }
  >;
  missesIn?: ReadonlyArray<
    NonNullable<Parameters<typeof hitBacksReapplication>[1]>[number] & {
      srcUnitId?: string;
    }
  >;
}): (
  srcUnitId: string | undefined,
) => Parameters<typeof hitBacksReapplication>[1] {
  return (src) =>
    src === undefined
      ? undefined
      : [...(unit.damageIn ?? []), ...(unit.missesIn ?? [])].filter(
          (h) => h.srcUnitId === src,
        );
}

/**
 * Pipeline T540 (GH #251 item 9): a DoT whose successful re-press on its
 * own copy can write no aura row at all — no REFRESH, no REMOVED + APPLIED
 * pair. Agony 980 at its stack cap: the issue's count has 2,569 of 5,490
 * same-target re-presses with no APPLIED / REFRESH beside them (98 of 149
 * on 61 local logs, t540Count), and of 66 clean stretches with a logged
 * close, 31 close on the re-press + 18 s + the carried share (± 0.18 s),
 * none on the length from the first application.
 *
 * Read narrowly: only for an end the log never showed, and only when the
 * source's ticks already ran past the cap from the run's last stating row
 * — then such a press inside the cap restarts the length
 * (the interval builder's `silentRepressCapS`), as a REFRESH row would have. A run with a logged
 * end, or one that stopped ticking inside its cap, reads as before. Hand
 * list: registered in curatedIdRegistry.
 */
export const SILENT_REPRESS_AURAS: ReadonlySet<string> = new Set(["980"]);

/** How near a re-press its aura row, or the row refusing it, is logged
 * (`SILENT_REPRESS_AURAS`): a press this close after the run's last stating
 * row is that row's own. */
export const SILENT_REPRESS_ROW_MS = 100;

/**
 * Pipeline T343: an aura that re-applies itself when it runs out — the pair
 * has no cast, and sits on the end of the copy it replaces. `lengthMs` is
 * the aura's length with no refresh behind it (asserted equal to
 * `buffFullDurationForCaster` in reapplicationRefresh.test.ts: this leaf
 * cannot import the duration model).
 *
 *  - Unstable Affliction 1259790 (Fatal Echoes 1260229: "When Unstable
 *    Affliction expires, it has a chance to reapply itself"; every source
 *    of the measured pairs holds it). Fresh stretches whose last dropped
 *    pair has no cast and lies within `EXPIRY_REAPPLY_TOLERANCE_MS` of
 *    anchor + 12 s, 605 | 1215 (job T343-5): 29 | 22; ended by a closing
 *    row on the first application's end 0 | 1, on pair + 12 s 8 | 9,
 *    between the two 7 | 3. "No cast" in those counts is no cast of the
 *    source at all in the 0.5 s before; the reading here is no cast of
 *    the aura (codex 85-tk-L8-T343-1 #5), which also takes the pairs on
 *    the end with another spell's cast before them — 15 | 7 stretches
 *    (Drain Soul, Dark Harvest, Haunt …; e47305ab), on the first
 *    application's end 0 | 0, on pair + 12 s 9 | 4: the end is what makes
 *    the pair, whatever was pressed beside it. A cast-less pair anywhere
 *    else in the copy (7 | 7) shows no restart and stays one aura.
 */
export const EXPIRY_REAPPLYING_AURAS: Readonly<
  Record<string, { lengthMs: number }>
> = {
  "1259790": { lengthMs: 12_000 },
};

/** How far from the end of the copy it replaces an `EXPIRY_REAPPLYING_AURAS`
 * pair can sit — scan5/t290 keys its "pair on the old end" split with
 * this constant. */
export const EXPIRY_REAPPLY_TOLERANCE_MS = 500;

function nearAuraExpiry(atMs: number, anchorMs: number, lengthMs: number) {
  return Math.abs(atMs - anchorMs - lengthMs) <= EXPIRY_REAPPLY_TOLERANCE_MS;
}

/**
 * GH #158: credit Fatal Echoes only on a tight T343 pair at a logged UA
 * cast's expiry. A cast anchor also covers multi-stack UA, whose REFRESH
 * and dose rows cannot date the individual stacks. Seed can apply UA to
 * a different target from its cast, so veto it regardless of cast target.
 */
export function fatalEchoExpiryReapplications(
  ownRows: readonly ISpellEvent[],
  ownCasts: readonly ISpellEvent[],
  auraId: string,
  seedId: string,
): number[] {
  const length = EXPIRY_REAPPLYING_AURAS[auraId]?.lengthMs;
  if (length === undefined) return [];
  const casts = ownCasts.filter(
    (e) =>
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      (e.spellId === auraId || e.spellId === seedId),
  );
  return rebroadcastPairs(
    ownRows.filter((e) => e.spellId === auraId && e.destUnitId),
    undefined,
    () => 25,
  )
    .filter(([a, removed]) => {
      const targetCasts = casts.filter((e) => e.destUnitId === a.destUnitId);
      return (
        !castBacksReapplication(a, targetCasts) &&
        !casts.some((e) => {
          const delta = a.timestamp - e.logLine.timestamp;
          return (
            (e.spellId === seedId || e.destUnitId === a.destUnitId) &&
            delta >= -50 &&
            delta <= REAPPLY_CAST_LEAD_MS
          );
        }) &&
        targetCasts.some(
          (e) =>
            e.spellId === auraId &&
            nearAuraExpiry(removed.timestamp, e.logLine.timestamp, length),
        )
      );
    })
    .map(([a]) => a.timestamp);
}

/**
 * pipeline T331: is a re-broadcast pair's APPLIED a re-application — a cast
 * of the aura (same id or same name) by its source on that unit, logged
 * before the APPLIED (on its millisecond, by line: codex 85-tk-L8-T331-1
 * #4) and at most `REAPPLY_CAST_LEAD_MS` before it. T343: so is a cast of
 * another spell that re-applies the aura (`REAPPLYING_CAST_IDS_BY_AURA`),
 * on any unit, under the same order and lead. `casts` are the source's
 * cast rows. One predicate for `withReapplicationRefreshes` and
 * scan5/t290's cast-backed pair counter (bundle B review 80-WSL-BWB-2 #7:
 * its own 500 ms comparison dropped the line order).
 */
export function castBacksReapplication(
  applied: {
    spellId?: string | null;
    spellName?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { lineIndex?: number };
  },
  casts:
    | ReadonlyArray<{
        spellId?: string | null;
        spellName?: string;
        destUnitId?: string;
        logLine: { event: string; timestamp: number; lineIndex?: number };
      }>
    | undefined,
): boolean {
  const a = applied;
  const others = a.spellId ? REAPPLYING_CAST_IDS_BY_AURA[a.spellId] : undefined;
  return (casts ?? []).some(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      ((c.destUnitId === a.destUnitId &&
        (c.spellId === a.spellId ||
          (!!a.spellName && c.spellName === a.spellName))) ||
        (!!c.spellId && !!others?.includes(c.spellId))) &&
      (c.logLine.timestamp < a.timestamp ||
        (c.logLine.timestamp === a.timestamp &&
          (c.logLine.lineIndex === undefined ||
            a.logLine.lineIndex === undefined ||
            c.logLine.lineIndex < a.logLine.lineIndex))) &&
      a.timestamp - c.logLine.timestamp <= REAPPLY_CAST_LEAD_MS,
  );
}

/**
 * pipeline T331 (user ruling 2026-11-28, scope Q): a re-broadcast pair
 * (`dropAuraRebroadcasts`) whose APPLIED has a cast of the aura by its
 * source on that unit in the `REAPPLY_CAST_LEAD_MS` before it is a
 * re-application, and the readers re-anchor there as on a REFRESH: the
 * pair becomes one REFRESH row (a copy of the APPLIED, its REMOVED
 * dropped). Every other pair stays for `dropAuraRebroadcasts` to drop.
 * Returns `events` itself when nothing changes. `castsOf` gives a source's
 * cast rows (undefined: unknown source, no pair re-anchors).
 *
 * T343: so is a pair another spell of the source led
 * (`castBacksReapplication`), and a cast-less pair of an aura that
 * re-applies itself on running out (`EXPIRY_REAPPLYING_AURAS`) when it sits
 * within `EXPIRY_REAPPLY_TOLERANCE_MS` of the end of a copy nothing has
 * refreshed: its APPLIED + the aura's length. A copy a REFRESH (or an
 * earlier re-application) re-anchored has an end this module cannot price,
 * and its pairs stay one aura.
 *
 * T540: so is a pair a hit of the source re-applied
 * (`hitBacksReapplication`), for a caller that passes `hitsOf`.
 */
export function withReapplicationRefreshes<
  T extends {
    spellId?: string | null;
    spellName?: string;
    srcUnitId?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string; timestamp?: number; lineIndex?: number };
  },
>(
  events: readonly T[],
  castsOf: (srcUnitId: string | undefined) =>
    | ReadonlyArray<{
        spellId?: string | null;
        spellName?: string;
        destUnitId?: string;
        logLine: { event: string; timestamp: number; lineIndex?: number };
      }>
    | undefined,
  /** a source's landed hit rows, for an aura a hit re-applies
   * (`hitBacksReapplication`, T540); absent: no pair re-anchors on a hit */
  hitsOf?: (
    srcUnitId: string | undefined,
  ) => Parameters<typeof hitBacksReapplication>[1],
): readonly T[] {
  const pairs = rebroadcastPairs(events);
  if (pairs.length === 0) return events;
  const removedOf = new Map<T, T>();
  const taken = new Set<T>();
  const unbacked: Array<[applied: T, removed: T]> = [];
  // T540: a pair of a hit-re-applied aura with no copy of that source open
  // before it (`hitsOf` given: the interval builder) — the copy's first
  // rows, or a pair after a logged close: its REMOVED closes nothing a
  // reader saw open, so the APPLIED is a visible application and stays.
  // Read off the rows in order, not once for the round (codex
  // 85-tk-L13-T540-1 #3: open 10–18 s, a pair at 22 s, closed 30 s read
  // [14, 30] — the pair, turned into a REFRESH with nothing open, backed
  // the run up across the close).
  const keyOf = (a: T) =>
    `${a.spellId}|${a.srcUnitId ?? ""}|${a.destUnitId ?? ""}`;
  const closesNothing = new Set<T>();
  if (hitsOf) {
    const openNow = new Map<string, boolean>();
    for (const a of events) {
      if (!a.spellId || !REAPPLYING_HIT_IDS_BY_AURA[a.spellId]) continue;
      const ev = a.logLine.event;
      if (ev === LogEvent.SPELL_AURA_REMOVED) {
        const hadOwn = !!openNow.get(keyOf(a));
        if (!hadOwn) closesNothing.add(a);
        openNow.set(keyOf(a), false);
        // a close the log wrote with no source closes the unit's one open
        // copy, whoever applied it — as the builder pairs it (codex
        // 85-tk-L13-T540-2 #2) — when it had no copy of its own to close
        // (85-tk-L13-T540-3 #2)
        if (!a.srcUnitId && !hadOwn) {
          const mine = `${a.spellId}|`;
          const open = [...openNow].filter(
            ([k, up]) =>
              up && k.startsWith(mine) && k.endsWith(`|${a.destUnitId ?? ""}`),
          );
          if (open.length === 1) openNow.set(open[0]![0], false);
        }
      } else if (
        ev === LogEvent.SPELL_AURA_APPLIED ||
        ev === LogEvent.SPELL_AURA_REFRESH
      )
        openNow.set(keyOf(a), true);
    }
  }
  // …and a hit backs the row of the aura nearest to it: one beside a native
  // REFRESH is that row's, not a plain pair's 45 ms on (#5)
  const hitsBacking = (a: T): Parameters<typeof hitBacksReapplication>[1] => {
    const stating = events.filter(
      (o) =>
        o !== a &&
        o.spellId === a.spellId &&
        o.srcUnitId === a.srcUnitId &&
        o.destUnitId === a.destUnitId &&
        (o.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          o.logLine.event === LogEvent.SPELL_AURA_REFRESH),
    );
    return hitsOf?.(a.srcUnitId)?.filter(
      (h) =>
        !stating.some(
          (o) =>
            // …a tie goes to the other row: a pair needs a hit of its own
            // (codex 85-tk-L13-T540-2 #3)
            Math.abs(o.timestamp - h.logLine.timestamp) <=
            Math.abs(a.timestamp - h.logLine.timestamp),
        ),
    );
  };
  let keptFirst = false;
  for (const [a, half] of pairs) {
    if (closesNothing.has(half)) {
      taken.add(half);
      keptFirst = true;
      continue;
    }
    if (
      !castBacksReapplication(a, castsOf(a.srcUnitId)) &&
      !(
        !!a.spellId &&
        !!REAPPLYING_HIT_IDS_BY_AURA[a.spellId] &&
        hitBacksReapplication(a, hitsBacking(a))
      )
    ) {
      if (a.spellId && EXPIRY_REAPPLYING_AURAS[a.spellId])
        unbacked.push([a, half]);
      continue;
    }
    taken.add(half);
    removedOf.set(a, half);
  }
  for (const [a, half] of expiryReapplications(events, pairs, unbacked, (a) =>
    castBacksReapplication(a, castsOf(a.srcUnitId)),
  )) {
    taken.add(half);
    removedOf.set(a, half);
  }
  if (removedOf.size === 0 && !keptFirst) return events;
  const out: T[] = [];
  for (const a of events) {
    if (taken.has(a)) continue;
    out.push(
      removedOf.has(a)
        ? {
            ...a,
            logLine: { ...a.logLine, event: LogEvent.SPELL_AURA_REFRESH },
          }
        : a,
    );
  }
  return out;
}

/** The `unbacked` pairs (cast-less, of an `EXPIRY_REAPPLYING_AURAS` aura)
 * that sit on the end of an unrefreshed copy: one walk of the rows in log
 * order, keeping per aura, source and unit the APPLIED nothing has
 * re-anchored since. */
function expiryReapplications<
  T extends {
    spellId?: string | null;
    srcUnitId?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(
  events: readonly T[],
  pairs: ReadonlyArray<[applied: T, removed: T]>,
  unbacked: ReadonlyArray<[applied: T, removed: T]>,
  castBacked: (applied: T) => boolean,
): Array<[applied: T, removed: T]> {
  if (unbacked.length === 0) return [];
  const halfOf = new Map<T, T>(unbacked);
  /** every row of a pair: a pair that is no re-application is one aura
   * running on, and moves no anchor */
  const paired = new Set<T>(pairs.flat());
  const key = (a: T) =>
    `${a.spellId}|${a.srcUnitId ?? ""}|${a.destUnitId ?? ""}`;
  /** the APPLIED a copy still runs from; `null`: on, re-anchored since —
   * an end this walk cannot price */
  const anchorMs = new Map<string, number | null>();
  const out: Array<[T, T]> = [];
  for (const a of events) {
    const length = a.spellId
      ? EXPIRY_REAPPLYING_AURAS[a.spellId]?.lengthMs
      : undefined;
    if (length === undefined) continue;
    const k = key(a);
    const half = halfOf.get(a);
    if (half) {
      const anchor = anchorMs.get(k);
      if (
        typeof anchor === "number" &&
        nearAuraExpiry(a.timestamp, anchor, length)
      ) {
        out.push([a, half]);
        anchorMs.set(k, null);
      }
      continue;
    }
    if (paired.has(a)) {
      // the APPLIED of a pair not in `unbacked` is cast-backed: it
      // re-anchors the copy as a REFRESH does
      if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED)
        anchorMs.set(k, null);
      continue;
    }
    if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      // an APPLIED of a copy still on with no cast behind it re-states the
      // copy and moves no anchor (codex 85-tk-L8-T343-1 #1: b0c45be2 r4,
      // re-stated at 147.116 s, the pair on the first APPLIED's end at
      // 148.167 s); with a cast it is a new copy whose REMOVED the log
      // lost (85-tk-L8-T343-1b)
      if (!anchorMs.has(k) || castBacked(a)) anchorMs.set(k, a.timestamp);
    } else if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED)
      anchorMs.delete(k);
    else if (
      // a REFRESH or a dose row re-anchors the copy (codex
      // 85-tk-L8-T343-1 #2: 43304c6d r4, an APPLIED_DOSE 2.4 s in)
      a.logLine.event === LogEvent.SPELL_AURA_REFRESH ||
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED_DOSE ||
      a.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE
    ) {
      if (anchorMs.has(k)) anchorMs.set(k, null);
    }
  }
  return out;
}

/**
 * How long after a `SPELL_AURA_BROKEN[_SPELL]` line the aura's own
 * `SPELL_AURA_REMOVED` can follow and still be that application's end.
 * Measured on the 60 raw logs of the 2026-10-08 re-eval, auras on players,
 * first BROKEN → REMOVED of the same aura (2,233 applications with a BROKEN
 * line): 1,597 within 1 ms and 313 more within 50 ms (a CC breaking — the
 * BROKEN line is the end, to within a frame), 27 within 250 ms, 296 between
 * 250 ms and 617 ms, none later. The late ones are three roots — Frost Nova
 * 122, Ice Nova 157997, the Water Elemental's Freeze 33395 — which log a
 * BROKEN_SPELL for each damaging hit (2.6 lines per application) and stay on
 * the target about half a second longer. 23 applications had a BROKEN and no
 * REMOVED before the aura's next APPLIED.
 */
export const AURA_BREAK_TO_REMOVED_MS = 1_000;

interface AuraBreakPairing {
  superseded: Set<unknown>;
  /** each REMOVED event → the BROKEN lines it superseded, in log order */
  before: Map<unknown, unknown[]>;
}
const auraBreakPairingCache = new WeakMap<object, AuraBreakPairing>();

function auraBreakPairing<
  T extends {
    spellId?: string | null;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(events: readonly T[]): AuraBreakPairing {
  const cached = auraBreakPairingCache.get(events);
  if (cached) return cached;
  const pending = new Map<string, T[]>();
  const pairing: AuraBreakPairing = {
    superseded: new Set(),
    before: new Map(),
  };
  for (const a of events) {
    if (!a.spellId) continue;
    const ev = a.logLine.event;
    const k = `${a.spellId}|${a.destUnitId ?? ""}`;
    if (
      ev === LogEvent.SPELL_AURA_BROKEN ||
      ev === LogEvent.SPELL_AURA_BROKEN_SPELL
    ) {
      pending.set(k, [...(pending.get(k) ?? []), a]);
    } else if (ev === LogEvent.SPELL_AURA_REMOVED) {
      const mine = (pending.get(k) ?? []).filter((b) => {
        const gap = a.timestamp - b.timestamp;
        return gap >= 0 && gap <= AURA_BREAK_TO_REMOVED_MS;
      });
      for (const b of mine) pairing.superseded.add(b);
      if (mine.length > 0) pairing.before.set(a, mine);
      pending.delete(k);
    } else if (ev === LogEvent.SPELL_AURA_APPLIED) {
      pending.delete(k);
    }
  }
  auraBreakPairingCache.set(events, pairing);
  return pairing;
}

/**
 * The BROKEN / BROKEN_SPELL events that are NOT their aura's end: the aura's
 * own REMOVED follows on the same unit within `AURA_BREAK_TO_REMOVED_MS`, with
 * no APPLIED of it in between. An aura ends at its REMOVED; a BROKEN line says
 * what broke it (FT-T08 step 2). A BROKEN with no REMOVED after it stays the
 * end — the log lost the REMOVED line.
 *
 * Keyed by spell and target only: a BROKEN line's source is the breaker, not
 * the aura's caster. Memoised on the events array (callers pass a unit's own
 * `auraEvents`, some once per window).
 */
export function supersededAuraBreaks<
  T extends {
    spellId?: string | null;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(events: readonly T[]): ReadonlySet<T> {
  return auraBreakPairing(events).superseded as ReadonlySet<T>;
}

/**
 * For a REMOVED event, the BROKEN / BROKEN_SPELL lines of the same aura on
 * the same unit that it superseded (`supersededAuraBreaks`), in log order —
 * what hit the aura before it ended. Empty when the aura simply ended. Tied
 * to that one REMOVED event: a reader that carries "this removal was a
 * break" over from the skipped BROKEN line reads it here, never from a flag
 * of its own (a per-spell flag leaks into the next application when a filter
 * drops the REMOVED it was meant for).
 */
export function auraBreaksBeforeRemoved<
  T extends {
    spellId?: string | null;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(events: readonly T[], removed: T): readonly T[] {
  return (auraBreakPairing(events).before.get(removed) ?? []) as T[];
}

/** `events` without the BROKEN lines that are not their aura's end
 * (`supersededAuraBreaks`) — for a reader that closes an aura on REMOVED /
 * BROKEN / BROKEN_SPELL. A reader that wants to know WHAT broke an aura
 * reads the unfiltered events. */
export function dropSupersededAuraBreaks<
  T extends {
    spellId?: string | null;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(events: readonly T[]): T[] {
  const superseded = supersededAuraBreaks(events);
  return superseded.size === 0
    ? [...events]
    : events.filter((a) => !superseded.has(a));
}

/**
 * Pipeline T397 (coordinator ruling 2026-11-30, X (i)): what a REMOVED of a
 * press's aura means for how long the press's effect lasted — one predicate
 * for the `[PRESS]` line's overlap reading (`offListPress.ts`, A1: does an
 * earlier press of it still run?) and the gate that measures the line
 * (`scan5/offListPress.ts` lastsBeyond / early end).
 *
 *  - `end`: the aura ended (no APPLIED of it from the same source re-states
 *    it within `auraRebroadcastGapMs` of the aura — a shapeshift form's own
 *    wider bound, T417 / codex 80-WSL-BWC-1 #10 — never stamped before the
 *    REMOVED).
 *  - `later-press`: a re-statement with a press of the spell by the presser
 *    around it — its cast row up to `REAPPLY_CAST_LEAD_MS` before the pair
 *    (T331's reading) or up to `AURA_BEFORE_CAST_ROW_MAX_MS` after it
 *    (12.1.5 writes a Between the Eyes press's rows 6 ms ahead of its
 *    SUCCESS): a later application laid on this one. The press's effect
 *    did not end; how long it would have run is not read off this run.
 *  - `same-aura`: a re-statement with no press around it (a Rewind
 *    re-stated 0.94 s in, 0f780baf r2): the same aura runs on.
 *
 * `rows` are the aura's rows from one source on one unit, in log order;
 * `k` indexes the REMOVED; `exceptCast` is the press being read (its own
 * cast is never "a later press").
 */
export type RestatedRemovalReading = "end" | "later-press" | "same-aura";
export function restatedRemovalReading(
  rows: ReadonlyArray<{
    spellId?: string | null;
    logLine: { event: string; timestamp: number };
  }>,
  k: number,
  presserCasts: ReadonlyArray<{
    spellId?: string;
    logLine: { event: string; timestamp: number };
  }>,
  pressSpellId: string,
  exceptCast?: object,
): RestatedRemovalReading {
  const removed = rows[k];
  const next = rows[k + 1];
  if (!removed || removed.logLine.event !== LogEvent.SPELL_AURA_REMOVED)
    return "end";
  const at = removed.logLine.timestamp;
  if (
    !next ||
    next.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
    next.logLine.timestamp < at ||
    next.logLine.timestamp - at > auraRebroadcastGapMs(removed.spellId)
  )
    return "end";
  return presserCasts.some(
    (c) =>
      c !== exceptCast &&
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.spellId === pressSpellId &&
      c.logLine.timestamp >= at - REAPPLY_CAST_LEAD_MS &&
      c.logLine.timestamp <= at + AURA_BEFORE_CAST_ROW_MAX_MS,
  )
    ? "later-press"
    : "same-aura";
}
