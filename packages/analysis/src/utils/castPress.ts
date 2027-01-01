/**
 * castPress.ts — "one press ≠ one SPELL_CAST_SUCCESS" (BACKLOG #36(a)).
 *
 * Three record shapes inflate every per-spellId press counter
 * (`extractRotations`, the corpus reference_vectors, the cooldown ledger's
 * cast lists, prompt cast lines):
 *
 *   1. Echo copies / set procs — a cast that only ever fires alongside the
 *      real press (research: 1265980 Twin Flames is 100% same-instant with
 *      Disintegrate — re-measured 2026-09-11 at 0% standalone over 400 logs,
 *      the entry holds). Without the cut a Preservation Evoker's per-round
 *      cast count nearly doubles.
 *      ⚠ "Always accompanied" identifies the PAIR, never which half is the
 *      press. Verdant Embrace was registered backwards for exactly that
 *      reason (see the COPY_CAST_IDS entry); the discriminators that do
 *      answer it are standalone rate, self-adjacency, and which id the
 *      talent-trigger aura rides.
 *   2. Channel ticks under their own cast id — Divine Hymn ticks (64844)
 *      arrive at 1.00s spacing, 5–6 per round, inflating the "press" count
 *      5× (18,504 → 3,583 real presses corpus-wide); the press is 64843.
 *   3. The same press recorded twice at the SAME instant — Power Infusion on
 *      an ally logs "on ally" + "on self" 0.00s apart (n=90,269).
 *   4. A shift back into a form its cooldown opened — Incarnation: Tree of
 *      Life logs a SPELL_CAST_SUCCESS of the cooldown's id every time the
 *      druid re-enters the form while the cooldown's buff runs
 *      (`isFormReshiftCast`).
 *
 * ⚠ Threshold discipline (research, three failed statistical attempts before
 * a player's spoken walkthrough settled it):
 *   - the tick gap must NOT be loosened to 1.4s — real filler casts (Wrath,
 *     Supplication) sit exactly there;
 *   - low standalone-occurrence alone is NOT a verdict — Chain Heal (0.8%)
 *     and Divine Hymn (0.0%) are real presses that always coincide with
 *     something; the copy list requires "single companion" + manual reading.
 *   - exact-instant dedupe is safe against real double presses: at GCD floor
 *     (~0.75–1s under haste) two genuine presses land ~900ms apart, never at
 *     the identical millisecond (verified: 40 archive files, 405 Rejuvenation
 *     casts, zero same-instant pairs).
 */

import {
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { FORM_COOLDOWN_BUFF_BY_CAST_ID } from "../data/druidForms";
import { OVERRIDE_VARIANTS_GENERATED } from "../data/overrideVariantsGenerated";
import { getEnglishSpellName } from "../data/spellEffectData";
import {
  CAST_MISS_WINDOW_MS,
  PRESS_TRIGGERED_CAST_IDS,
  pressFollowUpCastRows,
} from "./castMissRows";
import { isGroundingTotemTarget } from "./npcGuid";
import { overgrowthBundleRowsOf } from "./overgrowthBundle";

/** How far from a cast its own aura lines are logged (the press's 117679
 * APPLIED lands 0–3 ms after the SUCCESS in the logs read). */
export const FORM_COOLDOWN_BUFF_PAIR_MS = 50;

/**
 * Is this SPELL_CAST_SUCCESS a shift back into a form whose cooldown is
 * already running, not a press of the cooldown (shape 4 above;
 * `FORM_COOLDOWN_BUFF_BY_CAST_ID`)? True only on positive evidence: the
 * cooldown's buff was put on the caster before this cast and not removed
 * since, and this cast did not apply or refresh it. A log that shows no
 * buff line at all leaves every cast a press.
 *
 * One predicate for every reader that turns a cast of the id into a
 * cooldown press: the healer gap filler's `[YOU] [CD]` promotion and the
 * `[ENEMY HEAL CD]` line, and since F15 C6 (33891's roster row) the
 * cooldown ledger's press list and `deathOutcomeAnalysis`'s cast seconds.
 * Before it a shift back
 * read as a second press of a three-minute cooldown (b711d4ac: `[YOU] [CD]
 * Incarnation: Tree of Life` at 0:22 and again at 1:00).
 */
export function isFormReshiftCast(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  cast: { spellId?: string | null; logLine: { timestamp: number } },
): boolean {
  const buffId = cast.spellId
    ? FORM_COOLDOWN_BUFF_BY_CAST_ID[cast.spellId]
    : undefined;
  if (buffId === undefined) return false;
  const t = cast.logLine.timestamp;
  let upBefore = false;
  let appliedHere = false;
  const events = (unit.auraEvents ?? [])
    .filter((a) => a.spellId === buffId && a.destUnitId === unit.id)
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);
  for (const a of events) {
    const at = a.logLine.timestamp;
    if (at > t + FORM_COOLDOWN_BUFF_PAIR_MS) break;
    const event = a.logLine.event as string;
    const applies =
      event === LogEvent.SPELL_AURA_APPLIED ||
      event === LogEvent.SPELL_AURA_REFRESH;
    if (at >= t - FORM_COOLDOWN_BUFF_PAIR_MS) {
      if (applies) appliedHere = true;
    } else if (applies) upBefore = true;
    else if (event === LogEvent.SPELL_AURA_REMOVED) upBefore = false;
  }
  return upBefore && !appliedHere;
}

/** Cast ids that are copies/procs/ticks or a later stage of another press,
 * never a press of their own. Ported from the research registry
 * (healer-study/copy_ids.json) with its per-id evidence; registered in
 * curatedIdRegistry so the corpus rot scans watch it. The cooldown press
 * predicate (`isPressOfCooldown`, utils/cooldowns.ts) refuses every id here,
 * so the ledger, the death analysis and the cast-bar count agree. */
