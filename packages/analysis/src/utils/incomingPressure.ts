import { ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { SCHOOL_PHYSICAL, spellSchoolMask } from "../data/spellSchools";
import { isSameSideSource, type RosterSides } from "./rosterSide";

/**
 * incomingPressure.ts — the single predicate for "how hard was this unit being
 * hit".
 *
 * A hit a shield ate whole is not a damage record: the log reports it as a
 * standalone `SPELL_ABSORBED` (plus a `SPELL_MISSED`/ABSORB restatement of the
 * same numbers), so `damageIn` never sees it. Measured on 600 new-season
 * archive rounds, that is **22.2%** of all incoming effective HP across
 * friendly players, and it is wildly spec-dependent — Discipline Priest 35.2%
 * and Arcane Mage 35.4% at one end, Preservation Evoker 0.9% and Restoration
 * Druid 3.0% at the other — so any cross-spec comparison of pressure built on
 * `damageIn` alone carries a bias of up to 35 percentage points.
 *
 * Consumers must not re-implement the merge: `computePressureWindows` (the
 * damage-spike windows and, through `criticalWindows`, the dense-sampling
 * ranges), the timeline's `[DMG SPIKE]` absorb annotation, the incoming-DPS
 * velocity string and the focus-target pick all read this module.
 *
 * Sign convention: `amount` is a POSITIVE magnitude, unlike `damageIn`'s
 * negative `effectiveAmount`.
 *
 * The damage side settles on `effectiveAmount` (overkill already removed),
 * which is what `computePressureWindows` and `resourceSnapshot` already used.
 * Two call sites were on other criteria and moved here deliberately, not by
 * accident: `matchTimeline`'s incoming-DPS string read
 * `effectiveAmount || amount`, so a hit that was ENTIRELY overkill fell back to
 * the pre-overkill number, and `matchArchetype` read raw `amount` throughout.
 * Both counted overkill as pressure; neither now does.
 */
/**
 * Damage ids that MOVE a teammate's health onto the unit instead of being an
 * enemy hitting it — user ruling 2026-09-30 (triage hp-state R2 / A22 = B:
 * "只排除灵魂链接 98021、虚空汲取 451963"; Tempered in Battle added
 * 2026-10-25, below). 5e8b11c1's healer "took a 1.10M
 * spike" of which 685k was his own Spirit Link Totem, while the `Top sources`
 * of that very line (same-team sources excluded) listed 106k / 73k / 58k.
 * A row counts as redistribution only when its source is on the unit's own
 * side BY ROSTER (`isSameSideSource`): on the 605-file capture slice all 712
 * Spirit Link rows and 2,632 of 2,649 Void Leech rows are; the other 17 are a
 * Shadow Priest draining a teammate he has Mind-Controlled — an enemy's
 * damage, flagged "friendly" by the charm, and it stays pressure.
 * Deliberately NOT here (same ruling): Blessing of Sacrifice's transfer 6940
 * and damage dealt by a charmed teammate — damage the enemy caused, taken by
 * someone else. Nor the Void-Tainted Shell rune 1287955 (the unit's own rune,
 * 16,627 of 16,627 applications self-sourced). Registered in
 * curatedIdRegistry.
 */
export const REDISTRIBUTION_DAMAGE_IDS: ReadonlySet<string> = new Set([
  "98021", // Spirit Link (Spirit Link Totem's health redistribution)
  "451963", // Void Leech (Shadow Priest draining an ally)
  // Tempered in Battle (Paladin) — user ruling 2026-10-25 (fact5 D10, F18:
  // 「加」). Tooltip 469703 / 469704 「与你的盟友重新分配生命值」; each tick is
  // a same-ms SPELL_HEAL on one of the pair and a SPELL_DAMAGE from the
  // paladin on the other (ef3b61c9 r0 0:54–1:04: 497k of a "1.70M" spike on
  // the Death Knight). 605 capture: 33 [DMG SPIKE] windows held it.
  "469704",
]);

export const STAGGER_DAMAGE_ID = "124255";

/**
 * Shields that DELAY damage instead of preventing it, keyed to the id their
 * delayed damage later lands as (self → self periodic damage). The log writes
 * the delayed half of every hit as a `SPELL_ABSORBED` by the shield, and then
 * writes it again as the tick that takes the health — one piece of damage,
 * two records. Measured on the 60 raw logs of the 2026-10-08 re-eval
 * (FT-T02b): Time Dilation "absorbed" 21,686,939 and its ticks came back as
 * 19,480,882 landed + 1,764,448 absorbed by a real shield (98.0 %; the rest
 * was still pending at a death or the round's end); Stretch Time 8,325,694 vs
 * 7,292,177 + 941,210 (98.9 %). Counting both read 0e0663e6's 0:48–0:58 as a
 * 1.90M spike of which 287k was the shield's "absorb" and 291k the same
 * damage landing.
 *
 * User ruling 2026-10-09 (FT-T02b, option B): the damage counts when the
 * health is lost — a deferral shield's SPELL_ABSORBED is not absorbed damage
 * (`isDeferralAbsorb`), the tick is the damage. One exception, by the nature
 * of the fact: a per-SCHOOL reading asks what was thrown at the unit, and a
 * tick has no school of its own (the log writes both ids as 0x1, physical,
 * whatever was delayed) — `incomingPressureBySchool` keeps the hit under its
 * own school at the time it was thrown and leaves the tick out.
 *
 * NOT the mitigation table's concern: Time Dilation stays priced at 50 % there
 * (user decision 2026-07-30, on a death / burst-window basis). Registered in
 * curatedIdRegistry.
 */
export const DEFERRAL_SHIELD_DAMAGE_IDS: Readonly<Record<string, string>> = {
  "357170": "361029", // Time Dilation → its deferred damage
  "410355": "413924", // Stretch Time → its deferred damage
  // Fel Armor (Warlock talent; fact5 D26, 2026-10-24). DB2: 386124 is an
  // absorb aura (aura 69, all schools); tooltip 「灵魂榨取吸收伤害时，会将所受
  // 伤害的$s1%吸收并分散在$387847d内」 — the held-back part runs as debuff
  // 387847 and lands as the holder's own periodic 387846. Its absorb rows are
  // both signs: a positive row holds damage back, a negative one hands held
  // damage to another shield on a later hit (dfb06d44 0:48: −18,090 beside
  // Dark Pact +24,279 on a 9,238 hit; the hit's MISSED ABSORB 7,635 is the
  // signed sum). Corpus (the 15 fact5 rounds, 9 unit-rounds): +1,599k /
  // −717k net 882k held back, 849k of 387846 ticks (96 %) — the shape of the
  // two above. Read as absorbed, it counted the held damage once as a shield
  // and again as the tick, and every negative row as a positive one.
  "386124": "387846", // Fel Armor → its deferred damage
  // Refractive Images (Arcane Mage talent; pipeline T251). Tooltip, live
  // 12.1.5.70391: "$<base>% of damage you would take is instead dealt over
  // $1309787d. Casting Mirror Image increases this effect to …% for
  // $1309793d." DB2: 1309497 carries an absorb aura (aura 69, all schools)
  // beside two dummies (10 and 50); 1309786 Refraction is a periodic damage
  // aura on the mage itself (aura 3, 1 s). A passive: 1309497 has no cast
  // and no aura application row — the log shows it in the round-start
  // COMBATANT_INFO aura list and as the shield of SPELL_ABSORBED rows.
  // Corpus (605 files, 139 unit-rounds with either row, 33
  // archives): 86,573 absorb rows held back 112,023,781, none negative;
  // 17,181 Refraction tick rows carry 79,911,340 in their amount field (the
  // raw amount, 41,861 of it overkill) and 24,746,675 in their absorbed
  // field or as fully absorbed ticks (SPELL_PERIODIC_MISSED ABSORB) — a real
  // shield's absorb, another deferral shield holding the tick back again
  // (b74d7bf6 0:36, Time Dilation) or a split onto a teammate (2202981c r1
  // 0:29, Blessing of Sacrifice). Together 93.4 % of what was held (per
  // unit-round median 0.94, 5th–95th percentile 0.67–1.07). No unit-round
  // has one row kind without the other. What the remainder is — pending at
  // a death, an Ice Block or the round's end — and why a few unit-rounds
  // give back more than they held is not resolved here; the pairing is.
  // The timelineHelpers note of 2026-09-26 ("Refraction … not deferred",
  // selfDamageScan) read the tick alone, without the absorb rows that hold
  // it.
  "1309497": "1309786", // Refractive Images → Refraction, its deferred damage
  // Stagger (Brewmaster Monk; pipeline T283, audit-1215 01 D1: 41243fd2 r5
  // `your damage 1.21M (0.88M of it absorbed)`, 0.47M of the 0.88M Stagger).
  // Tooltip, live 12.1.5.70391: "You shrug off attacks, delaying a portion
  // of Physical damage based on your Agility, instead taking it over
  // $124273d. Affects magical attacks at $s5% effectiveness." DB2: 115069
  // carries two absorb auras (69: physical, and the magic schools) beside
  // its dummies; 124255 Stagger is a periodic damage aura on the monk itself
  // (aura 3, 0.5 s). A passive, as Refractive Images: no cast, no aura row —
  // the shield of SPELL_ABSORBED rows only. Corpus: the 605 has no
  // Brewmaster; the 285-file 12.1.5 set has one (one archive, 6 Solo
  // Shuffle rounds): 3,455 absorb rows held back 21,162,376, none negative;
  // 1,299 tick rows carry 5,275,547 landed and 2,202,338 absorbed = 35.3 %
  // of what was held (per round 0.25–0.39), every round with Purifying Brew
  // casts. Unlike the four above most of it never lands: Purifying Brew
  // clears part of what is held ("Clears 50% of your damage delayed with
  // Stagger"), so deferredDamageScan's RECONCILE flags it (report only).
  // Read as absorbed, the held part read as a shield's and the landed part
  // again as the tick; read as a deferral, the cleared part is the
  // mitigation it is and counts nowhere.
  "115069": STAGGER_DAMAGE_ID, // Stagger → Stagger, its deferred damage
  // Fortifying Brew (Monk; pipeline T303, found under T283) — the buff
  // 120954, on a Mistweaver who took Mantra of Tenacity (Master of Harmony
  // choice node 101229, entry 125041; talent 451029): the brew "Staggers
  // $451029s1% of incoming damage" into the same 124255. DB2 12.1.5.70391:
  // 120954 effect #6 is an absorb aura (aura 69, all schools, base 0 — the
  // amount is scripted); 451029 has one effect, a dummy of 20 (no mask, no
  // label: the script reads it). Corpus, 605 + the 1215 supplement: every
  // Mistweaver who held the talent and put up the brew has its absorb rows
  // (18 of 18), none of the 48 who took the other choice (Mantra of
  // Purity) nor the 8 on the other hero tree, nor any Windwalker (228
  // applications) or Brewmaster (2). Per hit, after the brew's own 20 %
  // reduction, 20 % of what is left is held (fedec810 Volley: 5,872 landed
  // + 1,467 held); the brew also holds back 20 % of its own ticks again
  // (1,004 of a 5,021 tick). Back as ticks, per file: 605 14 files, 810,492
  // held, 776,955 back (95.9 %, per file 0.59–1.00); 1215 910b936e 0.94,
  // ea483266 0.81.
  // FLAG (known open deviation, Game-Behaviour rule 8): in two 1215 files
  // the pool is already large within 0.8 s of the brew going up — first
  // tick 1,764 (fedec810) and 5,021 (3c66550b) while the brew had held
  // ~4.3k and ~0.6k — and the ticks give back more than any absorb row
  // held: fedec810 68,938 vs 37,956 (30,982 over), 3c66550b 144,606 vs
  // 44,808 (99,798 over), ≈131k, half the 1215's 267k of these ticks. Not a
  // second holder (one brew, one Mistweaver per file), not the brew's own
  // dispel (Strangulate only in fedec810; reconciled files dispel too) and
  // not its re-holding of its own ticks (counted, a part only). The tick
  // stays the holder's damage whatever seeded the pool; the unseen seed has
  // no absorb row, so no reader counts it as anyone's sent damage.
  // The aura is also a mitigation-table wall (`115203`, 20 %): only its
  // absorb rows are a deferral — the wall keeps its price
  // (`DEFERRAL_ROW_ONLY_SHIELD_IDS`, `isDeferralWall`).
  "120954": STAGGER_DAMAGE_ID, // Fortifying Brew (Mantra of Tenacity) → Stagger
};

/**
 * Deferral shields whose aura is a mitigation-table wall priced by its own
 * reduction (pipeline T303: Fortifying Brew's 20 %): their absorb rows are a
 * deferral like any other (`isDeferralAbsorb`, `isDeferralDamageRow`), but
 * the wall is not re-priced as one — a reader that asks whether a WALL only
 * delays (`[ENEMY DEF]`'s defers label, the stacked-defensive and
 * unused-wall pricing, the `(deferral)` mark into a wall) reads
 * `isDeferralWall`.
 */
export const DEFERRAL_ROW_ONLY_SHIELD_IDS: ReadonlySet<string> = new Set([
  "120954",
]);

const DEFERRED_TICK_IDS: ReadonlySet<string> = new Set(
  Object.values(DEFERRAL_SHIELD_DAMAGE_IDS),
);

/** The table's shields by name, as a legend lists them (`Time Dilation /
 * Stretch Time / …`): the legend names what the table holds (T251 review —
 * `+66k deferred` under Ironbark was a mage's Refractive Images, 0284fcd9 r2
 * 0:16, and the legend said Time Dilation / Stretch Time). */
export function deferralShieldNames(): string {
  return Object.keys(DEFERRAL_SHIELD_DAMAGE_IDS)
    .map((id) => getEnglishSpellName(id, ""))
    .filter((n) => n !== "")
    .join(" / ");
}

/** An absorb event (its `spellId` is the shield) that only delayed the hit —
 * the damage is the tick that lands later, not this. */
export function isDeferralAbsorb(a: { spellId?: string | null }): boolean {
  return !!a.spellId && a.spellId in DEFERRAL_SHIELD_DAMAGE_IDS;
}

/** A wall (an aura id, or the mitigation table's key) that reduces nothing
 * and only delays: a deferral shield that is not also a priced wall
 * (`DEFERRAL_ROW_ONLY_SHIELD_IDS`). */
export function isDeferralWall(spellId: string | null | undefined): boolean {
  return (
    !!spellId &&
    spellId in DEFERRAL_SHIELD_DAMAGE_IDS &&
    !DEFERRAL_ROW_ONLY_SHIELD_IDS.has(spellId)
  );
}

/**
 * A row of an attacker's `damageOut` that is a deferral shield's own absorb
 * row: the hit it held back. What the TARGET took leaves it out — the hit
 * counts there when it lands, as the holder's own tick (`isDamageTakenRow`);
 * what the attacker SENT keeps it, with its sign (`damageSentAmount`: a Fel
 * Armor correction is negative, and summed by magnitude it counted twice
 * over — fact7 D22, d2e6e70b: `their top target in it: 1.29M` for 1,278,729
 * plus 8,476 of Fel Armor rows).
 */
export function isDeferralDamageRow(d: {
  spellId?: string | null;
  logLine?: { event: string };
}): boolean {
  return (
    (d.logLine?.event as string) === LogEvent.SPELL_ABSORBED &&
    isDeferralAbsorb(d)
  );
}

/**
 * Absorb auras that sit on the ATTACKER and eat what that unit deals — the
 * `spellId` of their SPELL_ABSORBED rows. Not a shield on the row's victim:
 * the hit took no health and met no shield of the target's (pipeline T160,
 * round-13 retest P9: `[KILL WINDOW] … team burst 459k (+142k absorbed)` on
 * a Shadow Priest whose "shields" were her own Mindgames on the attacker).
 *
 *  - Mindgames: the cast and the debuff on the attacker are 375901, the
 *    absorb rows carry 375902, the shield's owner is the priest;
 *  - Sanctuary (Priest PvP talent, Smite): 208771 on the enemy smitten;
 *  - Blessed Hammer (Protection Paladin): 229976 on the enemy struck.
 *
 * Forward check (`scan5/t160.ts` `absorbShieldSide`, 605-file capture,
 * 1,541,797 absorb rows on players): the rows whose aura was on the attacker
 * at the row while the victim logged no aura event of the spell all round are
 * these three and nothing else — 46 / 31 / 29 rows. Registered in
 * curatedIdRegistry.
 *
 *  - Greater Judgment (Holy Paladin, talent 231644 — "Judgment deems the
 *    target unworthy, preventing the next N damage dealt by the target"):
 *    the debuff on the judged enemy is Unworthy 414022 ("Next N damage dealt
 *    will be prevented"), the absorb rows carry 414019 — a school-absorb
 *    aura DB2 applies as an area aura around the paladin, which logs no aura
 *    row at all. That forward check could not see it: it looks for an aura
 *    of the absorb row's own id or English name, and here both differ (the
 *    list's completeness is not proven by it for such pairs). Advice review
 *    F8, 2026-12-28, raw rows of 890 archive files (197 hold the spell):
 *    18,344 rows on a player, 73,969,815 absorbed; the last 414022 row of
 *    the same paladin on the attacker before the absorb row, in log order,
 *    is an APPLIED / REFRESH in 13,991, a REMOVED earlier in the row's own
 *    millisecond in 4,282 (the hit that emptied it), a REMOVED 1 ms earlier
 *    on the adjacent line in 71, anything else in 0. DB2 gives it the same
 *    shape as Sanctuary 208771 above (aura 69, area aura, caster-centred).
 */
export const ATTACKER_SIDE_ABSORB_IDS: ReadonlySet<string> = new Set([
  "375902", // Mindgames
  "208771", // Sanctuary
  "229976", // Blessed Hammer
  "414019", // Greater Judgment (debuff on the attacker: Unworthy 414022)
]);

/** An absorb event (its `spellId` is the absorbing aura) whose aura sat on
 * the attacker, not on the victim: the hit never reached the victim. The
 * offence-side readers that print what "the target's shields" ate leave it
 * out, and so do the incoming-side ones — `incomingPressureEvents` and what
 * reads it, `incomingPressureBySchool`, the absorbed-hit labels of
 * `timelineHelpers`, `absorbContributionsInWindow`, the `[ENEMY DEF]`
 * dealt sum (user ruling R84, 2026-11-19: not absorbed pressure on our
 * unit, matching the offence side). */
export function isAttackerSideAbsorb(a: { spellId?: string | null }): boolean {
  return !!a.spellId && ATTACKER_SIDE_ABSORB_IDS.has(a.spellId);
}

/**
 * The two readings of a row of an attacker's `damageOut` (pipeline T160,
 * user ruling R87, 2026-11-19 — split by what the sentence states; user
 * ruling 2026-11-26, pipeline T283 — a deferral shield's absorb row):
 *
 *  - `isDamageTakenRow` — what the row's target TOOK: health lost or eaten
 *    by the target's own shields. An absorb on the attacker is left out —
 *    the hit never reached the target — and so is a deferral shield's own
 *    absorb row (`isDeferralDamageRow`: the hit counts when it lands, as the
 *    holder's tick). Read by the sentences that state damage on a unit: a
 *    kill window's team burst, the burst ledger's `your damage X (Y of it
 *    absorbed)`, the M figures of KILL ATTEMPTS (the 30k floor with them),
 *    and on the incoming side `incomingPressureEvents`,
 *    `incomingPressureBySchool`, the top-source labels,
 *    `absorbContributionsInWindow`, the `[ENEMY DEF]` dealt sum.
 *  - `damageSentAmount` — where the attacker SENT its damage: every hit it
 *    aimed, one eaten on its own side included, and the part a deferral
 *    shield held back, with its sign. The tick that lands later is the
 *    holder's own (its source is the holder), so leaving the absorb row out
 *    lost that part of the attacker's damage for good (41243fd2: a team's
 *    damage into a Brewmaster's Stagger; most of what Stagger holds never
 *    lands at all). Read by the sentences that state focus: the ledger's
 *    `Off-target` share and its `followedTeamFocus`, an ally cooldown's
 *    `their top target`, KILL ATTEMPTS `team focus P%` and the target
 *    ranking, the healer-offence holder damage. `during it`'s `P% of their
 *    enemy-player damage` (`externalDamage.ts`) keeps its own signed
 *    `deferred`, the same reading. The enemy melee's top target
 *    (`positionAnalysis`, `healerWasTopTarget`) reads the same, on its
 *    `amount` field. Not moved (user ruling
 *    2026-11-26, scope): offensive waste's 5 % share
 *    (`getHighValueSpellIds`, fact7 D53) keeps leaving the row out
 *    (`isDeferralDamageRow`). (22-3-229: a warrior swinging at the
 *    team's focus with the enemy priest's Mindgames on him was called
 *    off-target once his eaten swings stopped counting.)
 *
 * No reader re-derives either: import the one its sentence needs.
 */
export function isDamageTakenRow(d: {
  spellId?: string | null;
  logLine?: { event: string };
}): boolean {
  return !(
    (d.logLine?.event as string) === LogEvent.SPELL_ABSORBED &&
    (isDeferralAbsorb(d) || isAttackerSideAbsorb(d))
  );
}

/** What a row of an attacker's `damageOut` adds to the damage it SENT — see
 * `isDamageTakenRow`: a deferral shield's absorb row with its sign (a Fel
 * Armor correction is negative), every other row by magnitude (a landed hit
 * is logged negative, an absorb positive). */
export function damageSentAmount(d: {
  spellId?: string | null;
  logLine?: { event: string };
  effectiveAmount: number;
}): number {
  return isDeferralDamageRow(d)
    ? d.effectiveAmount
    : Math.abs(d.effectiveAmount);
}

/** The share, in percent, of `total` sent damage (`damageSentAmount` sums)
 * that went into one target — held to 0–100, 0 when nothing was sent. A
 * deferral shield's rows are signed, so over a span a correction lands in and
 * its row does not, a target's net can fall below zero or past the team's
 * (codex 85-tk-L1-T283-b263f: a Fel Armor +40k / −40k pair across a re-cut's
 * start printed `team focus -100%`). Unrounded: the KILL ATTEMPTS focus, the
 * burst ledger's per-window share and the DPS on-target ratio round or scale
 * it; the gate (`scan5/killAttemptFacts.ts` `killFocusOverSpan`) reads it
 * raw against its tolerance. */
export function sentSharePct(onTarget: number, total: number): number {
  if (!(total > 0)) return 0;
  return Math.min(100, Math.max(0, (100 * onTarget) / total));
}

/** A deferral shield's delayed damage landing (or being eaten by a real
 * shield): the attacking spell is one of the deferred ids. */
export function isDeferredTickId(spellId: string | null | undefined): boolean {
  return !!spellId && DEFERRED_TICK_IDS.has(spellId);
}

/** The deferred tick a damage row carries (`isDeferredTickId`): its own id
 * when the tick landed; the absorb row's `attackSpellId` when a shield ate
 * it (the row's `spellId` is then the shield). Undefined for any other row.
 * The one reading of `computeHealerMetrics`' offense numerator and the
 * scan5/t283 gate (claude-review T589-2 P2: 605 66663e3f r0, a
 * Preservation Evoker's own Time Dilation ticks 361029 absorbed by 209426
 * still counted as its damage). */
export function deferredTickIdOfRow(row: {
  spellId?: string | null;
  attackSpellId?: string | null;
  logLine?: { event?: string };
}): string | undefined {
  if (isDeferredTickId(row.spellId)) return row.spellId as string;
  return (row.logLine?.event as string | undefined) === "SPELL_ABSORBED" &&
    isDeferredTickId(row.attackSpellId)
    ? (row.attackSpellId as string)
    : undefined;
}

/**
 * A `damageIn` row of `unit` that is health MOVED onto it by its own side
 * (`isRedistributionRow`: Spirit Link, Void Leech, Tempered in Battle) — no
 * hit it took. The one test of every reader that sums what a unit's side
 * took as landed damage (pipeline T223): `incomingPressureEvents`, the
 * aligned burst window's damage, its slice average and its pressured-unit
 * pick (`enemyCDs.ts`), the bounded burst's per-second pressure
 * (`burstWindowDecisionPoints.ts`), `unitUnderFireAt`
 * (`threatAssessment.ts`), the healing gap's pressure check
 * (`healingGaps.ts`) and, since pipeline T227, the crisis's `dmg2s` and its
 * attackers (`crisisDecisionPoints.ts`; the crisis reference tables are
 * regenerated with it, GH #115). Without `sides`
 * the row's own reaction flags decide, wrong only while someone is charmed.
 */
export function isRedistributedDamageRow(
  unit: Pick<ICombatUnit, "id" | "reaction">,
  d: {
    spellId?: string | null;
    srcUnitId?: string;
    srcUnitFlags?: number;
    destUnitFlags?: number;
  },
  sides?: RosterSides,
): boolean {
  return isRedistributionRow(
    unit,
    d.spellId ?? undefined,
    d.srcUnitId,
    d.srcUnitFlags,
    d.destUnitFlags,
    sides,
  );
}

/**
 * Is this `damageIn` row damage the unit took IN THE ROUND: a landed hit (no
 * moved health, `isRedistributedDamageRow`) logged no later than the round's
 * end (`roundEndMs` — a Solo Shuffle round ends at its deciding death and
 * the log and the unit arrays keep the ~2 s after it; those rows are not this
 * round's pressure. Pipeline T237, ruling R111: the callers pass `roundEndMs`,
 * no longer `combat.endTime`). ONE bound for the aligned burst window's
 * total, slice average and pressured-unit pick (`enemyCDs.ts`, pipeline
 * T228) and for the bounded segments' per-second damage
 * (`burstWindowDecisionPoints.ts`, pipeline T234). `roundEndAtMs` undefined
 * (a hand-built combat with no end) bounds nothing.
 */
export function isRoundLandedDamageRow(
  unit: Pick<ICombatUnit, "id" | "reaction">,
  d: Parameters<typeof isRedistributedDamageRow>[1] & {
    timestamp?: number;
    logLine?: { timestamp: number };
  },
  sides: RosterSides | undefined,
  roundEndAtMs: number | undefined,
): boolean {
  if (isRedistributedDamageRow(unit, d, sides)) return false;
  const ts = d.logLine?.timestamp ?? d.timestamp;
  return roundEndAtMs === undefined || ts === undefined || ts <= roundEndAtMs;
}

/** A `REDISTRIBUTION_DAMAGE_IDS` row from the unit's own side — moved
 * health, not an enemy hitting it. The one test every reader of incoming
 * damage applies (`incomingPressureEvents`, `incomingPressureBySchool`,
 * `getTopDamageSourcesInWindow`). */
export function isRedistributionRow(
  unit: Pick<ICombatUnit, "id" | "reaction">,
  spellId: string | undefined,
  srcUnitId: string | undefined,
  srcUnitFlags: number | undefined,
  destUnitFlags: number | undefined,
  sides: RosterSides | undefined,
): boolean {
  return (
    !!spellId &&
    REDISTRIBUTION_DAMAGE_IDS.has(spellId) &&
    isSameSideSource(unit, srcUnitId, srcUnitFlags, sides, destUnitFlags)
  );
}

export interface IPressureEvent {
  timestamp: number;
  /** Positive magnitude of effective HP lost, or that would have been lost. */
  amount: number;
  /** True when a shield ate the hit outright — no health was actually lost. */
  isAbsorb: boolean;
  spellId: string;
  spellName: string;
  /** The attacker. For an absorb this is the attacker, not the shield owner. */
  srcUnitId: string;
}

/** What the predicate reads off a unit; `id` / `reaction` decide the side of
 * a redistribution row's source. */
export type PressureUnit = Pick<
  ICombatUnit,
  "id" | "reaction" | "damageIn" | "absorbsIn"
>;

/**
 * Damage taken plus damage absorbed, in one time-ordered list. A hit a
 * deferral shield delayed (`DEFERRAL_SHIELD_DAMAGE_IDS`) is in the list once,
 * as the tick that takes the health.
 *
 * A partly absorbed hit emits a damage record AND its own `SPELL_ABSORBED`.
 * They do not overlap: the damage record's `amount` is already net of the
 * absorb (so its effectiveAmount is the health lost), and the absorb event is
 * the part the shield ate — together, the whole hit. Until 2026-10-01
 * `convert.ts` subtracted the absorbed part from the damage record a second
 * time, so this sum under-read every partly absorbed hit by the absorbed
 * amount (user ruling A38, triage missed-cleanse F-C2).
 *
 * `sides` (`buildRosterSides` over the round's units) decides whether a
 * `REDISTRIBUTION_DAMAGE_IDS` row came from the unit's own team; without it
 * the row's own reaction flags do, which is wrong only while someone is
 * charmed.
 */
export function incomingPressureEvents(
  unit: PressureUnit,
  sides?: RosterSides,
): IPressureEvent[] {
  const events: IPressureEvent[] = [];
  const redistributed = (
    spellId: string | undefined,
    srcUnitId: string | undefined,
    srcUnitFlags: number | undefined,
    destUnitFlags: number | undefined,
  ) =>
    isRedistributionRow(
      unit,
      spellId,
      srcUnitId,
      srcUnitFlags,
      destUnitFlags,
      sides,
    );
  for (const d of unit.damageIn ?? []) {
    const amount = Math.abs(d.effectiveAmount);
    if (!Number.isFinite(amount)) continue;
    if (isRedistributedDamageRow(unit, d, sides)) continue;
    events.push({
      timestamp: d.logLine.timestamp,
      amount,
      isAbsorb: false,
      spellId: d.spellId ?? "",
      spellName: d.spellName ?? "",
      srcUnitId: d.srcUnitId ?? "",
    });
  }
  for (const a of unit.absorbsIn ?? []) {
    const amount = Math.abs(Number(a.absorbedAmount) || 0);
    if (amount <= 0 || !Number.isFinite(amount)) continue;
    // delayed, not absorbed: it is counted as the tick that takes the health
    if (isDeferralAbsorb(a)) continue;
    // eaten by an aura on the attacker: it never reached the unit (R84)
    if (isAttackerSideAbsorb(a)) continue;
    // the absorbed hit's own spell and attacker (`spellId` is the shield)
    if (
      redistributed(
        a.attackSpellId,
        a.attackerId,
        a.srcUnitFlags,
        a.destUnitFlags,
      )
    )
      continue;
    events.push({
      timestamp: a.logLine.timestamp,
      amount,
      isAbsorb: true,
      spellId: a.spellId ?? "",
      spellName: a.spellName ?? "",
      srcUnitId: a.attackerId ?? "",
    });
  }
  return events.sort((x, y) => x.timestamp - y.timestamp);
}

/** Total incoming pressure within [fromMs, toMs] (inclusive). */
export function sumIncomingPressure(
  unit: PressureUnit,
  fromMs: number,
  toMs: number,
  sides?: RosterSides,
): number {
  let sum = 0;
  for (const e of incomingPressureEvents(unit, sides)) {
    if (e.timestamp < fromMs || e.timestamp > toMs) continue;
    sum += e.amount;
  }
  return sum;
}

/**
 * The landed share of [fromMs, toMs] — health the unit actually lost to hits
 * (`damageIn`), without what a shield ate. Same list, so the same
 * redistribution rule: a teammate's Void Leech or Spirit Link moving health
 * onto the unit is not a hit it took. The reading of missed-cleanse's
 * `postCcDamage` (triage missed-cleanse F-C1: 6062daf2's "18k taken" under
 * Landslide was two Void Leech rows from the owner himself), which stays
 * landed-only on purpose — BACKLOG #39's consequence baseline was measured
 * on landed damage.
 */
export function sumLandedPressure(
  unit: PressureUnit,
  fromMs: number,
  toMs: number,
  sides?: RosterSides,
): number {
  let sum = 0;
  for (const e of incomingPressureEvents(unit, sides)) {
    if (e.isAbsorb || e.timestamp < fromMs || e.timestamp > toMs) continue;
    sum += e.amount;
  }
  return sum;
}

/** The absorbed share of [fromMs, toMs] — what `damageIn` alone cannot see. */
export function sumAbsorbedPressure(
  unit: PressureUnit,
  fromMs: number,
  toMs: number,
  sides?: RosterSides,
): number {
  let sum = 0;
  for (const e of incomingPressureEvents(unit, sides)) {
    if (!e.isAbsorb || e.timestamp < fromMs || e.timestamp > toMs) continue;
    sum += e.amount;
  }
  return sum;
}

/** The log's own school bits of one hit record (`spellSchoolId` is the hex
 * string of the line; a swing is 0x1). 0 = the line carried none. The one
 * reading of every per-school sum (`incomingPressureBySchool`). */
export function logSchoolMask(spellSchoolId: string | undefined): number {
  return Number.parseInt(String(spellSchoolId ?? "0x0"), 16) || 0;
}

/** fact2 (2026-10-20): the school a damage row hit in — the hp tail's own
 * school when the parser kept it (`damageSchoolId`), else the spell field.
 * A reflect comes back as Spell Reflection 23920 with 0x1 in the spell field
 * and the reflected spell's school in the tail (a5df6bff 2:49: a Holy Hammer
 * of Wrath printed `Spell Reflection [Physical]`; 392 such rows in the 29
 * fact2 logs, schools 2 / 4 / 106). The one reading of every reader that
 * asks a hit's school. */
export function hitSchoolId(d: {
  spellSchoolId?: string;
  damageSchoolId?: string;
}): string | undefined {
  return d.damageSchoolId ?? d.spellSchoolId;
}

/**
 * Incoming pressure in [fromMs, toMs] per school mask, with the same
 * redistribution rule as `incomingPressureEvents` — the shape
 * `schoolShareCoveredBy` reads (key = the decimal school mask). Damage that
 * landed AND damage a shield ate: a shield judged by "was the team dealing
 * its school" would otherwise delete its own evidence — the better an
 * Anti-Magic Shell works, the less magic damage lands (Fable review of
 * triage enemy-def F-E22 / F-E24, 2026-10-02).
 *
 * Two readers, one answer to "which schools was this unit being hit with":
 * KILL ATTEMPTS (`attributeFailure`: does the enemy's school-limited save
 * cover our go) and cd-hoarded (`DecisionPoint.dmg2sBySchool`: does the
 * owner's school-limited save cover the crisis). cd-hoarded read landed
 * damage only until 2026-10-06 — a Power Word: Shield on the crisis unit hid
 * the school it was eating (user ruling U-KA2).
 *
 * The school of an absorbed hit: the SPELL_ABSORBED line's own attack-school
 * field (spell form, `parameters[10]`), else the attack spell's official
 * SpellMisc.SchoolMask; a swing absorb is physical. An absorb whose school
 * cannot be told (a stored document from before the attack spell was
 * recorded, or a slimmed line of a spell DB2 does not list) is left out —
 * unknown is not a school.
 */
export function incomingPressureBySchool(
  unit: PressureUnit,
  fromMs: number,
  toMs: number,
  sides?: RosterSides,
  /** Does this document record the absorbed attack's spell at all
   * (`documentRecordsAttackSpell` over the round's units)? Decided from
   * this unit alone when omitted — wrong for a unit whose only absorbs are
   * swings (codex review, 2026-10-03). */
  recordsAttackSpell?: boolean,
  /** The window is (fromMs, toMs] instead of [fromMs, toMs] — the shape of
   * a look-back that ends at an instant (cd-hoarded's `DMG_WINDOW_MS` before
   * the HP reading), so a row exactly `DMG_WINDOW_MS` back is in neither
   * this split nor the `dmg2s` it stands beside. */
  fromExclusive = false,
  /** An absorbed hit whose school cannot be told (`absorbedHitSchoolMask`
   * undefined) goes in under school 0 instead of being left out — in the
   * total, stopped by no school (pipeline T505 / R165, codex
   * 85-tk-L9-T505-5: a kill attempt immunity's up-time share must not read
   * empty with an absorbed hit in it). */
  unknownAbsorbAsNoSchool = false,
): Record<string, number> {
  const before = (t: number): boolean =>
    fromExclusive ? t <= fromMs : t < fromMs;
  const by: Record<string, number> = {};
  const add = (mask: number, amount: number): void => {
    if (!(amount > 0) || !Number.isFinite(amount)) return;
    by[String(mask)] = (by[String(mask)] ?? 0) + amount;
  };
  for (const d of unit.damageIn ?? []) {
    const t = d.logLine.timestamp;
    if (before(t) || t > toMs) continue;
    if (
      isRedistributionRow(
        unit,
        d.spellId,
        d.srcUnitId,
        d.srcUnitFlags,
        d.destUnitFlags,
        sides,
      )
    )
      continue;
    // a deferred tick has no school of its own; the hit is below, under the
    // school it was thrown in (`DEFERRAL_SHIELD_DAMAGE_IDS`)
    if (isDeferredTickId(d.spellId)) continue;
    add(logSchoolMask(hitSchoolId(d)), Math.abs(d.effectiveAmount));
  }
  const absorbs = unit.absorbsIn ?? [];
  // A missing attackSpellId means a swing only on documents that record the
  // field at all (parsed on or after 2026-09-20) — the era rule of
  // `timelineHelpers`' absorbed-hit labels.
  const swingWhenNoSpell =
    recordsAttackSpell ?? absorbs.some((a) => a.attackSpellId !== undefined);
  for (const a of absorbs) {
    const t = a.logLine.timestamp;
    if (before(t) || t > toMs) continue;
    if (
      isRedistributionRow(
        unit,
        a.attackSpellId,
        a.attackerId,
        a.srcUnitFlags,
        a.destUnitFlags,
        sides,
      )
    )
      continue;
    if (isDeferredTickId(a.attackSpellId)) continue;
    // not pressure on the unit: the aura that ate it sat on the attacker
    if (isAttackerSideAbsorb(a)) continue;
    const mask =
      absorbedHitSchoolMask(a, swingWhenNoSpell) ??
      (unknownAbsorbAsNoSchool ? 0 : undefined);
    if (mask === undefined) continue;
    add(mask, Math.abs(Number(a.absorbedAmount) || 0));
  }
  return by;
}

/**
 * The school mask of an absorbed hit: the SPELL_ABSORBED line's own
 * attack-school field (spell form, `parameters[10]`), else the attack
 * spell's official SpellMisc.SchoolMask; a swing absorb (no attack spell, on
 * a document that records it — `swingWhenNoSpell`) is physical; undefined
 * when it cannot be told. One reading for the school split
 * (`incomingPressureBySchool`) and the `Top sources` school tag
 * (`getTopDamageSourcesInWindow`, predicate-index 2026-10-11: an absorbed
 * hit's entry printed no school, or the other half's).
 */
export function absorbedHitSchoolMask(
  a: {
    attackSpellId?: string;
    logLine: { parameters?: ReadonlyArray<unknown> };
  },
  swingWhenNoSpell: boolean,
): number | undefined {
  if (a.attackSpellId === undefined)
    return swingWhenNoSpell ? SCHOOL_PHYSICAL : undefined;
  const logged = a.logLine.parameters?.[10];
  return (
    (typeof logged === "string" && /^0x/i.test(logged)
      ? logSchoolMask(logged)
      : 0) ||
    spellSchoolMask(a.attackSpellId) ||
    undefined
  );
}

/** Does this document record the absorbed attack's spell (parsed on or after
 * 2026-09-20)? Then an absorb without one is a swing. Read off every unit of
 * the round: a single unit's absorbs may all be swings. */
export function documentRecordsAttackSpell(
  units: Iterable<Pick<ICombatUnit, "absorbsIn">>,
): boolean {
  for (const u of units)
    if ((u.absorbsIn ?? []).some((a) => a.attackSpellId !== undefined))
      return true;
  return false;
}
