import {
  AtomicArenaCombat,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import type { AccusedButton } from "../analysis/types";
import {
  countsAsKillWindowDefensiveInHand,
  isKillWindowMajorDefensive,
  KW_MAJOR_DEF_MIN_CD_S,
  kwCooldownSeconds,
  unpressedKitDefensiveInHand,
} from "../data/abilityProfile";
import { castAndEffectIds, castsOfEffectAura } from "../data/castEffectAuras";
import { SELF_WALL_AURA_TO_CAST_ID } from "../data/mitigationData";
import { getEnglishSpellName, spellEffectData } from "../data/spellEffectData";
import { SpellTag } from "../data/spellTypes";
import {
  AURA_MASTERY_ID,
  auraMasteryPressWallStartMs,
  isNoWallButtonOf,
  isNoWallPress,
} from "./auraMasteryBranch";
import { isCasterSideLinkAura } from "./brokenRowBreaker";
import { buffFullDurationForCaster } from "./buffDuration";
import {
  analyzePlayerCCAndTrinket,
  ccSecondsInSpan,
  type ICCInstance,
} from "./ccTrinketAnalysis";
import { combatMemo, roundFingerprint, unitTokens } from "./combatMemo";
import { extractSpiritOfRedemptionIntervals } from "./combatStates";
import {
  cdHelpsRecipient,
  cdReadiness,
  chargeAvailabilityTransitions,
  entryAvailabilityTransitions,
  extractMajorCooldowns,
  specToString,
  standingFlips,
  unitCooldownEntry,
  unitCooldownOf,
} from "./cooldowns";
import { DefensiveState } from "./defensiveLifecycle";
import {
  areaSaveSpansOnS,
  AURA_EMPOWERING_WALLS,
  empoweredAuraSpansOnS,
  enemyDefensiveEvents,
  type ISaveAuraInterval,
  isBelowWallFloorExternal,
  isRiderShieldExternal,
  KW_REDIRECT_PROTECTION_AURA_IDS,
  KW_SPAN_UNSEEN_AURA_IDS,
  ownSaveSpanS,
  ownWallSpanS,
  readDefensiveAuraIntervals,
  renderedExternalSpanS,
  SAVE_CAST_AURA_PAIR_S,
  stealthImmunityPressActionEndS,
  untargetableEndS,
  wallTableIdOfAura,
} from "./enemyDefensives";
import { isAttackerSideAbsorb, isDeferralAbsorb } from "./incomingPressure";
import {
  kwAuraReadPressesS,
  kwAuraReadUnpressedInHand,
} from "./kwAuraReadPresses";
import { fmtTime, renderedWindowSeconds, toRenderSecond } from "./renderGrid";
import { roundEndMs } from "./roundEnd";
import { dropsUnknown, readTogether, sayingHeld, stackOn,untold } from "./stackReadiness";
// GH #31 ② (2026-09-02): the hand list is replaced by the shared official-face
// predicate; the curated remainder lives as its registered fallback floor.
import { summonOwnerById } from "./summonOwner";
import { firstDeathMs } from "./unitDeath";
import { unusedKitRows } from "./unusedKitRows";
import { roomFor } from "./wholeLists";

/** Minimum vulnerability window duration to surface (seconds) */
const MIN_VULN_SECONDS = 5;
/** Fallback buff duration when spellEffectData has no durationSeconds.
 *  GH #34 batch 4 (2026-08-28): of the 39 externalOrBigDefensiveSpellIds this
 *  file tracks, exactly ONE lacks an official duration — Rallying Cry 97462,
 *  whose cast spell has DurationIndex 0 in DB2 (the buff lives on 97463). So
 *  this fallback fires for Rallying Cry only, and 8s under-states it: the 97463
 *  aura's official duration is 10s (SpellDuration 1 → 10000ms). Wiring that is a
 *  data-override decision recorded on the issue, not made here. Any other
 *  id reaching this branch means the generated table regressed. */
const DEFAULT_BUFF_DURATION_S = 8;
// CAPITALIZE_RATIO (1.2× match-average rate) removed 2026-08-19: measured on
// n=300 (GH #16), only 4 of 3486 windows ever cleared it — the denominator
// (whole-match average team rate × a 36s-median window) was unreachable by
// construction, so the prompt printed NOT CAPITALISED on 99.9% of windows.
// The team-level "did we convert" judgment now lives in the [KILL ATTEMPTS]
// block (per-attempt team-focus share + outcome); this block renders facts
// only.

// ── Burst sub-windows (2026-07-17 kill-window redesign) ──────────────────────
// Vulnerability spans are a long-lived STATE (corpus median 36s, p99 156s —
// enemy defensives have 2–3min CDs vs ~8s buffs), not a kill opportunity.
// [KILL WINDOW] rendering anchors on actual team damage bursts inside the
// span; spans with no qualifying burst render as [VULNERABLE] (never punished).
// Shared-predicate rule: these constants are the spec for any gate that
// re-derives bursts from the log.
/** A gap of more than this between team damage events on the target splits bursts. */
export const KW_BURST_GAP_S = 5;
/** Minimum clustered damage for a burst to qualify as a kill attempt. */
export const KW_BURST_MIN_DAMAGE = 30_000;
/** Max bursts rendered per vulnerability span (top by damage, chronological). */
export const KW_MAX_BURSTS = 2;
/**
 * Soft max burst length: sustained dot pressure bridges every 5s gap, so
 * clusters longer than this split recursively at their largest internal lull
 * (first full-corpus pass left p90=50s/max=193s "bursts").
 */
export const KW_BURST_SOFT_MAX_S = 20;

export interface IBurstSubWindow {
  fromSeconds: number;
  toSeconds: number;
  /** Total friendly damage to the target inside this burst — the health it
   * lost. */
  damage: number;
  /** What the target's shields absorbed of the team's hits inside this burst
   * (fact2 R7). A burst is found, floored and ranked on `damage + absorbed`
   * — the measure KILL ATTEMPTS' floor reads. */
  absorbed: number;
}

/**
 * Clusters friendly damage events on the window's target into bursts
 * (gap > KW_BURST_GAP_S splits; clusters over KW_BURST_SOFT_MAX_S re-split at
 * their largest lull; clusters under KW_BURST_MIN_DAMAGE dropped; top
 * KW_MAX_BURSTS by damage, returned chronologically).
 */
export function computeBurstSubWindows(
  damageEvents: Array<{ t: number; amount: number; absorbed?: true }>,
  spanFrom: number,
  spanTo: number,
): IBurstSubWindow[] {
  // fact2 R7, user ruling 2026-10-20 (option A): absorbed hits count — the
  // burst is found and floored on what the team's hits did, landed or eaten
  // by a shield (605 against landed-only: +412 [KILL WINDOW], −217
  // [VULNERABLE] "not punished", no candidate moved)
  if (damageEvents.length === 0) return [];
  const sorted = [...damageEvents].sort((a, b) => a.t - b.t);

  // Gap-based clustering, keeping the event lists for recursive splitting.
  type Ev = { t: number; amount: number; absorbed?: true };
  const rawClusters: Ev[][] = [];
  let cur: Ev[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const e = sorted[i];
    if (e.t - cur[cur.length - 1].t > KW_BURST_GAP_S) {
      rawClusters.push(cur);
      cur = [e];
    } else {
      cur.push(e);
    }
  }
  rawClusters.push(cur);

  // Sustained dot pressure bridges every gap; chop over-long clusters at their
  // largest internal lull so each burst stays a single readable attempt.
  const splitLong = (events: Ev[]): Ev[][] => {
    const dur = events[events.length - 1].t - events[0].t;
    if (dur <= KW_BURST_SOFT_MAX_S || events.length < 2) return [events];
    let splitAt = 1;
    let maxGap = -1;
    for (let i = 1; i < events.length; i++) {
      const gap = events[i].t - events[i - 1].t;
      if (gap > maxGap) {
        maxGap = gap;
        splitAt = i;
      }
    }
    return [
      ...splitLong(events.slice(0, splitAt)),
      ...splitLong(events.slice(splitAt)),
    ];
  };

  const clusters: IBurstSubWindow[] = rawClusters
    .flatMap(splitLong)
    .map((evs) => ({
      fromSeconds: evs[0].t,
      toSeconds: evs[evs.length - 1].t,
      damage: evs.reduce((s, e) => s + (e.absorbed ? 0 : e.amount), 0),
      absorbed: evs.reduce((s, e) => s + (e.absorbed ? e.amount : 0), 0),
    }));
  const hit = (c: IBurstSubWindow) => c.damage + c.absorbed;

  return (
    clusters
      .filter((c) => hit(c) >= KW_BURST_MIN_DAMAGE)
      .sort((a, b) => hit(b) - hit(a))
      .slice(0, roomFor(KW_MAX_BURSTS))
      .sort((a, b) => a.fromSeconds - b.fromSeconds)
      // Widen to at least ~2s (single-hit clusters would render zero-width),
      // clamped to the vulnerability span.
      .map((c) => ({
        ...c,
        // the absorbed part over the cluster's own hits — the same stretch
        // `damage` sums — whether or not it counted toward finding it
        absorbed: damageEvents
          .filter(
            (e) => e.absorbed && e.t >= c.fromSeconds && e.t <= c.toSeconds,
          )
          .reduce((s, e) => s + e.amount, 0),
        fromSeconds: Math.max(spanFrom, c.fromSeconds - 0.5),
        toSeconds: Math.min(
          spanTo,
          Math.max(c.toSeconds + 0.5, c.fromSeconds + 1.5),
        ),
      }))
  );
}

// ── Event-driven state machine types ─────────────────────────────────────────

type EventKind = "CD_READY" | "CD_USED" | "BUFF_EXPIRED";

interface IStateEvent {
  time: number;
  kind: EventKind;
  spellId: string;
  spellName: string;
  /** CD_USED only: this press spent the spell's LAST charge in hand (−1 to
   * the available count); a press with a charge left keeps it available. */
  spendsLast?: boolean;
  /** CD_USED only: the press puts up nothing the span counts as a defense
   * (`KW_IN_HAND_ONLY_DEFENSIVE_IDS`: a rewind) — it only spends the charge. */
  holdsNothing?: boolean;
}

// ── Public interface ──────────────────────────────────────────────────────────

export interface IFriendlyOffensiveState {
  playerName: string;
  playerSpec: string;
  spellName: string;
  /** true when the CD was available but no cast occurred inside the vulnerability window */
  wasIdled: boolean;
  /** seconds the player was under any CC during this vulnerability window */
  ccDurationInWindow: number;
}

export interface IOffensiveWindow {
  targetUnitId: string;
  targetName: string;
  targetSpec: string;
  fromSeconds: number;
  toSeconds: number;
  durationSeconds: number;
  /** Total friendly damage dealt to this enemy during the window — the health
   * it lost (absorbed hits not counted) */
  friendlyDamageInWindow: number;
  /** What the enemy's shields absorbed of the same team's hits in the window
   * (fact2 R7) — printed beside the total, never folded into it */
  friendlyAbsorbedInWindow: number;
  /** friendlyDamageInWindow / expected damage for same duration at match average rate */
  // damageRatio / capitalized removed 2026-08-19 — see the note where
  // CAPITALIZE_RATIO used to live.
  /** Per-player offensive CD state during this window */
  friendlyOffensives: IFriendlyOffensiveState[];
  /** whether another was in hand is not known (`untold`) */
  friendlyUntold?: true;
  /**
   * Team damage bursts inside the span (kill attempts). Empty = the enemy sat
   * defenseless and was never meaningfully punished.
   */
  bursts: IBurstSubWindow[];
  /** With the action stack on: the target's defensives the window says are all
   * gone, and whether the stack showed each to be, all the way. A card that
   * stands on the window stands on them (`AccusedButton.premise`). */
  defensesDown?: AccusedButton[];
  /** …and the ones whose return ends it, `ledger` where the stack does not
   * say so: the span is open there, a reader that counts its last instant in
   * goes by this (`windowsAt`) */
  backAtEnd?: { spellId: string; ledger: boolean }[];
  /** Told to a reader (`killWindowsTold`): its bursts hold, how long the
   * target was defenseless turns on a button nothing is said of. */
  spanUntold?: true;
}

/** For a reader that counts a window's last instant in it: the windows at
 * `atS`, each with what it stands on there. A defensive the stack shows back
 * at that instant ends the window before it; one only the ledger has back
 * leaves it open. */
export function windowsAt<
  W extends Pick<
    IOffensiveWindow,
    "fromSeconds" | "toSeconds" | "defensesDown" | "backAtEnd"
  >,
>(windows: readonly W[], atS: number): W[] {
  return windows.flatMap((w) => {
    if (atS < w.fromSeconds || atS > w.toSeconds) return [];
    const back = atS === w.toSeconds ? (w.backAtEnd ?? []) : [];
    if (!back.length) return [w];
    if (back.some((b) => !b.ledger)) return [];
    return [
      {
        ...w,
        defensesDown: w.defensesDown?.map((b) =>
          back.some((x) => x.spellId === b.spellId) ? { ...b, proven: false } : b,
        ),
      },
    ];
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// ── Core computation ──────────────────────────────────────────────────────────

/**
 * Finds windows where an enemy had NO major defensive buff active and NO major
 * defensive CD available — i.e. their defensives were both spent and expired.
 *
 * Uses an event-driven state machine with three event kinds:
 *   CD_READY   — CD becomes available (start of match, or after cooldown elapses)
 *   CD_USED    — cast detected; buff begins, CD goes on cooldown
 *   BUFF_EXPIRED — buff duration ends; enemy is now defenseless
 *
 * Vulnerability = Available == 0 AND Active == 0.
 */
/** Consume one emptying flip recorded at `t` (see computeOffensiveWindows). */
function takeFlip(flips: Map<number, number>, t: number): boolean {
  const k = flipKey(t);
  const n = flips.get(k) ?? 0;
  if (n <= 0) return false;
  flips.set(k, n - 1);
  return true;
}

/** A flip's key: whole milliseconds. A press time sent through a rate
 * window's warped clock and back comes out a few ulps off (codex R6C-16 #2:
 * Time Dilation pressed at 31.909 s emptied at 31.908999999999995 — the
 * exact-key lookup missed it and left a phantom charge for the round);
 * the log's own grid is the millisecond. */
function flipKey(t: number): number {
  return Math.round(t * 1000);
}

/** `spans` minus every interval of `cuts` (both in seconds; `cuts` may
 * overlap each other). Pieces keep their order. */
export function subtractIntervals(
  spans: ReadonlyArray<{ from: number; to: number }>,
  cuts: ReadonlyArray<{ from: number; to: number; point?: true }>,
): Array<{ from: number; to: number }> {
  let out = spans.map((s) => ({ ...s }));
  for (const c of cuts) {
    // an empty cut removes nothing — it must not split a span in two…
    // …unless it is a `point`: protection that was up for one instant (a
    // pressed shield applied, hit and removed in one millisecond, user
    // ruling R99) breaks the span there. The instant itself belongs to the
    // piece that BEGINS there, as the end of a positive cut does (the hit
    // that takes a shield off at `c.to` is the later piece's): the earlier
    // piece stops a millisecond short, so the two pieces share no instant —
    // the per-window sums read `[from, to]` closed, and a shared endpoint
    // counted the hit that ate the shield in both (codex 85-tk-WIN-T164-4
    // #1: d5c8aca1 r1, the Mortal Strike at 41.723 s, 26,501 landed and
    // 31,091 absorbed, twice)
    if (!(c.to > c.from) && !(c.point && c.to === c.from)) continue;
    const next: Array<{ from: number; to: number }> = [];
    for (const s of out) {
      if (c.to <= s.from || c.from >= s.to) {
        next.push(s);
        continue;
      }
      const pointCut = c.to === c.from;
      if (c.from > s.from)
        next.push({
          from: s.from,
          to: pointCut ? (flipKey(c.from) - 1) / 1000 : c.from,
        });
      if (c.to < s.to) next.push({ from: c.to, to: s.to });
    }
    out = next;
  }
  return out;
}

/**
 * Does the span's state machine time a CAST of this spell (step 1)? A roster
 * spell with official data — admission on the official number the predicate
 * itself reads (`kwCooldownSeconds`; it already enforced
 * >= KW_MAJOR_DEF_MIN_CD_S). One test for the cast scan and for step 2b's
 * "is this wall's press the machine's" (`ownWallSpanS`).
 */
function timesCastOf(spellId: string): boolean {
  return (
    isKillWindowMajorDefensive(spellId) &&
    !!spellEffectData[spellId] &&
    kwCooldownSeconds(spellId) >= KW_MAJOR_DEF_MIN_CD_S
  );
}

/** Inverse of `SELF_WALL_AURA_TO_CAST_ID`: a cast-keyed wall → its logged aura. */
const WALL_CAST_TO_AURA_ID: Readonly<Record<string, string>> =
  Object.fromEntries(
    Object.entries(SELF_WALL_AURA_TO_CAST_ID).map(([aura, cast]) => [
      cast,
      aura,
    ]),
  );

/** From which second does the press `enemy` made of `spellId` at
 * `castTimeSeconds` protect it in the kill-window state machine: the press
 * itself for every spell but Aura Mastery, whose wall is read by the one
 * reading of it (`auraMasteryPressWallStartMs`) — the switch to Devotion
 * Aura for a press made under Concentration Aura, `undefined` for a press
 * that was the immunity throughout (the button is spent, nothing is held;
 * assembly review 80-PIPE-170b-B156 #1). */
export function kwPressProtectionStartS(
  enemy: Pick<ICombatUnit, "id" | "auraEvents">,
  spellId: string,
  castTimeSeconds: number,
  matchStartMs: number,
): number | undefined {
  if (spellId !== AURA_MASTERY_ID) return castTimeSeconds;
  const pressAtMs = Math.round(matchStartMs + castTimeSeconds * 1000);
  const startMs = auraMasteryPressWallStartMs(enemy, pressAtMs);
  return startMs === undefined
    ? undefined
    : startMs === pressAtMs
      ? castTimeSeconds
      : (startMs - matchStartMs) / 1000;
}

/**
 * How long the span's state machine holds "not defenseless" for a press of
 * `spellId` by `unit` (step 1): the caster's own official buff length from
 * the cast row — null for a press the machine does not time (not a roster
 * defensive, or one that cannot protect its caster). The one reading for
 * the machine and for corpusFactScan4's `defenselessExternalCaster`
 * (codex 85-tk-J-T74-1 #1: the scan timed every press with a duration).
 */
export function kwTimedPressLengthS(
  unit: ICombatUnit,
  spellId: string,
  castMs: number,
): number | null {
  if (!timesCastOf(spellId) || !cdHelpsRecipient({ spellId }, true))
    return null;
  const b = buffFullDurationForCaster(
    WALL_CAST_TO_AURA_ID[spellId] ?? spellId,
    unit,
    castMs,
  );
  return b && b > 0 ? b : DEFAULT_BUFF_DURATION_S;
}

/**
 * User ruling R50 (2026-11-18, GitHub #223): the absorb shields whose press
 * the span machine holds only until their own REMOVED row — Anti-Magic
 * Shell, both ids. A broken shield is down (605: a Spellwarden shield
 * REMOVED ~1 s after its press held `defenseless` off for 5 s more and
 * dropped the burst inside it, 1005k → 624k). Every other timed press keeps
 * D6 / D76's official length.
 */
export const KW_HOLD_ENDS_AT_REMOVED_IDS: ReadonlySet<string> = new Set([
  "48707",
  "410358",
]);

/**
 * Where an R50 shield's press (`KW_HOLD_ENDS_AT_REMOVED_IDS`) by `holder` at
 * `castMs` ends the span machine's hold, in seconds from `matchStartMs`: the
 * REMOVED that closed the press's own aura run, read from the holder's rows
 * in log order (not from the interval builder, which joins a REMOVED and a
 * re-APPLIED of one millisecond, closes a run on another caster's row, and
 * infers starts — codex 85-claude-b-T350-1…-4):
 *  - the run: the holder's own APPLIED (its GUID or its name) of the shield
 *    nearest the press within `SAVE_CAST_AURA_PAIR_S`, still open after the
 *    press — a run whose close is logged in or before the press's
 *    millisecond is an earlier shield's;
 *  - its close: the first REMOVED of the shield after it in log order that
 *    is the holder's own, or has no source while no other caster's run of
 *    the shield (an APPLIED or REFRESH with no REMOVED of its own yet) is
 *    open; a source-less close that is ambiguous is passed over; another
 *    caster's REMOVED never closes it.
 * Undefined for every other spell, for a press with no own APPLIED to pair,
 * and for a run with no close of its own logged: the official hold stands.
 * The one reading for the machine (the press's hold, step 1, and the
 * shield's own aura cut, step 2b), corpusFactScan4's
 * `defenselessExternalCaster` and scan5 t350.
 */
export function kwShieldPressCloseS(
  holder: Pick<ICombatUnit, "id" | "name" | "auraEvents">,
  spellId: string,
  castMs: number,
  matchStartMs: number,
): number | undefined {
  if (!KW_HOLD_ENDS_AT_REMOVED_IDS.has(spellId)) return undefined;
  const auraId = WALL_CAST_TO_AURA_ID[spellId] ?? spellId;
  const rows = (holder.auraEvents ?? [])
    .map((r, i) => ({ r, i }))
    .filter(
      ({ r }) => r.destUnitId === holder.id && String(r.spellId) === auraId,
    )
    .sort((x, y) => x.r.logLine.timestamp - y.r.logLine.timestamp || x.i - y.i)
    .map(({ r }) => r);
  const tsOf = (r: (typeof rows)[number]) => r.logLine.timestamp;
  const evOf = (r: (typeof rows)[number]) => r.logLine.event;
  const nil = (src: string | undefined) => !src || /^0+$/.test(src);
  const own = (r: (typeof rows)[number]) =>
    r.srcUnitId === holder.id || r.srcUnitName === holder.name;
  /** another caster's run open just before row `j` */
  const otherOpenBefore = (j: number): boolean => {
    const open = new Set<string>();
    for (let k = 0; k < j; k++) {
      const r = rows[k]!;
      const e = evOf(r);
      if (
        (e === LogEvent.SPELL_AURA_APPLIED ||
          e === LogEvent.SPELL_AURA_REFRESH) &&
        !nil(r.srcUnitId)
      )
        open.add(own(r) ? "\u0000own" : r.srcUnitId);
      else if (e === LogEvent.SPELL_AURA_REMOVED) {
        if (!nil(r.srcUnitId)) open.delete(own(r) ? "\u0000own" : r.srcUnitId);
        else if (open.size === 1) open.clear();
      }
    }
    open.delete("\u0000own");
    return open.size > 0;
  };
  const closeAfter = (i: number): number => {
    for (let j = i + 1; j < rows.length; j++) {
      const r = rows[j]!;
      if (evOf(r) !== LogEvent.SPELL_AURA_REMOVED) continue;
      if (own(r)) return j;
      if (nil(r.srcUnitId) && !otherOpenBefore(j)) return j;
    }
    return -1;
  };
  const candidates = rows
    .map((r, i) => ({ r, i }))
    .filter(
      ({ r }) =>
        evOf(r) === LogEvent.SPELL_AURA_APPLIED &&
        own(r) &&
        Math.abs(tsOf(r) - castMs) <= SAVE_CAST_AURA_PAIR_S * 1000,
    )
    .sort(
      (x, y) => Math.abs(tsOf(x.r) - castMs) - Math.abs(tsOf(y.r) - castMs),
    );
  for (const { i } of candidates) {
    const j = closeAfter(i);
    if (j < 0) return undefined;
    if (tsOf(rows[j]!) <= castMs) continue;
    return (tsOf(rows[j]!) - matchStartMs) / 1000;
  }
  return undefined;
}

export function computeOffensiveWindows(
  enemies: ICombatUnit[],
  friendlies: ICombatUnit[],
  combat: AtomicArenaCombat,
  defensiveState?: DefensiveState,
): IOffensiveWindow[] {
  return windowsIn(enemies, friendlies, combat, defensiveState).windows.slice();
}

/** One computation per round object, pair of sides and reading of the
 * unknown buttons (combatMemo.ts): the report render and a prompt build ask
 * for these windows from six places. */
const windowsIn = (
  enemies: ICombatUnit[],
  friendlies: ICombatUnit[],
  combat: AtomicArenaCombat,
  defensiveState?: DefensiveState,
  unknownAs?: "ready" | "down",
): IKwReading =>
  combatMemo(
    combat,
    `offensiveWindows|${unknownAs ?? ""}|${unitTokens(enemies)}|${unitTokens(friendlies)}`,
    roundFingerprint(combat, enemies, friendlies),
    () => {
      const met = { unknown: false };
      const windows = computeOffensiveWindowsUncached(
        enemies,
        friendlies,
        combat,
        undefined,
        defensiveState,
        unknownAs,
        met,
      );
      return [{ windows, unknown: met.unknown }];
    },
  )[0]!;
/** the windows, and whether any of the buttons asked about is one the stack
 * does not know the state of somewhere in the round */
interface IKwReading {
  windows: IOffensiveWindow[];
  unknown: boolean;
}

/** The round's kill windows for a reader who is told of them, whatever the
 * buttons nothing is said of were (`untold`): what holds with every one of
 * them in hand and with every one gone. */
export interface IKillWindowsTold {
  /** the windows that are the same both ways, and — `spanUntold` — the
   * bursts that are, of a target defenseless for longer or shorter */
  exact: IOffensiveWindow[];
  /** …the same as a line prints them: whole seconds, whole thousands */
  printed: IOffensiveWindow[];
  /** The windows both ways, for a reader that asks if a moment was in one:
   * it was where every list has it, it was not where none does. */
  ways: readonly (readonly IOffensiveWindow[])[];
}
/** The ones of them told as whole windows. */
export const wholeSpans = (windows: IOffensiveWindow[]): IOffensiveWindow[] =>
  windows.filter((w) => !w.spanUntold);

export function killWindowsTold(
  enemies: ICombatUnit[],
  friendlies: ICombatUnit[],
  combat: AtomicArenaCombat,
  defensiveState?: DefensiveState,
): IKillWindowsTold {
  const windows = (as?: "ready" | "down") =>
    windowsIn(enemies, friendlies, combat, defensiveState, as);
  const { windows: ready, unknown } = windows(
    dropsUnknown() ? "ready" : undefined,
  );
  if (!dropsUnknown() || !unknown)
    return { exact: ready, printed: ready, ways: [ready] };
  const { windows: down } = windows("down");
  const told = (s: (seconds: number) => number, k: (amount: number) => number) => {
    const span = (x: { fromSeconds: number; toSeconds: number }) =>
      `${s(x.fromSeconds)}–${s(x.toSeconds)}`;
    const whole = (w: IOffensiveWindow) =>
      `${span(w)}|${k(w.friendlyDamageInWindow)}|${k(w.friendlyAbsorbedInWindow)}`;
    const burst = (b: IBurstSubWindow) =>
      `${span(b)}|${k(b.damage)}|${k(b.absorbed)}`;
    return ready.flatMap((w): IOffensiveWindow[] => {
      const others = down.filter((d) => d.targetUnitId === w.targetUnitId);
      const bursts = w.bursts.filter((b) =>
        others.some((d) => d.bursts.some((x) => burst(x) === burst(b))),
      );
      const same = others.find((d) => span(d) === span(w));
      if (
        same &&
        bursts.length === w.bursts.length &&
        (w.bursts.length > 0 || whole(same) === whole(w))
      )
        return [w];
      return bursts.length
        ? [{ ...w, bursts, ...(!same && { spanUntold: true as const }) }]
        : [];
    });
  };
  return {
    exact: told(Number, Number),
    printed: told(toRenderSecond, (x) => Math.round(x / 1000)),
    ways: [ready, down],
  };
}

/** What `read` makes of the windows, where it is the same both ways. */
export function fromWindowsTold<T>(
  { ways }: Pick<IKillWindowsTold, "ways">,
  read: (windows: readonly IOffensiveWindow[]) => T,
): T | undefined {
  const [first, ...rest] = ways.map(read);
  return rest.every((x) => JSON.stringify(x) === JSON.stringify(first))
    ? first
    : undefined;
}

/** `computeOffensiveWindows` without the per-round memo (the equality test
 * reads both). */
/** One application `computeOffensiveWindowsUncached` is asked to read as
 * holding nothing — its press still spends the button. A gate's
 * counterfactual: would the span still open where it does without it, i.e.
 * did anything else hold the unit (scan5/t113 `killWindowShutPastAction`,
 * batch review 80-PIPE-112-B99 #2)? Matched by holder, by the aura or a cast
 * of it, and by a start within `SAVE_CAST_AURA_PAIR_S`. */
export interface IKwExcludedApplication {
  holderId: string;
  spellId: string;
  fromS: number;
}

export function computeOffensiveWindowsUncached(
  enemies: ICombatUnit[],
  friendlies: ICombatUnit[],
  combat: AtomicArenaCombat,
  exclude?: IKwExcludedApplication,
  defensiveState?: DefensiveState,
  /** what a button is taken for wherever the action stack does not know */
  unknownAs?: "ready" | "down",
  /** …and whether that was asked of any */
  met?: { unknown: boolean },
): IOffensiveWindow[] {
  // An exclusion changes the interval-of-spell view. Its shield presses
  // must be read independently of the factual round's cached coverage.
  const state = exclude
    ? new DefensiveState()
    : (defensiveState ?? new DefensiveState());
  const excludedIds = exclude
    ? new Set([
        exclude.spellId,
        ...castsOfEffectAura(exclude.spellId),
        ...castAndEffectIds(exclude.spellId),
      ])
    : undefined;
  const isExcluded = (
    holderId: string | undefined,
    spellId: string | undefined,
    fromS: number,
  ): boolean =>
    !!exclude &&
    holderId === exclude.holderId &&
    !!spellId &&
    excludedIds!.has(spellId) &&
    Math.abs(fromS - exclude.fromS) <= SAVE_CAST_AURA_PAIR_S;
  const matchStartMs = combat.startTime;
  const matchDurationSeconds = (combat.endTime - matchStartMs) / 1000;
  // T12 ① a (user ruling 2026-10-10): a kill window does not run past the
  // round's end either. `roundEndMs` is the one round end — a Solo Shuffle
  // round is over at its first player death, and the log runs on for a
  // couple of seconds after it (the state machine below closes a still-open
  // span at the LOG's end). See step 2c.
  const roundEnd = (roundEndMs(combat) - matchStartMs) / 1000;
  const roundEndS = Number.isFinite(roundEnd) ? roundEnd : Infinity;
  const windows: IOffensiveWindow[] = [];

  // (whole-match average damage rate deleted with damageRatio/capitalized —
  // see the CAPITALIZE_RATIO removal note above.)

  // Pre-compute friendly offensive CDs once (used for all enemy vulnerability windows)
  const friendlyOffensiveCDs = friendlies.map((f) => ({
    unit: f,
    cds: extractMajorCooldowns(f, combat).filter(
      (c) => c.tag === SpellTag.Offensive,
    ),
  }));

  // F-C10 (triage res-readiness, user ruling A47 2026-09-30): the team's
  // damage in a window counts owned pets / guardians, attributed by the
  // source GUID (GH #99, `summonOwnerById` — the one owner predicate).
  const allUnits = Object.values(combat.units ?? {}) as ICombatUnit[];
  // each friendly's control instances, built on first ask (T371)
  const enemyPets = allUnits.filter(
    (u) => u.ownerId && enemies.some((e) => e.id === u.ownerId),
  );
  const ccOfFriendly = new Map<string, readonly ICCInstance[]>();
  const friendlyCcInstances = (f: ICombatUnit): readonly ICCInstance[] => {
    let v = ccOfFriendly.get(f.id);
    if (!v) {
      v = analyzePlayerCCAndTrinket(f, enemies, combat, enemyPets).ccInstances;
      ccOfFriendly.set(f.id, v);
    }
    return v;
  };
  const friendlySources = new Set<string>([
    ...friendlies.map((f) => f.id),
    ...allUnits
      .filter((u) => summonOwnerById(allUnits, u.id, friendlies) !== undefined)
      .map((u) => u.id),
  ]);

  // Externals each enemy RECEIVED, as [from, to] seconds from the round's
  // start (step 2b): the pair the `[ENEMY DEF]` line prints for that press —
  // its rendered second and its printed length (`renderedExternalSpanS`), so
  // a `defenseless …–m:ss` end and the next span's start are what a reader
  // gets from the line itself. An external whose end the log never showed
  // prints `end not logged` (ruling D6) and still cuts the span, at the
  // interval's official-length cap: "defenseless" says nothing was up, and
  // an aura that may still be up cannot be read as gone.
  //
  // …and the 20–99 % walls each enemy put up ITSELF that the state machine
  // below does not time (R08 d, gap 1, 2026-10-13). The machine holds "not
  // defenseless" only for a CAST of a roster spell (`timesCastOf`), and its
  // roster is a curated list: a wall outside it (Survival of the Fittest
  // 264735, Retribution's Divine Protection 403876 — both entered the
  // mitigation table after the list was frozen), and a roster wall's aura
  // with no cast of its id behind it (310e5c6d, raw 12:56:44.478: Ancient of
  // Lore 473909 applied in the millisecond the Reforestation buff 392360 is
  // removed, 28 ms after a Swiftmend), left the span open across the wall's
  // own `[ENEMY DEF]` line — f4da82c5 round 5: `defenseless 1:35–2:51` on a
  // hunter whose Survival of the Fittest went up at 2:04 (raw 11:15:51.992).
  // Such a wall is taken out for as long as its aura was up (`ownWallSpanS`,
  // the event its line is rendered from — an aura of a `MITIGATION_TABLE`
  // 20–99 % row the unit applied to itself), so every table wall is covered
  // whatever the roster holds; a pressed self defensive that is no wall is
  // not an event of this kind (a redirect — rulings A20 + U3; Intervene and
  // Roar of Sacrifice cut the span through their aura on the holder below,
  // rulings 2026-10-21 / 2026-10-25). A press the machine times keeps its
  // reading (ruling D6).
  // The roster was widened by user ruling (2026-10-20: Survival of the
  // Fittest, Retribution's Divine Protection, Dark Pact), together with the
  // owned-but-unpressed half (an `[UNUSED]` roster defensive in the kit keeps
  // the unit out of every span, the check before step 2) — docs/predicate-index R08 d.
  // fact1215 R7 (2026-10-18): the unit's own immunities and self-saves cut
  // it too (`ownSaveSpanS`), and an area save cuts every unit that carries
  // its aura (`areaSaveSpanOnS`) — a Vanish, a 494k Anti-Magic Shell, a
  // Rallying Cry sat inside spans that said nothing was up.
  const savesUpOn = new Map<
    string,
    Array<{ from: number; to: number; point?: true }>
  >();
  const addSave = (
    holderId: string | undefined,
    span: { from: number; to: number; point?: true } | undefined,
    spellId: string,
  ) => {
    if (!holderId || !span) return;
    if (isExcluded(holderId, spellId, span.from)) return;
    const list = savesUpOn.get(holderId) ?? [];
    list.push(span);
    savesUpOn.set(holderId, list);
  };
  const intervalsOf = new Map<string, ISaveAuraInterval[]>();
  const holderIntervals = (u: ICombatUnit) => {
    let ivs = intervalsOf.get(u.id);
    if (!ivs) {
      ivs = readDefensiveAuraIntervals(
        u,
        enemies,
        combat,
        state,
      );
      intervalsOf.set(u.id, ivs);
    }
    return ivs;
  };
  /** a holder's intervals of one spell (`holderIntervals`, grouped once) */
  const intervalsOfSpell = new Map<string, Map<string, ISaveAuraInterval[]>>();
  const holderIntervalsOfSpell = (
    u: ICombatUnit,
    spellId: string,
  ): readonly ISaveAuraInterval[] => {
    let bySpell = intervalsOfSpell.get(u.id);
    if (!bySpell) {
      bySpell = new Map();
      for (const o of holderIntervals(u)) {
        const list = bySpell.get(o.spellId);
        if (list) list.push(o);
        else bySpell.set(o.spellId, [o]);
      }
      intervalsOfSpell.set(u.id, bySpell);
    }
    return bySpell.get(spellId) ?? [];
  };
  // R50 (GitHub #223): an Anti-Magic Shell's own aura cut runs to the
  // paired run's REMOVED itself — the self-save line's length is counted
  // from the press, so an aura applied a few ms before it carried the cut
  // past the REMOVED (codex 85-claude-b-T350-1 #2), and one applied after
  // it stopped the cut short of the REMOVED, the span opening while the
  // shield was still up (85-claude-b-T350-2 #1: pressed 10.9 s, applied
  // 11.1 s, REMOVED 16.1 s, the span opened at 15.9 s)
  const r50ShieldCut = (
    span: { from: number; to: number } | undefined,
    d: { spellId: string; atSeconds: number; pressSeconds?: number },
    caster: ICombatUnit,
  ): { from: number; to: number } | undefined => {
    if (!span || !KW_HOLD_ENDS_AT_REMOVED_IDS.has(d.spellId)) return span;
    const pressS = d.pressSeconds ?? d.atSeconds;
    const pressMs = Math.round(matchStartMs + pressS * 1000);
    const closeS = kwShieldPressCloseS(
      caster,
      d.spellId,
      pressMs,
      matchStartMs,
    );
    // no close of its own logged: nothing past the official hold — an end
    // the builder read off another caster's row is not the shield's (codex
    // 85-claude-b-T350-4 #4)
    const to =
      closeS ??
      Math.min(
        span.to,
        pressS + (kwTimedPressLengthS(caster, d.spellId, pressMs) ?? 0),
      );
    return to > span.from ? { from: span.from, to } : undefined;
  };
  for (const caster of enemies) {
    for (const d of enemyDefensiveEvents(
      caster,
      enemies,
      combat,
      undefined,
      state,
    )) {
      // F15 C1: a 15 % ally copy cuts no span, as a 15 % own aura does not
      if (isBelowWallFloorExternal(d)) continue;
      // fact10 D25 (user ruling 2026-11-04): a passive shield that went up
      // by itself (Angelic Bulwark) is a fact line only — it ends no span
      if (d.kind === "passive") continue;
      // T622: a rider shield on an ally (Chi Cocoon) is an `[ENEMY DEF]`
      // line and a KILL ATTEMPTS external, and ends a span by the rule every
      // absorb shield does — `ownPressedShieldSpansMs` below, a shield the
      // log shows absorbing for its holder (codex 85-tk-L13-T622-1 #2,
      // 5b724629 r0: two Enveloping Mists on another teammate split a
      // 105.342–139.110 span in three)
      if (isRiderShieldExternal(d)) continue;
      if (d.kind === "area") {
        const lifetimeS =
          buffFullDurationForCaster(d.spellId, caster, matchStartMs) ??
          SAVE_CAST_AURA_PAIR_S;
        const fromCaster = (src: string | undefined) =>
          src === caster.id ||
          (!!src &&
            allUnits.some((u) => u.id === src && u.ownerId === caster.id));
        for (const holder of enemies)
          for (const span of areaSaveSpansOnS(
            d,
            holderIntervals(holder),
            fromCaster,
            lifetimeS,
          ))
            addSave(holder.id, span, d.spellId);
        continue;
      }
      const timed = timesCastOf(wallTableIdOfAura(d.spellId));
      // fact11 D17: Aura Mastery reaches the carriers of the caster's
      // Devotion Aura (`empoweredAuraSpansOnS`)
      if (d.kind === "self" && AURA_EMPOWERING_WALLS.has(d.spellId))
        for (const holder of enemies)
          for (const span of empoweredAuraSpansOnS(
            d,
            ownWallSpanS(d, timed),
            holder.id,
            holderIntervals(holder),
          ))
            addSave(holder.id, span, d.spellId);
      addSave(
        d.kind === "external" ? d.recipientId : caster.id,
        d.kind === "external"
          ? renderedExternalSpanS(d)
          : d.kind === "self"
            ? ownWallSpanS(d, timed)
            : r50ShieldCut(ownSaveSpanS(d, timed), d, caster),
        d.spellId,
      );
    }
  }

  // User rulings 2026-10-21: the target's own Power Word: Shield / Void
  // Shield and an Intervene on it end the span while their aura is up — and
  // a Roar of Sacrifice (user ruling 2026-10-25)
  // (`KW_OWN_ROTATIONAL_ABSORB_AURA_IDS`, `KW_REDIRECT_PROTECTION_AURA_IDS`)
  // …and every other own absorb shield it pressed that the log shows
  // absorbing for it, within a minute of a press of it
  // (`ownPressedShieldSpansMs`, corpusFactScan2 defenselessSaveUp / E6),
  // and one an ally pressed on it (user ruling 2026-10-30, fact7 D37) — or a
  // unit of the other side (T127)
  for (const holder of enemies) {
    for (const iv of holderIntervals(holder)) {
      if (KW_REDIRECT_PROTECTION_AURA_IDS.has(iv.spellId)) {
        addSave(holder.id, { from: iv.fromS, to: iv.toS }, iv.spellId);
        continue;
      }
      // the run's own pressed-shield spans (`ownPressedShieldRunSpansMs`:
      // its inferred end, a resync start, a stolen copy, its caster — one
      // reading with KILL ATTEMPTS' `ownShieldAbsorbedIn`, pipeline T511)
      const shieldSpans = state.read(
        holder,
        iv,
        (spellId) => holderIntervalsOfSpell(holder, spellId),
        enemies,
        allUnits,
        matchStartMs,
      );
      for (const sp of shieldSpans)
        addSave(
          holder.id,
          {
            from: (sp.fromMs - matchStartMs) / 1000,
            to: (sp.toMs - matchStartMs) / 1000,
            // a shield eaten in the millisecond it went up (R99)
            ...(sp.fromMs === sp.toMs ? { point: true as const } : {}),
          },
          iv.spellId,
        );
      if (shieldSpans.length > 0) continue;
      if (KW_SPAN_UNSEEN_AURA_IDS.has(iv.spellId))
        // round-3 q6 / fact3 D54: Mass Invisibility and Phase Shift; an end
        // the log never showed is the holder's first action after it.
        // Greater Invisibility the same, while its aura is up and no longer
        // (R58: no roster row, nothing in hand)
        addSave(
          holder.id,
          {
            from: iv.fromS,
            to: untargetableEndS(holder, iv, matchStartMs, allUnits),
          },
          iv.spellId,
        );
    }
  }

  // (the stretches below ask the same seconds of every one of these)
  if (stackOn())
    readTogether(
      enemies.flatMap((enemy) =>
        [
          ...new Set([
            ...enemy.spellCastEvents.flatMap((c) =>
              c.spellId && countsAsKillWindowDefensiveInHand(c.spellId)
                ? [c.spellId]
                : [],
            ),
            ...unusedKitRows(enemy, combat)
              .map((r) => r.spellId)
              .filter(unpressedKitDefensiveInHand),
          ]),
        ].map((id) => unitCooldownEntry(enemy, combat, id)),
      ),
    );

  for (const enemy of enemies) {
    // ── 1. Build event list for this enemy's major defensives ─────────────────

    const events: IStateEvent[] = [];
    /** per button, the stretches nothing but the ledger speaks for */
    const unprovenOf = new Map<
      string,
      ReadonlyArray<{ fromSeconds: number; toSeconds: number }>
    >();

    /** …and when each came back, by whose word */
    const returnsOf = new Map<
      string,
      ReadonlyArray<{ atSeconds: number; ledger: boolean }>
    >();

    // Scan spellCastEvents directly — do not use extractMajorCooldowns on enemies
    const castsBySpell = new Map<string, number[]>();
    /** each roster press's target, by spell: the press that went on another
     * unit is an external, no protection on its caster (fact5 D9) */
    const castDestsBySpell = new Map<
      string,
      Array<{ t: number; destId: string | undefined }>
    >();
    for (const cast of enemy.spellCastEvents) {
      if (cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
      const { spellId } = cast;
      // the roster's presses, and the rewinds that count only while in hand
      // (user ruling 2026-10-20: a ready Alter Time is a major defensive in
      // hand; pressed, it is no defense that was up — fact1215 R7)
      if (
        !spellId ||
        !(
          timesCastOf(spellId) ||
          (countsAsKillWindowDefensiveInHand(spellId) &&
            !!spellEffectData[spellId])
        )
      )
        continue;
      // F20 D1 (the legend: "not one it can only give an ally"): an external
      // that cannot target its caster (Blessing of Sacrifice) is no save in
      // hand for its holder, pressed or not — its press neither protects
      // nor spends the holder's defence, and its return is no `CD_READY`.
      // The unpressed half is `KW_UNPRESSED_NOT_IN_HAND_IDS`.
      if (!cdHelpsRecipient({ spellId }, true)) continue;
      // an Aura Mastery press that reduces nothing at any moment — the
      // immunity for its whole length — is no defensive of this machine;
      // asked of THIS press, whatever the round's other presses were
      // (`isNoWallPress`, ruling R53, pipeline T213). The ledger's presses
      // put back below are asked the same question again.
      if (isNoWallPress(spellId, enemy, cast.logLine.timestamp)) continue;
      const list = castsBySpell.get(spellId) ?? [];
      list.push((cast.logLine.timestamp - matchStartMs) / 1000);
      castsBySpell.set(spellId, list);
      const dests = castDestsBySpell.get(spellId) ?? [];
      dests.push({
        t: (cast.logLine.timestamp - matchStartMs) / 1000,
        destId: cast.destUnitId,
      });
      castDestsBySpell.set(spellId, dests);
    }
    for (const [spellId, pressS] of kwAuraReadPressesS(enemy, combat))
      if (!castsBySpell.has(spellId)) castsBySpell.set(spellId, pressS);
    /** did this press of `spellId` at `t` go on another unit — and put
     * nothing on its caster? A cast row can name an ally while the aura
     * lands on the caster too (codex 20-F18-02 #1, 4501dd64 0:45.4: an
     * Obsidian Scales naming a teammate, its aura on the evoker to 0:57.4) */
    const castOnAnother = (spellId: string, t: number): boolean => {
      const row = (castDestsBySpell.get(spellId) ?? []).find(
        (d) => Math.abs(d.t - t) <= 0.05,
      );
      if (!row && spellId === "116849") {
        const entry = unitCooldownEntry(enemy, combat, spellId);
        const recipient = entry?.casts.find((c) => c.timeSeconds === t)?.targetName;
        return recipient !== undefined && recipient !== enemy.name;
      }
      if (!row?.destId || row.destId === enemy.id || /^0+$/.test(row.destId))
        return false;
      const own = castAndEffectIds(spellId);
      const castMs = matchStartMs + t * 1000;
      return !(enemy.auraEvents ?? []).some(
        (a) =>
          !!a.spellId &&
          own.has(a.spellId) &&
          a.destUnitId === enemy.id &&
          a.srcUnitId === enemy.id &&
          !isCasterSideLinkAura(a.spellId, true) &&
          (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
            a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
          Math.abs(a.logLine.timestamp - castMs) <= 500,
      );
    };

    for (const [spellId, casts] of castsBySpell) {
      const effectData = spellEffectData[spellId]!;
      casts.sort((a, b) => a - b);
      // The enemy's own cooldown and charge cap (`unitCooldownOf`: talents,
      // PvP talents, spec passives) and buff length (`buffFullDurationForCaster`)
      // — talent impact audit 2026-09-26: base numbers opened a window while a
      // second Pain Suppression / Obsidian Scales charge or a talent-shortened
      // Blessing of Sacrifice was back in hand.
      const own = unitCooldownOf(enemy, spellId);
      const cooldownSeconds =
        own?.cooldownSeconds ?? kwCooldownSeconds(spellId);
      const cap = Math.max(1, own?.charges ?? 1);
      // Charge-state transitions under the shared cooldown model
      // (`unitCooldownEntry` → `entryAvailabilityTransitions`: the enemy's
      // presses as the ledger identifies them, per-press talent effects —
      // cooldown mastery round 2026-10-20); the static sequential-recharge
      // timeline only for a spell DB2 has no row for.
      const entry = unitCooldownEntry(enemy, combat, spellId);
      if (entry) {
        casts.splice(
          0,
          casts.length,
          ...entry.casts
            .map((c) => c.timeSeconds)
            .filter((t) => t <= matchDurationSeconds)
            .sort((a, b) => a - b),
        );
      }
      const standing =
        entry && standingFlips(entry, matchDurationSeconds, unknownAs);
      if (standing) {
        if (met && standing.unknown) met.unknown = true;
        unprovenOf.set(spellId, standing.unproven);
        returnsOf.set(
          spellId,
          standing.flips.filter((f) => f.available),
        );
      }
      const flips = entry
        ? (standing?.flips ??
          entryAvailabilityTransitions(entry, matchDurationSeconds))
        : chargeAvailabilityTransitions(
            casts,
            cooldownSeconds,
            cap,
            matchDurationSeconds,
          );
      for (const f of flips)
        if (f.available && f.atSeconds < matchDurationSeconds)
          events.push({
            time: f.atSeconds,
            kind: "CD_READY",
            spellId,
            spellName: effectData.name,
          });
      // one flip per emptying press, even when two presses share a timestamp
      const emptiedAt = new Map<number, number>();
      for (const f of flips)
        if (!f.available)
          emptiedAt.set(
            flipKey(f.atSeconds),
            (emptiedAt.get(flipKey(f.atSeconds)) ?? 0) + 1,
          );
      const holdsNothing = !timesCastOf(spellId);
      for (const castTimeSeconds of casts) {
        // an external pressed on a teammate spends the button and protects
        // the teammate, not its caster (fact5 D9, 486b980e 4:30: Blessing
        // of Sacrifice on an ally held its paladin "protected" 12 s)
        // an Aura Mastery press's wall, by the one reading of it
        // (`auraMasteryPressWallStartMs`; assembly review
        // 80-PIPE-170b-B156 #1 — the ledger's casts above put the immunity
        // presses back): undefined = the immunity throughout, the button
        // spent and nothing held; later than the press = the wall began at
        // a switch of auras
        const wallStartS = kwPressProtectionStartS(
          enemy,
          spellId,
          castTimeSeconds,
          matchStartMs,
        );
        if (
          holdsNothing ||
          wallStartS === undefined ||
          castOnAnother(spellId, castTimeSeconds)
        ) {
          events.push({
            time: castTimeSeconds,
            kind: "CD_USED",
            spellId,
            spellName: effectData.name,
            spendsLast: takeFlip(emptiedAt, castTimeSeconds),
            holdsNothing: true,
          });
          continue;
        }
        // A wall whose DB2 duration sits on its logged aura, not on the cast
        // (Greater Invisibility 110959 → 110960, 20 s), is timed by that
        // aura's OFFICIAL length. This state machine reads the aura
        // interval for no wall but the R50 shields below — every other
        // press, whatever the log shows of its end, holds "not defenseless"
        // for the official length (D76) — so ruling D6 (an aura
        // the log never shows end is no cause "already up" in KILL ATTEMPTS,
        // and prints `end not logged`) leaves it as it is, on purpose:
        // "defenseless" claims the wall was DOWN, and for a mage who went
        // unseen the log shows that no more than it shows the wall up. The
        // official length is the longest the wall can have lasted, so the
        // span opens no earlier than the log can support.
        // …except a stealth-kind immunity (Burrow, Vanish) its holder ended
        // with its own action before that, the log showing no end: over at
        // the action, as its aura's span readers have it
        // (`stealthImmunityPressActionEndS`; pipeline T113, batch review
        // 80-PIPE-110-B97). Greater Invisibility keeps D6's official length.
        const officialS = kwTimedPressLengthS(
          enemy,
          spellId,
          matchStartMs + castTimeSeconds * 1000,
        )!;
        const actionEndS = stealthImmunityPressActionEndS(
          enemy,
          combat,
          castTimeSeconds,
          spellId,
        );
        // …and an Anti-Magic Shell is over at its own REMOVED row (user
        // ruling R50, GitHub #223: a broken absorb shield is down; D76's
        // official length stays for every other wall)
        const shieldRemovedS = kwShieldPressCloseS(
          enemy,
          spellId,
          Math.round(matchStartMs + castTimeSeconds * 1000),
          matchStartMs,
        );
        const heldS = Math.min(
          actionEndS === undefined
            ? officialS
            : Math.max(0, actionEndS - castTimeSeconds),
          shieldRemovedS === undefined
            ? officialS
            : Math.max(0, shieldRemovedS - castTimeSeconds),
        );
        const buffDuration = Math.min(officialS, heldS);
        // over at the press itself (the holder acted in its own press's
        // millisecond): it spent the button and held nothing — a zero-length
        // pair would sort its expiry first and leave the unit protected for
        // the rest of the round
        const heldNothing =
          buffDuration <= 0 || isExcluded(enemy.id, spellId, castTimeSeconds);
        // a wall that began at a switch: the press spends the button and
        // holds nothing; the wall goes up at the switch, spending nothing
        const startsLater =
          !heldNothing &&
          wallStartS > castTimeSeconds &&
          wallStartS < castTimeSeconds + buffDuration;
        events.push({
          time: castTimeSeconds,
          kind: "CD_USED",
          spellId,
          spellName: effectData.name,
          spendsLast: takeFlip(emptiedAt, castTimeSeconds),
          ...(heldNothing || startsLater ? { holdsNothing: true } : {}),
        });
        if (startsLater)
          events.push({
            time: wallStartS,
            kind: "CD_USED",
            spellId,
            spellName: effectData.name,
            spendsLast: false,
          });
        if (!heldNothing)
          events.push({
            time: castTimeSeconds + buffDuration,
            kind: "BUFF_EXPIRED",
            spellId,
            spellName: effectData.name,
          });
      }
      // out of hand by no press of it (another button's, or from the round's
      // first instant): the stack's word alone, the ledger's flips are presses
      if (standing) {
        const said = new Set(
          standing.flips
            .filter((f) => !f.available && !f.ledger)
            .map((f) => flipKey(f.atSeconds)),
        );
        for (const [key, n] of emptiedAt)
          for (let i = 0; said.has(key) && i < n; i++)
            events.push({
              time: key / 1000,
              kind: "CD_USED",
              spellId,
              spellName: effectData.name,
              spendsLast: true,
              holdsNothing: true,
            });
      }
    }

    // A roster defensive in the kit and never pressed this round is in hand
    // the whole round (user ruling 2026-10-20, fact1215 retest idx 60
    // 「都要」: `target defenseless 0:49–1:47` on a Restoration Druid whose
    // kit printed `Barkskin [60s, lasts 12s] [UNUSED]` — KILL ATTEMPTS said
    // `gated (Barkskin in hand)` of the same unit). Such a unit is never
    // defenseless. The kit row is the ledger's ownership rule
    // (`unusedKitRows`, the one KILL ATTEMPTS' wall tier reads). A press
    // counts as the kit's does — inside the round (`t <= roundEndS`, the
    // ledger's `inRound`): a Blessing of Protection 0.7 s after a Solo
    // Shuffle round's deciding death left the kit's `[UNUSED]` standing and
    // still opened a span (GH #167, net kitInHand 605 8 → 17 after F20).
    // …and so is an aura-read baseline defensive never pressed (Feign Death:
    // no kit row, its presses only aura-read — codex 85-tk-K-T106-1 #1)
    const unpressed = [
      ...unusedKitRows(enemy, combat)
        .map((r) => r.spellId)
        .filter(
          (id) =>
            unpressedKitDefensiveInHand(id) &&
            !isNoWallButtonOf(id, enemy, combat) &&
            !(castsBySpell.get(id) ?? []).some((t) => t <= roundEndS),
        ),
      ...kwAuraReadUnpressedInHand(enemy, combat, roundEndS),
    ];
    // with the action stack on: never pressed, and out of hand all the same
    // (another button's press, a lock)
    const inHandAllRound = (spellId: string): boolean => {
      const entry = stackOn() && unitCooldownEntry(enemy, combat, spellId);
      const standing =
        entry && standingFlips(entry, matchDurationSeconds, unknownAs);
      if (!standing) return true;
      if (met && standing.unknown) met.unknown = true;
      if (!standing.flips.some((f) => !f.available && f.atSeconds < roundEndS))
        return true;
      if (castsBySpell.has(spellId)) return false; // walked with its presses
      unprovenOf.set(spellId, standing.unproven);
      const spellName = getEnglishSpellName(spellId);
      for (const f of standing.flips) {
        const at = { time: f.atSeconds, spellId, spellName };
        events.push(
          f.available
            ? { ...at, kind: "CD_READY" }
            : { ...at, kind: "CD_USED", spendsLast: true, holdsNothing: true },
        );
      }
      return false;
    };
    // (every one of them asked: a window names them all)
    if (unpressed.filter(inHandAllRound).length > 0) continue;

    // Count distinct tracked defensive spells this enemy actually used
    const trackedSpellIds = new Set(events.map((e) => e.spellId));
    const numTracked = trackedSpellIds.size;

    if (numTracked === 0) {
      // No major defensives detected — no meaningful vulnerability windows to surface
      continue;
    }

    // Each tracked spell starts match in CD_READY state (available at t=0)
    const initialAvailable = numTracked; // all start ready
    events.push({
      time: 0,
      kind: "CD_READY",
      spellId: "__init__",
      spellName: "",
    }); // sentinel handled below
    events.sort(
      (a, b) => a.time - b.time || (a.kind === "BUFF_EXPIRED" ? -1 : 1),
    );

    // ── 2. Walk events; find windows where available==0 AND active==0 ─────────

    let available = initialAvailable; // CDs ready to be pressed
    let active = 0; // Buffs currently mitigating
    let vulnStart: number | null = null;
    const vulnWindows: Array<{ from: number; to: number }> = [];

    const isVulnerable = () => available === 0 && active === 0;

    const closeWindow = (endTime: number) => {
      if (vulnStart !== null && endTime - vulnStart >= MIN_VULN_SECONDS) {
        vulnWindows.push({ from: vulnStart, to: endTime });
      }
      vulnStart = null;
    };

    for (const ev of events) {
      if (ev.kind === "CD_READY" && ev.spellId === "__init__") continue; // skip sentinel

      const wasVuln = isVulnerable();

      switch (ev.kind) {
        case "CD_USED":
          if (ev.spendsLast) available = Math.max(0, available - 1);
          if (!ev.holdsNothing) active++;
          break;
        case "BUFF_EXPIRED":
          active = Math.max(0, active - 1);
          break;
        case "CD_READY":
          available++;
          break;
      }

      const nowVuln = isVulnerable();

      if (!wasVuln && nowVuln) {
        vulnStart = ev.time;
      } else if (wasVuln && !nowVuln) {
        closeWindow(ev.time);
      }
    }

    // Close any open window at match end
    if (isVulnerable() && vulnStart !== null) {
      closeWindow(matchDurationSeconds);
    }

    if (vulnWindows.length === 0) continue;

    // ── 2b. An external RECEIVED is not "defenseless" either ──────────────────
    // Enemy-def F-E2: the state machine above reads only the target's own
    // presses, so a Guardian Spirit / Pain Suppression / Blessing of
    // Protection a teammate put on the target left the span open (69546267:
    // `defenseless 1:47–2:51` across a 12 s Guardian Spirit). The intervals
    // are the `[ENEMY DEF]` external events' own (`enemyDefensiveEvents`), so
    // the span and the timeline line agree on when the external was up.
    // The unit's own 20–99 % walls are in the same list (see `savesUpOn`).
    const received = savesUpOn.get(enemy.id) ?? [];
    // ── 2c. A dead target is not "defenseless" — it is dead; a round that is
    //        over has no kill window ─────────────────────────────────────────
    // T12 ① a (user ruling 2026-10-10, D1): the state machine reads only the
    // target's presses, so a wall whose nominal end fell after the target's
    // death opened a span on a corpse (1bad0a5c: `[VULNERABLE] 1:38–1:50` on a
    // shaman dead at 1:35.8), and kick-priority read "the kill target at 0 %"
    // off it 2.3 s after the death (65-1 t=79.4). The span ends at the death
    // (`firstDeathMs`, the one death instant); a span that starts at or after
    // it does not exist. Cut at the source so every reader moves together.
    // …and so is a round that is over: the same cut at the round's end
    // (`roundEndS`), whichever comes first. A Solo Shuffle round ends at its
    // first player death — anyone's — so a span on a SURVIVING enemy ran to
    // the log's end, ~2 s later (1,000 of 8,219 Solo Shuffle `[KILL WINDOW]` /
    // `[VULNERABLE]` spans on the 605-file capture ended more than 1 s after
    // the round's first `[DEATH]` line), and kick-priority and the missed
    // purges read casts after the round as "inside a kill window".
    const deathS = (firstDeathMs(enemy) - matchStartMs) / 1000;
    const endS = Math.min(deathS, roundEndS);
    // ── 2d. A priest in Spirit of Redemption form is not "defenseless"
    //        either — it cannot be hit ───────────────────────────────────────
    // F17 (user ruling 2026-10-11, option b): the state machine times the
    // pressed form (215769) as any other press, on an official length, and
    // does not see the on-death one (27827) at all, so a span sat on or ran
    // across the form — 174-1-1061: `[VULNERABLE] 1:06–1:26 … never punished`
    // on a Holy Priest in the form until 1:07.4 (raw APPLIED 58.39 s, REMOVED
    // 67.42 s), and `defenseless 0:39–1:27` across a whole form elsewhere.
    // The form's interval is the `[STATE]` tick's own
    // (`extractSpiritOfRedemptionIntervals`, read off the aura on the unit),
    // taken out like an external received: the span ends where the form
    // begins and the next one starts where it ends. 81 logs, 300 pressed
    // forms: no damage row lands on the holder later than 1.47 s after the
    // aura went up (40 rows in 13 of them, hits already in flight), and none
    // dies in it. Only this form — Nullifying Shroud and stealth are not read.
    const inForm = extractSpiritOfRedemptionIntervals(enemy, combat).map(
      (g) => ({ from: g.startSeconds, to: g.endSeconds }),
    );
    const cutWindows = subtractIntervals(vulnWindows, [...received, ...inForm])
      .filter((w) => w.from < endS)
      .map((w) => ({ from: w.from, to: Math.min(w.to, endS) }))
      .filter((w) => w.to - w.from >= MIN_VULN_SECONDS);

    // ── 3. Per-window metrics ──────────────────────────────────────────────────

    for (const vw of cutWindows) {
      const windowDuration = vw.to - vw.from;

      // Friendly damage dealt to this specific enemy during the window: the
      // health it lost, and — beside it — what its shields ate of the same
      // team's hits (`absorbsIn`, the victim-keyed SPELL_ABSORBED stream).
      // fact2 R7 (2026-10-20, user ruling 3): `[VULNERABLE] … never punished
      // (team damage 0k total)` on a rogue whose shields took 381k of the
      // team's hits in the span (8a820ea3). The bursts are found on both, the
      // measure KILL ATTEMPTS' `KW_BURST_MIN_DAMAGE` floor already reads
      // (`damageOut` carries the SPELL_ABSORBED rows); the printed total keeps
      // the health lost and states the absorbed part apart.
      const windowDmgEvents: Array<{
        t: number;
        amount: number;
        absorbed?: true;
      }> = [];
      for (const d of enemy.damageIn) {
        if (!friendlySources.has(d.srcUnitId)) continue;
        const t = (d.logLine.timestamp - matchStartMs) / 1000;
        if (t < vw.from || t > vw.to) continue;
        windowDmgEvents.push({ t, amount: Math.abs(d.effectiveAmount) });
      }
      for (const a of enemy.absorbsIn ?? []) {
        if (!a.attackerId || !friendlySources.has(a.attackerId)) continue;
        // a deferral shield only delayed the hit (Time Dilation, Stretch
        // Time): counted when it lands, never as absorbed (FT-T02b,
        // `isDeferralAbsorb`; codex 20-F16-01 #2)
        if (isDeferralAbsorb(a)) continue;
        // an absorb that sat on the attacker (Mindgames) is no shield of the
        // target's and took none of its health: neither figure (T160)
        if (isAttackerSideAbsorb(a)) continue;
        const t = (a.logLine.timestamp - matchStartMs) / 1000;
        if (t < vw.from || t > vw.to) continue;
        windowDmgEvents.push({
          t,
          amount: Math.abs(a.absorbedAmount),
          absorbed: true,
        });
      }
      const windowDmg = windowDmgEvents.reduce(
        (sum, e) => sum + (e.absorbed ? 0 : e.amount),
        0,
      );
      const windowAbsorbed = windowDmgEvents.reduce(
        (sum, e) => sum + (e.absorbed ? e.amount : 0),
        0,
      );

      // ── 4. Friendly offensive CD state w/ CC context ─────────────────────────

      const friendlyOffensives: IFriendlyOffensiveState[] = [];
      /** one more was perhaps in hand: "none" is not said */
      let friendlyUntold = false;

      for (const { unit: f, cds } of friendlyOffensiveCDs) {
        for (const cd of cds) {
          // Was this CD available at any point during the vulnerability window?
          const availableOverlap = cd.availableWindows.find(
            (aw) =>
              Math.min(aw.toSeconds, vw.to) -
                Math.max(aw.fromSeconds, vw.from) >
              0,
          );
          if (!availableOverlap) continue;
          // Was it cast during the window?
          const wasCast = cd.casts.some(
            (c) => c.timeSeconds >= vw.from && c.timeSeconds <= vw.to,
          );

          // (with the action stack on: one not pressed in it was shown to be in hand as it opens, or
          // from when the ledger has it back)
          const fromS = Math.max(availableOverlap.fromSeconds, vw.from);
          if (stackOn() && !wasCast && !sayingHeld().ready(cdReadiness(cd, fromS))) {
            friendlyUntold ||= untold(cdReadiness(cd, fromS));
            continue;
          }

          // How much of the window was the player CC'd?
          // the player's own [CC ON TEAM] instances (T371, GH #132 item
          // 11): this used to pair the auras itself and restart a run at
          // each REFRESH, dropping the seconds before it
          const ccSeconds = ccSecondsInSpan(
            friendlyCcInstances(f),
            matchStartMs,
            matchStartMs + vw.from * 1000,
            matchStartMs + vw.to * 1000,
          );

          friendlyOffensives.push({
            playerName: f.name,
            playerSpec: specToString(f.spec),
            spellName: cd.spellName,
            wasIdled: !wasCast,
            ccDurationInWindow: Math.round(ccSeconds * 10) / 10,
          });
        }
      }

      windows.push({
        targetUnitId: enemy.id,
        targetName: enemy.name,
        targetSpec: specToString(enemy.spec),
        fromSeconds: vw.from,
        toSeconds: vw.to,
        durationSeconds: windowDuration,
        friendlyDamageInWindow: windowDmg,
        friendlyAbsorbedInWindow: windowAbsorbed,
        friendlyOffensives,
        ...(friendlyUntold && { friendlyUntold: true as const }),
        bursts: computeBurstSubWindows(windowDmgEvents, vw.from, vw.to),
        ...(stackOn() && {
          defensesDown: [...trackedSpellIds].map((spellId) => ({
            holderId: enemy.id,
            spellId,
            name: getEnglishSpellName(spellId),
            atS: vw.from,
            premise: true as const,
            proven: !(unprovenOf.get(spellId) ?? []).some(
              (u) => u.fromSeconds < vw.to && u.toSeconds > vw.from,
            ),
          })),
          ...(() => {
            const back = [...returnsOf].flatMap(([spellId, returns]) =>
              returns
                .filter((r) => r.atSeconds === vw.to)
                .map(({ ledger }) => ({ spellId, ledger })),
            );
            return back.length ? { backAtEnd: back } : {};
          })(),
        }),
      });
    }
  }

  return windows.sort((a, b) => a.fromSeconds - b.fromSeconds);
}

// ── Formatter ─────────────────────────────────────────────────────────────────

export function formatOffensiveWindowsForContext(
  windows: IOffensiveWindow[],
): string[] {
  const lines: string[] = [];
  lines.push(
    "ENEMY VULNERABILITY WINDOWS (defensive buff expired AND no CD available):",
  );

  if (windows.length === 0) {
    lines.push("  No significant vulnerability windows detected.");
    return lines;
  }

  for (const w of windows) {
    const dmgM = (w.friendlyDamageInWindow / 1_000_000).toFixed(2);

    lines.push("");
    lines.push(
      `  ${w.targetSpec} (${w.targetName}) — vulnerable ${fmtTime(w.fromSeconds)}–${fmtTime(w.toSeconds)} (${renderedWindowSeconds(w.fromSeconds, w.toSeconds)}s)`,
    );
    lines.push(`    Damage dealt: ${dmgM}M`);

    if (w.friendlyOffensives.length === 0) {
      if (!w.friendlyUntold)
        lines.push(
          "    Friendly offensive CDs: none tracked as available during this window.",
        );
    } else {
      for (const fo of w.friendlyOffensives) {
        if (!fo.wasIdled) {
          lines.push(
            `    ${fo.playerSpec} used ${fo.spellName} during this window.`,
          );
        } else {
          const ccNote =
            fo.ccDurationInWindow > 0
              ? ` Note: ${fo.playerSpec} was CC'd for ${fo.ccDurationInWindow}s of this window.`
              : "";
          lines.push(
            `    ${fo.playerSpec} had ${fo.spellName} ready but did not use it.${ccNote}`,
          );
        }
      }
    }
  }

  return lines;
}
