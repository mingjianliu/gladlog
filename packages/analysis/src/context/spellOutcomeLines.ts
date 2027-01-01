/**
 * Outcome facts the timeline did not state (user ruling 2026-09-26, reliability
 * round 3 N10 / N18): a control eaten by a Grounding Totem, a spell reflected,
 * a control removed by Blessing of Sanctuary, and the log owner's own repeated
 * cast rejections outside CC (out of range / moving / line of sight).
 *
 * Every builder is a pure function of the units and returns match-relative
 * seconds; `matchTimeline.ts` renders them.
 */
import { ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { NOT_READY_REASONS } from "../analysis/candidates/shared";
import { abilityProfile } from "../data/abilityProfile";
import { BACKLASH_AURA_CC_TYPE } from "../data/backlashCc";
import { getEnglishSpellName } from "../data/spellEffectData";
import { getSortedAdvancedActions } from "../utils/advancedActions";
import { dropAuraRebroadcasts } from "../utils/auraIntervals";
import { binarySearchClosest } from "../utils/binarySearch";
import { BREAKING_HIT_LOOKBACK_MS } from "../utils/brokenRowBreaker";
import { CAST_INTERRUPTED_REASONS } from "../utils/castCancels";
import {
  CONTROL_EFFECT_MIN_HIT_SHARE,
  isControlSpell,
  isCountedReflectRow,
} from "../utils/castMissRows";
import { ccLandingStateAt, ccRemainingSeconds } from "../utils/ccBreakAnalysis";
import { ccLengthIsDrEvidence } from "../utils/ccTrinketAnalysis";
import { PRESS_EFFECT_LEAD_MS } from "../utils/cooldowns";
import { ccRecastSplitsResend } from "../utils/drAnalysis";
import { epochWeakMap } from "../utils/epochCache";
import { groundingRedirects } from "../utils/groundingRedirects";
import { isDeferralAbsorb } from "../utils/incomingPressure";
import { commandReflectRows, REFLECT_CAST_LEAD_MS } from "../utils/petCommands";
import { isNoPlayerPressRow } from "../utils/pressRow";
import type { CastFailedEvent } from "../utils/rawStreams";
import { isPastRoundEnd } from "../utils/roundEnd";
import { sanctuaryRemovalPairs } from "../utils/sanctuaryRemovals";
import {
  VISION_OBSCURED_CAUSE_NAMES,
  VISION_OBSCURED_REASONS,
} from "../utils/visionObscured";
import {
  CONTROL_REJECT_WHY,
  controlRejectKindOf,
} from "./controlRejectedPresses";

// moved to utils/castMissRows.ts (pipeline T120: read there by the
// failed-control row sweep, which spellOutcomeLines imports); re-exported
export { isControlSpell, isCountedReflectRow };
// moved to utils/petCommands.ts (pipeline T120: read by the cast sweep in
// utils/ccTrinketAnalysis.ts, which spellOutcomeLines imports)
export { commandReflectRows, REFLECT_CAST_LEAD_MS };

// ── Grounding ────────────────────────────────────────────────────────────────

export interface IGroundedCc {
  atSeconds: number;
  casterId: string;
  casterName: string;
  spellId: string;
  spellName: string;
  totemId: string;
}

/** Every control that went into a Grounding Totem — a cast aimed at it (the
 *  log's own statement that the server redirected it; 7d1f: a Cyclone and a
 *  Polymorph), or an IMMUNE miss on it with no such cast (a trap has no cast
 *  destination: c2058ed4's Freezing Trap, triage F-E27). One predicate:
 *  `groundingRedirects`, shared with the shaman's `[CC AVOIDED?]` credit.
 *  Whether a redirected cast then landed on the totem is not always logged:
 *  a Hammer of Justice into a totem leaves no SPELL_MISSED and totem deaths
 *  are never logged (0 in 200 files, 2026-09-27) — so the line says
 *  "redirected into", not "eaten" (codex review of batch 13: a projectile can
 *  outlive the totem; requiring the miss line dropped 115 of 504 true
 *  redirects). `skipCasterIds`: the log owner's own targeted casts already
 *  carry "[absorbed: Grounding Totem]" — the miss-only shape carries nothing
 *  there, so it is kept for the owner too. */
export function groundedControls(
  units: readonly ICombatUnit[],
  matchStartMs: number,
  skipCasterIds: ReadonlySet<string>,
): IGroundedCc[] {
  const out: IGroundedCc[] = [];
  for (const u of units) {
    for (const g of groundingRedirects(u, units)) {
      if (g.via === "cast" && skipCasterIds.has(u.id)) continue;
      if (!isControlSpell(g.spellId)) continue;
      out.push({
        atSeconds: (g.timestampMs - matchStartMs) / 1000,
        casterId: u.id,
        casterName: u.name,
        spellId: g.spellId,
        spellName: getEnglishSpellName(g.spellId, g.spellName),
        totemId: g.totemId,
      });
    }
  }
  return out.sort((a, b) => a.atSeconds - b.atSeconds);
}

// ── Reflect ──────────────────────────────────────────────────────────────────

/** A reflected damage spell is stated only when what came back reached this
 *  share of the caster's max HP (user: "反射了没什么伤害的法术就不理了").
 *  60-file scan (2026-09-26): 306 reflects, 226 dealt nothing back (pet Fel
 *  Firebolt, Pestilence …); a reflected Shadow Bolt came back for ~300k. */
export const REFLECT_MIN_DAMAGE_PCT = 5;
/** How long after the reflect the spell's damage on its caster is summed
 *  when no reflected copy's aura stands behind it (a channel's caster →
 *  caster ticks). A reflected DoT's copy is summed over its own aura run,
 *  however long (F20 D6, c5ae2200 0:19: a Flame Shock copy up 47 s printed
 *  143k of 255k at a 20 s cap). */
export const REFLECT_DAMAGE_WINDOW_S = 20;

export interface IReflected {
  atSeconds: number;
  casterId: string;
  casterName: string;
  reflectorId: string;
  reflectorName: string;
  spellId: string;
  spellName: string;
  isControl: boolean;
  /** damage the spell then did to its own caster (incl. absorbed) */
  damageBack: number;
  /** how many casts the chain reflected (`reflectCount`) — `×N` on the
   * line when ≥ 2 (user ruling 2026-10-27) */
  reflectCount: number;
  /** every REFLECT row's ms in the chain the line states (pipeline T120:
   * `reflectLineRowKeys`) */
  rowsMs: number[];
  /** each of those rows' own caster (`srcUnitId`: an owner's command row
   * moved to its pet keeps its owner) — `reflectLineRowKeys` */
  rowSrcIds: string[];
  /** each of those rows' own spell (English name), beside `rowsMs` — a
   * line of one press names its companion's rows too (T406) */
  rowSpellNames: string[];
  /** the press the reflected spell belongs to (`reflectPressKeys`): a press's
   * own chain and its companions' chains share it (T406, user ruling B1
   * 2026-11-30) */
  pressKey: string;
  /** the line sums returns the log does not split between its spells
   * (T441, GH #225 E5, user ruling 2026-12-02): two or more Spell Reflection
   * rows that name no spell, two or more reflected damaging spells they can
   * have come back from, and one of those spells left with nothing by the
   * nearest-row rule. The line names every one of them and says so. */
  unsplit?: true;
}

/** The words a `[REFLECTED]` line of unsplit returns (`IReflected.unsplit`)
 * ends on, after its amount. */
export const REFLECT_UNSPLIT_NOTE =
  " — together: the log does not say which spell each return was";

/** How long after its cast a row is still that cast's: Touch of Karma's
 * 10 s (its rows run 3.3 s past the press; an Ultimate Penitence's first
 * reflected bolt 5.8 s after its cast). */
export const REFLECT_CAST_COVER_MS = 10_000;

/** How many casts or procs a reflect chain's rows came from. A row with a
 * cast of the spell (id or English name) in the `REFLECT_CAST_COVER_MS`
 * before it (`REFLECT_CAST_LEAD_MS` after) is that cast's: it starts a new
 * one only when a cast lies between it and the previous row — one Penance
 * channel's bolts and one Touch of Karma press's rows are one, two Fire
 * Blasts 943 ms apart are two (codex 20-G3 #2, 20-G4; a projectile still in
 * flight at the next press is not told apart). A row with none is a proc of
 * its own — Astral Smolder's five reflected applications in 2 s are five
 * (codex 20-G5) — unless within `REFLECT_CAST_LEAD_MS` of the previous. */
export function reflectCount(
  caster: ICombatUnit,
  spellId: string,
  rows: readonly number[],
): number {
  const sorted = [...rows].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const name = getEnglishSpellName(spellId, "");
  const casts = (caster.spellCastEvents ?? [])
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        !!e.spellId &&
        (e.spellId === spellId ||
          (name !== "" && getEnglishSpellName(e.spellId, "") === name)),
    )
    .map((e) => e.logLine.timestamp);
  const covered = (ms: number) =>
    casts.some(
      (t) => t >= ms - REFLECT_CAST_COVER_MS && t <= ms + REFLECT_CAST_LEAD_MS,
    );
  let n = 1;
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    if (
      covered(cur)
        ? casts.some(
            (t) =>
              t > prev + REFLECT_CAST_LEAD_MS &&
              t <= cur + REFLECT_CAST_LEAD_MS,
          )
        : cur - prev > REFLECT_CAST_LEAD_MS
    )
      n++;
  }
  return n;
}

/** The unit's max HP at its advanced row nearest `tMs` (null when that row
 *  is not its own). Exported for corpusFactScan `reflectReturn`'s 5 % floor —
 *  its own nearest-row pick read the first of three rows in one ms (971,080
 *  before Desperate Prayer's +35 %) where this reads the last (1,310,958):
 *  0c2f3878 r1 1:30 Void Volley, 62.1k = 6.4 % vs 4.7 %. */
export function maxHpNear(unit: ICombatUnit, tMs: number): number | null {
  const a = binarySearchClosest(
    getSortedAdvancedActions(unit),
    tMs,
    (x) => x.logLine.timestamp,
  );
  if (!a || a.advancedActorId !== unit.id || a.advancedActorMaxHp <= 0)
    return null;
  return a.advancedActorMaxHp;
}

/** Reflects of one caster's spell by one reflector this close together are
 *  one reflect event — a channel's bolts (Penance) each log their own
 *  REFLECT; 0051f0c9-style four identical "came back for 59k" lines. */
export const REFLECT_CHAIN_GAP_MS = 3000;

/** The ids a reflect's damage comes back under when not the reflected
 * spell's own: Spell Reflection 23920. The 29 fact2 logs hold 392 such
 * SPELL_DAMAGE rows; 387 have a REFLECT row of the hit unit's spell on that
 * reflector within 3 s (the other 5 none) — 238 logged after it (up to
 * 2.9 s: the projectile's flight), the rest before it, at most 487 ms
 * (median 7 ms). */
export const NETHER_WARD_ID = "212295";
export const REFLECT_OWN_DAMAGE_IDS: ReadonlySet<string> = new Set([
  "23920", // Spell Reflection
  // Nether Ward (F16 retest 2026-10-21, idx 0): 01502819 2:42 — the second
  // reflected Smite landed 51,390 under 212295 and only the absorbed parts
  // (kept under the Smite's id) were counted; at 5:57 a fully landed
  // 58,770 under 212295 left no [REFLECTED] line at all
  NETHER_WARD_ID,
]);
/** How far ahead of its REFLECT row such a row can be logged (measured max
 * 487 ms, above). */
export const REFLECT_OWN_ID_LEAD_MS = 500;
/**
 * Nether Ward's own-id rows paired to REFLECT rows: its return is a projectile
 * that lands after its REFLECT row, one row per reflect, in order — each row
 * takes the latest REFLECT row behind it no earlier row took. Two rows of one
 * millisecond (two reflects' returns, or a return's landed and absorbed parts)
 * share it. fact8 D30 (980d8143 1:20): Eternity Surge reflected 1:20.229, its
 * 57k back at 1:20.430, 71 ms before two Shattering Stars were reflected; and
 * 50-1 2:17: a row 415 ms after a Wicked Reaping whose return had landed in
 * its own ms is the Demonbolt's reflected 750 ms before it.
 */
