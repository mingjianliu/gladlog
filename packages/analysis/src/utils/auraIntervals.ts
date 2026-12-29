import { IAuraEvent, ICombatUnit, LogEvent, REVERSION_AURA_IDS } from "@gladlog/parser-compat";

// runtime-only use (inside buildAuraIntervals); drAnalysis → cooldowns →
// auraIntervals is a cycle, safe because no module-level code calls across it
import {
  castsOfEffectAura,
  isCastOrEffect,
  sourcePressedAuraNear,
  sourcePressOfApplied,
} from "../data/castEffectAuras";
import { analysisDataReady } from "../data/ensure";
import { CC_DURATION_TALENT_MODIFIERS } from "../data/spellEffectData";
import {
  dropAuraRebroadcasts,
  landedHitsOn,
  SILENT_REPRESS_AURAS,
  SILENT_REPRESS_ROW_MS,
  supersededAuraBreaks,
  withReapplicationRefreshes,
} from "./auraRebroadcast";
import {
  buffFullDurationForCaster,
  PANDEMIC_CARRY_SHARE,
} from "./buffDuration";
import type { CastParamCaster } from "./castParam";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "./castRowLag";
import { ccFullDurationForCaster } from "./ccDuration";
import {
  chargelessOwnAuraMs,
  isResyncBatchAt,
  lowerBound,
  relistedRunAt,
} from "./hiddenPress";
import { TOUCH_OF_KARMA_ABSORB_ID, TOUCH_OF_KARMA_ID } from "./karmaFeed";
import { reversionCritTail } from "./reversionCritTail";
import { roundEndMs } from "./roundEnd";
import { recordedPassiveRank } from "./talentOwnership";
import { getPlayerTalentedSpellInfo, talentsOf } from "./talents";

/**
 * auraIntervals.ts -- aura interval sets (phase 4 item 4, the WoWAnalyzer Auras
 * pattern).
 *
 * Pairs the aura event stream on a unit (applied/dose/refresh/removed/broken)
 * into intervals, for every consumer that asks "when was this buff up" --
 * uptime bars, point-in-time queries, and so on. Single-source predicate: the
 * pairing logic exists only here.
 *
 * 2026-07-25 production fix (user reported "dashed lines starting at 0s and
 * lasting several minutes"):
 *  1) Opens are keyed by spellId+srcUnitId -- with a single key, the second
 *     APPLIED of the same spell from two sources (two priests' shields /
 *     multiple rune instances) was swallowed and its REMOVED found no open
 *     segment, producing a phantom 0->removeT dashed line (user measured 2802
 *     orphaned REMOVEDs over 10 matches: 萦绕符文 x876, Frostbolt x190).
 *     Closing tries the exact key first, then falls back to any key of the same
 *     spell.
 *  2) SPELL_AURA_APPLIED_DOSE also opens a segment (the first event of a
 *     stacking aura can be a DOSE).
 *  3) Inferred boundaries are **capped by the official duration**
 *     (spellEffectData.durationSeconds, official data): inferredStart backs up
 *     at most D seconds and inferredEnd extends at most D seconds -- Frostbolt
 *     (8s) can be dashed for at most 8 seconds, while the "already up before
 *     the pull" semantics of long buffs like Power Word: Fortitude / arena
 *     preparation are unaffected. No official duration -> previous behavior.
 *
 * Normalization trace: the inferredStart / inferredEnd flags are unchanged; the
 * renderer draws them as dashed.
 *
 * BACKLOG #28 fix (2026-08-15, double-close race): a CLOSE event
 * (REMOVED/BROKEN/BROKEN_SPELL) that finds no open interval for its spellId
 * used to be read unconditionally as "already up before the pull, this match
 * only saw it fall off" and backdated a phantom interval by the official
 * duration. WoW's combat log frequently reports the SAME real aura drop
 * through more than one of these three events in immediate succession (e.g.
 * BROKEN_SPELL then REMOVED 1ms later, with an unrelated/inconsistent src on
 * the second one) — the first CLOSE correctly consumes the real open
 * interval, and the second then hit the fallback branch and fabricated a
 * second interval overlapping the real one (confirmed repro: match
 * 76ea5f90, Freezing Trap/3355, real [168.075, 173.421] vs phantom
 * [167.422, 173.422], both covering t=170). Fix: a CLOSE event that would
 * hit the fallback branch is instead treated as a redundant re-report of a
 * real drop (dropped, no interval emitted) when the same spellId had ANY
 * emitted CLOSE (real pairing or an earlier fallback) within
 * `DUPLICATE_CLOSE_WINDOW_S` of the current event — see
 * `lastCloseToSBySpellId` below. Threshold chosen from a corpus-wide gap
 * histogram (`auraDoubleCloseScan.ts`): true duplicate-report gaps cluster
 * far below 1s (log-adjacent events), while genuine independent falls of
 * the same spellId are seconds to minutes apart, so 1s has wide margin on
 * both sides without needing to be shaved closer to the observed cluster.
 */

export interface IAuraInterval {
  spellId: string;
  /** Consumers resolve the English name via getEnglishSpellName; this stores
   * the raw log text. */
  spellName: string;
  srcUnitName: string;
  srcUnitId?: string;
  fromS: number;
  toS: number;
  inferredStart: boolean;
  inferredEnd: boolean;
  /** With `inferredEnd`: the application the official-length cap was counted
   * from — the run's last APPLIED / REFRESH / DOSE the builder read as one
   * (`lastSeenS`), the later piece's when two pieces were joined
   * (`joinReappliedIntervals`). What a check of the cap measures from,
   * instead of re-reading the rows (T84, codex 85-tk-G-T84-1c: a scan that
   * re-derived it anchored a joined interval on its first piece). */
  capFromS?: number;
  /** With `capFromS`, when the source's ticks carried the end past the
   * official-length cap (pipeline T193): where that cap fell. The official
   * length is `(capToS ?? toS) − capFromS`. */
  capToS?: number;
  /** With `capToS`, when `toS` is a renewed cap the builder worked out (a
   * press the log wrote no REFRESH for, `SILENT_REPRESS_AURAS`) and lies
   * past the last thing the log showed of the run: that last tick or
   * re-statement. A reader of "it was seen up" stops here
   * (`auraRunCapOf`); absent, `toS` itself was seen. */
  seenToS?: number;
  /** Diagnostic for a Reversion life with an unlogged end. Its observed
   * periodic healing stops at `seenToS` and the separately modeled expiry
   * is `toS` here. Presence and purge readers keep using the interval's end. */
  reversionCritPrediction?: { toS: number; seenToS: number };
  /** With `inferredEnd`: every row the cap was anchored on in turn — the
   * run's opening row, then each REFRESH / APPLIED_DOSE that moved the
   * anchor (`capFromS` is the last; a falling stack moves nothing), the
   * later piece's appended when two pieces were joined. The run's cap
   * history: a reader asking whether the aura outlived the length it was
   * due to run (`auraSurelyUpEndMs`) reads it here instead of re-walking
   * the rows (pipeline T341, codex 80-WSL-BW57-9 #4). */
  anchorsS?: number[];
  /** With `anchorsS`: each anchor's cap — the anchor plus the length this
   * builder prices for it, the holder's rows and a refreshed copy's carried
   * share included (T290 / T344 / T345) — the last one `capFromS`'s, where
   * the run was capped. Absent when a length is unpriced. The one pricing a
   * reader of the cap history reads (`auraRunCapOf`; codex 80-WSL-BWB-1 #4:
   * 776c428b r6, Treant's Melt Armor carried 63.343 → 87.343 s here and
   * re-priced to 75.343 s there without the holder's rows) */
  anchorCapsS?: number[];
  /** With `inferredEnd`: the run's last falling stack (APPLIED_DOSE's
   * opposite, SPELL_AURA_REMOVED_DOSE) while it was open — the aura up at
   * that row, no fresh length (pipeline T341, codex 85-tk-L2-T341-1 #6) */
  doseLostS?: number;
  /** With `inferredStart`: the run's first row the log shows — the REFRESH
   * that opened it, or the lone close. `fromS` backs it up by the official
   * length, a guess; a reader asserting the aura up from the log reads it
   * from here (pipeline T341: "not before the log shows an aura", codex
   * 85-tk-L4-T340-3 #3). */
  seenFromS?: number;
  /** Same-caster Life Cocoon absorb before a visibility re-list. This is
   * the first evidence for the closed life, with no witnessed onset. */
  cocoonSeenBeforeRelistS?: number;
  /** The row that closed it (REMOVED / BROKEN), when one did: what was
   * logged in its millisecond BEFORE it happened under the aura (fact9 D2,
   * 03cba5ac 2:09: a Shadow Word: Madness tick under Time Dilation, logged
   * just before the removal). A removal that is the holder's death
   * teardown closes past the lethal hit (`auraCloseRow`).
   * `externalDamageForApplication` reads it. */
  toRow?: { ms: number; lineIndex: number };
}

/**
 * The closing row of an aura its `removed` row ends on `holder`: rows of
 * that millisecond logged before it happened under the aura (fact9 D2). One
 * exception, the death teardown (fact12 D31, f13566f0 r0 11:51:37.841): the
 * game strips the dying unit's auras FIRST and writes the hit that killed it
 * after them in the same millisecond — the Obsidian Scales copy's REMOVED,
 * twenty more removals, PARTY_KILL, then the Bladestorm SPELL_DAMAGE with
 * overkill. That blow landed under the aura, so a damage row on the holder
 * with overkill > 0 logged after the removal in its millisecond moves the
 * close past it. The one predicate of `buildAuraIntervals`' `toRow` and of
 * scan5 damageBasis's during-it windows.
 */
export function auraCloseRow(
  removed: { timestamp: number; lineIndex?: number },
  holder: {
    damageIn?: ReadonlyArray<{
      overkill?: number;
      logLine: { timestamp: number; lineIndex?: number };
    }>;
  },
): { ms: number; lineIndex: number } | undefined {
  const ix = removed.lineIndex;
  if (ix === undefined) return undefined;
  let close = ix;
  for (const d of holder.damageIn ?? []) {
    const li = d.logLine.lineIndex;
    if (
      (d.overkill ?? 0) > 0 &&
      d.logLine.timestamp === removed.timestamp &&
      li !== undefined &&
      li > close
    )
      close = li + 1;
  }
  return { ms: removed.timestamp, lineIndex: close };
}

/** `toRow` of an interval this row closes on `holder` */
function closeRowOf(
  a: { logLine: { timestamp: number; lineIndex?: number } },
  holder: Parameters<typeof auraCloseRow>[1],
): Pick<IAuraInterval, "toRow"> {
  const toRow = auraCloseRow(a.logLine, holder);
  return toRow ? { toRow } : {};
}

const CLOSE_EVENTS = new Set<string>([
  LogEvent.SPELL_AURA_REMOVED,
  LogEvent.SPELL_AURA_BROKEN,
  LogEvent.SPELL_AURA_BROKEN_SPELL,
]);
/** Does this row end an aura's life — the interval builder's own closing
 * set, for every reader that pairs rows itself (the offensive occurrences,
 * `hasOffensiveSpellActive`). A BROKEN row its
 * aura's own REMOVED follows is dropped before pairing
 * (`supersededAuraBreaks`). */
export function isAuraCloseEvent(event: string): boolean {
  return CLOSE_EVENTS.has(event);
}

const OPEN_EVENTS = new Set<string>([
  LogEvent.SPELL_AURA_APPLIED,
  "SPELL_AURA_APPLIED_DOSE",
]);

/** Heal-over-time auras whose own periodic heals, same source onto the same
 * holder, are a lower bound on an end the log does not record (GH #238):
 * Reversion and Echo's copy (1448a0f01: 9/9 → 0/9 ends before the last tick),
 * Regrowth (pipeline T533, #238-b: 11/11 → 0/11 on Codex's 17-candidate
 * replay). */
export const PERIODIC_HEAL_LOWER_BOUND_IDS: ReadonlySet<string> = new Set([
  ...REVERSION_AURA_IDS,
  "8936", // Regrowth
  "139", // Renew (#271 J)
]);

