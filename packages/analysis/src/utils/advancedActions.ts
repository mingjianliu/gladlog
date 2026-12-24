import {
  CombatUnitType,
  IAdvancedAction,
  ICombatUnit,
  loggedBetween,
} from "@gladlog/parser-compat";

import { binarySearchClosest, firstSampleAfter } from "./binarySearch";

const sortedAdvancedActionsCache = new WeakMap<
  IAdvancedAction[],
  IAdvancedAction[]
>();

/**
 * Returns a sorted view of unit.advancedActions by timestamp.
 * Caches the result in a WeakMap keyed by the actions array so that repeated
 * queries across a match (HP, resource, counterfactual) share the same sorted
 * reference in O(1) without in-place mutation or repeated sorting.
 */
export function getSortedAdvancedActions(
  unit: Pick<ICombatUnit, "advancedActions">,
): IAdvancedAction[] {
  const actions = unit.advancedActions ?? [];
  if (actions.length <= 1) return actions;

  const cached = sortedAdvancedActionsCache.get(actions);
  if (cached) return cached;

  let isSorted = true;
  for (let i = 1; i < actions.length; i++) {
    if (actions[i].logLine.timestamp < actions[i - 1].logLine.timestamp) {
      isSorted = false;
      break;
    }
  }

  const result = isSorted
    ? actions
    : [...actions].sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);
  sortedAdvancedActionsCache.set(actions, result);
  return result;
}

/** How far before the max-HP step a stale row is looked for: a form's rows are
 * rewritten within a few hundred ms (4f8a5947 2:33.08 → 2:33.28). */
export const STALE_MAX_HP_LOOKBACK_MS = 500;
/** "Current HP has not moved" across the step, as a share of the new max. */
const STALE_MAX_HP_CURRENT_SLACK = 0.05;
/** The dip a stale row must show, and how close the current over the new max
 * must sit to the reading before it, in HP points. */
const STALE_MAX_HP_MIN_DIP_PCT = 3;
const STALE_MAX_HP_RECOVERED_PCT = 5;
/** Across the step the current must be carried, not rescaled with the max: the
 * step's row is read against the row just before it, 0 = current rescaled by
 * new max / old max (a hit, then a proportional shift: the dip was HP), 1 =
 * current carried (a stale max). Only this pair decides: hits inside the run
 * move its first row (1-5-13 2:14, Rallying Cry ending, 0.5 s of hits on it).
 * 2,590 runs on the 605 raw logs: 2,333 sit in 0.75–1.25 and 109 below this
 * (fact7 r6, codex 03-2). */
const STALE_MAX_HP_STEP_CARRIES = 0.5;
/** A max-HP step UP: how far the current's rise (heals and hits between the
 * two rows taken out) may sit off the grant (new max − old max), as its share.
 * Fortifying Brew's 211,554 rose 211,554 (cf63da4a 1:43.5, T09). */
export const STALE_MAX_HP_GRANT_SLACK = 0.25;

/** The heals or hits (effective amounts, unsigned) logged after HP row
 * `from` and up to row `to`, in the log's line order (`loggedBetween`) — what
 * moved the current between two rows. Shared with the scan
 * `hpStaleMaxStepUp`. */
export function amountLoggedBetween(
  events:
    | readonly {
        logLine: { timestamp: number; lineIndex?: number };
        effectiveAmount?: number;
      }[]
    | undefined,
  from: { logLine: { timestamp: number; lineIndex?: number } },
  to: { logLine: { timestamp: number; lineIndex?: number } },
): number {
  let sum = 0;
  for (const d of events ?? [])
    if (loggedBetween(d.logLine, from.logLine, to.logLine))
      sum += Math.abs(d.effectiveAmount ?? 0);
  return sum;
}

const staleMaxHpRowsCache = new WeakMap<
  IAdvancedAction[],
  ReadonlyMap<IAdvancedAction, number>
>();