export function pairNetherWardReturns(
  reflectRows: readonly number[],
  ownRows: readonly number[],
  /** fact9 D6: what the log says each row is — the spell ids of the reflect
   * a REFLECT row belongs to, and the spells an own-id row's own
   * millisecond names (`netherWardNamedSpells`). A row that names a spell
   * takes the latest free REFLECT row of that spell; one that names none,
   * or none of the reflects behind it, keeps the timing rule.
   * fact12 D16: `ownRowPresses`, the spells the caster pressed in the row's
   * own millisecond (`netherWardPressedSpells`) — an instant spell's return
   * is logged there, BEFORE its REFLECT row (64e9a3f3 r0 1:44: Fire Blast
   * cast 40.2678, its 12.3k back in that ms, REFLECT 40.4048), so such a row
   * takes the first free REFLECT row of that spell within
   * `REFLECT_OWN_ID_LEAD_MS` after it — unless a free REFLECT row stands in
   * the row's own millisecond, whose return it is. */
  names?: {
    reflectRowSpells: ReadonlyMap<number, ReadonlySet<string>>;
    ownRowNames: ReadonlyMap<number, ReadonlySet<string>>;
    ownRowPresses?: ReadonlyMap<number, ReadonlySet<string>>;
  },
): Map<number, number> {
  const free = [...reflectRows].sort((a, b) => a - b);
  const out = new Map<number, number>();
  const sameName = (a: string, b: string) =>
    a === b ||
    (getEnglishSpellName(a, "") !== "" &&
      getEnglishSpellName(a, "") === getEnglishSpellName(b, ""));
  const ofSpells = (row: number, spells: ReadonlySet<string>) => {
    const own = names?.reflectRowSpells.get(row);
    return (
      !!own && [...own].some((s) => [...spells].some((n) => sameName(s, n)))
    );
  };
  for (const ts of [...ownRows].sort((a, b) => a - b)) {
    const pressed = names?.ownRowPresses?.get(ts);
    // a REFLECT row in the row's own millisecond is the return's own (an
    // instant reflect returned at once: 605 files, a Lava Burst pressed 1 ms
    // before an Earth Shock's reflect and return, the Lava Burst's own
    // REFLECT 425 ms later — its flight)
    const sameMs = free.some(
      (r) => Math.abs(r - ts) <= NETHER_WARD_SAME_MS_JITTER_MS,
    );
    if (pressed && pressed.size > 0 && !sameMs) {
      const ahead = free.findIndex(
        (r) =>
          r > ts && r <= ts + REFLECT_OWN_ID_LEAD_MS && ofSpells(r, pressed),
      );
      if (ahead >= 0) {
        const [row] = free.splice(ahead, 1);
        if (!out.has(ts)) out.set(ts, row!);
        continue;
      }
    }
    let at = free.length - 1;
    while (at >= 0 && free[at]! > ts) at--;
    if (at < 0) continue;
    const named = names?.ownRowNames.get(ts);
    if (named && named.size > 0) {
      for (let i = at; i >= 0; i--) {
        if (ofSpells(free[i]!, named)) {
          at = i;
          break;
        }
      }
    }
    const [row] = free.splice(at, 1);
    if (!out.has(ts)) out.set(ts, row!);
  }
  return out;
}

/**
 * The spells a Nether Ward own-id row's own millisecond names (fact9 D6,
 * 14bb43b3 2:40.133): the reflected Haunt came back as 92k under 212295, and
 * in that millisecond the SPELL_ABSORBED of its absorbed part names Haunt
 * 48181 and Haunt's debuff goes up on the caster from the reflector — while
 * a timing-only pairing gave it to an Agony reflected 110 ms later, a DoT
 * whose reflect comes back as its copy. Read: the reflector's SPELL_ABSORBED
 * rows on the caster in that ms under any other id (a deferral shield's
 * book-keeping aside), and the auras the reflector put on the caster then.
 * Shared by `reflectedSpells` and corpusFactScan `reflectReturn`.
 */
export function netherWardNamedSpells(
  caster: Pick<ICombatUnit, "absorbsIn" | "auraEvents">,
  reflectorId: string | undefined,
  ts: number,
): Set<string> {
  const out = new Set<string>();
  for (const a of caster.absorbsIn ?? [])
    if (
      a.timestamp === ts &&
      a.attackerId === reflectorId &&
      !!a.attackSpellId &&
      a.attackSpellId !== NETHER_WARD_ID &&
      !isDeferralAbsorb(a)
    )
      out.add(a.attackSpellId);
  for (const e of caster.auraEvents ?? [])
    if (
      e.logLine.timestamp === ts &&
      e.srcUnitId === reflectorId &&
      !!e.spellId &&
      e.spellId !== NETHER_WARD_ID &&
      (e.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        e.logLine.event === LogEvent.SPELL_AURA_REFRESH)
    )
      out.add(e.spellId);
  return out;
}

/** How far a Nether Ward return written in its press's millisecond can trail
 * that press's SUCCESS row (the log's 1 ms jitter: 64e9a3f3 r0 41.3398 →
 * 41.3408). */
export const NETHER_WARD_PRESS_ROW_MS = 5;
/** Two rows the log means as one millisecond (its 1 ms jitter). */
export const NETHER_WARD_SAME_MS_JITTER_MS = 1;

/**
 * The spells the caster pressed in a Nether Ward row's own millisecond
 * (`NETHER_WARD_PRESS_ROW_MS`) — an instant spell's return is logged there,
 * before its REFLECT row (fact12 D16). Shared by `reflectedSpells` and
 * corpusFactScan `reflectReturn`.
 */
export function netherWardPressedSpells(
  caster: Pick<ICombatUnit, "spellCastEvents">,
  ts: number,
): Set<string> {
  const out = new Set<string>();
  for (const c of caster.spellCastEvents ?? [])
    if (
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      !!c.spellId &&
      c.logLine.timestamp <= ts &&
      c.logLine.timestamp >= ts - NETHER_WARD_PRESS_ROW_MS
    )
      out.add(c.spellId);
  return out;
}

/**
 * The spells a Spell Reflection own-id row's own millisecond names (T285):
 * `netherWardNamedSpells`' reading (the return's absorbed part kept under
 * the reflected spell's id, the reflector's aura of it going up on the
 * caster) and the spell a `SPELL_AURA_BROKEN_SPELL` row on the caster in
 * that millisecond says broke the aura — the return under 23920 breaks a
 * root and the row names the reflected spell (41243fd2 r5 3:18.338: Fireball
 * and Pyroblast reflected 119 ms apart, the first 178k return broke
 * Earthgrab "by Fireball"; the nearest REFLECT row, Pyroblast's, took both
 * returns: 357k on the Pyroblast line, no Fireball line). A breaker some
 * other hit explains names nothing here — a row sourced to a third party,
 * or a hit of that spell on the caster within `BREAKING_HIT_LOOKBACK_MS`
 * (another mage's Frostbolt in that millisecond): the return logs under
 * 23920, never under the spell (codex 85-tk-L6-T285-1 #1, -2). Shared by `reflectedSpells` and corpusFactScan `reflectReturn`.
 */
export function spellReflectionNamedSpells(
  caster: Pick<ICombatUnit, "id" | "absorbsIn" | "auraEvents" | "damageIn"> &
    Partial<Pick<ICombatUnit, "missesIn">>,
  reflectorId: string | undefined,
  ts: number,
): Set<string> {
  const out = netherWardNamedSpells(caster, reflectorId, ts);
  for (const e of caster.auraEvents ?? [])
    if (
      e.logLine.timestamp === ts &&
      e.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL
    ) {
      const breaker = String(e.logLine.parameters?.[11] ?? "");
      if (!breaker) continue;
      // the row's source is the caster (as in the ticket's row), the
      // reflector or none — a third party is that party's break (codex -2)
      const src = e.srcUnitId;
      if (src && !/^0+$/.test(src) && src !== caster.id && src !== reflectorId)
        continue;
      // and no hit of that spell on the caster in reach of the row, in
      // whatever log order (an unindexed parse cannot order them)
      const near = (rowMs: number) =>
        rowMs >= ts - BREAKING_HIT_LOOKBACK_MS && rowMs <= ts;
      if (
        (caster.damageIn ?? []).some(
          (d) => d.spellId === breaker && near(d.logLine.timestamp),
        ) ||
        (caster.missesIn ?? []).some(
          (m) =>
            m.missType === "ABSORB" &&
            m.spellId === breaker &&
            near(m.logLine.timestamp),
        )
      )
        continue;
      out.add(breaker);
    }
  return out;
}

/** Is one of `chainIds` (a reflect chain's spell ids) among `spells`, by id
 * or English name (a cast id and its damage id: Frostbolt 116 / 228597)? */
export function reflectChainNamed(
  chainIds: Iterable<string>,
  spells: ReadonlySet<string>,
): boolean {
  const names = new Set(
    [...spells].map((s) => getEnglishSpellName(s, "")).filter((n) => n !== ""),
  );
  for (const id of chainIds) {
    if (spells.has(id)) return true;
    const n = getEnglishSpellName(id, "");
    if (n !== "" && names.has(n)) return true;
  }
  return false;
}

/**
 * The gap that decides which reflect a row under the reflector's own id came
 * back from, by the chain's REFLECT rows: the nearest one (Spell Reflection's
 * rows lead theirs), or for Nether Ward the chain holding the row it paired
 * with (`pairNetherWardReturns`). A Spell Reflection row whose millisecond
 * names a spell (`spellReflectionNamedSpells`) goes to a chain of that spell
 * — the nearest of them — before any other, if that chain is still one the
 * row can come back from directly (its last REFLECT row at most
 * `REFLECT_DIRECT_RETURN_MS` before it: the gate's candidate window, so the
 * name never picks a chain the gate cannot see; codex 85-tk-L6-T285-1 #2)
 * (T285; 605 | 1215, own-id rows
 * with two or more reflected spells in reach and one of them named: the
 * nearest row was the named one 25 of 26 | 23 of 36 times, one row per
 * REFLECT row in order 12 | 13, the latest free row behind it 24 | 17).
 */
export function reflectOwnIdRowGap(
  ownId: string | null | undefined,
  ts: number,
  rows: readonly number[],
  netherWardPairs?: ReadonlyMap<number, number>,
  named?: { spells: ReadonlySet<string>; chainIds: Iterable<string> },
): number {
  const gap = Math.min(
    ...rows
      .filter((r) => ts >= r - REFLECT_OWN_ID_LEAD_MS)
      .map((r) => Math.abs(ts - r)),
  );
  const paired =
    ownId === NETHER_WARD_ID ? netherWardPairs?.get(ts) : undefined;
  if (paired === undefined) {
    if (
      ownId !== NETHER_WARD_ID &&
      named &&
      named.spells.size > 0 &&
      !(
        reflectChainNamed(named.chainIds, named.spells) &&
        ts <= Math.max(...rows) + REFLECT_DIRECT_RETURN_MS
      )
    )
      return REFLECT_DAMAGE_WINDOW_S * 1000 + gap;
    return gap;
  }
  return rows.includes(paired) ? 0 : REFLECT_DAMAGE_WINDOW_S * 1000 + gap;
}
/** How long after its REFLECT row a reflected hit can land: the projectile's
 * flight (measured up to 2.9 s, above). A hit of the spell the reflector
 * sends later is its own cast or proc — unless it ticks inside the copy the
 * reflect put on the caster (136-1 2:28: a Shadow of Nathreza mirror, the
 * reflecting warlock's own pulses on the caster for 20 s printed 107k of
 * four 5.6k returns; corpusFactScan reflectReturn shares it). */
export const REFLECT_DIRECT_RETURN_MS = 3000;

/**
 * Pipeline T629 (GH #268 I1 = #225 §E 7, user ruling R183): the absorbed
 * part of a reflected return. A return comes back under the reflector's own
 * id (`REFLECT_OWN_DAMAGE_IDS`) when it lands, but a shield on the caster
 * logs the part it ate under the REFLECTED spell's id, the reflector as the
 * attacker (c8f3c912: a Pyroblast Nether Ward sent back, its absorbed part
 * read `<warlock> — Pyroblast` beside `<warlock> — Nether Ward`; 1449b795 r0
 * 0:58.7: a Chaos Bolt's under Spell Reflection).
 *
 * Which absorb rows are such parts is the `[REFLECTED]` allocator's call
 * (`reflectedSpells` credits the row to a chain of that reflector), read
 * through `reflectedReturnAbsorbOwnIds` — never a second reading (codex
 * 85-tk-L2-T629-1 #1-#4, #6: a friendly-only reflector lookup, a mirror-cast
 * veto blind to the cast's target, a pre-existing DoT, a copy's ticks and
 * the returns `reflectRowsByCaster` recovers each split the two). This is
 * only the own id the reflector returns with at `ts`: a row of that id from
 * it on the caster (landed or absorbed) within `REFLECT_DIRECT_RETURN_MS`,
 * else its own aura of the id up in the `REFLECT_DIRECT_RETURN_MS` before
 * `ts` (a Spell Reflection is spent by the reflect it makes).
 */
export function reflectorOwnIdAt(
  caster: Pick<ICombatUnit, "damageIn" | "absorbsIn">,
  src: string,
  ts: number,
  reflector?: Partial<Pick<ICombatUnit, "auraEvents">>,
): string | undefined {
  const near = (rowMs: number) =>
    Math.abs(rowMs - ts) <= REFLECT_DIRECT_RETURN_MS;
  for (const own of REFLECT_OWN_DAMAGE_IDS)
    if (
      (caster.damageIn ?? []).some(
        (d) =>
          d.spellId === own && d.srcUnitId === src && near(d.logLine.timestamp),
      ) ||
      (caster.absorbsIn ?? []).some(
        (x) =>
          x.attackSpellId === own && x.attackerId === src && near(x.timestamp),
      )
    )
      return own;
  for (const own of REFLECT_OWN_DAMAGE_IDS) {
    let up = false;
    for (const e of reflector?.auraEvents ?? []) {
      if (e.logLine.timestamp > ts) break;
      if (e.spellId !== own) continue;
      if (e.logLine.event === LogEvent.SPELL_AURA_REMOVED)
        up = ts - e.logLine.timestamp <= REFLECT_DIRECT_RETURN_MS;
      else if (
        e.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        e.logLine.event === LogEvent.SPELL_AURA_REFRESH
      )
        up = true;
    }
    if (up) return own;
  }
  return undefined;
}