export const HOLY_FIRE_AURA_ID = "14914";
export const EMPYREAL_BLAZE_TALENT_ID = "372616";

export function hasEmpyrealBlaze(
  caster: Parameters<typeof buffFullDurationForCaster>[1],
): boolean {
  if (!caster) return false;
  const talents = talentsOf(caster);
  return (
    !!talents &&
    (getPlayerTalentedSpellInfo(Number(caster.spec), talents)?.has(
      EMPYREAL_BLAZE_TALENT_ID,
    ) ??
      false)
  );
}

/**
 * Pipeline T532 (GH #238 items 1, 13): a self aura whose effect the log goes
 * on showing after the official-length cap of an end it never logged. The
 * holder's own rows are a LOWER bound on that end, as a source's ticks are
 * (T193); the next application still gets the re-statement checks.
 *  - Volley 260243 (6 s; Ranger's Finesse lengthens it, unpriced): the
 *    hunter's own pulse damage 260247.
 *  - Duplicate 1259171 (20 s; its extensions are unpriced): a successful
 *    cast by the creature this application's SPELL_SUMMON row named.
 * Measured against runs with a LOGGED end (64 local logs, t532Count): a
 * Volley pulse came more than 0.3 s after its REMOVED in 6 of 391 runs, a
 * creature's cast in 8 of 57 (0.4–3.2 s after) — the effect can outlive the
 * marker by that much, so the bound is evidence, not proof, and the
 * interval keeps `inferredEnd`.
 * Hand list: registered in curatedIdRegistry.
 */
export const OWN_EFFECT_END_EVIDENCE: Readonly<
  Record<string, { ownDamageIds?: readonly string[]; summonCasts?: true }>
> = {
  "260243": { ownDamageIds: ["260247"] },
  "1259171": { summonCasts: true },
};

/** How close to an application its SPELL_SUMMON row (`summonCasts`) and its
 * granting cast (`GRANTED_AURA_BUDGETS`) are logged, either side. */
export const APPLICATION_ROW_PAIR_MS = 150;

/**
 * Pipeline T532 (GH #238 item 6): an aura another press of its holder
 * grants for that press's own length. Incarnation: Chosen of Elune (20 s)
 * puts both Eclipses (15 s as their own button) up for as long as it runs,
 * so an Eclipse listed again by a re-stating batch 15–20 s after the
 * Incarnation cast is the run under way, not a new one (7bf8753a r2:
 * Incarnation and both Eclipses 20.973 s, all three listed again 39.196 s,
 * all three removed 40.970 s — the Eclipses read 20.973–35.973 s, then
 * 39.196–40.970 s). The budget only admits a re-statement: an Eclipse that
 * is not listed again still ends at its own length (an Incarnation can end
 * early). Aura id → the casts that grant it, each priced at its own
 * official length (Celestial Alignment 383410 is 15 s, not Incarnation's
 * 20), and the aura's own buttons: the generated cast → aura table has no
 * pair for them (Solar Eclipse 1233346 → 48517, Lunar Eclipse 1233272 →
 * 48518), and a press of one beside the row is a new run. Hand list:
 * registered in curatedIdRegistry.
 */
export const GRANTED_AURA_BUDGETS: Readonly<
  Record<string, { castIds: readonly string[]; ownPressIds: readonly string[] }>
> = {
  "48517": {
    castIds: ["102560", "390414", "383410"],
    ownPressIds: ["1233346"],
  },
  "48518": {
    castIds: ["102560", "390414", "383410"],
    ownPressIds: ["1233272"],
  },
};

/**
 * `GRANTED_AURA_BUDGETS`: is an APPLIED of `auraId` at `atMs`, past its own
 * length from the open run's anchor `anchorMs`, that run listed again —
 * the source cast a granting spell within `APPLICATION_ROW_PAIR_MS` of the
 * anchor, the row lies inside that spell's own official length from it, it
 * sits in a re-stating batch, and the source pressed none of the aura's own
 * buttons within `APPLICATION_ROW_PAIR_MS` of the row. The one reading for the builder and
 * `appliedRestatesRun`.
 */
export function grantedBudgetRestatement(
  pressRows: ReadonlyArray<{
    spellId?: string | null;
    logLine: { timestamp: number };
  }>,
  auraId: string,
  atMs: number,
  anchorMs: number,
  inResyncBatch: () => boolean,
): boolean {
  const grant = GRANTED_AURA_BUDGETS[auraId];
  if (!grant) return false;
  if (
    pressRows.some(
      (c) =>
        !!c.spellId &&
        grant.ownPressIds.includes(c.spellId) &&
        Math.abs(c.logLine.timestamp - atMs) <= APPLICATION_ROW_PAIR_MS,
    )
  )
    return false;
  // the longest of the granting spells cast beside the anchor
  const budgetS = Math.max(
    0,
    ...pressRows
      .filter(
        (c) =>
          !!c.spellId &&
          grant.castIds.includes(c.spellId) &&
          Math.abs(c.logLine.timestamp - anchorMs) <= APPLICATION_ROW_PAIR_MS,
      )
      .map((c) => officialDurationS(c.spellId!, undefined) ?? 0),
  );
  if (budgetS === 0 || atMs > anchorMs + budgetS * 1000) return false;
  return inResyncBatch();
}

/**
 * Official aura duration in seconds AS CAST BY `caster`; no data -> null (no
 * cap). Single predicate (`buffFullDurationForCaster`, 2026-09-06) so the
 * override layer and the caster's talent ranks reach this cap too.
 *
 * This cap is not a rare path: measured over the 227-file log archive, **11.0 %
 * of all applications of the currently-registered ids never produce a
 * SPELL_AURA_REMOVED** (91,045 applications, 9,986 unclosed) — Shadow Word:
 * Pain 13.7 %, Deep Wounds 11.3 %, Tiger's Fury 16.9 %. Every one of those
 * intervals is closed by this number, so a caster whose talents lengthen the
 * aura had it truncated (SW:P capped at 16 s instead of 20 s on 4,162
 * intervals). Passing no `castersById` keeps the previous no-caster answer.
 */
export function officialDurationS(
  spellId: string,
  caster: Parameters<typeof buffFullDurationForCaster>[1],
  /** The cap's anchor time — lets a cast-parameter aura (empower level, combo
   * points; GH #65 item 1) be priced by the cast that produced it. */
  atMs?: number,
  /** the unit the aura is on and its rows, so a self-only, per-hit or per-crit talent
   * (Painful Punishment, Haunting Shadows, Burn to Ash) prices this
   * application (`buffFullDurationForCaster`'s `onUnitId` / `onUnitAuras`;
   * pipeline T290, coordinator 2026-11-28: the builder's cap passes them) */
  onUnit?: {
    onUnitId: string;
    onUnitAuras?: ICombatUnit["auraEvents"];
    /** a refreshed copy's carried-over seconds, for the per-hit walk only */
    carriedSeconds?: number;
  },
): number | null {
  // A CC aura is priced by the CC predicate (its talent table —
  // Boneshaker, Resonant Voice, Tar-Coated Bindings — lives there, and the
  // buff predicate never reads it); talent impact audit 2026-09-26.
  const d = CC_DURATION_TALENT_MODIFIERS[spellId]
    ? ccFullDurationForCaster(spellId, caster)
    : buffFullDurationForCaster(spellId, caster, atMs, onUnit);
  return typeof d === "number" && d > 0 ? d : null;
}

/** BACKLOG #28: a CLOSE event for a spellId with no open interval, arriving
 * within this many seconds of the most recently emitted CLOSE for the same
 * spellId (any source), is a redundant re-report of that same real drop, not
 * a second occurrence — see the module header for the corpus-measured
 * justification. */
export const DUPLICATE_CLOSE_WINDOW_S = 1;

/**
 * Interval set for every aura on this unit (dest = this unit), sorted by
 * ascending fromS.
 */
export {
  AURA_BREAK_TO_REMOVED_MS,
  AURA_REBROADCAST_GAP_MS,
  auraBreaksBeforeRemoved,
  auraRebroadcastGapMs,
  dropAuraRebroadcasts,
  dropSupersededAuraBreaks,
  FORM_AURA_REBROADCAST_GAP_MS,
  supersededAuraBreaks,
} from "./auraRebroadcast";

/** @internal The reading itself; exported for test/auraIntervalsMemo.test.ts,
 * which holds the memoised `buildAuraIntervals` to it. Product code calls
 * `buildAuraIntervals`. */
/** fact9 D19 / codex 20-F24-13 #1: how far an aura's REMOVED may sit from
 * its press + official length and still show it went up at that press. */
export const RESTATED_END_TOLERANCE_MS = 250;

type SpellRows = ReadonlyArray<{
  spellId?: string | null;
  logLine: { timestamp: number };
}>;
type AuraRows = NonNullable<ICombatUnit["auraEvents"]>;

/** Performance only (2026-11-03 first-paint regression, with
 * `isResyncBatchAt`): `restatedAuraWasUp` scanned the holder's whole
 * damage / heal / absorb / aura streams for every re-stated APPLIED. These
 * index them once per array (rebuilt when its length changes);
 * `test/restatedIndex.test.ts` holds the indexed reading to
 * the plain scan. */
const spellRowMsCache = new WeakMap<
  object,
  { len: number; bySpell: Map<string, number[]> }
>();
function spellRowMs(rows: SpellRows): Map<string, number[]> {
  const hit = spellRowMsCache.get(rows);
  if (hit && hit.len === rows.length) return hit.bySpell;
  const bySpell = new Map<string, number[]>();
  for (const x of rows) {
    if (!x.spellId || !Number.isFinite(x.logLine.timestamp)) continue;
    let at = bySpell.get(x.spellId);
    if (!at) bySpell.set(x.spellId, (at = []));
    at.push(x.logLine.timestamp);
  }
  for (const at of bySpell.values()) at.sort((a, b) => a - b);
  spellRowMsCache.set(rows, { len: rows.length, bySpell });
  return bySpell;
}
const removedRowsCache = new WeakMap<
  object,
  { len: number; bySpell: Map<string, AuraRows> }
>();
function removedRowsBySpell(rows: AuraRows): Map<string, AuraRows> {
  const hit = removedRowsCache.get(rows);
  if (hit && hit.len === rows.length) return hit.bySpell;
  const bySpell = new Map<string, AuraRows>();
  for (const x of rows) {
    if (!x.spellId || x.logLine.event !== LogEvent.SPELL_AURA_REMOVED) continue;
    let list = bySpell.get(x.spellId);
    if (!list) bySpell.set(x.spellId, (list = []));
    list.push(x);
  }
  removedRowsCache.set(rows, { len: rows.length, bySpell });
  return bySpell;
}

/**
 * Pipeline T276: is an APPLIED row of the holder's own cooldown aura a
 * re-stating batch row the holder had no charge to press
 * (`chargelessOwnAuraMs`, the hidden-press module's reading, whose
 * `relistedRunAt` reads it as the run under way for the timeline) — the run
 * under way listed again, not a new run? 1215 a9c2deb9 r2: Malevolence
 * pressed 36.168 s, listed again 58.655 s with no charge, REMOVED 88.183 s
 * (codex 85-tk-L2-T276-3 #1). `holder` must carry its whole aura stream; the
 * charge is decided by the cooldown that owns the aura (codex 80-WSL-BWC-1
 * #6). Per aura id, computed on first need. The one reading for the interval
 * builder and the eval's clean aura runs (`builderNewApplication`, T435).
 */
export function chargelessRestatementReader(
  holder: Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "actionOut">>,
  /** where the no-charge reading stops (the builder: `chargelessReadEndMs`,
   * T423); a reader with no round passes nothing */
  readEndMs = Infinity,
): (a: {
  spellId?: string | null;
  srcUnitId?: string;
  timestamp: number;
}) => boolean {
  const byAuraId = new Map<string, Set<number>>();
  return (a) => {
    if (!a.spellId || a.srcUnitId !== holder.id) return false;
    let at = byAuraId.get(a.spellId);
    if (!at) {
      at = new Set(
        chargelessOwnAuraMs(holder, a.spellId, -Infinity, readEndMs),
      );
      byAuraId.set(a.spellId, at);
    }
    return at.has(a.timestamp);
  };
}