/**
 * fact7 D60 (4f8a5947 2:33.08, a Feral out of Bear Form): the rows the log
 * wrote between a max-HP drop's new current and its new max — the current
 * already on the new scale, the max still the old one. 151364 / 1361920 read
 * 11 %; the unit stood at 15.0 % the row before and 14.5 % (151771 / 1047640)
 * on the row after. No HP moved: a percentage over two scales.
 *
 * A run of rows, directly before a max-HP step down, whose current sits at the
 * step's own current, whose percentage fell off the reading before the run,
 * and whose current over the NEW max recovers that reading. A max that falls
 * with its current (the real loss of a buff) is not flagged.
 *
 * T09 (fact12 A15/B19, cf63da4a 1:43.534): a max-HP step UP the same way
 * round. Fortifying Brew (Rallying Cry, Fortitude) adds its grant to the
 * current at once, and the rows until the next max still carry the old one:
 * 453,513 → 665,067 over 1,057,720 read 63 %, the next row's max 1,269,274
 * puts it at 52 %. The run starts at the row whose current rose off the row
 * before by the grant (new max − old max, `STALE_MAX_HP_GRANT_SLACK`), the
 * heals and hits logged between the two taken out; a form or a buff that
 * rescales its current with the max, or rises it with a logged heal, has no
 * such row and is not flagged. The rows stay for every non-HP reader
 * (resources, positions): this is a filter on the HP percentage alone, read by
 * `unitHpSampleAt`, `hpTroughInWindow` and `hpAtPress`.
 *
 * fact8 D16 (21caf35a 1:42, a Warlock): damage the log itself wrote is no scale
 * artefact. A Ferocious Bite took 88,826 off 1,163,505, 0.3 s later the max
 * stepped down 3 % with the current carried, and all six rows of the hit went
 * as stale: `[STATE]` printed 98 for a real 89.3. Only the part of the dip the
 * hits between the two rows do not explain counts towards it.
 */
export function staleMaxHpRows(
  unit: Pick<ICombatUnit, "advancedActions" | "id"> &
    Partial<Pick<ICombatUnit, "damageIn" | "healIn">>,
): ReadonlySet<IAdvancedAction> {
  return new Set(staleMaxHpNewMax(unit).keys());
}

/**
 * `staleMaxHpRows`, each row with the max its current is on: the step's NEW
 * max (fact10 D18 / D33). The detection already proves it — the run's current
 * over the new max recovers the reading before it — so the row is a reading
 * on that scale, not a gap: dropped, the tick fell back to the reading before
 * the step and left out what happened in it (461265d4 1:55: Fortifying Brew
 * off, 907,158 / 1,057,720 = 86, printed the pre-step 88; 6e0b8761 0:14:
 * Fortitude dispelled, three hits on the new scale, printed 95 for 93).
 */