/** An absorb row (`absorbsIn`) of a reflected return's caster → the own id
 * it folds into (`reflectorOwnIdAt`). */
export type ReflectedAbsorbOwnIds = ReadonlyMap<object, string>;

/**
 * Can a reflected `id` of `caster` own a damage return? The official profile
 * says it deals damage, or the caster's own hits of it (by id or English
 * name) are in this round — a scripted damage spell the profile misses (Fel
 * Lance 206966: effects 165 + dummy; 55-1 0:40 lost its 133k [REFLECTED]
 * line; Death Coil's cast 47541 hits as 47632), never a Spellsteal or a
 * control, which leave no hit of their own. One predicate for the reflected
 * damage allocator (`reflectedSpells`) and the unrowed-return reading
 * (`unrowedSpellReflections`, codex 20-F26-03 #3 #4).
 */
export function reflectedSpellDealsDamage(
  id: string,
  caster: Pick<ICombatUnit, "id">,
  units: readonly Pick<ICombatUnit, "damageIn">[],
): boolean {
  if (abilityProfile(id).dealsDamage) return true;
  const name = getEnglishSpellName(id, "");
  return units.some((t) =>
    (t.damageIn ?? []).some(
      (d) =>
        d.srcUnitId === caster.id &&
        !!d.spellId &&
        (d.spellId === id ||
          (name !== "" && getEnglishSpellName(d.spellId, "") === name)),
    ),
  );
}

/** Spell Reflection's own id (`REFLECT_OWN_DAMAGE_IDS`). */
const SPELL_REFLECTION_ID = "23920";

/**
 * Spell Reflection returns the log wrote no REFLECT row for (fact11 D9,
 * 10244184 4:40.226): the reflector's 23920 damage (or absorbed) row on the
 * caster with no counted REFLECT row of that caster on that reflector inside
 * the window an own-id row pairs with one (`REFLECT_DIRECT_RETURN_MS` before
 * it to `REFLECT_OWN_ID_LEAD_MS` after it). The spell it sent back is the
 * caster's latest damaging (`reflectedSpellDealsDamage`) SPELL_CAST_SUCCESS
 * at the reflector inside
 * `REFLECT_DIRECT_RETURN_MS` before the row (a projectile's flight) — there
 * the Scorch cast 1 ms before 106.8k came back under 23920 and the
 * reflector's 23920 aura went in the same ms. A row with no such cast names
 * nothing and is left out. Read as a REFLECT row at the return's own ms, one
 * per millisecond, by `reflectedSpells` and corpusFactScan `reflectReturn`.
 */
export function unrowedSpellReflections(
  caster: ICombatUnit,
  units: readonly Pick<ICombatUnit, "damageIn">[],
): Array<NonNullable<ICombatUnit["missesOut"]>[number]> {
  type MissRow = NonNullable<ICombatUnit["missesOut"]>[number];
  const dealsDamage = (id: string) =>
    reflectedSpellDealsDamage(id, caster, units);
  // only a REFLECT row that can own a damage return accounts for one: a
  // reflected Polymorph near it takes no damage (codex 20-F26-03 #3)
  const rowed = (caster.missesOut ?? []).filter(
    (m) => isCountedReflectRow(m) && !!m.spellId && dealsDamage(m.spellId),
  );
  const returns = new Map<string, number>();
  for (const d of caster.damageIn ?? [])
    if (d.spellId === SPELL_REFLECTION_ID && d.srcUnitId)
      returns.set(`${d.srcUnitId}|${d.logLine.timestamp}`, d.logLine.timestamp);
  for (const a of caster.absorbsIn ?? [])
    if (a.attackSpellId === SPELL_REFLECTION_ID && a.attackerId)
      returns.set(`${a.attackerId}|${a.timestamp}`, a.timestamp);
  const out: MissRow[] = [];
  for (const [key, ts] of returns) {
    const reflectorId = key.slice(0, key.lastIndexOf("|"));
    if (
      rowed.some(
        (m) =>
          m.destUnitId === reflectorId &&
          m.logLine.timestamp >= ts - REFLECT_DIRECT_RETURN_MS &&
          m.logLine.timestamp <= ts + REFLECT_OWN_ID_LEAD_MS,
      )
    )
      continue;
    let cast: ICombatUnit["spellCastEvents"][number] | undefined;
    for (const c of caster.spellCastEvents ?? []) {
      const t = c.logLine.timestamp;
      if (t > ts) break;
      if (
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        !!c.spellId &&
        c.destUnitId === reflectorId &&
        t >= ts - REFLECT_DIRECT_RETURN_MS &&
        // a damage return is a damaging spell's (a control reflected deals
        // nothing — codex 20-F16-03 #3), the allocator's own reading
        dealsDamage(c.spellId)
      )
        cast = c;
    }
    if (!cast) continue;
    out.push({
      ...(cast as unknown as MissRow),
      missType: "REFLECT",
      spellId: cast.spellId,
      spellName: cast.spellName,
      srcUnitId: caster.id,
      destUnitId: reflectorId,
      timestamp: ts,
      logLine: { ...cast.logLine, timestamp: ts },
    } as MissRow);
  }
  return out.sort((x, y) => x.logLine.timestamp - y.logLine.timestamp);
}

/** Whether the reflected copy of `spellId` that `srcId` put on `caster` — a
 *  run of its aura the reflect started (an APPLIED / REFRESH / dose from
 *  `REFLECT_OWN_ID_LEAD_MS` before the chain's first REFLECT row to
 *  `REFLECT_DIRECT_RETURN_MS` after its last) — is up at `ts`. Read by
 *  `reflectedSpells` (the run's edge cases are noted above its call there)
 *  and by scan5 `burstRatioOwnSideDamage` (pipeline T330). */
export function reflectedCopyUp(
  caster: Pick<ICombatUnit, "id" | "auraEvents">,
  spellId: string,
  srcId: string,
  ts: number,
  firstMs: number,
  lastMs: number,
): boolean {
  let since: number | undefined;
  /** the run's APPLIED, REFRESH and dose rows */
  let touches: number[] = [];
  let cut: { at: number; since: number; touches: number[] } | undefined;
  let reappliedAt: number | undefined;
  for (const a of caster.auraEvents ?? []) {
    if (a.logLine.timestamp > ts) break;
    if (a.spellId !== spellId || a.srcUnitId !== srcId) continue;
    const at = a.logLine.timestamp;
    const ev = a.logLine.event;
    if (ev === LogEvent.SPELL_AURA_REMOVED) {
      // …in either order: an APPLIED logged first in that ms
      if (reappliedAt === at) continue;
      // the run's last tick can share its removal ms (c5ae2200 1:06.732:
      // a 2,429 Flame Shock tick, then the REMOVED) — it is the run's
      if (at === ts) continue;
      cut = since === undefined ? undefined : { at, since, touches };
      since = undefined;
      touches = [];
      continue;
    }
    if (since === undefined && cut?.at === at) {
      since = cut.since;
      touches = cut.touches;
    } else if (since === undefined) {
      since = at;
      touches = [at];
      continue;
    } else if (ev === LogEvent.SPELL_AURA_APPLIED) reappliedAt = at;
    // only the caster's own copy: no one but a reflect puts the
    // caster's spell on the caster, while the reflector's own copy
    // stacks and refreshes by itself (cb7fe23f r1 0:20: Ilovearýanne's
    // Wither doses on Cybermooke 2.4 s after a reflect claimed her whole
    // run, 167k printed for 5.8k)
    if (
      srcId === caster.id &&
      (ev === LogEvent.SPELL_AURA_APPLIED ||
        ev === LogEvent.SPELL_AURA_REFRESH ||
        ev === LogEvent.SPELL_AURA_APPLIED_DOSE)
    )
      touches.push(at);
  }
  return (
    since !== undefined &&
    touches.some(
      (t) =>
        t >= firstMs - REFLECT_OWN_ID_LEAD_MS &&
        t <= lastMs + REFLECT_DIRECT_RETURN_MS,
    )
  );
}

/** The reflect a damage row of `srcId`'s spell on `victim` is the return of,
 *  if any: of the caster's REFLECT rows (`reflects`, time order), one of the
 *  same spell (id, or English name — a reflected Unstable Affliction's
 *  backlash 196364 is named as its 1259790) from `REFLECT_OWN_ID_LEAD_MS`
 *  before the row to `REFLECT_DAMAGE_WINDOW_S` after it (`reflectedSpells`'
 *  own bounds), or later while the reflected copy's aura still runs on its
 *  caster, when the victim is the caster (`reflectedCopyUp`); the latest
 *  such reflect, whose return is the copy that ticks. The enemy's
 *  doing written in the caster's name. Read by the Top sources list
 *  (`getTopDamageSourcesInWindow`, pipeline T558: a reflected Pestilence
 *  ticking on its Death Knight read `Pestilence (own)`) and by scan5
 *  `burstRatioOwnSideDamage` (pipeline T330, `isReflectedReturn`). */
export function reflectReturnOf<R extends { t: number; spellId: string }>(
  victim: Pick<ICombatUnit, "id" | "auraEvents">,
  srcId: string,
  reflects: readonly R[],
  spellId: string,
  ts: number,
): R | undefined {
  const name = spellId ? getEnglishSpellName(spellId, "") : "";
  // the latest such reflect: a later reflector's return starts the copy
  // that ticks now (codex 85-tk-L11-T558-1 #2: 1215 24b42e78 r1, a second
  // reflect of Astral Smolder 8 s after the first read as the first's)
  const fits = (r: R): boolean =>
    (r.spellId === spellId ||
      (name !== "" && getEnglishSpellName(r.spellId, "") === name)) &&
    ts >= r.t - REFLECT_OWN_ID_LEAD_MS &&
    (ts - r.t <= REFLECT_DAMAGE_WINDOW_S * 1000 ||
      (victim.id === srcId &&
        reflectedCopyUp(victim, spellId, srcId, ts, r.t, r.t)));
  // one at or before the row first: a reflect logged after it is taken
  // only when no earlier one fits — the lead is for a return logged
  // before its own REFLECT row, not for a later reflector's claim on the
  // earlier copy's last tick (codex 85-tk-L11-T558-1b #2: 1215 24b42e78
  // r1, an Astral Smolder tick 288 ms before the second reflect)
  for (let i = reflects.length - 1; i >= 0; i--)
    if (reflects[i]!.t <= ts && fits(reflects[i]!)) return reflects[i];
  for (let i = 0; i < reflects.length; i++)
    if (reflects[i]!.t > ts && fits(reflects[i]!)) return reflects[i];
  return undefined;
}

/** Each caster's counted REFLECT rows, in time order, as `reflectedSpells`
 *  reads them: its own rows less those a pet command moved away, the rows
 *  moved to it (`commandReflectRows`), and the Spell Reflection returns the
 *  log wrote no REFLECT row for (`unrowedSpellReflections`, fact11 D9). Read
 *  by `reflectedSpells` and by scan5 `burstRatioOwnSideDamage` (pipeline
 *  T330, M5 assembly review 80-PIPE-261). */
export function reflectRowsByCaster(
  units: readonly ICombatUnit[],
): Map<string, Array<NonNullable<ICombatUnit["missesOut"]>[number]>> {
  const { commandReflects, reflectsMovedTo } = commandReflectRows(units);
  const out = new Map<
    string,
    Array<NonNullable<ICombatUnit["missesOut"]>[number]>
  >();
  for (const caster of units)
    out.set(
      caster.id,
      [
        ...(caster.missesOut ?? []).filter((m) => !commandReflects.has(m)),
        ...(reflectsMovedTo.get(caster.id) ?? []),
        // fact11 D9: a Spell Reflection return with no REFLECT row
        ...unrowedSpellReflections(caster, units),
      ]
        .filter(isCountedReflectRow)
        .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp),
    );
  return out;
}