export const COPY_CAST_IDS: ReadonlyMap<string, string> = new Map([
  // 2026-09-11: the Verdant Embrace pair was registered THE WRONG WAY ROUND.
  // The research entry read "360995 is the echo, 86% same-instant with
  // 361195" — but "always accompanied" does not say WHICH of the two is the
  // press, and both are ~equally accompanied. Three discriminators on 400 S2
  // archive logs (802 × 360995 / 986 × 361195) all point the same way:
  //   · standalone rate — 360995 alone 0.9%, 361195 alone 18.4% (a copy is
  //     what fires without a partner; the 181 lone 361195 are the Echo copies);
  //   · self-adjacency — 360995 never lands within 1.05s of another 360995
  //     (0 of 802), 361195 does 23 times, i.e. press + copy on one target;
  //   · Nullifying Shroud (378464, "Verdant Embrace triggers it" — user ruling
  //     2026-08-18) applies same-instant with 360995 86% of the time and with
  //     361195 17% — the buff rides the PRESS.
  // Keeping 361195 and dropping 360995 therefore deleted the real press and
  // counted the copies: VE presses came out 20.6% high (1530 vs 1269 over 600
  // round-segmented logs) and the ledger never saw the press id at all.
  [
    "361195",
    "Verdant Embrace arrival/echo (18.4% standalone, 23 self-adjacent; the press is 360995)",
  ],
  // 355941 is NOT a same-instant copy of the 355936 press (measured: 0.8%
  // paired, not 86%) — it is the HoT/heal component id, which occasionally
  // also logs a CAST_SUCCESS. Census over the same 400 logs: 355936 = 411
  // casts + 375 SPELL_EMPOWER_END (the empower press); 355941 = 124 casts but
  // 1,417 SPELL_HEAL + 13,778 SPELL_PERIODIC_HEAL. Verdict unchanged (not a
  // press), evidence corrected.
  [
    "355941",
    "Dream Breath HoT/heal component (124 casts vs 13,778 periodic heals; the press is 355936, which carries EMPOWER_END)",
  ],
  ["361509", "Living Flame proc copy (75% same-instant with Chrono Flames)"],
  ["1265980", "Twin Flames set proc (100% same-instant with Disintegrate)"],
  ["1265991", "Twin Flames set proc (0.1% standalone)"],
  // pipeline T12 (fact12 D9, 4cacc702 1:05): the Sundering Lava Lash
  // triggers, logged under its own id beside the press — the button is
  // 197214. 605 files: 92 rows of 467283, every one with no target and
  // 0–545 ms after a Lava Lash 60103 of the same caster (65 within 5 ms, 14
  // at 8–15 ms, 13 at 505–545 ms); 69 presses of 197214. Its name made the
  // kick-eaten follow-up read "acted on another school 1.8s later
  // (Sundering …)" for the Lava Lash press.
  [
    "467283",
    "Sundering triggered by Lava Lash (92 of 92 rows 0–545 ms after a 60103 of the same caster, no target; the button is 197214)",
  ],
  ["157982", "Tranquility channel tick (0.80s spacing; the press is 740)"],
  ["64844", "Divine Hymn channel tick (1.00s spacing; the press is 64843)"],
  // 12.1.7 SpellEffect 291057: aura 198034 periodically triggers 198137,
  // a damage effect (291193), including at application. The cast row can
  // share the paid Divine Toll's millisecond or stand alone between presses.
  ["198137", "Divine Hammer background hit from the 198034 aura"],
  // SpellEffect 1183511 triggers 469270 (damage 1183500) from 384352.
  // The 466772 aura also pulses during Ascendance without a manual press.
  ["469270", "Doom Winds background damage, not the 384352 button"],
  // 280719 spends the combo points. 282449 is its clone attack (damage
  // 742089). Do not infer a particular parent press from a delayed hit.
  ["282449", "Secret Technique shadow clone attack"],
  // Exterminate's delayed strikes are separate damage deliveries. The
  // first has a target, the second is an area hit. Neither spends a rune.
  ["441424", "Exterminate first strike"],
  ["441426", "Exterminate second strike"],
  // The coin flip and the Templar's delayed hammers need not share a
  // timestamp or target with a button. Never deduce that button here.
  ["452538", "Fatebound Coin (Tails) triggered attack"],
  ["431398", "Empyrean Hammer triggered attack"],
  // Void Blast 450215 stood here as a "channel tick (1.00s spacing)" until
  // 2026-10-30. It is a hard cast (DB2 cast time 1,500 ms, the only id of this
  // list with one; Entropic Rift's upgrade of Discipline's Smite): 97 of 97
  // SUCCESS rows over 45 logs have their own CAST_START, 0.7–1.3 s before or
  // instant, and the 1 s spacing is casts chained under haste. As a tick its
  // presses left every press reader (59978653 r1 0:30: ×4 into Pain
  // Suppression, 14.1 % of the priest's damage, absent from ABILITIES INTO).
  // fact4 D16 / batch 2 (2026-10-22): Snowdrift's per-target rows. The press
  // is 389794 (no target; DB2 a 6 s area, aura 395); the channel then logs a
  // SPELL_CAST_SUCCESS per target per pulse — 389823 (DB2 a 2 s slow, aura
  // 33) and 390171 (a 1 s periodic, aura 3). 605 new-season files, every
  // 6th: 628 presses, 3,484 × 389823 and 6,109 × 390171 rows, every one
  // with a target and inside the 6 s after a press of its caster
  // (`runs/fact4-2026-10-22/fix/probes/snowdriftRows.py`). Read as presses
  // they printed one `[CC AVOIDED?]` line per pulse (190-2-1034 0:19–0:22).
  // fact4 D24 (3ec01728 r0 0:12): Mutilate's off-hand strike, logged under
  // its own id beside the press. 605 files every 6th: 44,962 rows, 44,611 of
  // them within 5 ms of a 1329 row of the same caster at the same target.
  [
    "27576",
    "Mutilate off-hand row (44,611 of 44,962 within 5 ms of the 1329 press, same target; the press is 1329)",
  ],
  [
    "389823",
    "Snowdrift pulse on a target (slow; 3,484 rows vs 628 presses, all with a target inside the 6 s channel; the press is 389794)",
  ],
  [
    "390171",
    "Snowdrift pulse on a target (periodic; 6,109 rows vs 628 presses, all with a target inside the 6 s channel; the press is 389794)",
  ],
  // The second stage of a Champion's Spear press, not a press of the 90 s
  // cooldown (2026-10-11). The throw is 376079; 1271980 is the optional
  // re-press while the spear stands (DB2: its own 6 s cooldown, 40 yd range,
  // off the global cooldown; no damage, aura or summon row is ever logged
  // under it — the spear's effects are 376080 / 376081, the throw's). Five
  // raw logs of the re-eval set (82a2d681, 02c8e3ac, c2058ed4, fa5e6c66,
  // 5677ba13): 37 throws, 12 of them followed by a 1271980 of the same
  // caster 0.51–3.18 s later, none without a throw before it, and the caster
  // is up to 23 yd from where he pressed it 0.3–0.7 s afterwards; the
  // generated cast table counts 695 against 2,398 throws. Its 6 s cooldown
  // made it a "variant press" by name (`isVariantPress`), so a re-press more
  // than the ledger's 2 s merge after the throw printed a second
  // `[CD] Champion's Spear` and restarted the 90 s (82a2d681 round 5: thrown
  // 0:47.8, re-pressed 0:50.4 — 15 such pairs in 3,520 contexts).
  [
    "1271980",
    "Champion's Spear re-press while the spear stands (never without a 376079 throw 0.5–3.2 s before it; the press is 376079)",
  ],
  // Pipeline T436 (GH #244): hit / swing rows a button's own effects write
  // as SPELL_CAST_SUCCESS under another id of the same name. None has a DB2
  // SpellCooldowns row (`isButtonPress` false: no cooldown, no global
  // cooldown, no charge category — 12.1.5.70391), and they are logged up to
  // ~0.5 s after the button and on other targets (a bounce), so no
  // companion window fits them (`COMPANION_CAST_ROWS`).
  //  - Throw Glaive: the button is 185123 (charge category 1612; DB2 #0
  //    TRIGGER_SPELL → 337819, the glaive itself, speed 40). 393035 has no
  //    DB2 edge (the talents' extra glaives). One press wrote up to 5 rows of
  //    337819 and 4 of 393035, on the target and on the units it bounced to.
  //  - Odyn's Fury: the button is 385059 (45 s; DB2 #0–#3 TRIGGER_SPELL →
  //    385060 at 100 ms, 385061 "Odyn's Fury Off-Hand" at 200 / 400 ms,
  //    385062 at 300 ms). Three or four rows for one press.
  //  - Whirlwind: the button is 1680 (DB2 #0–#2 TRIGGER_SPELL → 199658,
  //    then 199850 and 411547 at 200 / 400 ms).
  [
    "337819",
    "Throw Glaive's glaive (DB2: 185123 #0 triggers it; no SpellCooldowns row; the button is 185123)",
  ],
  [
    "393035",
    "Throw Glaive's extra glaive from talents (no SpellCooldowns row, 0.25–1 s after a 185123 / 337819; the button is 185123)",
  ],
  [
    "385060",
    "Odyn's Fury main-hand swing (DB2: 385059 #0 triggers it at 100 ms; the button is 385059)",
  ],
  [
    "385061",
    "Odyn's Fury Off-Hand swing (DB2: 385059 #1 / #3 trigger it at 200 / 400 ms; the button is 385059)",
  ],
  [
    "385062",
    "Odyn's Fury second main-hand swing (DB2: 385059 #2 triggers it at 300 ms; the button is 385059)",
  ],
  [
    "199658",
    "Whirlwind main-hand hit (DB2: 1680 #0 triggers it; no SpellCooldowns row; the button is 1680)",
  ],
  // T436: Shattered Souls, the soul fragments a Demon Hunter's passives
  // spawn (DB2: 209693 and 228537 are each a CREATE_AREATRIGGER +
  // TRIGGER_SPELL 221461, triggered by the passives 209687 / 228536 through
  // TRIGGER_MISSILE; no SpellCooldowns row). No button: 605 | 1215, 5,473 |
  // 4,188 rows of 228537 and 68 | 42 of 209693, none with a target.
  [
    "228537",
    "Shattered Souls fragment (DB2: the passive 228536 triggers it; no SpellCooldowns row; no button)",
  ],
  [
    "209693",
    "Shattered Souls fragment (DB2: the passive 209687 triggers it; no SpellCooldowns row; no button)",
  ],
]);