export function staleMaxHpNewMax(
  unit: Pick<ICombatUnit, "advancedActions" | "id"> &
    Partial<Pick<ICombatUnit, "damageIn" | "healIn">>,
): ReadonlyMap<IAdvancedAction, number> {
  const sorted = getSortedAdvancedActions(unit);
  const cached = staleMaxHpRowsCache.get(sorted);
  if (cached) return cached;
  const out = new Map<IAdvancedAction, number>();
  const rows = sorted.filter(
    (a) => a.advancedActorId === unit.id && a.advancedActorMaxHp > 0,
  );
  const pct = (a: IAdvancedAction) =>
    (100 * a.advancedActorCurrentHp) / a.advancedActorMaxHp;
  for (let j = 1; j < rows.length; j++) {
    const after = rows[j]!;
    const m0 = rows[j - 1]!.advancedActorMaxHp;
    const m1 = after.advancedActorMaxHp;
    if (m1 > m0) {
      // step up: the latest old-max row in the window whose current rose by
      // the grant starts the run
      const grant = m1 - m0;
      for (
        let k = j - 1;
        k > 0 &&
        rows[k]!.advancedActorMaxHp === m0 &&
        rows[k - 1]!.advancedActorMaxHp === m0 &&
        after.logLine.timestamp - rows[k]!.logLine.timestamp <=
          STALE_MAX_HP_LOOKBACK_MS;
        k--
      ) {
        // T09 attempt 2 (codex P2, 197491d6 r1 85.187): the heals and hits
        // between the two rows in the log's line order — an 81,677 Chain
        // Heal logged in the first row's own millisecond, after it, is the
        // rise, not a grant
        const rise =
          rows[k]!.advancedActorCurrentHp -
          rows[k - 1]!.advancedActorCurrentHp +
          amountLoggedBetween(unit.damageIn, rows[k - 1]!, rows[k]!) -
          amountLoggedBetween(unit.healIn, rows[k - 1]!, rows[k]!);
        if (Math.abs(rise - grant) <= STALE_MAX_HP_GRANT_SLACK * grant) {
          for (let r = k; r < j; r++) out.set(rows[r]!, m1);
          break;
        }
      }
      continue;
    }
    if (m1 === m0) continue;
    let i = j;
    while (
      i > 0 &&
      rows[i - 1]!.advancedActorMaxHp === m0 &&
      after.logLine.timestamp - rows[i - 1]!.logLine.timestamp <=
        STALE_MAX_HP_LOOKBACK_MS &&
      Math.abs(
        rows[i - 1]!.advancedActorCurrentHp - after.advancedActorCurrentHp,
      ) <=
        STALE_MAX_HP_CURRENT_SLACK * m1
    )
      i--;
    if (i === j || i === 0) continue;
    const before = pct(rows[i - 1]!);
    const first = rows[i]!;
    const last = rows[j - 1]!.advancedActorCurrentHp;
    const rescaled = (last * m1) / m0;
    const hitsInDip = amountLoggedBetween(unit.damageIn, rows[i - 1]!, first);
    if (
      before - pct(first) - (100 * hitsInDip) / m0 >=
        STALE_MAX_HP_MIN_DIP_PCT &&
      Math.abs((100 * first.advancedActorCurrentHp) / m1 - before) <=
        STALE_MAX_HP_RECOVERED_PCT &&
      after.advancedActorCurrentHp - rescaled >=
        STALE_MAX_HP_STEP_CARRIES * (last - rescaled)
    )
      for (let k = i; k < j; k++) out.set(rows[k]!, m1);
  }
  staleMaxHpRowsCache.set(sorted, out);
  return out;
}

/** How far before a max-HP step up's first new-max row a row on neither
 * scale is looked for (`neitherScaleHpRows`): 7792ca1a-r2's Bear Form wrote
 * its first part-rescaled row 537 ms before the new max. Measured from the
 * first such row, not from the reading before it (codex 85-tk-L11-T551-1
 * #5: 605 4d147ebf r0, rows 250 ms ahead of the new max, the reading
 * before them 1,440 ms). */
export const NEITHER_SCALE_LOOKBACK_MS = 1000;
/** How old the reading before such rows may be: the rows' readings are
 * carried from it by the heals and hits logged since (T551-1 codex #5). */
export const NEITHER_SCALE_BASELINE_MS = 3000;
/** A row on neither scale rose off the reading before the step by at least
 * this, in HP points of the old max, more than the heals and hits between
 * explain. */
const NEITHER_SCALE_MIN_JUMP_PCT = 3;

const neitherScaleCache = new WeakMap<
  IAdvancedAction[],
  ReadonlyMap<IAdvancedAction, number>
>();

/** The parser zeroes every heal's effective amount on a pet or guardian
 * (`convert.ts` `isPetOrGuardian`, by its kind or a `Pet-` GUID). */
function healsZeroedByParser(
  unit: Partial<Pick<ICombatUnit, "id" | "type">>,
): boolean {
  return (
    unit.type === CombatUnitType.Pet ||
    unit.type === CombatUnitType.Guardian ||
    !!unit.id?.startsWith("Pet-")
  );
}