/**
 * Does the log show a re-stated aura up before its batch, from the press at
 * `pressMs`? Either a row of the aura's own spell on the holder between the
 * press and the batch — a hit its shield absorbed, a heal or a tick of it
 * (Life Cocoon absorbing a hit at 87.02 before the batch at 87.45) — or its
 * REMOVED at the press plus its official length (`d` s, within
 * `RESTATED_END_TOLERANCE_MS`: an Obsidian Scales copy re-stated 0.36 s
 * late, REMOVED 12.0 s after the press). A projectile's control lands after
 * its travel and shows neither.
 */
export function restatedAuraWasUp(
  unit: Pick<ICombatUnit, "absorbsIn" | "healIn" | "damageIn" | "auraEvents">,
  applied: { spellId?: string; srcUnitId: string; timestamp: number },
  pressMs: number,
  d: number,
): boolean {
  const id = applied.spellId;
  if (!id) return false;
  // a row of the spell in [pressMs, applied)
  const between = (ms: number) => ms >= pressMs && ms < applied.timestamp;
  // the index holds finite instants only, and between finite bounds no
  // other row can pass; non-finite bounds read the plain scan (codex
  // 20-F24-17 #2)
  const finite = Number.isFinite(pressMs) && Number.isFinite(applied.timestamp);
  const rowBetween = (rows: SpellRows | undefined) => {
    if (!rows) return false;
    if (!finite)
      return rows.some((x) => x.spellId === id && between(x.logLine.timestamp));
    const at = spellRowMs(rows).get(id);
    if (!at) return false;
    const i = lowerBound(at, pressMs);
    return i < at.length && between(at[i]!);
  };
  if (
    rowBetween(unit.absorbsIn) ||
    rowBetween(unit.healIn) ||
    rowBetween(unit.damageIn)
  )
    return true;
  // the first such REMOVED in stream order, as `find` read it
  const removed = (
    unit.auraEvents ? removedRowsBySpell(unit.auraEvents).get(id) : undefined
  )?.find(
    (x) =>
      x.srcUnitId === applied.srcUnitId &&
      x.logLine.timestamp > applied.timestamp,
  );
  return (
    !!removed &&
    Math.abs(removed.logLine.timestamp - pressMs - d * 1000) <=
      RESTATED_END_TOLERANCE_MS
  );
}

/** Where the builder's no-charge reading stops: the round's end
 * (`roundEndMs`) when `combat` is the round itself (it carries its units — a
 * Solo Shuffle round's ending death), else no bound: a reader's own start /
 * end span knows no round end (as `auraOffensiveOccurrences` reads its
 * bounds). Part of `buildAuraIntervals`' cache key. */
function chargelessReadEndMs(combat: {
  endTime: number;
  units?: Readonly<Record<string, ICombatUnit>>;
}): number {
  return combat.units !== undefined ? roundEndMs(combat) : Infinity;
}

/**
 * A missing removal can leave a fully spent shield up for its nominal
 * lifetime. Only use a fixed pool with a witnessed opening balance. The
 * amount field of an arbitrary buff need not be an absorb pool. A second
 * application, restatement, ambiguous ordering or overdraw voids the proof.
 */
export function exhaustedShieldMs(
  unit: ICombatUnit,
  stream: ICombatUnit["auraEvents"],
  id: string,
  source: string,
  fromMs: number,
  endMs: number,
): number | undefined {
  // 展开视界的两种复制盾。其他护盾可能补量、叠层或共享池。
  if (id !== "1300008" && id !== "1300009") return;
  const rows = stream.filter((a) =>
    a.spellId === id && a.logLine.timestamp >= fromMs && a.logLine.timestamp <= endMs,
  );
  const [gain] = rows;
  if (
    rows.length !== 1 || !gain || gain.srcUnitId !== source ||
    gain.destUnitId !== unit.id || gain.auraType !== "BUFF" ||
    gain.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
    gain.logLine.timestamp !== fromMs || gain.timestamp !== fromMs ||
    isResyncBatchAt({ id: unit.id, auraEvents: stream }, fromMs)
  ) return;
  let remaining = gain.amount;
  let line = gain.logLine.lineIndex;
  if (remaining == null || !Number.isSafeInteger(remaining) || remaining <= 0 ||
    line == null || !Number.isSafeInteger(line) || line < 0) return;
  let at = fromMs;
  for (const hit of unit.absorbsIn ?? []) {
    const ms = hit.logLine.timestamp;
    if (ms < fromMs || ms > endMs || (hit.shieldSpellId ?? hit.spellId) !== id) continue;
    const n = hit.logLine.lineIndex;
    if (
      hit.srcUnitId !== source || hit.destUnitId !== unit.id ||
      hit.logLine.event !== LogEvent.SPELL_ABSORBED ||
      ms !== hit.timestamp || ms <= at || n == null || !Number.isSafeInteger(n) || n <= line ||
      !Number.isSafeInteger(hit.absorbedAmount) || hit.absorbedAmount <= 0 ||
      hit.absorbedAmount > remaining
    ) return;
    remaining -= hit.absorbedAmount;
    at = ms;
    line = n;
  }
  return remaining === 0 ? at : undefined;
}