/**
 * A row of an id that is a press of its own — except beside another press it
 * accompanies (fact4 D47, 63d13f66 r3 0:47): one Germination press writes
 * 155777 "Rejuvenation (Germination)" and, 0–1 ms later at the same target,
 * a 774 "Rejuvenation" row whose aura is never applied. 605 files every 6th:
 * 10,051 of 27,116 Rejuvenation 774 rows sit within 5 ms of a 155777 row of
 * the same caster at the same target; the other 17,065 are presses.
 * Companion id → the press it rides on, or the presses: Voidblade's hit is
 * also the hit of the button's Void Metamorphosis form (T436).
 */
export const COMPANION_CAST_ROWS: ReadonlyMap<string, readonly string[]> =
  new Map<string, readonly string[]>([
    ["774", ["155777"]],
    // Evangelism 472433 「Immediately casts Power Word: Radiance on your target
    // at 150% effectiveness」 (DB2 472433 #1 = 150): the triggered Radiance
    // writes its own 194509 SPELL_CAST_SUCCESS at the Evangelism row's target
    // just before it, read as a second press (a `[YOU] [CAST] Power Word:
    // Radiance` line beside `[CD] Evangelism`). 30 October 2026 3v3 logs with
    // Evangelism: of 100 rows, 85 have that Radiance 0–4 ms before, 8 more
    // 10–63 ms before (`COMPANION_LEAD_MS`), 7 none; never two Radiance rows
    // within 100 ms of one Evangelism, never one after it. GH #187.
    ["194509", ["472433"]],
    // Felblade (T288, audit-1215 07 D1): the button 232893 is one DUMMY effect
    // (DB2 12.1.5 SpellEffect); its hit 213243 (SCHOOL_DAMAGE + ENERGIZE 15
    // Fury) writes its own SPELL_CAST_SUCCESS at the same target just before
    // the button's row — no DB2 trigger edge (scripted), so not in
    // `PRESS_TRIGGERED_CAST_IDS`. Read as a second press: `[ROOT] … cast 4
    // spells on others meanwhile (…, Felblade → 1(ARogue), Felblade →
    // 1(ARogue))` for one press. Every 213243 row has a 232893 of the same
    // caster at the same target within 1 s, never after it: 605 1,869 of
    // 1,869 (0–148 ms ahead, 1 over 100), 1215 1,265 of 1,265 (0–199 ms, 5
    // over 100) (`COMPANION_LEAD_MS`).
    ["213243", ["232893"]],
    // Pipeline T436 (GH #244): the second row one press writes at its own
    // target in the same millisecond, under another id of the same name. In
    // each pair DB2 12.1.5.70391 names the button — the id with the
    // SpellCooldowns row (`isButtonPress`), the one the talent tree lists —
    // and the companion has none (no cooldown, no global cooldown, no charge
    // category). Kept here and not in `COPY_CAST_IDS`: the companion ids are
    // keys of other tables (93985 is the id SPELL_INTERRUPT carries, 147833
    // and 110960 are the auras), and a row with no button beside it stays what
    // it was.
    //  - Flame Shock: 470411 (6 s cooldown, on the global cooldown; DB2 #0
    //    TRIGGER_SPELL → 188389, the damage and its periodic aura).
    //  - Greater Invisibility: 110959 (120 s; DB2 #0 TRIGGER_SPELL → 110960,
    //    the invisibility auras).
    //  - Intervene: 3411 (charge category 2192; one DUMMY effect, scripted).
    //    147833 is its redirect aura's row, 316531 its charge (DB2 CHARGE →
    //    199114), written only when the warrior has to travel.
    //  - Shuriken Storm: 197835 (on the global cooldown); 212743 is its
    //    combo-point ENERGIZE.
    //  - Skull Bash: 106839 (15 s category cooldown, one DUMMY effect); 93985
    //    is its INTERRUPT_CAST row.
    //  - Voidblade: 1245412 (charge category 2426), and in Void
    //    Metamorphosis its form Pierce the Veil 1245483; 1245414 is the hit of
    //    both (SCHOOL_DAMAGE + ENERGIZE), the Felblade shape. 605 | 1215: 250 |
    //    362 rows, 127 | 179 beside a 1245412 and the other 123 | 183 beside a
    //    1245483 (20c23c12 r0), none alone.
    //  - Consuming Fire 452487 + 456640: DB2 does NOT name the button — both
    //    ids carry a SpellCooldowns row and the one charge category 1676, each
    //    a single DUMMY effect, neither in the talent tree — but one category
    //    on the global cooldown cannot be pressed twice in a millisecond. The
    //    companion here is the id never logged without the other: 605 | 1215,
    //    72 | 44 rows of 452487, every one in the millisecond of a 456640 and
    //    logged after it; 456640 has 2 | 2 rows more. Before T436 the pair
    //    spent two charges of the shared pool (`sharesChargePool`).
    // Their rows sit in the button's millisecond, and now and then up to
    // ~100 ms ahead of it (`COMPANION_LEAD_MS`): 605 | 1215 rows more than 5 ms
    // ahead — Flame Shock 14 | 15 of 1,033 | 625, Greater Invisibility 1 | 9
    // of 713 | 568, Intervene's aura 1 | 19 of 586 | 451 and its charge 2 | 23
    // of 449 | 347, Shuriken Storm 2 | 15 of 549 | 596, Skull Bash 1 | 1 of
    // 232 | 223, Voidblade 0 | 1; none of them is ever logged with no button
    // of its caster inside 1 s (`t436CompanionSplit`, wsl2 job T436-1).
    ["188389", ["470411"]],
    ["110960", ["110959"]],
    ["147833", ["3411"]],
    ["316531", ["3411"]],
    ["212743", ["197835"]],
    ["93985", ["106839"]],
    ["1245414", ["1245412", "1245483"]],
    ["452487", ["456640"]],
  ]);