export function reflectedSpells(
  units: readonly ICombatUnit[],
  matchStartMs: number,
  /** the damage floor a non-control chain must reach (% of its caster's
   * max HP); the product always reads the default — a scan passes 0 to see
   * the chains the floor drops (T406: a reflect window whose spells pass it
   * only summed) */
  minDamagePct: number = REFLECT_MIN_DAMAGE_PCT,
  /** filled with the absorb rows credited to a direct return
   * (`reflectedReturnAbsorbOwnIds`) */
  absorbOwnIds?: Map<object, string>,
): IReflected[] {
  const byId = new Map(units.map((u) => [u.id, u]));
  const out: IReflected[] = [];
  const reflectRows = reflectRowsByCaster(units);
  for (const caster of units) {
    const reflects = reflectRows.get(caster.id) ?? [];
    // chains: same spell, same reflector, ≤ REFLECT_CHAIN_GAP_MS apart (this
    // also folds one reflect logged once per effect at the same ms)
    const chains: Array<{
      first: (typeof reflects)[number];
      last: number;
      /** every REFLECT row's ms in the chain */
      rows: number[];
      /** each row's own caster, beside `rows` */
      srcs: string[];
      /** every REFLECT row's spell id in the chain (a cast id and its
       *  damage id: Death Coil 47541 / 47632) */
      ids: Set<string>;
    }> = [];
    for (const m of reflects) {
      const c = [...chains].reverse().find(
        (x) =>
          // one spell by id or English name: a reflected Frostbolt logs a
          // REFLECT under its damage id 228597 and, 0.5 s later, under its
          // cast id 116 (111-1 8:15: the two halves of 96k split into two
          // chains and the line printed 47k)
          (x.first.spellId === m.spellId ||
            (!!x.first.spellId &&
              !!m.spellId &&
              getEnglishSpellName(x.first.spellId, "") !== "" &&
              getEnglishSpellName(x.first.spellId, "") ===
                getEnglishSpellName(m.spellId, ""))) &&
          x.first.destUnitId === m.destUnitId,
      );
      if (c && m.logLine.timestamp - c.last <= REFLECT_CHAIN_GAP_MS) {
        c.last = m.logLine.timestamp;
        c.rows.push(m.logLine.timestamp);
        c.srcs.push(m.srcUnitId || caster.id);
        c.ids.add(m.spellId!);
      } else
        chains.push({
          first: m,
          last: m.logLine.timestamp,
          rows: [m.logLine.timestamp],
          srcs: [m.srcUnitId || caster.id],
          ids: new Set([m.spellId!]),
        });
    }
    // Each hit of the spell on its caster goes to ONE chain (codex reviews
    // of batch 13): a hit sourced from a reflector → that reflector's latest
    // chain before it; the caster's own tick → the latest chain of the spell
    // before it; never past REFLECT_DAMAGE_WINDOW_S. A later reflector no
    // longer cuts off an earlier reflector's explicitly attributed damage.
    const back = new Map<(typeof chains)[number], number>();
    // fact3 D15 / D40: a reflector of the caster's own class can have its own
    // copy of the spell on the caster — its ticks are its own damage, not
    // the return (8888b780 0:42: 136k of a reflected Agony's "223k" was the
    // reflecting warlock's own Agony, up on the caster before the reflect).
    // The reflected copy ticks as the caster's own (caster → caster) — or
    // as the reflector's, applied by the reflect itself: only a run of the
    // reflector's that started before the REFLECT row (less
    // `REFLECT_OWN_ID_LEAD_MS`) is its own (70-1 1:11: a Wither Nether Ward
    // sent back, 445474 Scallington → Shadowfist from 147 ms after the row,
    // Scallington's own gone 2 s before and never recast — its ticks were
    // dropped, 75k printed of 139.6k; corpusFactScan reflectReturn)
    const reflectorsOwnAuraUp = (
      spellId: string,
      reflectorId: string,
      ts: number,
      reflectMs: number,
    ): boolean => {
      let since: number | undefined;
      for (const a of caster.auraEvents ?? []) {
        if (a.logLine.timestamp > ts) break;
        if (a.spellId !== spellId || a.srcUnitId !== reflectorId) continue;
        // a tick logged in its run's removal ms is still the run's
        if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
          if (a.logLine.timestamp < ts) since = undefined;
        } else if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED)
          since ??= a.logLine.timestamp;
        else since ??= a.logLine.timestamp; // a REFRESH / dose: up
      }
      return since !== undefined && since < reflectMs - REFLECT_OWN_ID_LEAD_MS;
    };
    // corpusFactScan reflectReturn (2026-10-21): the reflected spell's damage
    // can come back under its damage id, not the cast id the REFLECT row
    // names (Frostfire Bolt: cast 431044, damage 468655 — 112k back with no
    // line), and a hit from the reflector can be logged a few ms before the
    // REFLECT row, as the own-id rows are (`REFLECT_OWN_ID_LEAD_MS`)
    // — the same id or English name (`damagePress`' rule) — but never a
    // dispel backlash of the same name: Unstable Affliction's 196364 is the
    // damage the caster took dispelling the reflected copy off itself, not
    // the copy's own (11-1 0:44: 127.7k of a printed 189k)
    // the copy the reflect itself put on the caster, from the reflector:
    // a run of the hit's aura that started with the reflect (from
    // `REFLECT_OWN_ID_LEAD_MS` before its first row to the projectile's
    // flight after its last) and is up at `ts`
    // F20 D6: the copy can be the caster's own (caster → caster, the
    // reflected Flame Shock of c5ae2200 0:19) as well as the reflector's,
    // and a REMOVED + APPLIED in one ms is the same copy re-applied — it
    // keeps the run it continues (scan1 `reflectReturn`'s join)
    // F20 wide residual: a later reflect of the spell that refreshes the
    // caster's own copy (REFRESH / a dose / a re-APPLIED in its window) stands behind the
    // rest of the run — the run is that reflect's from the refresh on, to its
    // end (d6d8a412 r1 2:07: a Shadow Word: Pain reflected at 2:07 and again
    // at 2:17 into the same copy; the 2:17 line kept only its first 20 s and
    // the copy's last 6 s went back to the 2:07 line). `owning` gives a tick
    // to the latest chain standing behind it.
    const copyUp = (
      spellId: string,
      srcId: string,
      ts: number,
      firstMs: number,
      lastMs: number,
    ): boolean => reflectedCopyUp(caster, spellId, srcId, ts, firstMs, lastMs);
    const sameSpell = (reflected: string, hit: string) =>
      reflected === hit ||
      (!BACKLASH_AURA_CC_TYPE.has(hit) &&
        getEnglishSpellName(reflected, "") !== "" &&
        getEnglishSpellName(reflected, "") === getEnglishSpellName(hit, ""));
    const owning = (spellId: string, src: string | undefined, ts: number) => {
      let best: (typeof chains)[number] | undefined;
      for (const c of chains) {
        if (!sameSpell(c.first.spellId ?? "", spellId)) continue;
        const t0 = c.first.logLine.timestamp;
        // either source: the copy that came back can hit the caster as the
        // caster's own (105-3 0:17: a reflected Frostfire Bolt's 106k under
        // 468655, caster → caster, 23 ms before the REFLECT row)
        const lead = REFLECT_OWN_ID_LEAD_MS;
        if (t0 - lead > ts) continue;
        if (src !== caster.id && src !== c.first.destUnitId) continue;
        // the reflected copy's ticks count for as long as its aura runs; the
        // fixed window only for a return no copy stands behind (F20 D6)
        if (
          ts - t0 > REFLECT_DAMAGE_WINDOW_S * 1000 &&
          !(src !== undefined && copyUp(spellId, src, ts, t0, c.last))
        )
          continue;
        if (
          src === c.first.destUnitId &&
          src !== caster.id &&
          (reflectorsOwnAuraUp(spellId, src, ts, t0) ||
            (ts > c.last + REFLECT_DIRECT_RETURN_MS &&
              !copyUp(spellId, src, ts, t0, c.last)))
        )
          continue;
        if (!best || t0 > best.first.logLine.timestamp) best = c;
      }
      return best;
    };
    const credit = (
      spellId: string | undefined,
      src: string | undefined,
      ts: number,
      amt: number,
    ) => {
      if (!spellId) return undefined;
      const c = owning(spellId, src, ts);
      if (c) back.set(c, (back.get(c) ?? 0) + amt);
      return c;
    };
    // a return logged under the reflector's own id → the reflector's
    // nearest damaging chain: a reflected control that deals no damage
    // cannot own a damage return (codex 20-F16-03 #3: a Polymorph reflected
    // 190 ms after a Fireball took the Fireball's 100k, and the Fireball's
    // [REFLECTED] line went)
    const dealsDamage = (id: string): boolean =>
      reflectedSpellDealsDamage(id, caster, units);
    const wardPairs = new Map<string, Map<number, number>>();
    const wardPairsOf = (src: string | undefined) => {
      const key = src ?? "";
      let pairs = wardPairs.get(key);
      if (!pairs) {
        const landed = (caster.damageIn ?? [])
          .filter((d) => d.spellId === NETHER_WARD_ID && d.srcUnitId === src)
          .map((d) => d.logLine.timestamp);
        // a return fully absorbed has no damage row of its own
        const absorbed = (caster.absorbsIn ?? [])
          .filter(
            (a) =>
              a.attackSpellId === NETHER_WARD_ID &&
              a.attackerId === src &&
              !isDeferralAbsorb(a) &&
              !landed.includes(a.timestamp),
          )
          .map((a) => a.timestamp);
        const wardChains = chains.filter(
          (c) => c.first.destUnitId === src && [...c.ids].some(dealsDamage),
        );
        const ownRows = [...landed, ...absorbed];
        pairs = pairNetherWardReturns(
          wardChains.flatMap((c) => c.rows),
          ownRows,
          {
            reflectRowSpells: new Map(
              wardChains.flatMap((c) => c.rows.map((r) => [r, c.ids])),
            ),
            ownRowNames: new Map(
              ownRows.map((ts) => [ts, netherWardNamedSpells(caster, src, ts)]),
            ),
            ownRowPresses: new Map(
              ownRows.map((ts) => [ts, netherWardPressedSpells(caster, ts)]),
            ),
          },
        );
        wardPairs.set(key, pairs);
      }
      return pairs;
    };
    const chainName = (c: (typeof chains)[number]): string =>
      getEnglishSpellName(c.first.spellId!, c.first.spellName);
    const unnamedRows: Array<{
      ts: number;
      /** a landed hit (a damage row); false for an absorbed row, which is
       * the same return when a hit landed in its millisecond */
      landed: boolean;
      chains: Array<(typeof chains)[number]>;
    }> = [];
    const creditOwnId = (
      ownId: string | null | undefined,
      src: string | undefined,
      ts: number,
      amt: number,
      landed: boolean,
    ) => {
      let best: (typeof chains)[number] | undefined;
      let bestGap = Infinity;
      let namedAt: Set<string> | undefined;
      const inReach: Array<(typeof chains)[number]> = [];
      for (const c of chains) {
        if (c.first.destUnitId !== src) continue;
        const t0 = c.first.logLine.timestamp;
        if (ts < t0 - REFLECT_OWN_ID_LEAD_MS) continue;
        if (ts - t0 > REFLECT_DAMAGE_WINDOW_S * 1000) continue;
        // the gap to the chain's nearest REFLECT row, not its first: two
        // Wicked Reapings reflected 1.1 s apart are one chain, and the
        // second's 59.5k under Nether Ward in its own row's ms went to a
        // Demonbolt reflected 335 ms before it (50-1 2:17)
        const rowGap = reflectOwnIdRowGap(ownId, ts, c.rows, wardPairsOf(src), {
          spells: (namedAt ??= spellReflectionNamedSpells(caster, src, ts)),
          chainIds: c.ids,
        });
        // a reflected spell that deals no damage owns no damage return —
        // a control (codex 20-F16-03 #3) or anything else (fact3 D6 / D25:
        // a Spellsteal reflected 0.6 s after a Pyroblast took its 145k)
        // …by any of the chain's ids: a Death Coil reflected as its cast id
        // 47541 (no damage effect of its own) and its damage id 47632 is one
        // damaging chain (F20 wide residual, d59fd620 r1 1:01: a 43.7k
        // Nether Ward row 0.32 s after the Death Coil went to a Pestilence
        // reflected 0.49 s before it — printed 62k for 19k of ticks)
        if (![...c.ids].some(dealsDamage)) continue;
        // a chain the row can have come back from directly (the gate's
        // candidate window, `reflectOwnIdRowGap`)
        if (
          c.rows.some(
            (r) =>
              ts >= r - REFLECT_OWN_ID_LEAD_MS &&
              ts - r <= REFLECT_DIRECT_RETURN_MS,
          )
        )
          inReach.push(c);
        const gap = rowGap;
        if (gap < bestGap) {
          best = c;
          bestGap = gap;
        }
      }
      if (best) back.set(best, (back.get(best) ?? 0) + amt);
      // a Spell Reflection row that names no spell, with two or more
      // reflected spells in reach: the log does not say which it was
      if (
        ownId === SPELL_REFLECTION_ID &&
        namedAt !== undefined &&
        namedAt.size === 0 &&
        new Set(inReach.map((c) => chainName(c))).size >= 2
      )
        unnamedRows.push({ ts, landed, chains: inReach });
    };
    for (const d of caster.damageIn ?? []) {
      // fact2 (2026-10-20, Spell Reflection): a Warrior's reflect comes back
      // as a damage row of the reflector's own Spell Reflection id, logged a
      // few ms BEFORE the REFLECT row (08acb188 0:32: 67k under 23920, 6 ms
      // ahead; 0c8b1932: 17k landed under 23920 beside 122k absorbed under
      // the Pyroblast) — the reflector's latest chain within
      // `REFLECT_OWN_ID_LEAD_MS` of it owns it
      if (d.spellId && REFLECT_OWN_DAMAGE_IDS.has(d.spellId)) {
        creditOwnId(
          d.spellId,
          d.srcUnitId,
          d.logLine.timestamp,
          Math.abs(d.effectiveAmount),
          true,
        );
        continue;
      }
      credit(
        d.spellId ?? undefined,
        d.srcUnitId,
        d.logLine.timestamp,
        Math.abs(d.effectiveAmount),
      );
    }
    for (const a of caster.absorbsIn ?? [])
      // a deferral shield only delayed the return — its tick lands later as
      // the shield caster's own damage (FT-T02b; codex 20-F16-08 #1)
      if (isDeferralAbsorb(a)) continue;
      else if (a.attackSpellId && REFLECT_OWN_DAMAGE_IDS.has(a.attackSpellId))
        creditOwnId(
          a.attackSpellId,
          a.attackerId,
          a.timestamp,
          Math.abs(a.absorbedAmount),
          false,
        );
      else {
        const c = credit(
          a.attackSpellId,
          a.attackerId,
          a.timestamp,
          Math.abs(a.absorbedAmount),
        );
        // T629: the part a shield ate of a DIRECT return from the reflector
        // (no reflected copy of the spell standing behind it: a copy's
        // ticks land under the spell's own id, absorbed or not — codex
        // 85-tk-L2-T629-1 #4) folds into the reflector's own-id entry
        const src = a.attackerId;
        if (
          absorbOwnIds &&
          c &&
          src &&
          src !== caster.id &&
          src === c.first.destUnitId &&
          !copyUp(
            a.attackSpellId!,
            src,
            a.timestamp,
            c.first.logLine.timestamp,
            c.last,
          ) &&
          !copyUp(
            a.attackSpellId!,
            caster.id,
            a.timestamp,
            c.first.logLine.timestamp,
            c.last,
          )
        ) {
          const own = reflectorOwnIdAt(caster, src, a.timestamp, byId.get(src));
          if (own) absorbOwnIds.set(a, own);
        }
      }
    const pressKeys = reflectPressKeys(
      caster,
      chains.map((c) => ({
        first: c.first,
        ids: c.ids,
        rows: c.rows,
        isControl: isControlSpell(c.first.spellId!),
      })),
    );
    // T441 (GH #225 E5, user ruling 2026-12-02, option a). A Spell
    // Reflection return is a row under the reflector's own id; unless its
    // millisecond names a spell, nothing in the log says which reflected
    // spell it was, and the nearest-row rule above is right about half the
    // time (T285: 12 of 26 | 13 of 36 in order). When two or more such rows
    // stand among two or more reflected damaging spells and that rule leaves
    // one of the spells with nothing, the returns are stated as one sum over
    // the spells together, in one line that says so (b903ae7e r0 0:23: 50k +
    // 125k both to Incinerate, the Chaos Bolt's line gone). Every other case
    // keeps its per-spell lines. 605 | 1215: 6 | 8 events.
    const unsplitOf = new Map<(typeof chains)[number], number>();
    {
      const group = new Map<(typeof chains)[number], number>();
      let next = 0;
      for (const row of unnamedRows) {
        const ids = new Set(
          row.chains.flatMap((c) => (group.has(c) ? [group.get(c)!] : [])),
        );
        const id = ids.size > 0 ? Math.min(...ids) : next++;
        for (const [c, g] of group) if (ids.has(g)) group.set(c, id);
        for (const c of row.chains) group.set(c, id);
      }
      for (const id of new Set(group.values())) {
        const members = chains.filter((c) => group.get(c) === id);
        const rowsOf = unnamedRows.filter((r) =>
          r.chains.some((c) => group.get(c) === id),
        );
        // returns, not milliseconds: two hits landing in one millisecond
        // are two (352b7bd2 r1 0:35: Void Blast's 79k and Shadow Word:
        // Death's 12k, lines 4534 / 4536; codex -1b #4); an absorbed row
        // beside a landed one is that hit's other half
        const landedMs = new Set(
          rowsOf.filter((r) => r.landed).map((r) => r.ts),
        );
        const returns =
          rowsOf.filter((r) => r.landed).length +
          new Set(
            rowsOf
              .filter((r) => !r.landed && !landedMs.has(r.ts))
              .map((r) => r.ts),
          ).size;
        if (
          returns >= 2 &&
          new Set(members.map(chainName)).size >= 2 &&
          members.some((c) => (back.get(c) ?? 0) === 0)
        )
          for (const c of members) unsplitOf.set(c, id);
      }
    }
    const unsplitEntry = new Map<IReflected, number>();
    const entries: IReflected[] = [];
    chains.forEach((chain, ci) => {
      const m = chain.first;
      const reflector = byId.get(m.destUnitId ?? "");
      if (!reflector) return;
      const t0 = m.logLine.timestamp;
      const spellName = getEnglishSpellName(m.spellId!, m.spellName);
      entries.push({
        atSeconds: (t0 - matchStartMs) / 1000,
        casterId: caster.id,
        casterName: caster.name,
        reflectorId: reflector.id,
        reflectorName: reflector.name,
        spellId: m.spellId!,
        spellName,
        isControl: isControlSpell(m.spellId!),
        damageBack: back.get(chain) ?? 0,
        reflectCount: reflectCount(caster, m.spellId!, chain.rows),
        rowsMs: [...chain.rows],
        rowSrcIds: [...chain.srcs],
        rowSpellNames: chain.rows.map(() => spellName),
        pressKey: pressKeys[ci]!,
      });
      const u = unsplitOf.get(chain);
      if (u !== undefined) unsplitEntry.set(entries[entries.length - 1]!, u);
    });
    const combined = (
      group: readonly IReflected[],
      sum: number,
      extra: Partial<IReflected> = {},
    ): IReflected => {
      const rows = group
        .flatMap((x) =>
          x.rowsMs.map((ms, i) => ({
            ms,
            src: x.rowSrcIds[i] ?? x.casterId,
            name: x.spellName,
          })),
        )
        .sort((a, b) => a.ms - b.ms);
      const names = [...new Set(rows.map((x) => x.name))];
      const lead = group.reduce((a, x) =>
        x.rowsMs[0]! < a.rowsMs[0]! ? x : a,
      );
      return {
        ...lead,
        spellName:
          names.length <= 2
            ? names.join(" and ")
            : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`,
        damageBack: sum,
        rowsMs: rows.map((x) => x.ms),
        rowSrcIds: rows.map((x) => x.src),
        rowSpellNames: rows.map((x) => x.name),
        ...extra,
      };
    };
    const maxHpOf = (group: readonly IReflected[]): number | null =>
      group
        .map((x) => x.rowsMs[0]!)
        .sort((x, y) => x - y)
        .map((ms) => maxHpNear(caster, ms))
        .find((v) => v !== null) ?? null;
    const pctOf = (r: IReflected): number | null => {
      const maxHp = maxHpNear(caster, r.rowsMs[0]!);
      return maxHp === null ? null : (r.damageBack / maxHp) * 100;
    };
    const done = new Set<IReflected>();
    for (const r of entries) {
      if (done.has(r)) continue;
      done.add(r);
      if (r.isControl) {
        out.push(r);
        continue;
      }
      // returns the log does not split: one line over the spells together,
      // the one left with nothing named too
      const u = unsplitEntry.get(r);
      if (u !== undefined) {
        const set = entries.filter((x) => unsplitEntry.get(x) === u);
        set.forEach((x) => done.add(x));
        const sum = set.reduce((a, x) => a + x.damageBack, 0);
        const maxHp = maxHpOf(set);
        if (maxHp !== null && (sum / maxHp) * 100 >= minDamagePct)
          out.push(combined(set, sum, { unsplit: true }));
        continue;
      }
      // T406 (user ruling B1, 2026-11-30): one press and its own companion
      // damage — a copy row riding it (Twin Flame beside Living Flame), a
      // proc with no cast row of its own fired with it (Wicked Reaping with
      // Demonbolt) — are one reflect: they count together against the floor
      // and print one line that names them all with the sum (2bd0747a r0
      // 2:42: Wicked Reaping 39k + Demonbolt 30k = 5.8 % of the warlock's
      // max HP, no line before). Separate presses are never summed.
      // T441 (GH #254 B283 F1): that holds whether or not a member reaches
      // the floor alone — the first version combined only when none did, so
      // a member that passed alone lost its companion's damage (c8b55ab7 r0
      // 0:15: Disintegrate 54k printed, its Twin Flame's 12k dropped) and
      // two that passed printed two lines for one press (fb198a1a r3 1:02:
      // Wicked Reaping 104k and Demonbolt 80k). A member nothing came back
      // for adds nothing and is not named.
      const members = entries.filter(
        (x) =>
          !x.isControl &&
          x.reflectorId === r.reflectorId &&
          x.pressKey === r.pressKey,
      );
      members.forEach((x) => done.add(x));
      const group = members.filter((x) => x.damageBack > 0);
      if (group.length < 2) {
        out.push(...members.filter((x) => (pctOf(x) ?? -1) >= minDamagePct));
        continue;
      }
      const sum = group.reduce((a, x) => a + x.damageBack, 0);
      // over the caster's max HP at the press's earliest row that has one:
      // a member with no usable HP sample does not take the line with it
      // (codex 85-tk-L3-T441-1 #4)
      const maxHp = maxHpOf(group);
      if (maxHp === null || (sum / maxHp) * 100 < minDamagePct) continue;
      out.push(combined(group, sum));
    }
  }
  return out.sort((a, b) => a.atSeconds - b.atSeconds);
}

/**
 * The press each reflected spell of one caster belongs to (T406, user
 * ruling B1 2026-11-30), as a key per chain — one press and its own
 * companion damage share one:
 *  - a chain whose spell has its own cast row (the caster's latest of that
 *    spell, id or English name, from `REFLECT_CHAIN_GAP_MS` before its first
 *    REFLECT row to `PRESS_EFFECT_LEAD_MS` after it) that is a press
 *    (`isNoPlayerPressRow` false) is that press;
 *    Its target is not read: a Living Flame cast at one enemy had its
 *    361500 bolt reflected by another (bdd3f01c r3 1:05);
 *  - a chain whose cast row is no press of its own (a copy, a companion, an
 *    impact row: Twin Flame 1265980 beside Living Flame) rides the press
 *    `PRESS_EFFECT_LEAD_MS` from that row;
 *  - a chain whose spell the caster never logs a cast row of in the round
 *    (a proc: Wicked Reaping 449826) rides the press `PRESS_EFFECT_LEAD_MS`
 *    from its first REFLECT row only when the round shows the proc fires
 *    with that press's spell: at least `PROC_HOST_MIN_ROWS` of the caster's
 *    own rows of the proc (damage or miss, one per ms), and at least
 *    `CONTROL_EFFECT_MIN_HIT_SHARE` of them inside `PRESS_EFFECT_LEAD_MS` of
 *    a cast row of that spell (2bd0747a: Wicked Reaping 39 of 40 rows beside
 *    a Demonbolt; codex 85-tk-L4-T406-1 #2: a Blackened Soul from an older
 *    Wither reflected beside a Conflagrate is no companion of it);
 *  - of the presses there, the nearest whose own spell a chain of this
 *    caster sent into the same reflector (a Summon Demonic Tyrant finishing
 *    in Wicked Reaping's own millisecond is no reflect of it);
 *  - any other chain is a press of its own.
 * A control chain is never grouped.
 */
/** How many rows of a cast-row-less proc a round must hold before its
 * timing beside a press's spell says which press fires it (editorial: one
 * or two rows beside a press are a coincidence as often as a link). */
export const PROC_HOST_MIN_ROWS = 3;
export function reflectPressKeys(
  caster: Pick<
    ICombatUnit,
    "id" | "spellCastEvents" | "damageOut" | "missesOut"
  >,
  chains: ReadonlyArray<{
    first: {
      spellId?: string;
      spellName?: string;
      destUnitId?: string;
      logLine: { timestamp: number };
    };
    ids: ReadonlySet<string>;
    /** every REFLECT row's ms in the chain */
    rows: readonly number[];
    isControl: boolean;
  }>,
): string[] {
  const casts = (caster.spellCastEvents ?? [])
    .filter((c) => c.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);
  const nameOf = (id: string | undefined): string =>
    id ? getEnglishSpellName(id, "") : "";
  const ofChain = (
    c: { spellId?: string },
    chain: (typeof chains)[number],
  ): boolean => {
    if (!c.spellId) return false;
    if (chain.ids.has(c.spellId)) return true;
    const n = nameOf(c.spellId);
    return n !== "" && [...chain.ids].some((id) => nameOf(id) === n);
  };
  const keyOf = (c: (typeof casts)[number]) =>
    `${caster.id}@${c.logLine.timestamp}#${c.spellId}`;
  const ownRow = (chain: (typeof chains)[number]) => {
    const t = chain.first.logLine.timestamp;
    let row: (typeof casts)[number] | undefined;
    for (const c of casts) {
      if (c.logLine.timestamp > t + PRESS_EFFECT_LEAD_MS) break;
      if (c.logLine.timestamp >= t - REFLECT_CHAIN_GAP_MS && ofChain(c, chain))
        row = c;
    }
    // the latest, whatever its target: a cast's bolt can come back from
    // another unit than the one it was cast at (bdd3f01c r3 1:05). Its
    // target never picks between two casts (codex 85-tk-L4-T406-1c #2: an
    // earlier cast at the reflector took a cross-target press's place);
    // two casts in reach make the chain `pressesTwice`, read alone
    return row;
  };
  /** does the round show this cast-row-less proc firing with `hostSpell`? */
  const procFiresWith = (
    chain: (typeof chains)[number],
    host: (typeof casts)[number],
  ): boolean => {
    const ms = new Set<number>();
    for (const d of [...(caster.damageOut ?? []), ...(caster.missesOut ?? [])])
      if (d.srcUnitId === caster.id && ofChain(d, chain))
        ms.add(d.logLine.timestamp);
    if (ms.size < PROC_HOST_MIN_ROWS) return false;
    const hostName = nameOf(host.spellId);
    const hostMs = casts
      .filter(
        (c) =>
          c.spellId === host.spellId ||
          (hostName !== "" && nameOf(c.spellId) === hostName),
      )
      .map((c) => c.logLine.timestamp);
    const beside = [...ms].filter((t) =>
      hostMs.some((h) => Math.abs(h - t) <= PRESS_EFFECT_LEAD_MS),
    ).length;
    return beside / ms.size >= CONTROL_EFFECT_MIN_HIT_SHARE;
  };
  const own = chains.map(ownRow);
  const isPress = own.map((r) => !!r && !isNoPlayerPressRow(r, casts));
  /** a chain with a second cast row of its spell after its own press, up
   * to its last REFLECT row, may hold two presses: it is no one press's
   * (codex 85-tk-L4-T406-1 #1: two Demonbolts 1.1 s apart). Any target: a
   * cast's bolt can be reflected by another unit than the one it was cast
   * at (bdd3f01c r3 1:05: Living Flame cast at one enemy, its 361500 bolt
   * reflected by another). Nor is a chain with a REFLECT row logged
   * before its own press's cast row while an earlier cast of the spell is
   * in reach: that row is the earlier cast's (codex 85-tk-L4-T406-1d: a
   * reflect at 5.96 s from a 5.0 s cast, the 6.0 s cast within
   * `PRESS_EFFECT_LEAD_MS` read as the chain's press) */
  const pressesTwice = (i: number): boolean => {
    const r = own[i]!;
    const chain = chains[i]!;
    const at = r.logLine.timestamp;
    const first = Math.min(...chain.rows);
    const last = Math.max(...chain.rows);
    return casts.some(
      (c) =>
        c !== r &&
        ofChain(c, chain) &&
        (c.logLine.timestamp > at
          ? c.logLine.timestamp <= last + PRESS_EFFECT_LEAD_MS
          : first < at && c.logLine.timestamp >= first - REFLECT_CHAIN_GAP_MS),
    );
  };
  /** a cast-row-less proc's rows that reach past the host's next cast of
   * its spell span two presses (codex 85-tk-L4-T406-1b: Wicked Reaping
   * reflected with each of two Demonbolts 1.1 s apart, one chain) */
  const spansNextPress = (
    chain: (typeof chains)[number],
    host: (typeof casts)[number],
  ): boolean => {
    const hostName = nameOf(host.spellId);
    const next = casts.find(
      (c) =>
        c.logLine.timestamp > host.logLine.timestamp + PRESS_EFFECT_LEAD_MS &&
        (c.spellId === host.spellId ||
          (hostName !== "" && nameOf(c.spellId) === hostName)),
    );
    return (
      !!next &&
      chain.rows.some(
        (ms) => ms >= next.logLine.timestamp - PRESS_EFFECT_LEAD_MS,
      )
    );
  };
  return chains.map((chain, i) => {
    const solo = `${caster.id}@reflect:${chain.first.logLine.timestamp}#${chain.first.spellId}`;
    if (chain.isControl) return solo;
    const r = own[i];
    if (r && isPress[i]) return pressesTwice(i) ? solo : keyOf(r);
    // a spell with a cast row that is a press elsewhere in the round, only
    // not here, is no proc: it stays alone
    if (!r && casts.some((c) => ofChain(c, chain))) return solo;
    const anchor = r ? r.logLine.timestamp : chain.first.logLine.timestamp;
    // the nearest press is the host; one that cannot take a companion
    // (two presses in its chain, or a proc spanning its next cast) leaves
    // the chain alone -- the search never falls through to a farther
    // press (codex 85-tk-L4-T406-1e: Twin Flame, its Living Flame chain
    // holding two presses, joined an Azure Strike 30 ms later)
    let hostIdx = -1;
    chains.forEach((o, j) => {
      const h = own[j];
      if (
        j === i ||
        o.isControl ||
        !h ||
        !isPress[j] ||
        o.first.destUnitId !== chain.first.destUnitId ||
        ofChain(h, chain) ||
        Math.abs(h.logLine.timestamp - anchor) > PRESS_EFFECT_LEAD_MS ||
        (!r && !procFiresWith(chain, h))
      )
        return;
      if (
        hostIdx < 0 ||
        Math.abs(h.logLine.timestamp - anchor) <
          Math.abs(own[hostIdx]!.logLine.timestamp - anchor)
      )
        hostIdx = j;
    });
    const host = hostIdx >= 0 ? own[hostIdx]! : undefined;
    if (host && !pressesTwice(hostIdx) && (r || !spansNextPress(chain, host)))
      return keyOf(host);
    return r && !host ? keyOf(r) : solo;
  });
}

// ── Blessing of Sanctuary ────────────────────────────────────────────────────

export { BLESSING_OF_SANCTUARY_ID } from "../utils/sanctuaryRemovals";

export interface ICcRemovedBySanctuary {
  atSeconds: number;
  paladinId: string;
  paladinName: string;
  targetId: string;
  targetName: string;
  ccSpellId: string;
  ccSpellName: string;
  ccSourceName: string;
  /** the CC's caster by GUID — a same-named summon on both teams (Capacitor
   *  Totem) must not resolve by name (agy review, the GH #99 class) */
  ccSourceId?: string;
  /** cc-dr F-CR1: seconds the CC had held when it was removed (from its
   * APPLIED / REFRESH by that source) */
  heldSeconds?: number;
  /** cc-dr F-CR1: seconds of it left (`ccRemainingSeconds`); null when the
   * full duration is unknown */
  leftSeconds?: number | null;
}

/** cc-dr F-CR1: how long the removed CC had held, and how much was left
 * (the `[CC BROKEN]` arithmetic, `ccRemainingSeconds`). The application is
 * the last APPLIED / REFRESH by that source BEFORE `removed` in the stream —
 * a re-application later in log order at the removal's ms is not it. */
function heldAndLeft(
  target: ICombatUnit,
  removed: ICombatUnit["auraEvents"][number],
  units: readonly ICombatUnit[],
  matchStartMs: number,
): { heldSeconds?: number; leftSeconds?: number | null } {
  const spellId = removed.spellId;
  const srcId = removed.srcUnitId;
  const removedMs = removed.logLine.timestamp;
  // fact2 R8 (2026-10-20): the application is read on the same stream every
  // CC reader reads — a same-ms REMOVED → APPLIED re-broadcast is no new
  // control, a recast its source logged is (`dropAuraRebroadcasts` with
  // `ccRecastSplitsResend`, as `analyzeCcBreaks`). 94e93f63 3:53: a server
  // re-apply 0.64 s before Sanctuary read `after 1s (~1s of it left)` for a
  // stun held 2.05 s.
  const unitById = new Map(units.map((u) => [u.id, u]));
  const all = target.auraEvents ?? [];
  const kept = new Set(
    dropAuraRebroadcasts(
      all,
      ccRecastSplitsResend(target.id, all, (id) => unitById.get(id)),
    ),
  );
  // walked on the original order, over the rows the filter keeps (the
  // removal itself may be the REMOVED of a pair it drops — a Sanctuary
  // removal the source re-applied in the same ms)
  const stream = all;
  let applied: (typeof stream)[number] | undefined;
  for (let i = stream.indexOf(removed) - 1; i >= 0; i--) {
    const x = stream[i]!;
    if (!kept.has(x)) continue;
    if (
      x.spellId === spellId &&
      x.srcUnitId === srcId &&
      (x.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        x.logLine.event === LogEvent.SPELL_AURA_REFRESH)
    ) {
      applied = x;
      break;
    }
  }
  if (!spellId || !applied) return {};
  return {
    heldSeconds: (removedMs - applied.timestamp) / 1000,
    leftSeconds: ccRemainingSeconds({
      spellId,
      holder: target,
      caster: units.find((u) => u.id === srcId),
      applyMs: applied.timestamp,
      endMs: removedMs,
      srcUnitId: srcId,
      matchStartMs,
      landing: ccLandingStateAt(target, applied),
      priceRecipientPassive: true,
      unitById,
      lengthIsDrEvidence: ccLengthIsDrEvidence,
    }),
  };
}

/** The controls Blessing of Sanctuary removed (`sanctuaryRemovalPairs`, the
 *  one pairing KILL ATTEMPTS reads too — fact4 D11 / D40), with what the
 *  control had run and had left. */
export function sanctuaryRemovals(
  units: readonly ICombatUnit[],
  matchStartMs: number,
): ICcRemovedBySanctuary[] {
  return sanctuaryRemovalPairs(units).map(
    ({ castMs, paladin, target, removed: a }) => ({
      atSeconds: (castMs - matchStartMs) / 1000,
      paladinId: paladin.id,
      paladinName: paladin.name,
      targetId: target.id,
      targetName: target.name,
      ccSpellId: a.spellId!,
      ccSpellName: getEnglishSpellName(a.spellId!, a.spellName),
      ccSourceName: a.srcUnitName ?? "",
      ...(a.srcUnitId ? { ccSourceId: a.srcUnitId } : {}),
      ...heldAndLeft(target, a, units, matchStartMs),
    }),
  );
}

// ── Owner's rejected presses outside CC ──────────────────────────────────────

export type RejectKind =
  "out of range" | "moving" | "no line of sight" | "vision obscured";

/** SPELL_CAST_FAILED reason texts per kind, for every client locale the
 *  corpus carries. The texts are the client's own strings (wago.tools
 *  GlobalStrings 12.1.0.69587: SPELL_FAILED_OUT_OF_RANGE / _MOVING /
 *  _LINE_OF_SIGHT), not translations. Forward check (Curated-List rule,
 *  triage position F-J1, 2026-10-01): every SPELL_CAST_FAILED reason on the
 *  605-file capture slice — before, the fr / ru / es / zh-TW clients' rejects
 *  were unmapped (out of range 255, moving 226, no line of sight 102 presses)
 *  and never formed a `[REJECTED]` run; after, 0. it-IT has official strings
 *  too but no press in that slice, so it is not listed.
 *
 *  "vision obscured" (B-tier X5, user ruling 2026-10-06) is
 *  SPELL_FAILED_VISION_OBSCURED — a different event from a pillar: DB2 gives
 *  the interfere-targeting aura (322) to Smoke Bomb 212183 and to Shadowy
 *  Duel, which 12.x no longer has, and on the 605 files 288 of its 320
 *  rejects (90.0 %) fall within 5.5 s after a Smoke Bomb cast against 31 of
 *  5,369 (0.6 %) for LINE_OF_SIGHT (tier-C C17). Its strings are the same
 *  GlobalStrings dump's (en 263 presses, zh-CN 49, ko 8; de / es-MX / pt-BR
 *  have none in the slice and are listed from the dump). The German "Die
 *  Sicht auf Euer Ziel ist behindert." sat under "no line of sight" until
 *  then. */
export const REJECT_REASONS: Readonly<Record<RejectKind, readonly string[]>> = {
  "out of range": [
    "Out of range",
    "超出范围",
    "超出範圍",
    "목표가 사정거리를 벗어났습니다.",
    "Außer Reichweite",
    "Fora de alcance",
    "Fuera de alcance",
    "Hors de portée",
    "Вне зоны действия.",
  ],
  moving: [
    "Can't do that while moving",
    "不能在移动中实施该动作",
    "不能在移動中執行該動作",
    "이동 중에는 사용할 수 없습니다.",
    "Das ist während einer Bewegung nicht möglich.",
    "Você não pode fazer isso em movimento",
    "No puedes hacer eso en movimiento",
    "Impossible en cours de déplacement",
    "Невозможно делать это на ходу.",
  ],
  "no line of sight": [
    "Target not in line of sight",
    "目标不在视野中",
    "目標不在視野中",
    "대상이 시야에 없습니다.",
    "Ziel ist nicht im Sichtfeld.",
    "Alvo fora do campo de visão.",
    "No puedes ver al objetivo",
    "Cible hors du champ de vision",
    "Цель вне поля зрения.",
  ],
  "vision obscured": VISION_OBSCURED_REASONS,
};

/** What a `[REJECTED]` line says after the dash, per kind — "vision
 *  obscured" alone when nothing in the fight explains it; with a cause,
 *  `visionObscuredWhy`. */
export const REJECT_WHY: Readonly<Record<RejectKind, string>> = {
  "out of range": "out of range",
  moving: "can't cast while moving",
  "no line of sight": "target not in line of sight",
  "vision obscured": "vision obscured",
};

/** A vision-obscured refusal's wording: "vision obscured (Smoke Bomb)" is
 *  the user's wording (X5, 2026-10-06) — the reject means the target stood in
 *  a Smoke Bomb, not behind a pillar. Pipeline T108 (fact13 D24): the
 *  bracket names what the fight shows obscured the target
 *  (`CastFailedEvent.obscuredBy`, `utils/visionObscured.ts` — a Burrow, or a
 *  Smoke Bomb down), never a fixed Smoke Bomb; none found → the client's
 *  reason alone. */
export function visionObscuredWhy(obscuredBy?: string): string {
  return obscuredBy
    ? `${REJECT_WHY["vision obscured"]} (${obscuredBy})`
    : REJECT_WHY["vision obscured"];
}

/** Every wording a vision-obscured refusal can carry: alone, and with each
 *  cause the generated tables can name. */
export const VISION_OBSCURED_WHY_WORDS: readonly string[] = [
  REJECT_WHY["vision obscured"],
  ...VISION_OBSCURED_CAUSE_NAMES.map((n) => visionObscuredWhy(n)),
];

/** What a run / refusal of `kind` says after the dash. */
export function rejectWhyOf(kind: RejectKind, obscuredBy?: string): string {
  return kind === "vision obscured"
    ? visionObscuredWhy(obscuredBy)
    : REJECT_WHY[kind];
}
const KIND_OF = new Map<string, RejectKind>(
  (Object.entries(REJECT_REASONS) as [RejectKind, readonly string[]][]).flatMap(
    ([k, texts]) => texts.map((t) => [t, k] as [string, RejectKind]),
  ),
);

/** The kind of one SPELL_CAST_FAILED reason text, when it is one of the four
 *  — the wording a `[CAST STOPPED]` line gives a refused cast bar
 *  (`timelineSections/castStopped.ts`) is this table's too. */
export function rejectKindOf(reason: string): RejectKind | undefined {
  return KIND_OF.get(reason);
}

/** What stands for a refusal reason none of the product's kinds words. The
 *  client's own text is not quoted: it is in the client's language, and the
 *  repo has no reading of "this log is in English" to quote it under
 *  (`[CAST STOPPED]`'s `CAST_REFUSED_OTHER_REASON` is this in brackets). */
export const REJECT_WHY_UNWORDED = "client reason not translated";

/** What `refusalWhy` says of a SPELL_CAST_FAILED whose reason is an
 *  interruption (`CAST_INTERRUPTED_REASONS`): the bar had begun — the game
 *  did not refuse the press. */
export const REJECT_WHY_BAR_STOPPED = "its cast bar began and was stopped";

/** SPELL_FAILED_ITEM_NOT_READY ("Item is not ready yet") in every client
 * locale the corpus carries — an item's own cooldown, the Gladiator's
 * Medallion's included. ru and ko added 2026-10-28 (fact6 F20, Curated-List
 * forward check on the reasons of 336126 SPELL_CAST_FAILED rows over the 605
 * + wide captures: ru 7 rows, ko 1, both unworded before). One list: the
 * refusal wording below and the trinket-lock scans
 * (`racialTrinketLockScan.ts`, `scan5/trinketLock.ts`) read it. */
export const ITEM_NOT_READY_REASONS: readonly string[] = [
  "Item is not ready yet",
  "物品还没有准备好",
  "物品還沒有準備好",
  "El objeto aún no está listo",
  "Gegenstand ist noch nicht bereit.",
  "L'objet n'est pas encore prêt",
  "Предмет еще не готов.",
  "아직 사용할 준비가 안 됐습니다.",
];

/**
 * More SPELL_CAST_FAILED reason texts `refusalWhy` words — product wording →
 * the client's texts, every locale the corpus carries them in (work order
 * 2026-10-14b fix 3: "client reason not translated" stood for 没有目标 /
 * 无效的目标 / 你还不能那么做 / 精华不足 / "Target needs to be in front of
 * you." / "Another action is in progress" on 4 of the 43 kick-eaten rows of
 * the PV382 re-eval). Read off the corpus, not translated: every reason text
 * on the 605-file capture and the 60 re-eval logs
 * (eval-private fix-FT/wo2/castfailed-reasons-*.txt, counted by
 * scripts/wo2_castfailed_reasons.py; unworded presses before
 * wo2/unworded-before.txt, after wo2/unworded-after.txt). A text whose meaning
 * is not plain from the string itself (Korean 아직 사용할 수 없습니다 next
 * to the "not ready" family; "You must be in front of your target.") is left
 * out. These words only: no `[REJECTED]` run (`REJECT_REASONS`) and no
 * not-ready classification moves with this table.
 *
 * Forward check 2026-12-28 (review work order 04 / L2; every player
 * SPELL_CAST_FAILED row of the 890-file corpus — 505,668 rows, 381 distinct
 * texts, 130 of them / 7,188 rows unworded once the not-ready family is set
 * aside): the 54 texts whose meaning is plain from the string were added,
 * 3,233 rows — seven existing wordings gained locales, thirteen wordings are
 * new ("a more powerful spell is already active" was unworded on every
 * client: en 153 rows in 35 files, es 18, zh 2). Left unworded on purpose,
 * 3,944 rows: the weapon-requirement family (in an arena it mostly means
 * disarmed, which the string does not say), "unable to move" and "pacified"
 * (a root / a control effect — which family they belong to is a ruling),
 * texts missing from `CONTROL_REJECT_REASONS`, `CAST_INTERRUPTED_REASONS`
 * and `VISION_OBSCURED_REASONS` (those tables decide more than a wording),
 * the form requirements, and "You must be in front of your target." as
 * above. The two "can't do that yet" texts added then (es, ru) are worded
 * only: `RUN_TRANSPARENT_REASONS` keeps the texts it had.
 */
/** The "can't do that yet" texts a reject run steps over
 *  (`RUN_TRANSPARENT_REASONS`): the wording's texts as they stood before the
 *  2026-12-28 forward check. A text added to the wording after that is not
 *  added here by that alone — whether a run steps over it changes what a
 *  `[REJECTED] ×N` counts, which is its own decision. */
const CANT_DO_THAT_YET_RUN_TRANSPARENT: readonly string[] = [
  "You can't do that yet",
  "你还不能那么做",
  "你还不能那么做。",
  "你還不能這麼做",
  "你還不能這麼做。",
  "Vous ne pouvez pas encore faire cela",
  "Das könnt Ihr noch nicht.",
  "Вы пока не можете этого сделать.",
];

export const OTHER_REFUSAL_REASONS: Readonly<
  Record<string, readonly string[]>
> = {
  "no target": [
    "No target",
    "没有目标",
    "No hay objetivo",
    "Pas de cible",
    "Kein Ziel",
    "Não há alvo",
    "Нет цели.",
  ],
  "invalid target": [
    "Invalid target",
    "无效的目标",
    "無效的目標",
    "没有有效的目标。",
    "Objetivo no válido",
    "No hay objetivos válidos.",
    "Cible incorrecte",
    "Ungültiges Ziel",
    "Alvo inválido",
    "잘못된 대상입니다.",
  ],
  "target not in front": [
    "Target needs to be in front of you.",
    "你必须面对目标。",
    "你必須面對目標。",
    "El objetivo debe estar frente a ti.",
    "Les cibles doivent être devant vous.",
    "Ziel muss sich vor Euch befinden.",
    "Цель должна быть перед вами.",
    "대상이 앞에 있어야 합니다.",
  ],
  "target too close": [
    "Target too close",
    "目标过于接近",
    "El objetivo está demasiado cerca",
    "Cible trop proche",
    "Ziel ist zu nah.",
    "대상이 너무 가까이 있습니다.",
  ],
  "another action in progress": [
    "Another action is in progress",
    "另外一个动作正在进行中",
    "另外一個動作正在進行中",
    "Hay otra acción en curso",
    "Une autre action est en cours",
    "Es wird gerade eine andere Aktion ausgeführt.",
    "Outra ação está em andamento",
    "Выполняется другое действие.",
    "다른 행동을 마칠 때까지 기다려야 합니다.",
  ],
  "can't do that yet": [
    ...CANT_DO_THAT_YET_RUN_TRANSPARENT,
    // worded 2026-12-28 (L2); not stepped over by a reject run — see
    // `RUN_TRANSPARENT_REASONS`
    "Aún no puedes hacer eso",
    "Это пока невозможно.",
  ],
  "can't do that right now": [
    "You can't do that right now.",
    "Vous ne pouvez pas faire ça maintenant.",
    "Das könnt Ihr im Moment nicht tun.",
    "지금 당장은 할 수 없습니다.",
  ],
  "in combat": ["You are in combat", "你正处于交战状态"],
  "item not ready yet": ITEM_NOT_READY_REASONS,
  "not enough mana": ["Not enough mana", "法力值不足", "Pas assez de mana"],
  "not enough energy": [
    "Not enough energy",
    "能量值不足",
    "Pas assez d'énergie",
  ],
  "not enough rage": ["Not enough rage", "Pas assez de rage"],
  "not enough focus": [
    "Not enough focus",
    "集中值不足",
    "Недостаточно концентрации",
  ],
  "not enough fury": ["Not enough fury", "狂乱值不足", "恶魔之怒不足"],
  "not enough runes": ["Not enough runes", "符文不足"],
  "not enough runic power": ["Not enough runic power"],
  "not enough holy power": [
    "Not enough holy power",
    "神圣能量不足",
    "No tienes suficiente poder sagrado",
    "Nicht genügend Heilige Kraft",
    "Недостаточно энергии Света",
    "聖能不足",
  ],
  "not enough soul shards": [
    "Not enough soul shards",
    "Pas assez d'éclats d'âme",
    "Nicht genügend Seelensplitter",
  ],
  "not enough essence": [
    "Not enough essence",
    "精华不足",
    "龍能不足",
    "Essence insuffisante",
    "Nicht genug Essenz",
  ],
  "not enough insanity": ["Not enough insanity", "瘋狂不足"],
  "not enough chi": ["Not enough chi"],
  "not enough maelstrom": ["Not enough maelstrom"],
  // ── 2026-12-28 forward check (L2): thirteen wordings the table lacked ──
  "a more powerful spell is already active": [
    "A more powerful spell is already active",
    "Ya está activo un hechizo más poderoso",
    "已经有一个更强大的法术在发挥作用",
  ],
  "you are dead": [
    "You are dead",
    "你死了",
    "你已经死亡",
    "你已死亡",
    "Estás muerta",
    "Вы мертвы.",
    "Ihr seid tot",
    "Vous avez succombé",
  ],
  "target is dead": [
    "Your target is dead",
    "目标已经死亡",
    "你的目標已經死了",
    "Euer Ziel ist tot.",
    "O alvo está morto",
    "Цель мертва.",
  ],
  "must be in stealth": [
    "Must be in Stealth",
    "必须在潜行中",
    "Требуется: Незаметность",
  ],
  "requires combo points": [
    "That ability requires combo points",
    "这个技能需要连击点数",
  ],
  "no path available": [
    "No path available",
    "没有可以行进的路径",
    "Aucun chemin disponible",
    "Kein Pfad verfügbar",
  ],
  "can't do that in an arena": [
    "You can't do that in an arena.",
    "在竞技场内不能那么做。",
    "No puedes hacer eso en una arena.",
    "Vous ne pouvez pas faire ça en arène.",
  ],
  "target is in combat": [
    "Target is in combat",
    "目标正处于战斗状态中",
    "Цель сражается.",
  ],
  "can't do that while invulnerable": [
    "Can't do that while invulnerable",
    "无法在无敌时那样做",
  ],
  "in shapeshift form": [
    "You are in shapeshift form",
    "你正在变形状态下",
    "你處於變身形態",
    "Você está na forma metamorfoseada",
    "지금은 변신 중입니다.",
  ],
  "can't use that on the ground": [
    "Cannot use on the ground",
    "Impossible à utiliser au sol",
    "Das könnt Ihr nicht am Boden benutzen.",
  ],
  "target is friendly": ["Target is friendly", "目標處於友好狀態"],
  "spell not learned": ["Spell not learned"],
};
const OTHER_REFUSAL_OF = new Map<string, string>(
  Object.entries(OTHER_REFUSAL_REASONS).flatMap(([why, texts]) =>
    texts.map((t) => [t, why] as [string, string]),
  ),
);

/**
 * The reason the log gives for one SPELL_CAST_FAILED row, in the product's
 * words: the four `REJECT_WHY` kinds (a vision-obscured one with the
 * `obscuredBy` cause its row carries, `visionObscuredWhy`), "under crowd
 * control" / "silenced"
 * (`CONTROL_REJECT_REASONS`), a cast bar that was stopped
 * (`CAST_INTERRUPTED_REASONS`), the `OTHER_REFUSAL_REASONS` kinds, else
 * `REJECT_WHY_UNWORDED`. Not for a "not
 * ready" refusal (`NOT_READY_REASONS`: a locked school, the spell's own
 * cooldown and the GCD all answer with it) — the caller sorts those out
 * first. One wording for kick-eaten's `postKick` and its gate
 * (`promptQualityCheck.checkKickEatenRefusedForAnotherReason`).
 */
export function refusalWhy(reason: string, obscuredBy?: string): string {
  const kind = rejectKindOf(reason);
  if (kind) return rejectWhyOf(kind, obscuredBy);
  const control = controlRejectKindOf(reason);
  if (control) return CONTROL_REJECT_WHY[control];
  if (CAST_INTERRUPTED_REASONS.has(reason)) return REJECT_WHY_BAR_STOPPED;
  return OTHER_REFUSAL_OF.get(reason) ?? REJECT_WHY_UNWORDED;
}
/** Every text `refusalWhy` can return. */
export const REFUSAL_WHY_WORDS: readonly string[] = [
  ...Object.values(REJECT_WHY),
  ...VISION_OBSCURED_WHY_WORDS.slice(1),
  ...Object.values(CONTROL_REJECT_WHY),
  REJECT_WHY_BAR_STOPPED,
  ...Object.keys(OTHER_REFUSAL_REASONS),
  REJECT_WHY_UNWORDED,
];

/** A run is stated from this many presses (the user's example: 12 Mortal
 *  Coil "Out of range"). */
export const REJECT_RUN_MIN = 3;
/** Presses further apart than this are separate runs. */
export const REJECT_RUN_GAP_S = 2;
/** B-tier B15b (user ruling 2026-10-06): a run that touches the last this
 *  many seconds before a friendly player's death is stated whatever its
 *  count — "you were reaching for him, he was behind the pillar" changes the
 *  reading of the death (9d899d10 2:41: two line-of-sight rejects and one
 *  "moving" 1.3 s before the Fire Mage died, no line). 60 triage rounds: 16
 *  of 47 friendly deaths had such presses, 31 in all. */
export const REJECT_NEAR_DEATH_S = 10;

export interface IRejectRun {
  fromSeconds: number;
  toSeconds: number;
  spellId: string;
  spellName: string;
  kind: RejectKind;
  /** a "vision obscured" run's cause, shared by every press of the run
   * (`CastFailedEvent.obscuredBy`) — a press with another cause, or none,
   * is a press of another kind for the run */
  obscuredBy?: string;
  count: number;
  /** the refusals it counts (codex 85-tk-L-T117-1b #1: a span holds rows
   * of another run in its first ms) — the `castFailed` rows themselves */
  rows?: CastFailedEvent[];
}

/** What a `[REJECTED]` run says after the dash. */
export function rejectRunWhy(run: IRejectRun): string {
  return rejectWhyOf(run.kind, run.obscuredBy);
}

/** A press's vision-obscured cause, for a press of that kind only. */
function obscuredByOf(
  kind: RejectKind,
  h: CastFailedEvent,
): string | undefined {
  return kind === "vision obscured" ? h.obscuredBy : undefined;
}

/** Runs of the same spell rejected for the same kind of reason (`castFailed`
 *  is match-relative seconds, parseRawStreams' clock). A run is stated from
 *  `REJECT_RUN_MIN` presses — or from one, when it touches the
 *  `REJECT_NEAR_DEATH_S` before one of `friendlyDeathSeconds` (B15b; the
 *  caller passes the owner's TEAMMATES' deaths, match-relative seconds).
 *  Control rejects are not a kind here and never enter (ruling 2026-09-26,
 *  unchanged). Only rows the timeline's own cut keeps take part
 *  (`isPastRoundEnd` against `roundEndSeconds`, the round's end,
 *  `roundEndMs`, on the same clock): a press past it belongs to no run and
 *  resumes none — batch review 80-PIPE-90-B80: a run opened by one press
 *  before a Solo Shuffle round's ending death stepped over a stray and
 *  counted two presses made after it; a press at the end itself still
 *  counts, as its line still prints (80-PIPE-96-B84: a 3v3 log ending at
 *  62.000 s, refusals at 61.6 / 61.8 / 62.0 s). */
export function ownerRejectRuns(
  castFailed: readonly CastFailedEvent[],
  ownerId: string,
  friendlyDeathSeconds: readonly number[] = [],
  roundEndSeconds = Infinity,
): IRejectRun[] {
  const runs: IRejectRun[] = [];
  // one open run PER SPELL (round-1 retest idx 2 / 37): another spell's
  // refusal between two of this spell's presses is no break in this spell's
  // run — a Sleep Walk "out of range" inside five Echo "out of range"
  // presses cut them to ×4 + a dropped 1, a Dispatch "out of range" split a
  // ×4 Exsanguinate run into a dropped 1 and a ×3
  const open = new Map<string, IRejectRun>();
  const nearDeath = (r: IRejectRun) =>
    friendlyDeathSeconds.some(
      (d) => r.fromSeconds <= d && r.toSeconds >= d - REJECT_NEAR_DEATH_S,
    );
  const flush = (id: string) => {
    const cur = open.get(id);
    if (cur && (cur.count >= REJECT_RUN_MIN || nearDeath(cur))) runs.push(cur);
    open.delete(id);
  };
  // every owner failure takes part — the same spell refused for a reason
  // outside the kinds is never counted in a run, and ends it unless the
  // run's kind resumes within the gap (`strayInRun`); a "not ready" refusal
  // always ends it (codex review of batch 13: Out of range / Not yet
  // recovered / Out of range … read as three consecutive out-of-range
  // presses)
  const hits = castFailed
    .filter(
      (h) =>
        h.unitGuid === ownerId && !isPastRoundEnd(h.tSeconds, roundEndSeconds),
    )
    .sort((a, b) => a.tSeconds - b.tSeconds);
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i]!;
    const kind = KIND_OF.get(h.reason);
    const id = String(h.spellId);
    // a press refused by the global cooldown / an action in progress was
    // refused before the game read range, sight or movement: it neither
    // counts nor ends a run (fact4 D60, bb7e1d9f 0:58–0:59: six Execute
    // "Out of range" with one "You can't do that yet" between them read
    // `×4` and dropped the first two)
    if (!kind && RUN_TRANSPARENT_REASONS.has(h.reason)) continue;
    const cur = open.get(id);
    // pipeline T108: a vision-obscured press's cause is part of its kind —
    // a Burrow's refusals and a Smoke Bomb's are two runs, each line naming
    // its own
    const by = kind ? obscuredByOf(kind, h) : undefined;
    const sameAs = (r: IRejectRun, k: RejectKind, b: string | undefined) =>
      r.kind === k && r.obscuredBy === b;
    // fact8 D39 (a39539f2 5:10): one refusal of another kind inside a run is
    // no end of it — a line-of-sight refusal after the first of six Execute
    // "out of range" presses read `×5` and dropped that first press. T117
    // (1d26a991 1:16): nor is one for a reason outside the kinds — a
    // Mortal Coil "horrified" refusal among six Blade of Justice "out of
    // range" presses cut them to `×4` and a dropped 2. The run carries on
    // when this spell's next refusal is of the run's kind, in its gap; the
    // stray one is not counted, as any run below `REJECT_RUN_MIN`.
    const strayInRun = (): boolean => {
      if (!cur || (kind && sameAs(cur, kind, by))) return false;
      // the next row of the sorted list, not the next later timestamp: two
      // refusals in one ms are two rows (codex 85-tk-L-T117-1 #1)
      let next: CastFailedEvent | undefined;
      for (let j = i + 1; j < hits.length && !next; j++) {
        const x = hits[j]!;
        if (String(x.spellId) === id && !RUN_TRANSPARENT_REASONS.has(x.reason))
          next = x;
      }
      const nextKind = next && KIND_OF.get(next.reason);
      return (
        next !== undefined &&
        nextKind !== undefined &&
        sameAs(cur, nextKind, obscuredByOf(nextKind, next)) &&
        next.tSeconds - cur.toSeconds <= REJECT_RUN_GAP_S
      );
    };
    if (!kind) {
      // the same spell refused for another reason splits its run, unless
      // the run resumes right after it. A "not ready" refusal always splits
      // it: the spell itself was not ready, so the presses around it were
      // no run of range / sight / movement refusals (codex review of batch
      // 13)
      if (NOT_READY_REASONS.has(h.reason) || !strayInRun()) flush(id);
      continue;
    }
    if (
      cur &&
      sameAs(cur, kind, by) &&
      h.tSeconds - cur.toSeconds <= REJECT_RUN_GAP_S
    ) {
      cur.toSeconds = h.tSeconds;
      cur.count++;
      cur.rows?.push(h);
      continue;
    }
    if (strayInRun()) continue;
    flush(id);
    open.set(id, {
      fromSeconds: h.tSeconds,
      toSeconds: h.tSeconds,
      spellId: id,
      spellName: getEnglishSpellName(id, h.spellName),
      kind,
      ...(by ? { obscuredBy: by } : {}),
      count: 1,
      rows: [h],
    });
  }
  for (const id of [...open.keys()]) flush(id);
  return runs.sort((a, b) => a.fromSeconds - b.fromSeconds);
}