/** The heal a row carries for these readings: its effective amount, or — on
 * a unit whose heals the parser zeroed (`healsZeroedByParser`) — its amount
 * (codex 85-tk-L11-T551-1 #3: 605 5305d5fa r0, a Raptor's 19,211 Chain Heal
 * read as no heal and its row taken for a rescale). A player's full overheal
 * is no heal (codex 85-tk-L11-T551-1b #4: 605 4d147ebf r0, a 54,891 Word of
 * Glory all overheal read as a heal and the Bear Form rows went unseen). */
function healLoggedBetween(
  heals: ICombatUnit["healIn"] | undefined,
  from: IAdvancedAction,
  to: IAdvancedAction,
  zeroed: boolean,
): number {
  let sum = 0;
  for (const h of heals ?? [])
    if (loggedBetween(h.logLine, from.logLine, to.logLine))
      sum += Math.abs((zeroed ? h.amount : h.effectiveAmount) || 0);
  return sum;
}

/**
 * T551 (GH #268 F1, 7792ca1a-r2 0:17.656, a druid into Bear Form): the rows a
 * max-HP step UP wrote with the current partly rescaled ahead of the max —
 * 927,117 / 1,100,020 = 84 %, then 1,066,184 / 1,100,020 = 97 % on the cast
 * row, then 1,387,069 / 1,644,523 = 84 % 537 ms later. Such a row's current
 * is on neither scale (65 % over the new max), so its logged current is no
 * HP reading: its reading is `A`'s taken back over the heals and hits logged
 * between (`A` − them, over the new max, as a current over the old max) —
 * the value this map holds, which `hpReadingRows` reads in its place (codex
 * 85-tk-L11-T551-1 #2: 1215 a91a6313 r5, a 55,962 hit inside such rows;
 * dropping them read the pre-hit 53 % for 49 %. 1b #3: carried forward from
 * `B` it read 48 %; 1b #2: 605 17664ae3 r1, Rallying Cry's additive grant
 * inside the rows, carried forward it read 81 % for 84 %).
 *
 * Before the first new-max row `A` (max m1 > m0), within
 * `NEITHER_SCALE_LOOKBACK_MS`: the nearest old-max row `B` such that `A`
 * recovers `B`'s reading (`STALE_MAX_HP_RECOVERED_PCT`, the heals and hits
 * logged between added to `B`'s current — the current was rescaled with the
 * max: `A` ≈ `B` × m1 / m0), and every old-max row between rose off `B` by at
 * least `NEITHER_SCALE_MIN_JUMP_PCT` more than the heals and hits between
 * explain, is none of `staleMaxHpNewMax`'s rows (read over the new max) and
 * is no reading `A` recovers on the old scale better than on the new
 * (codex 85-tk-L11-T551-1b #1 / 1c #1:
 * 605 ba4a6967 r0, an unlogged rise under Polymorph and then 872,556 /
 * 982,480 rescaled whole to 959,819 / 1,080,728 — the rows were real and
 * the 5:43 tick read 72 % for 76 %).
 * A row between already on the new scale counts too (codex
 * 85-tk-L11-T551-1 #1: 1215 a91a6313 r2, a partial row and then one fully
 * rescaled under the old max — required to be on neither, the whole run
 * was refused and the 3:19 tick read 81 % at 54 %). The rows lie within
 * `NEITHER_SCALE_LOOKBACK_MS` of `A`, `B` within
 * `NEITHER_SCALE_BASELINE_MS`. The scale-agnostic signature of a partial
 * multiplicative rescale; Fortifying Brew's additive grant is
 * `staleMaxHpNewMax`'s.
 */