/** How far a companion row may sit from its press. */
export const COMPANION_CAST_ROW_MS = 5;
/** Companions whose row may be logged further ahead of their press than
 * `COMPANION_CAST_ROW_MS` (ms before the press; after it the 5 ms still
 * holds). Evangelism's Radiance lags 10–63 ms in 8 of 93 pairs (see above). */
export const COMPANION_LEAD_MS: ReadonlyMap<string, number> = new Map([
  ["194509", 100],
  // Felblade's hit 213243: up to 199 ms ahead of its button 232893 (above)
  ["213243", 250],
  // T436: the same-instant companions, up to ~100 ms ahead (one Intervene
  // pair of the 1215 set 101–250 ms) — the forward check's own width
  // (scan5/t288 `TWIN_MS`)
  ["188389", 250],
  ["110960", 250],
  ["147833", 250],
  ["316531", 250],
  ["212743", 250],
  ["93985", 250],
  ["1245414", 250],
  ["452487", 250],
]);

/** Maximum time a companion can precede its trigger. After the
 * trigger, the ordinary row tolerance still applies to every spell. */
export function companionLeadMs(id: string): number {
  return Math.max(COMPANION_LEAD_MS.get(id) ?? 0, COMPANION_CAST_ROW_MS);
}

/** A companion row sits at its press's target — or in a Grounding Totem: the
 * totem takes the press's effect row, not the button's (codex
 * 85-tk-L3-T436-1 #5, 18703d63 r0 0:09.013: Flame Shock 470411 at the
 * player, its 188389 at the totem in the same millisecond). */