/** Refusal texts a reject run steps over (`ownerRejectRuns`): the global
 *  cooldown's and an action already in progress — every locale of
 *  `OTHER_REFUSAL_REASONS`' "another action in progress", and the
 *  "can't do that yet" texts of `CANT_DO_THAT_YET_RUN_TRANSPARENT` (not the
 *  two worded on 2026-12-28, es and ru: open, see there). Exported so the
 *  scan that recounts the runs (`scan5/t117.ts`) reads this set and not a
 *  copy built from the wording table. */
export const RUN_TRANSPARENT_REASONS: ReadonlySet<string> = new Set([
  ...OTHER_REFUSAL_REASONS["another action in progress"]!,
  ...CANT_DO_THAT_YET_RUN_TRANSPARENT,
]);

/** `row` is one of the presses `run` counts — its own rows when it carries
 *  them (`ownerRejectRuns` does); else the owner's failure of that
 *  spell, for that kind of reason, inside the run's span. (A run takes every
 *  such press between its first and its last — a same-spell refusal for
 *  another reason ends it — so the span decides.) What a `[REJECTED]` line
 *  states is not said again by a `[CAST STOPPED]` line. */
export function rejectRunStatesRow(
  run: IRejectRun,
  row: CastFailedEvent,
): boolean {
  if (run.rows) return run.rows.includes(row);
  return (
    String(row.spellId) === run.spellId &&
    KIND_OF.get(row.reason) === run.kind &&
    obscuredByOf(run.kind, row) === run.obscuredBy &&
    row.tSeconds >= run.fromSeconds &&
    row.tSeconds <= run.toSeconds
  );
}