export function buildAuraIntervalsUncached(
  unit: ICombatUnit,
  combat: {
    startTime: number;
    endTime: number;
    /** When the combat carries its units (every AtomicArenaCombat does) and
     * no `castersById` is passed, the aura's source is looked up here. */
    units?: Readonly<Record<string, ICombatUnit>>;
  },
  /**
   * Optional unitId → unit lookup for the aura's SOURCE, used only to price
   * talent-lengthened durations at the cap above. Omitted, it is built from
   * `combat.units` (talent impact audit 2026-09-26: 13 callers passed none,
   * so Ironbark capped at 12 s instead of 16, Overpowered Barrier at 60
   * instead of 4); with neither, every cap is the no-caster duration.
   */
  castersById?: ReadonlyMap<
    string,
    Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> & CastParamCaster
  >,
  /** the holder's WHOLE aura stream, when `unit.auraEvents` is a filtered
   * one: the re-stating batch test (`isResyncBatchAt`) counts every APPLIED
   * on the holder (codex 20-F24-13 #2: an offensive-aura or DoT stream
   * holds too few rows to see a batch, and the two readers disagreed) */
  resyncRows?: ICombatUnit["auraEvents"],
  /** Optional record of the APPLIED rows kept on their existing run. */
  restatedRows = new Set<ICombatUnit["auraEvents"][number]>(),
): IAuraInterval[] {
  const casters =
    castersById ??
    (combat.units
      ? new Map(Object.values(combat.units).map((u) => [u.id, u]))
      : undefined);
  const casterOf = (srcUnitId: string | undefined) =>
    srcUnitId ? casters?.get(srcUnitId) : undefined;
  // the cap prices the application on this unit: a per-hit talent's walk
  // (Penance bolts, Shadowy Apparitions) reads the unit's own rows (T290)
  const onUnit = {
    onUnitId: unit.id,
    onUnitAuras: unit.auraEvents,
    // the caster's copies on other units (T345: Dawnlight's targetless
    // charge spends and Endless Gleam's multi-strike): the round's units,
    // else the caster map (codex 85-tk-L8-T345-1 #2: the timeline passed
    // only a player map, and a sole copy's targetless spend read 8 s
    // there). The units come first: a player map misses a pet's copy, and
    // 87 of 2,223 Dawnlight applications on 1215 land on a pet or creature
    // (85-tk-L8-T345-1b)
    allUnits: combat.units
      ? Object.values(combat.units)
      : casters
        ? [...casters.values()]
        : undefined,
  };
  // the APPLIED rows this builder accepted as a re-statement of an open run
  // are no end of that run's walk either (codex 85-tk-L8-T290-1c #1:
  // 06865b18, Shadow Word: Pain re-stated at 153.402 s stopped the walk
  // before Penance bolts at 161.154 / 161.748 s — 20 s read, 23 s lived)
  let walkRows = { size: 0, rows: unit.auraEvents };
  const onUnitAt = () => {
    if (walkRows.size !== restatedRows.size)
      walkRows = {
        size: restatedRows.size,
        rows: unit.auraEvents.filter((r) => !restatedRows.has(r)),
      };
    return walkRows.size === 0
      ? onUnit
      : { ...onUnit, onUnitAuras: walkRows.rows };
  };
  /** the unit options for an open run's cap: a run anchored on a REFRESH
   * walks its per-hit talent on base + the pandemic share, as scan5/t290
   * does (codex 85-tk-L8-T290-1b #2: a bolt 19 s into a refreshed 16 s
   * Shadow Word: Pain is inside it); the share is not in the answer */
  const onUnitOf = (
    id: string,
    o: Pick<Open, "lastSeenS" | "refreshed">,
    srcUnitId: string | undefined,
  ) => {
    const onUnit = onUnitAt();
    if (!o.refreshed) return onUnit;
    const plain = buffFullDurationForCaster(
      id,
      casterOf(srcUnitId),
      combat.startTime + o.lastSeenS * 1000,
    );
    return plain === undefined
      ? onUnit
      : { ...onUnit, carriedSeconds: plain * PANDEMIC_CARRY_SHARE };
  };
  // T332 / GH #251: Empyreal Blaze 372616 extends its own caster's Holy
  // Fire by one whole base duration per native REFRESH while the copy is
  // still active. DB2 12.1.5/12.1.7: SpellMisc 5500 → Duration 165 (7 s);
  // Effect 1274625 points to 14914. 1,611/1,967 untruncated archive runs
  // close within 0.15 s of full extension, versus 78 for 30% pandemic.
  const openHolyFire = (id: string, src: string | undefined, fromS: number) => {
    if (id !== HOLY_FIRE_AURA_ID || !hasEmpyrealBlaze(casterOf(src)))
      return undefined;
    const baseS = officialDurationS(id, undefined);
    return baseS === null ? undefined : { baseS, capsS: [fromS + baseS] };
  };
  // 生死循环缩短野性愈合的单段时长，但不会抹去刷新继承的余额。
  // 8936 attribute 436 (SX_REFRESH_EXTENDS_DURATION). Across 126 clean
  // refreshed runs, taking min(remaining, 30%) fits 125 within 50 ms,
  // vs 85 with a fixed 30% and 2 with no carry. All 173 refreshes have
  // a single matching success. Use only rows present in the given stream.
  // Only price native, paid-or-free direct casts on this recipient. Neither
  // an inferred opening nor a re-listed application starts a carry budget.
  const directRegrowth = (
    caster: Pick<ICombatUnit, "spellCastEvents">,
    a: ICombatUnit["auraEvents"][number],
  ) =>
    caster.spellCastEvents?.filter((c) =>
      c.spellId === "8936" && c.srcUnitId === a.srcUnitId &&
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.destUnitId === unit.id &&
      Math.abs(c.logLine.timestamp - a.timestamp) <= AURA_BEFORE_CAST_ROW_MAX_MS,
    ).length === 1;
  const openRefresh = (a: ICombatUnit["auraEvents"][number], t: number) => {
    const id = a.spellId!;
    if (id === HOLY_FIRE_AURA_ID) return openHolyFire(id, a.srcUnitId, t);
    if (id !== "8936" || t !== rel(a.timestamp)) return;
    const caster = casterOf(a.srcUnitId);
    if (
      !caster || caster.spec !== "103" || !recordedPassiveRank(caster, "400320") ||
      !directRegrowth(caster, a) ||
      isResyncBatchAt({ id: unit.id, auraEvents: resyncRows ?? unit.auraEvents }, a.timestamp)
    ) return;
    const baseS = officialDurationS(id, caster, a.timestamp, onUnit);
    if (baseS !== null) return { baseS, capsS: [t + baseS] };
  };
  const fullRefreshCapS = (o: Open, i = o.anchorsS.length - 1) =>
    i > 0 ? o.refreshBudget?.capsS[i] : undefined;
  const capDuration = (id: string, o: Open, src: string | undefined) => {
    const cap = fullRefreshCapS(o);
    return cap === undefined
      ? officialDurationS(
          id,
          casterOf(src),
          combat.startTime + o.lastSeenS * 1000,
          onUnitOf(id, o, src),
        )
      : cap - o.lastSeenS;
  };
  /** every anchor of a run priced as its cap is (`anchorCapsS`): the last
   * one at `d`, the length the run was just capped by. Priced when a reader
   * first asks, then kept: a per-hit walk per anchor of every capped run
   * paid inside the builder is quadratic on a refreshed DoT (codex
   * 85-tk-L2-T341-2 #2: 24 anchors over 1,560 holder rows walked 78,000
   * rows, the cap 6,240). The earlier anchors see the whole build's
   * re-stated rows (`onUnitAt`), the last the cap it closed by. */
  const defineAnchorCaps = (
    iv: IAuraInterval,
    id: string,
    o: Open,
    srcUnitId: string | undefined,
    d: number | null,
  ): void => {
    if (d === null) return;
    const anchors = [...o.anchorsS];
    const refreshed = [...o.anchorRefreshed];
    const fullCaps = o.refreshBudget?.capsS.slice();
    let memo: { caps: number[] | undefined } | undefined;
    const price = (): number[] | undefined => {
      const caps: number[] = [];
      for (const [i, at] of anchors.entries()) {
        if (i > 0 && fullCaps?.[i] !== undefined) {
          caps.push(fullCaps[i]!);
          continue;
        }
        const di =
          i === anchors.length - 1
            ? d
            : officialDurationS(
                id,
                casterOf(srcUnitId),
                combat.startTime + at * 1000,
                onUnitOf(
                  id,
                  { lastSeenS: at, refreshed: refreshed[i] },
                  srcUnitId,
                ),
              );
        if (di === null) return undefined;
        caps.push(at + di);
      }
      return caps;
    };
    Object.defineProperty(iv, "anchorCapsS", {
      enumerable: true,
      configurable: true,
      get: () => (memo ??= { caps: price() }).caps,
      // (on whichever object is assigned to — a copy keeps this descriptor)
      set(this: IAuraInterval, v: number[] | undefined) {
        Object.defineProperty(this, "anchorCapsS", {
          value: v,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      },
    });
  };
  const durationS = (combat.endTime - combat.startTime) / 1000;
  const rel = (ts: number) =>
    Math.min(durationS, Math.max(0, (ts - combat.startTime) / 1000));

  interface Open {
    fromS: number;
    /** 最后一次 APPLIED/REFRESH/DOSE 的时刻 —— 官方时长封顶的锚点(2026-08-21
     * 防伪规则上移,见下)。 */
    lastSeenS: number;
    /** every `lastSeenS` in turn (`anchorsS`) */
    anchorsS: number[];
    /** the rows that started or renewed the run's length, in turn: its
     * opening row and each REFRESH — not a stack row, which is evidence the
     * aura is up and renews nothing (`silentRepressCapS`) */
    renewedS: number[];
    /** for each of `anchorsS`: was it a REFRESH row (`refreshed`) */
    anchorRefreshed: boolean[];
    /** The extension cap at each observed anchor, when proven. */
    refreshBudget?: { baseS: number; capsS: (number | undefined)[] };
    /** Only a fresh, witnessed Reversion application can fund a prediction. */
    reversionGain?: IAuraEvent;
    /** its last falling stack (`doseLostS`) */
    doseLostS?: number;
    inferredStart: boolean;
    /** with `inferredStart`: the row that opened it (`seenFromS`) */
    seenFromS?: number;
    cocoonSeenBeforeRelistS?: number;
    spellName: string;
    srcUnitName: string;
    srcUnitId?: string;
    /** the last re-stated APPLIED accepted past the official length (T193):
     * the aura was up then, whatever the ticks say */
    restatedS?: number;
    /** `lastSeenS` is a REFRESH row: the copy carried over part of the one
     * it replaced (T290: the per-hit walk runs on base + that share) */
    refreshed?: boolean;
  }
  const open = new Map<string, Open>();
  const keyOf = (spellId: string, srcUnitId: string) =>
    `${spellId}:${srcUnitId}`;
  const out: IAuraInterval[] = [];
  const holyFireRecasts = new Set<string>();
  const targetDeathS = (o: Open): number =>
    (unit.deathRecords ?? []).reduce((end, row) => {
      const t = (row.timestamp - combat.startTime) / 1000;
      return t >= o.fromS ? Math.min(end, t) : end;
    }, Infinity);
  let nativeHolyFireRefreshes:
    Set<ICombatUnit["auraEvents"][number]> | undefined;
  /** pipeline T193: an official-length cap is a guess the ticks can overrule.
   * A periodic row of the aura's own id, from its source, on this unit says
   * the aura is still up: Virulent Plague is kept running with no REFRESH
   * row (1,249 of 3,016 lives on the 605 files pass its length), so an open
   * run capped 18 s after its APPLIED ended while it went on ticking. The
   * last such row after `afterS` and before `untilS` (the source's next
   * application, or the round's end), in round seconds; undefined with none.
   * A tick a shield ate whole or an immunity refused is a tick
   * (SPELL_PERIODIC_MISSED, GH #173 item 19). */
  let tickSecondsByKey: Map<string, number[]> | undefined;
  let healSecondsByKey: Map<string, number[]> | undefined;
  const lastTickIn = (
    key: string,
    afterS: number,
    untilS: number,
    kind: "damage" | "heal" = "damage",
  ): number | undefined => {
    let ticks = kind === "damage" ? tickSecondsByKey : healSecondsByKey;
    if (!ticks) {
      const index = new Map<string, number[]>();
      const add = (
        row: { spellId?: string | null; srcUnitId?: string; timestamp: number },
        event: string,
        want: LogEvent,
      ) => {
        if (event !== want || !row.spellId) return;
        const k = keyOf(row.spellId, row.srcUnitId ?? "");
        const list = index.get(k);
        const at = (row.timestamp - combat.startTime) / 1000;
        if (list) list.push(at);
        else index.set(k, [at]);
      };
      if (kind === "damage") {
        for (const d of unit.damageIn ?? [])
          add(d, d.logLine.event, LogEvent.SPELL_PERIODIC_DAMAGE);
        for (const m of unit.missesIn ?? [])
          add(m, m.logLine.event, LogEvent.SPELL_PERIODIC_MISSED);
        tickSecondsByKey = index;
      } else {
        for (const h of unit.healIn ?? [])
          if (
            h.srcUnitId &&
            h.destUnitId === unit.id &&
            h.spellId &&
            PERIODIC_HEAL_LOWER_BOUND_IDS.has(h.spellId)
          )
            add(h, h.logLine.event, LogEvent.SPELL_PERIODIC_HEAL);
        healSecondsByKey = index;
      }
      ticks = index;
    }
    let last: number | undefined;
    for (const at of ticks.get(key) ?? [])
      if (
        at > afterS &&
        at < untilS &&
        at <= durationS &&
        at > (last ?? afterS)
      )
        last = at;
    return last;
  };
  /** `OWN_EFFECT_END_EVIDENCE`: the last row of the holder's own effect
   * after `capS` and before `untilS`, for a run the holder itself put up. */
  const ownEffectSeenS = (
    spellId: string,
    o: Open,
    capS: number,
    untilS: number,
  ): number | undefined => {
    const evidence = OWN_EFFECT_END_EVIDENCE[spellId];
    if (!evidence || o.srcUnitId !== unit.id) return undefined;
    const fromMs = combat.startTime + o.fromS * 1000;
    // a later press of the aura bounds what this run can show: its rows
    // are that press's, whether or not its APPLIED was logged (codex
    // 85-tk-L13-T532-1 #2)
    const pressIds = [spellId, ...castsOfEffectAura(spellId)];
    const nextPressMs = Math.min(
      Infinity,
      ...(unit.spellCastEvents ?? [])
        .filter(
          (c) =>
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            !!c.spellId &&
            pressIds.includes(c.spellId) &&
            c.logLine.timestamp > fromMs + APPLICATION_ROW_PAIR_MS,
        )
        .map((c) => c.logLine.timestamp),
    );
    // a row after the round is no evidence inside it: `rel` would clamp it
    // onto the combat's end (#1, 3ba337c9 r5: the deciding death 104.098 s,
    // the log running to 104.775 s, a pulse at 104.426 s read as the end).
    // The round's end is the builder's one reading of it
    // (`chargelessReadEndMs`: the deciding death when the combat is the
    // round itself)
    const evidenceEndMs = Math.min(combat.endTime, chargelessReadEndMs(combat));
    const usable = (ms: number) => ms <= evidenceEndMs && ms < nextPressMs;
    const seen: number[] = [];
    if (evidence.ownDamageIds)
      for (const d of unit.damageOut ?? [])
        if (
          d.logLine.event === LogEvent.SPELL_DAMAGE &&
          // a summon's rows are merged into its owner's (#5)
          d.srcUnitId === unit.id &&
          !!d.spellId &&
          evidence.ownDamageIds.includes(d.spellId) &&
          usable(d.logLine.timestamp)
        )
          seen.push(rel(d.logLine.timestamp));
    if (evidence.summonCasts) {
      // the creature this run's own SPELL_SUMMON named, never an earlier
      // run's (each application summons its own)
      for (const e of unit.actionOut ?? []) {
        if (
          e.logLine.event !== LogEvent.SPELL_SUMMON ||
          e.spellId !== spellId ||
          Math.abs(e.logLine.timestamp - fromMs) > APPLICATION_ROW_PAIR_MS
        )
          continue;
        // from the casters the call was given, as every other source (#6)
        const creature = combat.units?.[e.destUnitId] ?? casterOf(e.destUnitId);
        for (const c of creature?.spellCastEvents ?? [])
          if (
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            usable(c.logLine.timestamp)
          )
            seen.push(rel(c.logLine.timestamp));
      }
    }
    let last: number | undefined;
    for (const at of seen)
      if (at > capS && at < untilS && at <= durationS && at > (last ?? capS))
        last = at;
    return last;
  };
  /** `SILENT_REPRESS_AURAS`: where the open run's cap lies once the
   * source's successful casts of the aura on this unit since its last
   * stating row are read as refreshes — each one inside the cap running
   * then restarts the length and carries over what was left, at most the
   * pandemic share. What was left is read off the run's own expiry, walked
   * from the rows that renew it (`renewedS`: the opening row, each REFRESH
   * with its own carry) — not off the last stating row, which for Agony is
   * a stack gained (codex 85-tk-L13-T540-1 #1, c2c53956 r0: applied
   * 106.477 s, last stack 112.548 s, pressed 120.289 s — 4.188 s were left,
   * the stack row made it 5.4 and the end 143.689 s for 142.477 s). The
   * caster is looked up in the round's units when the caller's map leaves
   * it out (#6). Undefined with no such cast. */
  const silentRepressCapS = (
    spellId: string,
    o: Open,
    capS: number,
  ): number | undefined => {
    if (!SILENT_REPRESS_AURAS.has(spellId)) return undefined;
    const lengthS = capS - o.lastSeenS;
    const carry = lengthS * PANDEMIC_CARRY_SHARE;
    const caster =
      casterOf(o.srcUnitId) ??
      (o.srcUnitId ? combat.units?.[o.srcUnitId] : undefined);
    const presses = (caster?.spellCastEvents ?? [])
      .filter(
        (c) =>
          c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          c.spellId === spellId &&
          c.destUnitId === unit.id,
      )
      .map((c) => c.logLine.timestamp)
      .sort((a, b) => a - b);
    // the renewals in time order, logged rows and silent presses together:
    // a silent press before a logged REFRESH moves the expiry that REFRESH
    // carries from (codex 85-tk-L13-T540-2 #1: applied 90, pressed 102,
    // REFRESH 114 — it carries 5.4 s of the 125.4 the press gave, not 0)
    let cap = o.renewedS[0]! + lengthS;
    const rowS = SILENT_REPRESS_ROW_MS / 1000;
    const steps = [
      ...o.renewedS.slice(1).map((at) => ({ at, ms: undefined })),
      // (this run's presses: one from before its opening row belongs to
      // an earlier run — codex 85-tk-L13-T540-3 #1)
      ...presses
        .map((ms) => ({ at: rel(ms), ms }))
        .filter((p) => p.at >= o.renewedS[0]!),
    ].sort((a, b) => a.at - b.at || (a.ms === undefined ? -1 : 1));
    let pressed = false;
    for (const { at, ms } of steps) {
      if (ms === undefined) {
        cap = at + lengthS + (at <= cap ? Math.min(cap - at, carry) : 0);
        continue;
      }
      // a press beside a row that states the aura is that row's own
      if (at > cap || o.renewedS.some((r) => Math.abs(at - r) <= rowS))
        continue;
      // a press the unit refused (immune, reflected, missed) refreshes nothing
      if (
        (unit.missesIn ?? []).some(
          (m) =>
            m.logLine.event === LogEvent.SPELL_MISSED &&
            m.spellId === spellId &&
            m.srcUnitId === o.srcUnitId &&
            Math.abs(m.logLine.timestamp - ms) <= SILENT_REPRESS_ROW_MS,
        )
      )
        continue;
      cap = at + lengthS + Math.min(cap - at, carry);
      pressed = true;
    }
    return pressed && cap > capS ? cap : undefined;
  };
  /** Where the evidence carries an end the log never showed, past its cap:
   * the later of the source's last tick and the last accepted re-statement
   * (`seenS`: what the log showed), and a renewed cap worked out from a
   * silent press (`toS`, a prediction when it lies past `seenS`). */
  const carriedPastCap = (
    key: string,
    spellId: string,
    o: Open,
    capS: number,
    untilS: number,
  ): { toS: number; seenS: number } | undefined => {
    const tick = lastTickIn(key, capS, untilS);
    const repressed =
      tick === undefined ? undefined : silentRepressCapS(spellId, o, capS);
    // GH #238: these heal rows are a lower bound on an unobserved end.
    // The next application still gets the existing re-statement checks.
    const heal = PERIODIC_HEAL_LOWER_BOUND_IDS.has(spellId)
      ? lastTickIn(key, capS, untilS, "heal")
      : undefined;
    const effect = ownEffectSeenS(spellId, o, capS, untilS);
    const seenS = Math.max(
      tick ?? capS,
      heal ?? capS,
      effect ?? capS,
      o.restatedS ?? capS,
    );
    const toS = Math.max(
      seenS,
      repressed === undefined ? capS : Math.min(repressed, untilS, durationS),
    );
    return toS > capS ? { toS, seenS } : undefined;
  };
  // BACKLOG #28: most recent emitted-CLOSE instant per spellId (any source),
  // whether from a real pairing or an earlier fallback — see module header.
  const lastCloseToSBySpellId = new Map<string, number>();

  /** The round second of the press of `caster` an APPLIED of `auraId` at
   * `atMs` stands for, after an open run's anchor `anchorS`
   * (`sourcePressOfApplied`). */
  const pressAfterAnchorS = (
    caster: Pick<ICombatUnit, "spellCastEvents">,
    auraId: string,
    anchorS: number,
    atMs: number,
  ): number | undefined => {
    const ms = sourcePressOfApplied(
      caster.spellCastEvents ?? [],
      auraId,
      unit.id,
      combat.startTime + anchorS * 1000,
      atMs,
    );
    return ms === undefined ? undefined : rel(ms);
  };

  /** fact9 D19: the round second of the press a re-stated APPLIED stands
   * for — its source's SUCCESS of the aura (or its cast) on this unit,
   * the latest before the batch, inside the aura's official length and
   * after the spell's last close on this unit — when the log shows the aura
   * was up before the batch (`restatedAuraWasUp`); undefined when the row
   * is no re-statement, no such press is logged, or nothing shows it up
   * then (a projectile's effect lands late — codex 20-F24-13 #1: Storm
   * Bolt's stun in a batch 0.8 s after the cast keeps its own instant). */
  const restatedPressS = (
    a: NonNullable<ICombatUnit["auraEvents"]>[number],
    t: number,
    lastCloseS: number | undefined,
  ): number | undefined => {
    const id = a.spellId!;
    const caster = casterOf(a.srcUnitId);
    if (
      !caster ||
      !isResyncBatchAt(
        { id: unit.id, auraEvents: resyncRows ?? unit.auraEvents },
        a.timestamp,
      )
    )
      return undefined;
    const d = officialDurationS(id, caster, a.timestamp, onUnit);
    if (d === null) return undefined;
    let best: number | undefined;
    let bestMs = 0;
    for (const c of caster.spellCastEvents ?? []) {
      if (
        c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
        c.destUnitId !== unit.id ||
        !c.spellId ||
        !isCastOrEffect(c.spellId, id)
      )
        continue;
      const s = rel(c.logLine.timestamp);
      if (
        c.logLine.timestamp < a.timestamp &&
        s >= t - d &&
        (lastCloseS === undefined || s >= lastCloseS) &&
        (best === undefined || s > best)
      ) {
        best = s;
        bestMs = c.logLine.timestamp;
      }
    }
    if (best === undefined) return undefined;
    return restatedAuraWasUp(unit, a, bestMs, d) ? best : undefined;
  };

  // A Life Cocoon absorb before a resync proves the shield already existed,
  // even without a cast row. It cannot date the press. Only the same
  // caster's shield on this recipient, since the last close, is evidence.
  const cocoonLowerBoundS = (
    a: NonNullable<ICombatUnit["auraEvents"]>[number],
    t: number,
    lastCloseS: number | undefined,
  ): number | undefined => {
    if (
      a.spellId !== "116849" ||
      a.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      !isResyncBatchAt(
        { id: unit.id, auraEvents: resyncRows ?? unit.auraEvents },
        a.timestamp,
      )
    )
      return undefined;
    const caster = casterOf(a.srcUnitId);
    const d = caster ? officialDurationS(a.spellId, caster, a.timestamp, onUnit) : null;
    if (d === null) return undefined;
    let first: number | undefined;
    for (const absorb of unit.absorbsIn ?? []) {
      if (
        (absorb.shieldSpellId ?? absorb.spellId) !== a.spellId ||
        absorb.srcUnitId !== a.srcUnitId ||
        absorb.destUnitId !== unit.id ||
        absorb.absorbedAmount <= 0
      )
        continue;
      const at = rel(absorb.logLine.timestamp);
      if (at >= Math.max(0, t - d) && at > (lastCloseS ?? -Infinity) && at < t)
        first = Math.min(first ?? at, at);
    }
    return first;
  };

  /** pipeline T276: a re-stating batch row of the unit's own cooldown aura
   * that the unit had no charge to press (`chargelessBatchAuraMs` — the one
   * reading of the hidden-press module, whose `relistedRunAt` reads it as
   * the run under way for the timeline) is the run under way listed again,
   * not a new run: 1215 a9c2deb9 r2, Malevolence pressed 36.168 s, listed
   * again 58.655 s with no charge, REMOVED 88.183 s — the timeline printed
   * one press to 88.183 s while the builder closed the run at its cap and
   * `hasOffensiveSpellActive` read it down at 58 s (codex 85-tk-L2-T276-3
   * #1). Same call as `relistedRunAt`'s, per aura id, on first need. */
  // the holder's whole stream (`resyncRows`, when `unit.auraEvents` is a
  // filtered one): the batch test counts every APPLIED on the holder (codex
  // 80-WSL-BWC-1 #7: a9c2deb9 r2's Malevolence split at 58.655 s from an
  // offensive-only stream, whole from the full one)
  // …read to the round's end, the ledger's window (pipeline T423, GH #242):
  // a cast in a Solo Shuffle log's tail is no press of the round
  const chargelessRestatement = chargelessRestatementReader(
    resyncRows ? { ...unit, auraEvents: resyncRows } : unit,
    chargelessReadEndMs(combat),
  );

  // a BROKEN line its aura's own REMOVED follows is not the end (FT-T08)
  const notTheEnd = supersededAuraBreaks(unit.auraEvents);
  // T331 (ruling 2026-11-28, scope Q): a re-broadcast pair its source's
  // cast of the aura on this unit led is a re-application, read as a REFRESH
  const events = dropAuraRebroadcasts(
    withReapplicationRefreshes(
      unit.auraEvents,
      (src) =>
        (casterOf(src) ?? (src ? combat.units?.[src] : undefined))
          ?.spellCastEvents,
      // T540: the holder's own rows of what that source landed on it
      landedHitsOn(unit),
    ),
  )
    .filter((a) => a.destUnitId === unit.id && a.spellId && !notTheEnd.has(a))
    .sort((a, b) => a.timestamp - b.timestamp);

  for (const a of events) {
    const id = a.spellId!;
    const key = keyOf(id, a.srcUnitId ?? "");
    const ev = a.logLine.event as string;
    if (OPEN_EVENTS.has(ev)) {
      const existing = open.get(key);
      const t = rel(a.timestamp);
      // A second APPLIED while open, with NO cast of the spell by its source
      // around it and still inside the first application's official
      // duration, is the aura re-broadcast on leaving stealth (be83: Cloak
      // re-applied after Vanish with no REMOVED between) — the same aura,
      // not a new press. Undecidable without the caster's casts or an
      // official duration: then the anti-artifact split below stands.
      const caster = casterOf(a.srcUnitId);
      const dOpen = existing ? capDuration(id, existing, a.srcUnitId) : null;
      const fullRefresh =
        existing !== undefined && fullRefreshCapS(existing) !== undefined;
      const deathS = fullRefresh ? targetDeathS(existing) : Infinity;
      // …or past it, while the source's ticks have carried the aura to
      // within `TICKING_RESTATED_S` of this row: an aura kept running with no
      // REFRESH row (Virulent Plague) is re-stated like any other (54c07981
      // r5: capped at 106.165, ticks at 106.042 and 107.502, the batch at
      // 107.468 — the tick before the row may itself lie before the cap)
      const pastCap =
        existing !== undefined &&
        ev === LogEvent.SPELL_AURA_APPLIED &&
        dOpen !== null &&
        t > existing.lastSeenS + dOpen;
      // …but only up to the press this row stands for: what ticks after
      // that press is its new copy (B269, codex 80-WSL-BW57-12 #1: The Hunt's new
      // copy ticks at 101.599 s, APPLIED at 101.600 s, 1.6 s after its cast)
      const pressAfterS =
        existing !== undefined && caster !== undefined
          ? pressAfterAnchorS(caster, id, existing.lastSeenS, a.timestamp)
          : undefined;
      const tickBefore =
        pastCap && pressAfterS === undefined
          ? lastTickIn(key, existing.lastSeenS, t)
          : undefined;
      // The 74.479 s cast in beb7317a r1 went to a different player.
      // Preserve same-target and targetless/unknown casts as split evidence.
      const presses = caster?.spellCastEvents ?? [];
      // A cast the run's last anchor row (its APPLIED or REFRESH) already
      // answers is no evidence of another press (codex 85-tk-L2-T539-1 #1:
      // 4bba0c31, the 548.310 s cast and its native REFRESH, then a re-list
      // at 549.201 s split the copy; the REMOVED at 561.010 s closes the
      // original one). The anchor row may lead its cast row by the cast-row
      // lag.
      const anchorMs =
        existing === undefined
          ? -Infinity
          : combat.startTime +
            existing.lastSeenS * 1000 +
            AURA_BEFORE_CAST_ROW_MAX_MS;
      const castRows = fullRefresh
        ? presses.filter(
            (c) =>
              c.logLine.timestamp > anchorMs &&
              (!c.destUnitId ||
                c.destUnitId === unit.id ||
                !(combat.units?.[c.destUnitId] ?? casterOf(c.destUnitId))
                  ?.info),
          )
        : presses;
      const rebroadcast =
        existing !== undefined &&
        ev === LogEvent.SPELL_AURA_APPLIED &&
        caster !== undefined &&
        dOpen !== null &&
        t < deathS &&
        (!fullRefresh || pressAfterS === undefined) &&
        (t <= existing.lastSeenS + dOpen ||
          tickingRestatement(tickBefore, existing.lastSeenS + dOpen, t, () =>
            isResyncBatchAt(
              { id: unit.id, auraEvents: resyncRows ?? unit.auraEvents },
              a.timestamp,
            ),
          ) ||
          // …or inside the length of the press that granted it (T532)
          grantedBudgetRestatement(
            caster.spellCastEvents ?? [],
            id,
            a.timestamp,
            combat.startTime + existing.lastSeenS * 1000,
            () =>
              isResyncBatchAt(
                { id: unit.id, auraEvents: resyncRows ?? unit.auraEvents },
                a.timestamp,
              ),
          )) &&
        // Fear casts 5782 and applies 118699 (codex review of batch 9: a
        // real second Fear was swallowed as a rebroadcast)
        !sourcePressedAuraNear(castRows, id, a.timestamp);
      // …or a batch row its holder had no charge to press (T276): the run
      // under way, wherever its cap lies
      const relistedNoCharge =
        !rebroadcast &&
        existing !== undefined &&
        ev === LogEvent.SPELL_AURA_APPLIED &&
        chargelessRestatement(a);
      // Metamorphosis can re-list a Demonic form beyond its modeled
      // duration (#271 F1). Keep its observed closing row on the same life.
      const relistedMeta =
        !rebroadcast &&
        !relistedNoCharge &&
        existing !== undefined &&
        ev === LogEvent.SPELL_AURA_APPLIED &&
        id === "162264" &&
        a.srcUnitId === unit.id &&
        isResyncBatchAt(
          { id: unit.id, auraEvents: resyncRows ?? unit.auraEvents },
          a.timestamp,
        ) &&
        relistedRunAt(
          { ...unit, auraEvents: resyncRows ?? unit.auraEvents },
          id,
          a.timestamp,
          chargelessReadEndMs(combat),
        );
      if (rebroadcast || relistedNoCharge || relistedMeta) {
        // keep the interval open; its duration cap stays anchored where it
        // was — and past that cap the row itself says the aura was up
        // (codex 85-tk-L3-T193-1c #3: d9aa790f r5, a tick at 228.527 and the
        // re-statement at 229.292 ended the run at the tick)
        if (pastCap && existing) existing.restatedS = t;
        restatedRows.add(a);
      } else if (existing && ev === LogEvent.SPELL_AURA_APPLIED) {
        // 2026-08-21 防伪规则(自 utils.buildFilteredAuraIntervals 上移,
        // GH #17 burst-into-immunity 伪影追查):同 key 再次 **APPLIED** =
        // 上一段已无声掉落(REMOVED 缺失)→ 按官方时长封顶关旧、另开新。
        // 修复前后来的 REMOVED 会配给最初的 APPLIED —— 实测一个 REMOVED
        // 缺失 + 重新施放的 5s 暗影斗篷被拼成 130s 区间。DOSE 是叠层、
        // REFRESH 是续时,都不重开 —— 只挪封顶锚(lastSeenS)。
        const d = dOpen;
        if (id === HOLY_FIRE_AURA_ID && fullRefresh && pressAfterS !== undefined)
          holyFireRecasts.add(`${a.srcUnitId}:${t}`);
        const capS = existing.lastSeenS + (d ?? 0);
        const tickedTo =
          d === null || capS >= t
            ? undefined
            : carriedPastCap(key, id, existing, capS, pressAfterS ?? t);
        // T539's death cut on top of T532's own-effect / ticked end
        const toS = Math.min(
          deathS,
          d === null ? t : (tickedTo?.toS ?? Math.min(t, capS)),
        );
        out.push({
          spellId: id,
          spellName: existing.spellName,
          srcUnitName: existing.srcUnitName,
          srcUnitId: existing.srcUnitId,
          fromS: existing.fromS,
          toS,
          inferredStart: existing.inferredStart,
          ...(existing.seenFromS === undefined
            ? {}
            : { seenFromS: existing.seenFromS }),
          inferredEnd: true,
          capFromS: existing.lastSeenS,
          anchorsS: existing.anchorsS,
          ...(existing.doseLostS === undefined
            ? {}
            : { doseLostS: existing.doseLostS }),
          ...(tickedTo === undefined ? {} : { capToS: capS }),
          ...(tickedTo && tickedTo.seenS < toS
            ? { seenToS: tickedTo.seenS }
            : {}),
        });
        defineAnchorCaps(out[out.length - 1]!, id, existing, a.srcUnitId, d);
        open.set(key, {
          fromS: t,
          lastSeenS: t,
          anchorsS: [t],
          renewedS: [t],
          anchorRefreshed: [false],
          refreshBudget: openRefresh(a, t),
          inferredStart: false,
          spellName: a.spellName ?? existing.spellName,
          srcUnitName: a.srcUnitName,
          srcUnitId: a.srcUnitId,
        });
      } else if (existing) {
        existing.lastSeenS = t; // DOSE 叠层:活动证据,只挪封顶锚
        existing.anchorsS.push(t);
        existing.anchorRefreshed.push(false);
        existing.refreshBudget?.capsS.push(undefined);
        existing.refreshed = false;
      } else {
        // fact9 D19 (5f992d25 1:26): an aura first shown inside a batch that
        // re-states its holder (`isResyncBatchAt` — the holder was unseen:
        // Vanish, stealth, out of range) went up at its source's logged
        // press of it ON this holder, not at the batch. Life Cocoon was cast
        // on a vanished rogue at 86.07, absorbed a hit at 87.02 and was
        // APPLIED in the rogue's re-stating batch at 87.45; its span read
        // 9.0 s from the batch and "pressed 4.3 s after the burst opened"
        // (2.9 s). The press is the latest one inside the aura's official
        // length before the batch and after this spell's last close here.
        const fromS =
          ev === LogEvent.SPELL_AURA_APPLIED
            ? restatedPressS(a, t, lastCloseToSBySpellId.get(id))
            : undefined;
        const cocoonSeenBeforeRelistS =
          fromS === undefined
            ? cocoonLowerBoundS(a, t, lastCloseToSBySpellId.get(id))
            : undefined;
        open.set(key, {
          fromS: fromS ?? t,
          ...(cocoonSeenBeforeRelistS === undefined ? {} : { cocoonSeenBeforeRelistS }),
          lastSeenS: fromS ?? t,
          anchorsS: [fromS ?? t],
          renewedS: [fromS ?? t],
          anchorRefreshed: [false],
          refreshBudget:
            ev === LogEvent.SPELL_AURA_APPLIED
              ? openRefresh(a, fromS ?? t)
              : undefined,
          reversionGain:
            ev === LogEvent.SPELL_AURA_APPLIED && REVERSION_AURA_IDS.has(id) &&
            fromS === undefined && a.timestamp >= combat.startTime ? a : undefined,
          inferredStart: false,
          spellName: a.spellName ?? "",
          srcUnitName: a.srcUnitName,
          srcUnitId: a.srcUnitId,
        });
      }
    } else if (ev === LogEvent.SPELL_AURA_REFRESH) {
      const existing = open.get(key);
      const t = rel(a.timestamp);
      if (existing) {
        const budget = existing.refreshBudget;
        if (budget && id === "8936") {
          // Same renewal arithmetic as silentRepressCapS, but only logged
          // refreshes. Keep the cap at each anchor for earlier readers.
          const previous = budget.capsS.at(-1);
          const caster = casterOf(a.srcUnitId);
          const verified = previous !== undefined && caster &&
            (t - existing.lastSeenS) * 1000 > 2 * AURA_BEFORE_CAST_ROW_MAX_MS &&
            t < previous && t < targetDeathS(existing) &&
            unit.auraEvents.includes(a) && directRegrowth(caster, a) &&
            !isResyncBatchAt({ id: unit.id, auraEvents: resyncRows ?? unit.auraEvents }, a.timestamp);
          budget.capsS.push(verified
            ? t + budget.baseS + Math.min(previous - t, budget.baseS * PANDEMIC_CARRY_SHARE)
            : undefined);
        } else if (budget) {
          const blaze = budget;
          // after a refresh priced at the base length (a late one), the
          // run's cap is that anchor's own, not none (codex 85-tk-L2-T539-1
          // #2: efc489ee, a late REFRESH at 117.855 s, the next at 119.156 s)
          const last = blaze.capsS[blaze.capsS.length - 1];
          const lastD =
            last === undefined ? capDuration(id, existing, a.srcUnitId) : null;
          const previous =
            last ?? (lastD === null ? undefined : existing.lastSeenS + lastD);
          nativeHolyFireRefreshes ??= new Set(
            unit.auraEvents.filter(
              (r) =>
                r.spellId === HOLY_FIRE_AURA_ID &&
                r.logLine.event === LogEvent.SPELL_AURA_REFRESH,
            ),
          );
          blaze.capsS.push(
            previous !== undefined &&
              t < previous &&
              t < targetDeathS(existing) &&
              nativeHolyFireRefreshes.has(a)
              ? previous + (t > existing.lastSeenS ? blaze.baseS : 0)
              : undefined,
          );
        }
        existing.lastSeenS = t; // 续时:同段延长,挪封顶锚
        existing.anchorsS.push(t);
        existing.renewedS.push(t);
        existing.anchorRefreshed.push(true);
        existing.refreshed = true;
      } else {
        // Already up but no APPLIED was seen: back up by at most the official
        // duration
        const d = officialDurationS(
          id,
          casterOf(a.srcUnitId),
          undefined,
          onUnit,
        );
        open.set(key, {
          fromS: d === null ? 0 : Math.max(0, t - d),
          lastSeenS: t,
          anchorsS: [t],
          renewedS: [t],
          anchorRefreshed: [true],
          inferredStart: true,
          seenFromS: t,
          spellName: a.spellName ?? "",
          srcUnitName: a.srcUnitName,
          srcUnitId: a.srcUnitId,
          refreshed: true,
        });
      }
    } else if (ev === LogEvent.SPELL_AURA_REMOVED_DOSE) {
      // a falling stack moves no anchor; it is the aura up at its row
      const existing = open.get(key);
      if (existing) existing.doseLostS = rel(a.timestamp);
    } else if (CLOSE_EVENTS.has(ev)) {
      // Closing: exact key first, then fall back to any source of the same
      // spell (a REMOVED's src is often inconsistent with / missing from the
      // APPLIED, which must not be read as "already up before the pull")
      let hitKey: string | null = open.has(key) ? key : null;
      if (hitKey === null) {
        for (const k of open.keys())
          if (k.startsWith(`${id}:`)) {
            hitKey = k;
            break;
          }
      }
      const o = hitKey === null ? undefined : open.get(hitKey);
      if (o && hitKey !== null) {
        open.delete(hitKey);
        const toS = rel(a.timestamp);
        out.push({
          spellId: id,
          spellName: o.spellName,
          srcUnitName: o.srcUnitName,
          srcUnitId: o.srcUnitId,
          fromS: o.fromS,
          toS,
          inferredStart: o.inferredStart,
          ...(o.seenFromS === undefined ? {} : { seenFromS: o.seenFromS }),
          ...(o.cocoonSeenBeforeRelistS === undefined
            ? {}
            : { cocoonSeenBeforeRelistS: o.cocoonSeenBeforeRelistS }),
          inferredEnd: false,
          ...closeRowOf(a, unit),
        });
        lastCloseToSBySpellId.set(id, toS);
      } else {
        // No open interval for this spellId. Two readings compete here:
        // (a) genuinely "already up before the pull, this match only saw it
        //     fall off once" -- back up by at most the official duration; or
        // (b) a redundant re-report of a real drop this loop JUST closed
        //     (BACKLOG #28: WoW's log often fires more than one of
        //     REMOVED/BROKEN/BROKEN_SPELL for the same drop, sometimes with
        //     an inconsistent src on the later one) -- discard, no interval.
        // Distinguish by recency: (b) arrives within DUPLICATE_CLOSE_WINDOW_S
        // of the last CLOSE this spellId emitted; (a) has no prior CLOSE at
        // all, or one far enough back that it must be a separate occurrence.
        const t = rel(a.timestamp);
        const priorCloseToS = lastCloseToSBySpellId.get(id);
        const isDuplicateReport =
          priorCloseToS !== undefined &&
          t - priorCloseToS <= DUPLICATE_CLOSE_WINDOW_S;
        if (!isDuplicateReport) {
          const d = officialDurationS(
            id,
            casterOf(a.srcUnitId),
            undefined,
            onUnit,
          );
          out.push({
            spellId: id,
            spellName: a.spellName ?? "",
            srcUnitName: a.srcUnitName,
            srcUnitId: a.srcUnitId,
            fromS: d === null ? 0 : Math.max(0, t - d),
            toS: t,
            inferredStart: true,
            seenFromS: t,
            inferredEnd: false,
            ...closeRowOf(a, unit),
          });
        }
        lastCloseToSBySpellId.set(id, t);
      }
    }
  }

  for (const [key, o] of open) {
    const id = key.slice(0, key.indexOf(":"));
    const srcUnitId = key.slice(key.indexOf(":") + 1);
    // No REMOVED seen: extend by at most the official duration (short auras no
    // longer stay dashed all the way to the end of the match). 封顶锚在
    // lastSeenS(REFRESH/DOSE 续时后从最后一次活动起算,2026-08-21)。
    const nominal = capDuration(id, o, srcUnitId);
    const fromMs = Math.round(combat.startTime + o.lastSeenS * 1000);
    const exhausted = !o.inferredStart && srcUnitId && o.anchorsS.length === 1
      ? exhaustedShieldMs(unit, resyncRows ?? unit.auraEvents, id, srcUnitId, fromMs, combat.endTime)
      : undefined;
    // Retain an inferred end. Both the interval and its anchor must use
    // the shortened cap. A later debit can never extend a nominal end.
    const d = exhausted === undefined || nominal === null
      ? nominal : Math.min(nominal, (exhausted - fromMs) / 1000);
    const endS =
      fullRefreshCapS(o) === undefined
        ? durationS
        : Math.min(durationS, targetDeathS(o));
    const capS = o.lastSeenS + (d ?? 0);
    const tickedTo =
      d === null || capS >= durationS
        ? undefined
        : carriedPastCap(key, id, o, capS, Infinity);
    // T539's death cut (`endS`) on top of T532's own-effect / ticked end
    const toS = d === null ? endS : Math.min(endS, tickedTo?.toS ?? capS);
    const prediction = d !== null && o.reversionGain && o.anchorsS.length === 1 && toS < durationS
      ? reversionCritTail(
          unit,
          resyncRows ?? unit.auraEvents,
          casterOf(srcUnitId),
          o.reversionGain,
          combat.startTime + capS * 1000,
          Math.min(combat.endTime, chargelessReadEndMs(combat),
            combat.startTime + targetDeathS(o) * 1000),
        )
      : undefined;
    const reversionCritPrediction = prediction && rel(prediction.endMs) > toS
      ? { toS: rel(prediction.endMs), seenToS: Math.max(rel(prediction.seenMs), tickedTo?.seenS ?? -Infinity) }
      : undefined;
    out.push({
      spellId: id,
      spellName: o.spellName,
      srcUnitName: o.srcUnitName,
      srcUnitId: o.srcUnitId,
      fromS: o.fromS,
      toS,
      inferredStart: o.inferredStart,
      ...(o.seenFromS === undefined ? {} : { seenFromS: o.seenFromS }),
      inferredEnd: true,
      capFromS: o.lastSeenS,
      anchorsS: o.anchorsS,
      ...(o.doseLostS === undefined ? {} : { doseLostS: o.doseLostS }),
      ...(tickedTo === undefined ? {} : { capToS: capS }),
      ...(tickedTo && tickedTo.seenS < toS ? { seenToS: tickedTo.seenS } : {}),
      ...(reversionCritPrediction ? { reversionCritPrediction } : {}),
    });
    defineAnchorCaps(out[out.length - 1]!, id, o, srcUnitId, d);
  }

  out.sort((a, b) => a.fromS - b.fromS || a.spellId.localeCompare(b.spellId));
  // GH #136.3: a re-announced aura is one press for every reader
  const joined = joinReappliedIntervals(out, (_name, spellId, iv) => {
    // A verified same-target press can precede a delayed APPLIED by more
    // than the generic join's pairing radius.
    if (
      spellId === HOLY_FIRE_AURA_ID &&
      holyFireRecasts.has(`${iv.srcUnitId}:${iv.fromS}`)
    )
      return undefined;
    const caster = casterOf(iv.srcUnitId);
    return caster
      ? pressSecondsOfAura(caster.spellCastEvents, spellId, combat.startTime)
      : undefined;
  });
  endKarmaAtItsShield(joined);
  return joined;
}

/** pipeline T193: how long after its source's last tick a re-stated APPLIED
 * of an aura past its official length is still that aura — one base period
 * of the slowest tracked plague (3 s); haste only shortens it. */
export const TICKING_RESTATED_S = 3;

/**
 * pipeline T193: is an APPLIED past its open run's official length that
 * run re-stated, not a new application? Yes when the source's last tick
 * before the row (`lastTickS`, since the run's duration anchor) lies within
 * `TICKING_RESTATED_S` of it and
 *  - that tick is itself past the cap (`capS`): the aura provably outlived
 *    its length (Virulent Plague, kept running with no REFRESH row), or
 *  - the row sits in a batch re-stating its holder (`inResyncBatch`): every
 *    DoT ticks in its last seconds, so a tick before the cap alone would
 *    join a real re-application whose press carries another id (codex
 *    85-tk-L3-T193-1d #1, 287ee68f r0: Expurgation's last tick 72.108 s,
 *    cap 72.808 s, Blade of Justice re-applying it at 74.984 s).
 * One definition for the builder and the scans' clean-run reader
 * (`builderNewApplication`). Same unit on every argument (s or ms).
 */
export function tickingRestatement(
  lastTickS: number | undefined,
  capS: number,
  atS: number,
  inResyncBatch: () => boolean,
  withinS: number = TICKING_RESTATED_S,
): boolean {
  if (lastTickS === undefined || atS - lastTickS > withinS) return false;
  return lastTickS > capS || inResyncBatch();
}

/** pipeline T193 × T308: the last periodic tick (a damage tick, or one a
 * shield ate / an immunity refused) of `auraId` from `srcUnitId` on `holder`
 * after `afterMs` and before `beforeMs` — the builder's `lastTickIn` over
 * one unit's rows. Undefined with none. */
export function lastPeriodicTickMs(
  holder: Partial<Pick<ICombatUnit, "damageIn" | "missesIn">> | undefined,
  auraId: string,
  srcUnitId: string | undefined,
  afterMs: number,
  beforeMs: number,
): number | undefined {
  let last: number | undefined;
  for (const [rows, event] of [
    [holder?.damageIn, LogEvent.SPELL_PERIODIC_DAMAGE],
    [holder?.missesIn, LogEvent.SPELL_PERIODIC_MISSED],
  ] as const)
    for (const r of rows ?? []) {
      const ts = r.logLine.timestamp;
      if (
        r.logLine.event === event &&
        String(r.spellId) === auraId &&
        r.srcUnitId === srcUnitId &&
        ts > afterMs &&
        ts < beforeMs &&
        ts > (last ?? afterMs)
      )
        last = ts;
    }
  return last;
}

/**
 * pipeline T193 × T308 (codex 80-WSL-BW57-6 #3, BW57-7 #2): is an APPLIED of
 * an OPEN run of `auraId` that run re-stated, not a new life — the
 * builder's `rebroadcast` reading: inside the open run's official length
 * `durationS` from its anchor `anchorMs` (its last real APPLIED / REFRESH /
 * DOSE), or past it while the source's ticks carried the aura
 * (`tickingRestatement`); never a row its source pressed
 * (`sourcePressedAuraNear`). No length, no re-statement. One definition for
 * every reader that pairs an aura's lives outside the builder:
 * `resentAuraApplications` (the T308 evidence predicate and scan5/t308),
 * the offensive-aura-up reader in cooldowns.ts, and the scans'
 * `builderNewApplication`.
 */
export function appliedRestatesRun(
  pressRows: Parameters<typeof sourcePressOfApplied>[0],
  holder:
    | Partial<Pick<ICombatUnit, "id" | "auraEvents" | "damageIn" | "missesIn">>
    | undefined,
  auraId: string,
  srcUnitId: string | undefined,
  atMs: number,
  anchorMs: number,
  durationS: number | null | undefined,
): boolean {
  if (durationS === null || durationS === undefined) return false;
  if (sourcePressedAuraNear(pressRows, auraId, atMs)) return false;
  const capMs = anchorMs + durationS * 1000;
  if (atMs <= capMs) return true;
  // inside the length of the press that granted it (T532)
  if (
    grantedBudgetRestatement(
      pressRows,
      auraId,
      atMs,
      anchorMs,
      () =>
        !!holder?.id &&
        isResyncBatchAt(
          { id: holder.id, auraEvents: holder.auraEvents ?? [] },
          atMs,
        ),
    )
  )
    return true;
  // the ticks carry the run only up to the press this row stands for (B269,
  // codex 80-WSL-BW57-12 #1)
  if (
    sourcePressOfApplied(pressRows, auraId, holder?.id, anchorMs, atMs) !==
    undefined
  )
    return false;
  return tickingRestatement(
    lastPeriodicTickMs(holder, auraId, srcUnitId, anchorMs, atMs),
    capMs,
    atMs,
    () =>
      !!holder?.id &&
      isResyncBatchAt(
        { id: holder.id, auraEvents: holder.auraEvents ?? [] },
        atMs,
      ),
    TICKING_RESTATED_S * 1000,
  );
}

/** How close to an aura's start its cast is logged, either side. The same
 * pairing radius the external branch uses to tie a cast to its aura. */
export const SAVE_CAST_AURA_PAIR_S = 1.5;

/**
 * Enemy-def F-E12: a second `SPELL_AURA_APPLIED` of an aura that is still up,
 * with no `REMOVED` between, is the game re-announcing ONE press — not the
 * first one ending and a new one starting. `buildAuraIntervals` splits there
 * (its anti-artifact rule for a missed REMOVED followed by a real recast), so
 * the `[ENEMY DEF]` line read one Divine Shield as `(immune, 0.9s)` +
 * `(immune, 7.1s)` (f4eb8c87 2:47), one Guardian Spirit as `(1.6s)` +
 * `(10.4s — removed early)` (69546267 2:05), one Feign Death as three.
 *
 * Two back-to-back intervals of one spell from one source are the same press
 * unless the source logged a SECOND cast of that spell around them: a split
 * with at most one cast behind it (the one that opened the first interval,
 * or none for an aura that is never cast) is one press.
 *
 * GH #136.3: applied inside `buildAuraIntervals`, so every reader sees the
 * one press (it used to be joined only for `[ENEMY DEF]` and the burst
 * ledger's defensives-hit; the death-window mitigation audit,
 * `[STACKED DEFENSIVES]` and the other readers saw the two pieces). A split
 * whose source is not known (`castSecondsOf` returns undefined) stays split.
 */
export function joinReappliedIntervals(
  intervals: readonly IAuraInterval[],
  /** round seconds of the source's presses of `spellId`; undefined when the
   * source is unknown */
  castSecondsOf: (
    srcUnitName: string,
    spellId: string,
    iv: IAuraInterval,
  ) => readonly number[] | undefined,
): IAuraInterval[] {
  const out: IAuraInterval[] = [];
  const lastOf = new Map<string, IAuraInterval>();
  for (const iv of intervals) {
    // …from one source: two units of one name are two sources (B269, codex
    // 80-WSL-BW57-12 #2: a same-name Demon Hunter's Hunt joined to the
    // other's run, read under its GUID, hid the player's copy from T323's
    // own-GUID reader)
    const key = `${iv.spellId}:${iv.srcUnitName}:${iv.srcUnitId ?? ""}`;
    const prev = lastOf.get(key);
    const casts =
      prev && prev.inferredEnd && Math.abs(prev.toS - iv.fromS) < 1e-6
        ? castSecondsOf(iv.srcUnitName, iv.spellId, iv)
        : undefined;
    const near = (t: number, at: number) =>
      Math.abs(t - at) <= SAVE_CAST_AURA_PAIR_S;
    if (
      prev &&
      casts !== undefined &&
      casts.filter(
        (t) =>
          t >= prev.fromS - SAVE_CAST_AURA_PAIR_S &&
          t <= iv.fromS + SAVE_CAST_AURA_PAIR_S,
      ).length <= 1 &&
      // the one cast is the press that opened the FIRST piece; one next to
      // the second APPLIED and not next to the first is a new press whose
      // REMOVED was missed (the first piece's cast unlogged)
      !casts.some((t) => near(t, iv.fromS) && !near(t, prev.fromS))
    ) {
      prev.toS = iv.toS;
      prev.inferredEnd = iv.inferredEnd;
      // …and is capped from where the later one was
      if (iv.capFromS !== undefined) prev.capFromS = iv.capFromS;
      else delete prev.capFromS;
      if (iv.capToS !== undefined) prev.capToS = iv.capToS;
      else delete prev.capToS;
      // (a joined run's caps as each piece priced them — every anchor priced
      // or the history has none)
      const prevPriced =
        prev.anchorsS === undefined || prev.anchorCapsS !== undefined;
      if (iv.anchorsS !== undefined)
        prev.anchorsS = [...(prev.anchorsS ?? []), ...iv.anchorsS];
      else delete prev.anchorsS;
      if (
        iv.anchorsS !== undefined &&
        iv.anchorCapsS !== undefined &&
        prevPriced
      )
        prev.anchorCapsS = [...(prev.anchorCapsS ?? []), ...iv.anchorCapsS];
      else delete prev.anchorCapsS;
      if (iv.doseLostS !== undefined) prev.doseLostS = iv.doseLostS;
      else delete prev.doseLostS;
      // the joined interval ends at the later one's closing row (codex
      // 20-F24-15 #3: fact9 D2's same-ms rows were lost on this path)
      if (iv.toRow) prev.toRow = iv.toRow;
      else delete prev.toRow;
      continue;
    }
    // (a copy that keeps the cap history lazy: `{ ...iv }` would price it)
    const copy = Object.defineProperties(
      {},
      Object.getOwnPropertyDescriptors(iv),
    ) as IAuraInterval;
    out.push(copy);
    lastOf.set(key, copy);
  }
  return out;
}

/** Two SUCCESS rows of one press under different ids of one aura — the
 * cast and its effect, logged together (Greater Invisibility: 110959 and
 * 110960 at the same ms or 1 ms apart). */
export const ALIAS_PRESS_TWIN_MS = 100;

/**
 * The round seconds of a source's presses of an aura: SUCCESS rows of the
 * aura's own id or of a cast whose effect it is (codex R6C-15 #2 / R6C-05
 * #1: Blur is cast as 198589 and runs as 212800 — its second press, a
 * same-ms REFRESH, was never split off the first), one per press: a row of
 * another of those ids within `ALIAS_PRESS_TWIN_MS` of a kept one is the
 * same press (F19 605 diff: Greater Invisibility's two rows read as two
 * casts kept `joinReappliedIntervals` from joining a re-announced aura —
 * two `[ENEMY DEF]` lines for one press).
 */
export function pressSecondsOfAura(
  casts: ICombatUnit["spellCastEvents"] | undefined,
  spellId: string,
  startTime: number,
): number[] {
  const ids = new Set([spellId, ...castsOfEffectAura(spellId)]);
  const rows = (casts ?? [])
    .filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        !!c.spellId &&
        ids.has(c.spellId),
    )
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);
  const out: number[] = [];
  let last: { ms: number; id: string } | null = null;
  for (const c of rows) {
    const ms = c.logLine.timestamp;
    if (last && c.spellId !== last.id && ms - last.ms <= ALIAS_PRESS_TWIN_MS)
      continue;
    out.push((ms - startTime) / 1000);
    last = { ms, id: c.spellId! };
  }
  return out;
}