function atPressTarget(
  c: { destUnitId?: string; destUnitName?: string },
  press: { destUnitId?: string },
): boolean {
  return (
    c.destUnitId === press.destUnitId ||
    isGroundingTotemTarget(c.destUnitId, c.destUnitName)
  );
}

/** Is this cast row the companion of another press of its unit
 * (`COMPANION_CAST_ROWS`)? `rows` are the unit's cast rows. A press carries
 * one companion: of the companion-id rows at its target inside the window,
 * only the nearest is it (ties use log order unless a simultaneous paid
 * Radiance and a free copy can be distinguished by explicit costs) — a
 * hard-cast Radiance completed 50 ms before an Evangelism stays a press beside
 * the Evangelism's own Radiance (codex r1). Known limit (codex r2): when the
 * Evangelism's own row is missing (7 of 100) a hard cast completed ≤ 100 ms
 * before it would be taken for it — none in the 30 logs (the 8 rows 10–63 ms
 * ahead have no SPELL_CAST_START; a START is no guard either: 23 of the 86
 * rows ≤ 4 ms ahead follow a Radiance START cut short by the Evangelism). */
export function companionTriggerOf<
  T extends {
    spellId?: string;
    powerCosts?: readonly { cost: number }[];
    destUnitId?: string;
    destUnitName?: string;
    logLine: { timestamp: number; event?: string };
  },
>(e: T, rows: readonly T[]): T | undefined {
  const id = e.spellId;
  const pressIds = id ? COMPANION_CAST_ROWS.get(id) : undefined;
  if (!id || !pressIds) return undefined;
  const lead = companionLeadMs(id);
  // > 0: the companion row is logged ahead of its press
  const inWindow = (c: T, press: T): boolean => {
    const d = press.logLine.timestamp - c.logLine.timestamp;
    return d <= lead && d >= -COMPANION_CAST_ROW_MS;
  };
  return rows.find((o) => {
    if (!o.spellId || !pressIds.includes(o.spellId)) return false;
    if (!atPressTarget(e, o)) return false;
    if (!inWindow(e, o)) return false;
    const gap = Math.abs(o.logLine.timestamp - e.logLine.timestamp);
    const at = rows.indexOf(e);
    return !rows.some((c, ci) => {
      if (c === e || c.spellId !== id || !atPressTarget(c, o)) return false;
      if (!inWindow(c, o)) return false;
      const g = Math.abs(o.logLine.timestamp - c.logLine.timestamp);
      if (g !== gap) return g < gap;
      // A completed hard cast and Evangelism's triggered Radiance can share
      // both target and millisecond. Missing cost on an old save is unknown.
      if (id === "194509" && c.logLine.timestamp === e.logLine.timestamp &&
          c.powerCosts?.length && e.powerCosts?.length) {
        const paid = (row: T) => row.powerCosts!.some((p) => p.cost > 0);
        if (paid(c) !== paid(e)) return !paid(c);
      }
      return ci < at;
    });
  });
}

/** Only successful casts by this holder during the playable round can
 * participate in Evangelism's one-to-one pairing. Preserve line order. */