const reflectedRunMemo = epochWeakMap<
  readonly ICombatUnit[],
  Map<number, { all: IReflected[]; absorbOwnIds: Map<object, string> }>
>();
/** One `reflectedSpells` run per unit list and match start: its entries and
 * the absorb rows it credited to a direct return. */
function reflectedRun(
  units: readonly ICombatUnit[],
  matchStartMs: number,
): { all: IReflected[]; absorbOwnIds: Map<object, string> } {
  let byStart = reflectedRunMemo.get(units);
  if (!byStart) reflectedRunMemo.set(units, (byStart = new Map()));
  let run = byStart.get(matchStartMs);
  if (!run) {
    const absorbOwnIds = new Map<object, string>();
    run = {
      all: reflectedSpells(
        units,
        matchStartMs,
        REFLECT_MIN_DAMAGE_PCT,
        absorbOwnIds,
      ),
      absorbOwnIds,
    };
    byStart.set(matchStartMs, run);
  }
  return run;
}
/** The `[REFLECTED]` lines a timeline prints: `reflectedSpells` inside the
 * match (`0 ≤ atSeconds ≤ matchEndSeconds`), memoised per unit list — read
 * by the `[REFLECTED]` emitter and by `reflectLineRowKeys`. */
export function reflectedLines(
  units: readonly ICombatUnit[],
  matchStartMs: number,
  matchEndSeconds: number,
): IReflected[] {
  return reflectedRun(units, matchStartMs).all.filter(
    (r) => r.atSeconds >= 0 && r.atSeconds <= matchEndSeconds,
  );
}