export function neitherScaleHpRows(
  unit: Pick<ICombatUnit, "advancedActions" | "id"> &
    Partial<Pick<ICombatUnit, "damageIn" | "healIn" | "type">>,
  lookbackMs: number = NEITHER_SCALE_LOOKBACK_MS,
): ReadonlyMap<IAdvancedAction, number> {
  const sorted = getSortedAdvancedActions(unit);
  const memo = lookbackMs === NEITHER_SCALE_LOOKBACK_MS;
  const cached = memo ? neitherScaleCache.get(sorted) : undefined;
  if (cached) return cached;
  const out = new Map<IAdvancedAction, number>();
  const stale = staleMaxHpNewMax(unit);
  const rows = sorted.filter(
    (a) => a.advancedActorId === unit.id && a.advancedActorMaxHp > 0,
  );
  const zeroed = healsZeroedByParser(unit);
  for (let j = 1; j < rows.length; j++) {
    const A = rows[j]!;
    const m0 = rows[j - 1]!.advancedActorMaxHp;
    const m1 = A.advancedActorMaxHp;
    if (m1 <= m0) continue;
    const t = A.logLine.timestamp;
    // Every candidate baseline B is at most NEITHER_SCALE_BASELINE_MS
    // before A. Narrow the two streams once per step, keeping both edge
    // milliseconds and original order. loggedBetween still resolves ties.
    const near = (e: { logLine: { timestamp: number } }) => {
      const at = e.logLine.timestamp;
      return at <= t && t - at <= NEITHER_SCALE_BASELINE_MS;
    };
    let heals: ICombatUnit["healIn"] | undefined;
    let hits: ICombatUnit["damageIn"] | undefined;
    const net = (a: IAdvancedAction, b: IAdvancedAction) => {
      heals ??= unit.healIn?.filter(near) ?? [];
      hits ??= unit.damageIn?.filter(near) ?? [];
      return healLoggedBetween(heals, a, b, zeroed) - amountLoggedBetween(hits, a, b);
    };
    for (let i = j - 2; i >= 0; i--) {
      const B = rows[i]!;
      if (B.advancedActorMaxHp !== m0) break;
      if (t - rows[i + 1]!.logLine.timestamp > lookbackMs) break;
      if (t - B.logLine.timestamp > NEITHER_SCALE_BASELINE_MS) break;
      // how far `A` lies from `r` + the net since, in points: read on the
      // old scale (over m0) and on the new (the current already rescaled or
      // granted, over m1)
      const offOld = (r: IAdvancedAction) =>
        Math.abs(
          (100 * A.advancedActorCurrentHp) / m1 -
            (100 * (r.advancedActorCurrentHp + net(r, A))) / m0,
        );
      const offNew = (r: IAdvancedAction) =>
        (100 *
          Math.abs(
            A.advancedActorCurrentHp - (r.advancedActorCurrentHp + net(r, A)),
          )) /
        m1;
      // `A` recovers `r` as an old-scale reading — and better than as one
      // already on the new scale (codex 85-tk-L11-T551-1c #1: 605 1fe176c6
      // r0 3:04, 491,168 under the old max with Ancestral Vigor's grant on
      // it, 1.8 points off the old scale and 0 off the new, read 40 for 36)
      const recovers = (r: IAdvancedAction) =>
        offOld(r) <= STALE_MAX_HP_RECOVERED_PCT && offOld(r) < offNew(r);
      if (offOld(B) > STALE_MAX_HP_RECOVERED_PCT) continue;
      const mid = rows.slice(i + 1, j);
      const carried = (r: IAdvancedAction) =>
        Math.min(m0, Math.max(0, B.advancedActorCurrentHp + net(B, r)));
      const rescaled = mid.every(
        (r) =>
          !stale.has(r) &&
          !recovers(r) &&
          (100 * (r.advancedActorCurrentHp - carried(r))) / m0 >=
            NEITHER_SCALE_MIN_JUMP_PCT,
      );
      if (!rescaled) continue;
      // `A` taken back over the net since, as a current over m0
      for (const r of mid)
        out.set(
          r,
          Math.min(
            m0,
            Math.max(0, ((A.advancedActorCurrentHp - net(r, A)) * m0) / m1),
          ),
        );
      break;
    }
  }
  if (memo) neitherScaleCache.set(sorted, out);
  return out;
}

/** The arena's Dampening aura (`utils/dampening.ts` `DAMPENING_AURA_ID`,
 * equality unit-tested): on every player from the gates' opening, taken off
 * only when the arena lets the player go. */