export function radianceRows(unit: ICombatUnit, start: number, end: number) {
  return unit.spellCastEvents
    .filter(
      (row) =>
        (row.spellId === "194509" || row.spellId === "472433") &&
        row.srcUnitId === unit.id &&
        row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        row.logLine.timestamp >= start &&
        row.logLine.timestamp <= end,
    )
    .sort(
      (a, b) =>
        a.logLine.timestamp - b.logLine.timestamp ||
        (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
    );
}

/** A positive charge claim may skip only a confirmed free companion.
 * Require a known target and no explicit resource spend. The binder
 * resolves simultaneous paid/free pairs, and must see only this prefix. */
export function radianceTrigger(
  row: ISpellEvent,
  prefix: readonly ISpellEvent[],
) {
  if (
    row.spellId !== "194509" ||
    !row.destUnitId ||
    /^0+$/.test(row.destUnitId) ||
    row.powerCosts?.some((c) => c.cost > 0) ||
    row.logLine.lineIndex == null
  )
    return;
  const trigger = companionTriggerOf(row, prefix);
  if (
    trigger?.spellId !== "472433" ||
    trigger.srcUnitId !== row.srcUnitId ||
    trigger.destUnitId !== row.destUnitId ||
    trigger.logLine.lineIndex == null
  )
    return;
  return trigger;
}

export function isCompanionCastRow<
  T extends {
    spellId?: string;
    destUnitId?: string;
    destUnitName?: string;
    logLine: { timestamp: number; event?: string };
  },
>(e: T, rows: readonly T[]): boolean {
  return companionTriggerOf(e, rows) !== undefined;
}

/** Is this cast row no press of its own — a copy (`COPY_CAST_IDS`) or the
 * companion of another press (`COMPANION_CAST_ROWS`)? The row-level half of
 * `filterRealPresses`, for a reader that must keep two quick presses of one
 * spell apart (a second Throw Glaive charge 1.0 s after the first). */
/** The companion row riding on `press` (`isCompanionCastRow`, the inverse
 * reading), or undefined — the nearest companion-id row at the press's target
 * inside the companion's window. A reader that needs what the press DID
 * reads it: Felblade's school is its hit 213243's (Fire), not the button
 * 232893's (Physical) — codex T288-1 #2, 96ada059 r4 130.465 s, a Felblade
 * into Blessing of Spellwarding. */
export function companionRowOf<
  T extends {
    spellId?: string;
    destUnitId?: string;
    destUnitName?: string;
    logLine: { timestamp: number; event?: string };
  },
>(press: T, rows: readonly T[]): T | undefined {
  if (!press.spellId) return undefined;
  const t = press.logLine.timestamp;
  let best: T | undefined;
  for (const c of rows) {
    if (c === press || !c.spellId) continue;
    if (!COMPANION_CAST_ROWS.get(c.spellId)?.includes(press.spellId)) continue;
    if (!atPressTarget(c, press)) continue;
    const lead = companionLeadMs(c.spellId);
    const d = t - c.logLine.timestamp;
    if (d > lead || d < -COMPANION_CAST_ROW_MS) continue;
    if (!isCompanionCastRow(c, rows)) continue;
    if (!best || Math.abs(d) < Math.abs(t - best.logLine.timestamp)) best = c;
  }
  return best;
}

/** The `COPY_CAST_IDS` entries the player makes happen by pressing again —
 * a button's deliberate later stage (Champion's Spear's re-press while the
 * spear stands). Every other id of that table is written by the game for a
 * press already made, or for no press at all. */
export const LATER_STAGE_COPY_IDS: ReadonlySet<string> = new Set(["1271980"]);

/** A cast id to omit when counting independent presses. Radiant Glory
 * executes 454351 as a background activation of Avenging Wrath. All
 * observed successes followed the same player's Wake of Ashes (255937)
 * by 0–121 ms. Keep it OUT of COPY_CAST_IDS: the cooldown ledger must
 * still count the activation for that build (GH #106). The manual button
 * 31884 is unaffected. */
function excludedPressId(id: string): boolean {
  return id === "454351" || COPY_CAST_IDS.has(id);
}

/** The automatic subset, including triggered cooldown activations. */
export function isAutoEffectCastId(spellId: string | undefined): boolean {
  return (
    !!spellId &&
    excludedPressId(spellId) &&
    !LATER_STAGE_COPY_IDS.has(spellId)
  );
}

/**
 * Is this cast row something the game wrote, not something the player did —
 * an auto effect (`isAutoEffectCastId`), the companion row of another press
 * (`isCompanionCastRow`) or a charge press's impact (`isPressImpactRow`)?
 * `isNoPressRow` minus the deliberate later stages: the predicate of the
 * readers that show what a player DID (the replay's cast list, the GCD
 * lane, the moment snapshot's cast flow and idle gap), where Champion's
 * Spear's re-press is the player acting. GH #244 / pipeline T534: reading
 * only the companion leg, those three showed one Odyn's Fury press as four
 * actions (385059 and its swings 385060 / 385061 / 385062), and the GCD
 * lane's same-name tick rule then hid the button with them.
 */
export function isAutoEffectRow<
  T extends {
    spellId?: string;
    destUnitId?: string;
    destUnitName?: string;
    logLine: { timestamp: number; event?: string };
  },
>(e: T, rows: readonly T[]): boolean {
  return (
    isAutoEffectCastId(e.spellId) ||
    isCompanionCastRow(e, rows) ||
    isPressImpactRow(e, rows)
  );
}

/** Classify one actor's rows together. Live readers supply only the seen
 * casts and bound the removal evidence to the same instant. Keep the
 * reader's existing policy on deliberate later stages and companion rows.
 * The spam threshold counts even copies, so it uses just isBundle. */
export function noPressForUnit<T extends {
  spellId?: string;
  destUnitId?: string;
  destUnitName?: string;
  logLine: { timestamp: number; event?: string };
}>(
  unit: Pick<ICombatUnit, "id"> & Partial<Pick<ICombatUnit, "auraEvents">>,
  rows: readonly T[],
  throughMs = Infinity,
  otherRows: (row: T, rows: readonly T[]) => boolean = isNoPressRow,
) {
  const bundle = overgrowthBundleRowsOf(
    { id: unit.id, auraEvents: unit.auraEvents ?? [] }, rows, throughMs,
  );
  const isBundle = (row: T) => bundle.has(row);
  return Object.assign((row: T) => isBundle(row) || otherRows(row, rows), { isBundle });
}

export function isNoPressRow<
  T extends {
    spellId?: string;
    destUnitId?: string;
    destUnitName?: string;
    logLine: { timestamp: number; event?: string };
  },
>(e: T, rows: readonly T[]): boolean {
  return (
    (!!e.spellId && excludedPressId(e.spellId)) ||
    isCompanionCastRow(e, rows) ||
    isPressImpactRow(e, rows)
  );
}

/**
 * The impact row of a charge press — the second `SPELL_CAST_SUCCESS` its DB2
 * effect triggers at the press's target (`PRESS_TRIGGERED_CAST_IDS`, read
 * through `pressFollowUpCastRows`, the rule the press's IMMUNE refusal
 * already reads) — or undefined. `rows` are the unit's cast rows.
 */
export function pressImpactRow<
  T extends {
    spellId?: string;
    destUnitId?: string;
    logLine: { timestamp: number; event?: string };
  },
>(press: T, rows: readonly T[]): T | undefined {
  if (
    !press.spellId ||
    !press.destUnitId ||
    press.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
    !PRESS_TRIGGERED_CAST_IDS.has(press.spellId)
  )
    return undefined;
  const pressId = press.spellId;
  const pressMs = rows
    .filter(
      (r) =>
        r.spellId === pressId &&
        r.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    )
    .map((r) => r.logLine.timestamp);
  const [first] = pressFollowUpCastRows(
    rows.map((r) => ({ ...r, timestamp: r.logLine.timestamp, row: r })),
    pressId,
    pressMs,
    press.logLine.timestamp,
    press.destUnitId,
  );
  return first?.row;
}

/**
 * Is this cast row the impact of an earlier press of its unit
 * (`pressImpactRow`)? fact10 D28 (915f90ae 2:48): The Hunt pressed as
 * 1246167 and landing as 1246169 read `The Hunt ×2` in ABILITIES INTO
 * IMMUNITY/DR.
 */
export function isPressImpactRow<
  T extends {
    spellId?: string;
    destUnitId?: string;
    logLine: { timestamp: number; event?: string };
  },
>(e: T, rows: readonly T[]): boolean {
  // a row without its log line (a synthetic one) is no impact row
  if (!e.spellId || e.logLine?.event !== LogEvent.SPELL_CAST_SUCCESS)
    return false;
  // only an id some press triggers can be one: every other cast answers
  // without a walk over the unit's rows (the renderer asks per cast)
  if (!PRESS_IMPACT_IDS.has(e.spellId)) return false;
  const t = e.logLine.timestamp;
  // a press in the impact's own millisecond too: the line order decides
  // (`pressFollowUpCastRows`)
  return (
    rows.some(
      (p) =>
        p !== e &&
        p.logLine.timestamp <= t &&
        p.logLine.timestamp >= t - CAST_MISS_WINDOW_MS &&
        !!p.spellId &&
        !!PRESS_TRIGGERED_CAST_IDS.get(p.spellId)?.includes(e.spellId!) &&
        pressImpactRow(p, rows) === e,
    ) || looseImpactPress(e, rows) !== undefined
  );
}

/** Every id a press triggers as its impact (`PRESS_TRIGGERED_CAST_IDS`'s
 * values; `LOOSE_IMPACT_IDS`' keys are among them). */
const PRESS_IMPACT_IDS: ReadonlySet<string> = new Set(
  [...PRESS_TRIGGERED_CAST_IDS.values()].flat(),
);

/** How far ahead of its press's row an impact row is logged (the two share
 * an instant; `pressFollowUpCastRows` gives a later press of the id the same
 * 5 ms). */
export const IMPACT_ROW_LEAD_MS = 5;

/**
 * Impact ids whose row the game is seen to write away from the strict shape
 * (`looseImpactPress`), with the press each belongs to. Hand list, on corpus
 * evidence only (GH #244): The Hunt 370965 → 370966. Its Devourer variant
 * (1246167 / 1259431 → 1246169) showed neither shape in the same replay and
 * stays strict, as does Charge's arrival 126664 (T475 pins a 126664 logged
 * before its 100, or at another target, as a row of its own). Registered in
 * curatedIdRegistry.
 */
export const LOOSE_IMPACT_IDS: ReadonlyMap<string, readonly string[]> = new Map(
  [["370966", ["370965"]]],
);

/**
 * The press an impact row belongs to when `pressImpactRow`'s strict rule
 * (same target, logged after the press) names none — or undefined. Two
 * shapes of The Hunt (GH #244, pipeline T534): the impact 370966 logged
 * 1 ms AHEAD of its 370965 row at the same target, and the impact landing
 * on another unit (the target had gained a teammate's Intervene; 370966's
 * damage and root went to the warrior 875 ms after the press). Either read
 * as a second press of The Hunt.
 *
 * Only for the ids of `LOOSE_IMPACT_IDS`, for a row no strict pairing
 * takes, and only onto a press that has no
 * strict impact of its own: the press of a triggering id nearest the row
 * inside [`row − CAST_MISS_WINDOW_MS`, `row + IMPACT_ROW_LEAD_MS`] (both
 * ends included, as the strict rule's window is), and the
 * row must be the nearest such row to that press (one impact per press).
 * The readers of what the impact did — the IMMUNE refusal, the charge
 * return — keep the strict rule and the row's own target.
 */
export function looseImpactPress<
  T extends {
    spellId?: string;
    destUnitId?: string;
    logLine: { timestamp: number; event?: string };
  },
>(e: T, rows: readonly T[]): T | undefined {
  const pressIds = e.spellId ? LOOSE_IMPACT_IDS.get(e.spellId) : undefined;
  if (!pressIds || e.logLine?.event !== LogEvent.SPELL_CAST_SUCCESS)
    return undefined;
  const success = rows.filter(
    (r) => r.logLine?.event === LogEvent.SPELL_CAST_SUCCESS && !!r.spellId,
  );
  const presses = success.filter((r) => pressIds.includes(r.spellId!));
  const strictImpacts = new Set<T>();
  for (const p of presses) {
    const own = pressImpactRow(p, rows);
    if (own) strictImpacts.add(own);
  }
  if (strictImpacts.has(e)) return undefined;
  const inReach = (row: T, p: T): boolean => {
    const d = row.logLine.timestamp - p.logLine.timestamp;
    return d >= -IMPACT_ROW_LEAD_MS && d <= CAST_MISS_WINDOW_MS;
  };
  const gap = (row: T, p: T) =>
    Math.abs(row.logLine.timestamp - p.logLine.timestamp);
  const free = presses.filter(
    (p) => inReach(e, p) && pressImpactRow(p, rows) === undefined,
  );
  if (free.length === 0) return undefined;
  const press = free.reduce((a, b) => (gap(e, b) < gap(e, a) ? b : a));
  const at = success.indexOf(e);
  const nearer = success.some((c, ci) => {
    if (c === e || c.spellId !== e.spellId || strictImpacts.has(c))
      return false;
    if (!inReach(c, press)) return false;
    const g = gap(c, press);
    return g < gap(e, press) || (g === gap(e, press) && ci < at);
  });
  return nearer ? undefined : press;
}

/** Same-spellId events closer than this are ticks of one channel, not two
 * presses. 1.05s clears the observed tick spacings (0.80–1.00s) while staying
 * under the 1.4s cadence of real filler spam — do not loosen. */
const CHANNEL_TICK_MAX_GAP_S = 1.05;

/**
 * Reduce a SPELL_CAST_SUCCESS list to actual button presses:
 * drop copy ids, companion rows and charge impact rows (`isNoPressRow`'s
 * three), collapse identical-instant duplicates, and collapse
 * same-spell runs at tick spacing to their first event. Input order is
 * preserved for the surviving events.
 */
export function filterRealPresses<
  T extends { spellId?: string; logLine: { timestamp: number } },
>(events: T[], onTick?: (previous: T, current: T) => void): T[] {
  const sorted = events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.logLine.timestamp - b.e.logLine.timestamp || a.i - b.i);
  const keep = new Set<number>();
  // Chain anchor per spellId: the timestamp of the PREVIOUS event, kept or
  // dropped. A tick run is contiguous sub-threshold gaps between successive
  // events — anchoring only on kept events would re-admit every other tick of
  // a 1s-spaced channel (1s, 2s, 3s: gap-to-kept alternates 1s/2s).
  const prevEventBySpell = new Map<string, T>();
  const seen = new Set<number>();
  // loose impacts logged ahead of their press's row: [impact, press]
  const ahead: Array<[number, number]> = [];
  for (const { e, i } of sorted) {
    seen.add(i);
    const id = String(e.spellId ?? "");
    if (excludedPressId(id)) continue;
    if (isCompanionCastRow(e as never, events as never)) continue;
    // a charge press's impact row is that press, at its button time (T475,
    // codex 85-tk-L6-T475-1 #3: 485e09e2 r0 0:05 Charge 100 and its 126664
    // arrival 242 ms later made the opener `Sweeping Strikes → Charge →
    // Charge → Champion's Spear`) — folded only into a button this filter
    // kept: a button the tick collapse below dropped leaves its arrival as
    // its record (codex -1b: 1ae91584 r0 0:02, a second Charge 134 ms after
    // the first and its one arrival both went)
    if (isPressImpactRow(e as never, events as never)) {
      const t = e.logLine.timestamp;
      const owner = events.findIndex(
        (p) =>
          p !== e &&
          p.logLine.timestamp <= t &&
          p.logLine.timestamp >= t - CAST_MISS_WINDOW_MS &&
          pressImpactRow(p as never, events as never) === e,
      );
      if (owner >= 0 && keep.has(owner)) continue;
      // an impact no strict rule pairs (logged ahead of its press's row, or
      // landed on another unit) is its press all the same (T534) — a press
      // this filter kept; a press the tick collapse dropped leaves the
      // impact as its record, as above. A press whose row is still to come
      // (the impact is logged ahead of it, in an earlier millisecond or an
      // earlier line of the same one — codex 85-tk-L13-T534-2 #2) is
      // settled once it has been read
      if (owner < 0) {
        const loose = looseImpactPress(e as never, events as never) as
          T | undefined;
        const at = loose ? events.indexOf(loose) : -1;
        if (at >= 0 && !seen.has(at)) {
          ahead.push([i, at]);
          continue;
        }
        if (at >= 0 && keep.has(at)) continue;
      }
    }
    const t = e.logLine.timestamp;
    const prev = prevEventBySpell.get(id);
    prevEventBySpell.set(id, e);
    if (prev !== undefined && t - prev.logLine.timestamp < CHANNEL_TICK_MAX_GAP_S * 1000) {
      // A reader with independent START rows can audit this fold. Never
      // reintroduce a copy or companion discarded above as a tick.
      onTick?.(prev, e);
      continue; // identical instant (form 3) or tick spacing (form 2)
    }
    keep.add(i);
  }
  for (const [impact, press] of ahead) if (!keep.has(press)) keep.add(impact);
  return events.filter((_, i) => keep.has(i));
}