/** How far from the Touch of Karma buff's APPLIED its shield aura may go up
 * and still be that press's — the log writes both in the cast's own ms. */
const KARMA_SHIELD_PAIR_S = 0.2;

/**
 * B2 (user 2026-10-24, 「全按建议」): Touch of Karma is up while its shield
 * is. The press puts two buffs on the monk — the cast id's 10 s marker
 * (`TOUCH_OF_KARMA_ID`), which stays its full length whatever happens to the
 * shield, and the absorb itself (`TOUCH_OF_KARMA_ABSORB_ID`), which leaves
 * when the shield does (2abc9185: eaten through 3.0 s in, the marker up to
 * 10.0 s). `[BUFF FADED]` already ended there (N4 F02a); every reader of the
 * intervals — `[STACKED DEFENSIVES]`, the burst ledger's "Target had a major
 * defensive up", the death block's mitigation audit — read the marker. Each
 * marker interval of the holder ends with the shield the same press put up,
 * when that ended first; a log with no shield aura keeps the marker's.
 */
function endKarmaAtItsShield(out: IAuraInterval[]): void {
  const shields = out.filter((iv) => iv.spellId === TOUCH_OF_KARMA_ABSORB_ID);
  if (shields.length === 0) return;
  for (const iv of out) {
    if (iv.spellId !== TOUCH_OF_KARMA_ID) continue;
    const shield = shields.find(
      (sh) =>
        sh.srcUnitName === iv.srcUnitName &&
        Math.abs(sh.fromS - iv.fromS) <= KARMA_SHIELD_PAIR_S,
    );
    if (!shield || shield.toS >= iv.toS) continue;
    iv.toS = shield.toS;
    iv.inferredEnd = shield.inferredEnd;
    // the end is the shield's now, and so is where its cap was counted from
    if (shield.capFromS !== undefined) iv.capFromS = shield.capFromS;
    else delete iv.capFromS;
    if (shield.capToS !== undefined) iv.capToS = shield.capToS;
    else delete iv.capToS;
    if (shield.anchorsS !== undefined) iv.anchorsS = shield.anchorsS;
    else delete iv.anchorsS;
    if (shield.anchorCapsS !== undefined) iv.anchorCapsS = shield.anchorCapsS;
    else delete iv.anchorCapsS;
    if (shield.doseLostS !== undefined) iv.doseLostS = shield.doseLostS;
    else delete iv.doseLostS;
    if (shield.toRow) iv.toRow = shield.toRow;
    else delete iv.toRow;
  }
}