export const ARENA_LEAVE_AURA_ID = "110310";
/** How far before its Dampening comes off a leaving unit's HP is reset to
 * full. 605 | 1215 raw logs, living units inside the round: 6 | 5 unexplained
 * jumps to full with the Dampening removal 0–283 ms after them (0, 0, 20,
 * 101, 180, 283 | 1, 9, 26, 174, 263) and none between 284 ms and 3 s. */
export const ARENA_LEAVE_RESET_LEAD_MS = 500;
/** A reset is a jump to full no heal covers: what the heals and hits logged
 * between the two rows leave unexplained, as a share of the max. */
const ARENA_LEAVE_RESET_MIN_JUMP = 0.05;

/** A death's aura removals are logged up to this long before its UNIT_DIED
 * row: that Dampening removal is the death's, not a leave. */
const ARENA_LEAVE_DEATH_ROW_MS = 100;

type LeaveUnit = Pick<ICombatUnit, "advancedActions" | "id"> &
  Partial<
    Pick<ICombatUnit, "auraEvents" | "damageIn" | "healIn" | "deathRecords">
  >;
const arenaLeaveCutCache = new WeakMap<IAdvancedAction[], number>();

/**
 * The index (in `getSortedAdvancedActions`) of the first row that is no
 * combat reading because the unit has LEFT the arena, or the row count when
 * it never did (GH #225 R1, user ruling 2026-12-02; pipeline T444). A player
 * who leaves a decided match is reset: the enemy's DoTs come off in one
 * batch, the HP fields jump to full with no heal behind them, and up to
 * 0.3 s later the Dampening aura is removed (ba983780: 8 % at 4:24.83,
 * 1,329,420 / 1,329,420 at 4:24.86, ARENA_MATCH_END at 4:25.2 — `[MATCH
 * END]` printed 100 % and the 4:25 tick left the unit out as "at full
 * health"). The same class as the Spirit of Redemption form (fact12 D23):
 * an HP field that is no HP of the fight.
 *
 * The cut is the reset row — the first row inside
 * `ARENA_LEAVE_RESET_LEAD_MS` before the Dampening removal that is at full
 * after a row below it, by more than the heals and hits between the two
 * explain — else the first row after the removal (a Solo Shuffle round's
 * end takes the aura off first and resets after it). A unit that died
 * before its Dampening came off is not read here: death has its own rules.
 */
export function arenaLeaveCutIndex(unit: LeaveUnit): number {
  const rows = getSortedAdvancedActions(unit);
  // a caller that hands only the rows (no aura rows) is told "never left"
  // and its answer is not kept for the unit's full view (codex
  // 85-tk-L3-T444-1 #8)
  if (unit.auraEvents === undefined) return rows.length;
  const hit = arenaLeaveCutCache.get(rows);
  if (hit !== undefined) return hit;
  let cut = rows.length;
  let leftAt: number | undefined;
  let leftLine: number | undefined;
  for (const e of unit.auraEvents)
    if (
      e.spellId === ARENA_LEAVE_AURA_ID &&
      e.logLine.event === "SPELL_AURA_REMOVED" &&
      (leftAt === undefined || e.logLine.timestamp < leftAt)
    ) {
      leftAt = e.logLine.timestamp;
      leftLine = e.logLine.lineIndex;
    }
  if (
    leftAt !== undefined &&
    !(unit.deathRecords ?? []).some(
      (d) => d.timestamp <= leftAt! + ARENA_LEAVE_DEATH_ROW_MS,
    )
  ) {
    const own = (a: IAdvancedAction) =>
      a.advancedActorId === unit.id && a.advancedActorMaxHp > 0;
    let prev: IAdvancedAction | undefined;
    for (let i = 0; i < rows.length; i++) {
      const a = rows[i]!;
      const t = a.logLine.timestamp;
      // after the removal: a later millisecond, or a later line of its own
      // (#5)
      if (
        t > leftAt ||
        (t === leftAt &&
          leftLine !== undefined &&
          a.logLine.lineIndex !== undefined &&
          a.logLine.lineIndex > leftLine)
      ) {
        cut = Math.min(cut, i);
        break;
      }
      if (!own(a)) continue;
      // each row over the max it is on (`hpReadingMaxHp`): a stale-max row
      // at its old max is not at full (#3)
      const max = hpReadingMaxHp(unit, a);
      const before = prev;
      if (
        before &&
        t >= leftAt - ARENA_LEAVE_RESET_LEAD_MS &&
        a.advancedActorCurrentHp >= max &&
        before.advancedActorCurrentHp < hpReadingMaxHp(unit, before) &&
        a.advancedActorCurrentHp -
          before.advancedActorCurrentHp +
          amountLoggedBetween(unit.damageIn, before, a) -
          amountLoggedBetween(unit.healIn, before, a) -
          // a heal logged in the row's own millisecond after it is the
          // rise all the same (#4)
          (unit.healIn ?? []).reduce(
            (sum, h) =>
              h.logLine.timestamp === t &&
              !loggedBetween(h.logLine, before.logLine, a.logLine)
                ? sum + Math.abs(h.effectiveAmount ?? 0)
                : sum,
            0,
          ) >=
          ARENA_LEAVE_RESET_MIN_JUMP * max
      ) {
        cut = i;
        break;
      }
      prev = a;
    }
  }
  arenaLeaveCutCache.set(rows, cut);
  return cut;
}