/** Pipeline T629: the absorb rows the `[REFLECTED]` allocator credited to a
 * reflector's direct return, each with the own id it folds into — what the
 * damage-source lists (`getTopDamageSourcesInWindow`) read, so the two never
 * split a return differently. The same run as `reflectedLines`. */
export function reflectedReturnAbsorbOwnIds(
  units: readonly ICombatUnit[],
  matchStartMs: number,
): ReflectedAbsorbOwnIds {
  return reflectedRun(units, matchStartMs).absorbOwnIds;
}

/** `caster>reflector@ms#spell` of a REFLECT row — its own caster (a pet's
 * or an owner's command row alike) and the English name of its spell
 * (codex 85-tk-L-T120-2c #1: two spells reflected in one ms are two rows) */
export function reflectRowKey(
  casterId: string,
  reflectorId: string,
  ms: number,
  spellName: string,
): string {
  return `${casterId}>${reflectorId}@${ms}#${spellName}`;
}

/** Every REFLECT row a printed `[REFLECTED]` line states (its chain's rows).
 * Pipeline T120 (codex 85-tk-L-T120-2 #1 / 2b #1): such a row needs no
 * `[CC AVOIDED?]` line; any other — a reflected Silence with nothing back,
 * which `reflectedSpells`' damage door drops — keeps its own. */
export function reflectLineRowKeys(
  units: readonly ICombatUnit[],
  matchStartMs: number,
  matchEndSeconds: number,
): Set<string> {
  const keys = new Set<string>();
  for (const r of reflectedLines(units, matchStartMs, matchEndSeconds))
    r.rowsMs.forEach((ms, i) =>
      keys.add(
        reflectRowKey(
          r.rowSrcIds[i] ?? r.casterId,
          r.reflectorId,
          ms,
          r.rowSpellNames[i] ?? r.spellName,
        ),
      ),
    );
  return keys;
}