/**
 * One memo entry of `buildAuraIntervals`: the inputs the uncached reading
 * depends on, besides the aura stream the entry is keyed by. `castsFp` is
 * the casters' cast counts — a fixture that pushes a cast onto a caster
 * between two calls gets a fresh reading, not the first one.
 */
interface AuraIntervalsEntry {
  unitId: string;
  len: number;
  dmgLen: number;
  healLen: number;
  missLen: number;
  dmgOutLen: number;
  actionInLen: number;
  actionOutLen: number;
  deaths: ICombatUnit["deathRecords"] | undefined;
  deathLen: number;
  startTime: number;
  endTime: number;
  castsFp: number;
  /** the round's units, when the call passed them beside a caster map:
   * they are the other-copy holders a per-hit walk reads (T345) */
  units: object | undefined;
  chargelessEndMs: number;
  result: IAuraInterval[];
}
const AURA_INTERVALS_ENTRIES_MAX = 8;
/** The casters key when a call has neither `castersById` nor `combat.units`. */
const NO_CASTERS: object = {};
/** aura stream → casters container → entries. A caller that builds a fresh
 * `castersById` every call (five do) gets its own short-lived list and
 * never pushes out another caller's entries (review of 698fc58). */
const auraIntervalsCache = new WeakMap<
  readonly unknown[],
  WeakMap<object, AuraIntervalsEntry[]>