/**
 * Whether two spell ids are one press: the same id, the same English name
 * (a skin or button variant — Typhoon's button 132469 and its cast 61391),
 * or an override variant of the other (`OVERRIDE_VARIANTS_GENERATED`, either
 * way). The legs `pressRowOfLedgerId` tries in order, as one test: the
 * readers that ask "did this press go out" without a time to search near
 * (pipeline T561, GH #268 J3: c3b9a3ae r1 1:06, a "Not yet recovered" row of
 * 132469 80 ms after Typhoon 61391 went out was listed in `refusedPresses`
 * as a spell that never went out). `aName` / `bName` are the rows' own
 * names, the fallback when the id has no English name.
 */
export function pressIdsMatch(
  a: string,
  b: string,
  aName = "",
  bName = "",
): boolean {
  if (a === b) return true;
  if (OVERRIDE_VARIANTS_GENERATED[a] === b) return true;
  if (OVERRIDE_VARIANTS_GENERATED[b] === a) return true;
  const na = getEnglishSpellName(a, aName);
  return !!na && na === getEnglishSpellName(b, bName);
}

/**
 * The `SPELL_CAST_SUCCESS` row of a press the cooldown ledger keys as
 * `spellId`, within `toleranceMs` of `castMs`: that id's own row, else a skin
 * variant of the same English name, else an override variant of the button
 * (`OVERRIDE_VARIANTS_GENERATED`). The ledger keys Hex 51514 / Imprison
 * 217832 while the press logs 210873 / 221527 (F20 immunity residual); the
 * readers of a control press's outcome look the row up here, so the
 * `[IMMUNE …]` tag and the `[no CC aura logged …]` tag find the same press
 * (fact12 D7, pipeline T11: 3c8b52e7 r0 1:52, an Imprison into Nullifying
 * Shroud printed bare — the no-aura reader matched the id only).
 */