const hpReadingRowsCache = new WeakMap<IAdvancedAction[], IAdvancedAction[]>();

/** The rows a point HP reading may stand on: every row up to the unit's
 * leaving the arena (`arenaLeaveCutIndex`), a stale-max one read over its new
 * max (`hpReadingMaxHp`, fact10 D18 / D33 — it used to be dropped), and one
 * on neither scale in a copy carrying its reading (`neitherScaleHpRows`,
 * T551). */
export function hpReadingRows(unit: LeaveUnit): IAdvancedAction[] {
  const rows = getSortedAdvancedActions(unit);
  const cut = arenaLeaveCutIndex(unit);
  const neither = neitherScaleHpRows(unit);
  if (cut >= rows.length && neither.size === 0) return rows;
  const hit = hpReadingRowsCache.get(rows);
  if (hit) return hit;
  const out = rows.slice(0, cut).map((a) => {
    const cur = neither.get(a);
    return cur === undefined ? a : { ...a, advancedActorCurrentHp: cur };
  });
  hpReadingRowsCache.set(rows, out);
  return out;
}

/** Pick a row on the shared health index. A nearest reading takes the last
 * line at the nearest timestamp (earlier on a tie). A past-preferred reading
 * takes the last past line or, when out of reach, the first future line. */
export function hpReadingRowAt(
  unit: LeaveUnit,
  ms: number,
  radiusMs: number,
  order: "nearest" | "past-preferred",
): IAdvancedAction | null {
  const rows = hpReadingRows(unit);
  const timeOf = (row: IAdvancedAction) => row.logLine.timestamp;
  let row: IAdvancedAction | null;
  if (order === "nearest") {
    row = binarySearchClosest(rows, ms, timeOf);
  } else {
    const next = firstSampleAfter(rows, ms, timeOf);
    const past = rows[next - 1];
    const future = rows[next];
    row =
      past && ms - timeOf(past) <= radiusMs
        ? past
        : future && timeOf(future) - ms <= radiusMs
          ? future
          : null;
  }
  if (
    !row ||
    row.advancedActorId !== unit.id ||
    row.advancedActorMaxHp <= 0 ||
    Math.abs(timeOf(row) - ms) > radiusMs
  )
    return null;
  return row;
}

/** The max HP a row's current is on: the logged max, or a stale-max row's
 * new max (`staleMaxHpNewMax`). Every HP percentage of a row reads it. */
export function hpReadingMaxHp(
  unit: Pick<ICombatUnit, "advancedActions" | "id"> &
    Partial<Pick<ICombatUnit, "damageIn" | "healIn">>,
  a: IAdvancedAction,
): number {
  return staleMaxHpNewMax(unit).get(a) ?? a.advancedActorMaxHp;
}