>();

/**
 * `buildAuraIntervals`, memoised. Twenty call sites in nineteen files rebuild
 * the same unit's intervals inside one analysis (the timeline's control
 * lines, the kill windows, the crisis and burst engines, the kick audit …);
 * measured on the real-match fixture, the uncached reading plus
 * `dropAuraRebroadcasts` was about a third of the pipeline's CPU. The memo is
 * keyed by the unit's `auraEvents` array (the same object
 * `supersededAuraBreaks` keys its own cache by) and holds the other inputs the
 * reading depends on: the unit id, the stream's length, the combat window, the
 * casters container (`castersById`, else `combat.units`) and the casters'
 * cast counts. A call made before the analysis data is ready is never cached
 * (an official duration read then could differ from the one read after).
 * Callers get a fresh array each time; the interval objects are shared, and
 * no consumer writes to one (the call sites were read for that).
 *
 * The limit, as the 2026-10-17 review states it: a caster's `spec`, `info`
 * (talents), `empowerEnds` / `advancedActions` or the CONTENT of its
 * `spellCastEvents`, and an aura event's fields, are not in the key. No
 * product code writes them after the parse (checked by grep); a test that
 * changes one in place between two readings of the same stream gets the
 * first reading — build a new unit or a new `auraEvents` array instead.
 */
