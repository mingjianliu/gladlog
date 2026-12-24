/**
 * Damage → the press behind it. One deterministic rule for every fact that
 * asks "was this damage something the player pressed AFTER a moment they
 * could have reacted to?" — B-tier B20a (damage fed into Touch of Karma) and
 * B11a (the owner's hit that broke our own control).
 *
 * The log ties a damage row to its source unit and spell, never to a cast.
 * The rule (the one `fix-BT/p605` hand-checked on 60 matches, B11a ruling
 * 2026-10-07):
 *  - "the same spell" = the same spell id, else the same English spell name
 *    (Mutilate's two damage ids, Deep Breath's damage 353759 ← cast 357210);
 *  - an EMPOWERED spell: the latest hold released at or before the row — the
 *    press is the RELEASE (the SPELL_CAST_SUCCESS the log writes when the
 *    hold begins is not a press);
 *  - anything else: the latest SPELL_CAST_SUCCESS at or before the row; when
 *    a SPELL_CAST_START of that spell sits within CAST_START_LOOKBACK_S
 *    before it, the press is that cast START (the moment the player
 *    committed), otherwise the success itself (a channel's success is the
 *    channel's start);
 *  - both found → the later one.
 * No such cast → no press: an auto-attack, a proc, an effect another ability
 * applied. A pet's or summon's damage has no press either (the row's source
 * is not the player). A spell the game fires IN PLACE of the auto-attack is
 * an auto-attack too, though the log writes a cast row per swing
 * (`AUTO_ATTACK_REPLACEMENT_IDS`).
 *
 * What the rule cannot see: which of two presses of one spell a slow missile
 * belongs to (it takes the later), and an unmapped damage id whose name differs from
 * its cast (it finds no press — the conservative side for a "you pressed
 * into it" fact).
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import {
  BACKLASH_DAMAGE_SUFFIX,
  backlashSharesDebuffName,
} from "../data/backlashCc";
import { getEnglishSpellName } from "../data/spellEffectData";
import { empowerSpans, type EmpowerSpanUnit } from "./castCommitSpans";
import { isAutoEffectCastId } from "./castPress";

/** A cast bar's start belongs to the success that follows it within this
 * long (the longest cast bars are ~3 s; a kicked or cancelled bar has no
 * success and is never paired). */
export const CAST_START_LOOKBACK_S = 6;

/**
 * Spells the game swings in place of the auto-attack: the log writes a
 * SPELL_CAST_SUCCESS for every swing, and nobody pressed anything (user
 * ruling 2026-10-07 on the 605 report of B11a: not a press). A hand table,
 * registered in curatedIdRegistry.
 *
 *  - 408385 Crusading Strikes — the Paladin talent 404542 of the same name
 *    is passive and carries aura 361, "override the auto-attack with a
 *    melee spell" (`talentEffectInventoryGenerated.json`, the only aura-361
 *    row of the build; a test pins it and fails on a second one). Corpus:
 *    a Retribution Paladin with 75 such "casts" in one log has 0 swing rows
 *    and 0 Crusader Strike casts of his own. As a press it had been 5 of
 *    the 48 own-cc-broken rows on the 605 files.
 */
export const AUTO_ATTACK_REPLACEMENT_IDS: ReadonlySet<string> = new Set([
  "408385", // Crusading Strikes
]);

export type PressCaster = Pick<ICombatUnit, "spellCastEvents"> &
  Partial<Pick<ICombatUnit, "castStartEvents">> &
  Partial<EmpowerSpanUnit>;

export interface IDamagePress {
  /** epoch ms of the press */
  pressMs: number;
  /** how the press was found */
  kind: "cast" | "cast-start" | "empower-release";
}

/**
 * `caster`'s press behind a damage row of `spellId` at `atMs`, or null when
 * the rule finds none. `spellId` undefined = a swing.
 */
/** One spell's identity across the ids the log writes it under: its English
 * name (Execute's cast 281000 and its damage 260798, Deep Breath's cast
 * 357210 and its damage 353759), else the id. The "same spell" rule of
 * `pressBehindDamageOf`, for every reader that matches a damage row to a cast
 * (fact5 D7 / D8). */
export function spellNameKey(
  spellId: string | null | undefined,
  spellName?: string | null,
): string {
  if (!spellId) return "";
  return getEnglishSpellName(spellId, spellName ?? "") || spellId;
}

/** The key a damage row's share of a unit's damage is summed under: its
 * spell's English name (`spellNameKey`), except a dispel backlash named
 * like its debuff (196364, Unstable Affliction's), which is its own ability
 * (R126 「单列」) — keyed with the prompt's `BACKLASH_DAMAGE_SUFFIX`, so its
 * damage never qualifies the debuff's casts as high-value (codex
 * 85-tk-L2-T491-1 #4: 605 3 | 1215 3 units). Read by
 * `getHighValueSpellIds` and the scan5 `abilityIntoWallShare` audit. */
export function damageShareKey(
  spellId: string | null | undefined,
  spellName?: string | null,
): string {
  const key = spellNameKey(spellId, spellName);
  if (!spellId) return key;
  const id = String(spellId);
  return backlashSharesDebuffName(id, (x) =>
    getEnglishSpellName(x, x === id ? (spellName ?? "") : ""),
  )
    ? `${key}${BACKLASH_DAMAGE_SUFFIX}`
    : key;
}