export function pressRowOfLedgerId<
  T extends {
    spellId?: string;
    spellName?: string;
    logLine: { event: unknown; timestamp: number };
  },
>(
  rows: readonly T[],
  spellId: string,
  castMs: number,
  toleranceMs: number,
): T | undefined {
  const near = (e: T) =>
    e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    Math.abs(e.logLine.timestamp - castMs) <= toleranceMs;
  const exact = rows.find((e) => near(e) && e.spellId === spellId);
  if (exact) return exact;
  const name = getEnglishSpellName(spellId, "");
  const named =
    name &&
    rows.find(
      (e) =>
        near(e) &&
        !!e.spellId &&
        getEnglishSpellName(e.spellId, e.spellName ?? "") === name,
    );
  if (named) return named;
  // …else an override variant of that button, which has another name: the
  // ledger keys The Hunt while the press logs Predator's Wake 1259431, and
  // The Hunt's own impact row comes 0.3–0.45 s later, outside the tolerance
  // (T85, wide s2/34 r16 1:28: the press into Peaceweaver printed bare; the
  // same press with the impact in its millisecond was tagged)
  return rows.find(
    (e) =>
      near(e) &&
      !!e.spellId &&
      OVERRIDE_VARIANTS_GENERATED[e.spellId] === spellId,
  );
}