export function buildAuraIntervals(
  unit: ICombatUnit,
  combat: {
    startTime: number;
    endTime: number;
    units?: Readonly<Record<string, ICombatUnit>>;
  },
  castersById?: ReadonlyMap<
    string,
    Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> & CastParamCaster
  >,
  /** see `buildAuraIntervalsUncached`; a call that passes it is not cached
   * (its stream is a filtered copy, never the same array twice) */
  resyncRows?: ICombatUnit["auraEvents"],
): IAuraInterval[] {
  const events = unit.auraEvents;
  if (!events || !analysisDataReady() || resyncRows)
    return buildAuraIntervalsUncached(unit, combat, castersById, resyncRows);
  const casters: object = castersById ?? combat.units ?? NO_CASTERS;
  // the holder's own casts bound its own effect's evidence (T532), with
  // or without a casters container
  let castsFp = unit.spellCastEvents?.length ?? 0;
  if (castersById)
    for (const c of castersById.values())
      castsFp += c.spellCastEvents?.length ?? 0;
  // the round's units too: T331's re-application test falls back to them
  // for a source the caster map lacks (codex 85-tk-L8-T331-1 #8)
  if (combat.units)
    for (const c of Object.values(combat.units))
      castsFp += c.spellCastEvents?.length ?? 0;
  let byCasters = auraIntervalsCache.get(events);
  if (!byCasters) {
    byCasters = new WeakMap();
    auraIntervalsCache.set(events, byCasters);
  }
  let entries = byCasters.get(casters);
  if (!entries) {
    entries = [];
    byCasters.set(casters, entries);
  }
  // the close rows read the holder's killing blows (`auraCloseRow`)
  // …and an inferred end reads its periodic rows, missed ones too (T193),
  // or the holder's death during an extended Holy Fire run (GH #251).
  const dmgLen = unit.damageIn?.length ?? -1;
  const healLen = unit.healIn?.length ?? -1;
  const missLen = unit.missesIn?.length ?? -1;
  // …and its own effect's rows (T532, `OWN_EFFECT_END_EVIDENCE`)
  const dmgOutLen = unit.damageOut?.length ?? -1;
  const actionInLen = unit.actionIn?.length ?? -1;
  const actionOutLen = unit.actionOut?.length ?? -1;
  const deathLen = unit.deathRecords?.length ?? -1;
  const chargelessEndMs = chargelessReadEndMs(combat);
  const hit = entries.find(
    (e) =>
      e.unitId === unit.id &&
      e.len === events.length &&
      e.dmgLen === dmgLen &&
      e.healLen === healLen &&
      e.missLen === missLen &&
      e.dmgOutLen === dmgOutLen &&
      e.actionInLen === actionInLen &&
      e.actionOutLen === actionOutLen &&
      e.deaths === unit.deathRecords &&
      e.deathLen === deathLen &&
      e.startTime === combat.startTime &&
      e.endTime === combat.endTime &&
      e.castsFp === castsFp &&
      e.units === combat.units &&
      e.chargelessEndMs === chargelessEndMs,
  );
  if (hit) return hit.result.slice();
  const result = buildAuraIntervalsUncached(unit, combat, castersById);
  if (entries.length >= AURA_INTERVALS_ENTRIES_MAX) entries.shift();
  entries.push({
    unitId: unit.id,
    len: events.length,
    dmgLen,
    healLen,
    missLen,
    dmgOutLen,
    actionInLen,
    actionOutLen,
    deaths: unit.deathRecords,
    deathLen,
    startTime: combat.startTime,
    endTime: combat.endTime,
    castsFp,
    units: combat.units,
    chargelessEndMs,
    result,
  });
  return result.slice();
}