/** Are two rows the same spell — the same id, or the same English name
 * (`damageShareKey`: a dispel backlash named like its debuff is not its
 * debuff — R126; codex 85-tk-L9-T491-2 #3, a Karma absorb of 196364 read as
 * the warlock pressing Unstable Affliction into it)? */
export function isSameSpell(
  aId: string | null | undefined,
  aName: string | null | undefined,
  bId: string | null | undefined,
  bName: string | null | undefined,
): boolean {
  if (!aId || !bId) return false;
  return (
    aId === bId || damageShareKey(aId, aName) === damageShareKey(bId, bName)
  );
}

export function pressBehindDamageOf(
  caster: PressCaster,
  spellId: string | undefined,
  spellName: string | undefined,
  atMs: number,
): IDamagePress | null {
  if (!spellId || AUTO_ATTACK_REPLACEMENT_IDS.has(spellId)) return null;
  // DB2 385059 effects 1 and 3 fire a differently named off-hand hit
  // at 200 and 400 ms (castPress). Bound this direct hit to 600 ms
  // (observed through 533 ms). Never match a namesake or the child
  // success itself. The main hand also has periodic rows, so it must
  // not inherit this short direct-hit window.
  if (spellId === "385061") {
    let parent: IDamagePress | null = null;
    for (const c of caster.spellCastEvents ?? []) {
      if (
        c.spellId !== "385059" ||
        c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS
      ) continue;
      const t = c.logLine.timestamp;
      if (t <= atMs && atMs - t <= 600 && (!parent || t > parent.pressMs))
        parent = { pressMs: t, kind: "cast" };
    }
    return parent;
  }
  // A named hit can share its button's name, even when the log also
  // wrote a success for the hit. Filter the candidate cast, not the
  // damage id. This also keeps the hit from splitting the real cast bar.
  const same = (id: string | null | undefined, n?: string): 0 | 1 | 2 =>
    !id || isAutoEffectCastId(id)
      ? 0
      : id === spellId
        ? 2
        : isSameSpell(id, n, spellId, spellName)
          ? 1
          : 0;

  // the latest released hold of the spell
  let empower: IDamagePress | null = null;
  const holds =
    Array.isArray(caster.empowerStarts) &&
    empowerSpans(caster as EmpowerSpanUnit);
  const holdStarts: number[] = [];
  if (holds)
    for (const h of holds) {
      if (!same(h.spellId, h.spellName)) continue;
      holdStarts.push(h.startMs);
      if (h.interrupted || h.endMs > atMs) continue;
      if (!empower || h.endMs > empower.pressMs)
        empower = { pressMs: h.endMs, kind: "empower-release" };
    }

  // the latest success of the spell: by id first, by name otherwise. The
  // success the log writes at a hold's start is the hold, not a press.
  const isHoldStart = (t: number) =>
    holdStarts.some((s) => Math.abs(s - t) <= 500);
  let byId: number | null = null;
  let byName: number | null = null;
  for (const c of caster.spellCastEvents ?? []) {
    if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    const t = c.logLine.timestamp;
    if (t > atMs || isHoldStart(t)) continue;
    const m = same(c.spellId, c.spellName);
    if (m === 2 && (byId === null || t > byId)) byId = t;
    else if (m === 1 && (byName === null || t > byName)) byName = t;
  }
  const successMs = byId ?? byName;
  let cast: IDamagePress | null = null;
  if (successMs !== null) {
    // a bar an EARLIER success of the spell completed is that press's, not
    // this one's (codex 62-POSTHOC-13e #1, 1bd3a2f9: an instant press reused
    // the previous hard cast's start, and Karma fed read 52k for 151k)
    let prevSuccessMs = -Infinity;
    for (const c of caster.spellCastEvents ?? []) {
      if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
      const t = c.logLine.timestamp;
      if (t < successMs && t > prevSuccessMs && same(c.spellId, c.spellName))
        prevSuccessMs = t;
    }
    let startMs: number | null = null;
    for (const s of caster.castStartEvents ?? []) {
      const t = s.logLine.timestamp;
      if (t > successMs || successMs - t > CAST_START_LOOKBACK_S * 1000)
        continue;
      if (t <= prevSuccessMs) continue;
      if (!same(s.spellId, s.spellName)) continue;
      if (startMs === null || t > startMs) startMs = t;
    }
    cast =
      startMs !== null
        ? { pressMs: startMs, kind: "cast-start" }
        : { pressMs: successMs, kind: "cast" };
  }
  if (empower && cast) return empower.pressMs >= cast.pressMs ? empower : cast;
  return empower ?? cast;
}

/** `pressBehindDamageOf`, the instant only. */
export function pressBehindDamage(
  caster: PressCaster,
  spellId: string | undefined,
  spellName: string | undefined,
  atMs: number,
): number | null {
  return pressBehindDamageOf(caster, spellId, spellName, atMs)?.pressMs ?? null;
}

/** Does `spellId` tick for this unit in the round — is there a periodic
 * damage row of it among the unit's own damage? An absorbed hit's row
 * (SPELL_ABSORBED) does not say whether it was a tick; the unit's landed
 * rows of the same spell do. */
export function spellTicksFor(
  unit: Pick<ICombatUnit, "damageOut">,
  spellId: string,
): boolean {
  return (unit.damageOut ?? []).some(
    (d) =>
      d.spellId === spellId &&
      d.logLine.event === LogEvent.SPELL_PERIODIC_DAMAGE,
  );
}
