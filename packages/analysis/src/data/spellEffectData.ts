import { CJK_LEAK } from "../utils/localizedText";
import { KICK_LOCKOUT_OBSERVED } from "./kickLockoutObservedGenerated";
import { SPELL_CATEGORIES } from "./spellCategories";
import { SPELL_EFFECTS_GENERATED } from "./spellEffectGenerated";
import { SPELL_EFFECT_OVERRIDES } from "./spellEffectOverrides";
import { SPELL_NAME_PATCHES } from "./spellNamePatches";

/*
 Interface and export for data mined from the WOW spells db itself
*/

export interface IMinedSpell {
  spellId: string;
  name: string;
  cooldownSeconds?: number;
  /** DB2 SpellCooldowns.RecoveryTime up to 1.5 s, separate from GCD and recharge. */
  shortRecoveryMs?: number;
  charges?: {
    charges?: number;
    chargeCooldownSeconds?: number;
  };
  /** A separate DB2 recharge category whose unmodified capacity is zero. */
  conditionalChargeCategory?: {
    categoryId: string;
    baseCharges: 0;
    rechargeSeconds: number;
    /** Base-difficulty DB2 buttons, including untracked variants. */
    memberSpellIds: readonly string[];
    /** Spells carrying a positive aura 411 row for this category. */
    grantSpellIds: readonly string[];
    /** Positive aura 411 SpellEffect row IDs for the same category. */
    grantSourceRowIds: readonly string[];
  };
  durationSeconds?: number;
  /** Dispel type from SpellCategories.db2. null or undefined means the aura cannot be dispelled. */
  dispelType?: "Magic" | "Curse" | "Disease" | "Poison" | "Bleed" | null;
}

// Two layers: a generated base layer (raw DB2 values) plus a curated override
// layer that takes precedence (hand-calibrated values such as PvP adjustments
// always win).
//
// dispelType exception (2026-08-19, caught by 12.1 live logs — Ice Block
// mass-dispelled 30× in 147 matches while getDispelType said "not
// dispellable"): the override layer calibrates cooldown/duration/charges by
// hand, but NO `e()` entry ever sets dispelType — it is official-only data.
// A whole-object spread therefore silently DELETED the generated dispelType
// for every overridden id (7 ids: Divine Shield / Silence / Ice Block /
// Counter Shot / Blessing of Spellwarding / Apocalypse = Magic, Deathmark =
// Bleed). This is the SAME shadowing bug the DISPEL_TYPES patch loop in
// spellEffectOverrides.ts fixed for itself on 2026-07-25 — that fix never
// reached the main table. The cooldown calibration fields (cd/charges) stay
// override-authoritative as written, since their silence is itself a
// hand-modeling choice (e.g. generated charges 1×180s for Shield Wall
// contradicts the calibrated 210s — restoring charges wholesale would mix
// the two models).
//
// durationSeconds is field-restored too (GH #123 item 12, user ruling
// 2026-12-08: keep the official generated duration; pipeline T599). The
// restore reaches 11 ids at 12.1.7 (ten kicks' PvP lockouts and Solar Beam
// 78675), and none of those overrides models the length by hand: each lists
// a button for its cooldown (`e("1766", "Kick", 15)`), and the spread used to
// delete the official length with it, which `kickLockoutOfficialSeconds` had
// worked around field by field. (Elsewhere an override silent on duration
// can still sit beside a hand model, e.g. Fear 5782's six seconds in
// SPELL_CATEGORIES; it has no generated duration, so nothing is restored.)
// An override that sets a duration still wins.
export const spellEffectData = (() => {
  const merged = {
    ...SPELL_EFFECTS_GENERATED,
    ...SPELL_EFFECT_OVERRIDES,
  } as Record<string, IMinedSpell>;
  for (const id of Object.keys(SPELL_EFFECT_OVERRIDES)) {
    const gen = (SPELL_EFFECTS_GENERATED as Record<string, IMinedSpell>)[id];
    if (gen?.dispelType != null && merged[id]!.dispelType === undefined)
      merged[id] = { ...merged[id]!, dispelType: gen.dispelType };
    if (
      gen?.durationSeconds !== undefined &&
      merged[id]!.durationSeconds === undefined
    )
      merged[id] = { ...merged[id]!, durationSeconds: gen.durationSeconds };
  }
  return merged;
})();

/** Raw category facts, before a unit's selected talents and spec passives. */
export function conditionalChargeCategoryOf(spellId: string) {
  return SPELL_EFFECTS_GENERATED[spellId]?.conditionalChargeCategory;
}

/** The DB2 interval between presses of this button, in milliseconds. */
export function shortSpellRecoveryMs(spellId: string): number | undefined {
  return SPELL_EFFECTS_GENERATED[spellId]?.shortRecoveryMs;
}

// ── Effective cooldown: one predicate ───────────────────────────────────────
/**
 * "How long until this button can be pressed again once it is spent" — the
 * fact every `>= 30 s` major-cooldown gate and every availability ledger
 * rests on. For a charge spell DB2 carries TWO numbers: the charge RECHARGE
 * (`charges.chargeCooldownSeconds`) and a short `cooldownSeconds` that only
 * spaces consecutive presses. The idiom this replaces —
 * `cooldownSeconds ?? chargeCooldownSeconds ?? 0`, inlined in eleven places —
 * answers the spacing number whenever both exist, so Zenith (16 / 90),
 * Ravager (8 / 90) and Guardian of the Forgotten Queen (6 / 240) failed every
 * 30 s gate: no enemy-CD window, no owner ledger entry. Found by the codex
 * astra review of 2026-09-18 — Zenith had just been "added" to
 * OFFENSIVE_CD_SPELL_IDS and the enemy timeline still could not see it.
 * In the merged table exactly those three observed spells flip a 30 s gate
 * (Shadow Dance 6 / 20 changes value, not gate).
 */
export function effectiveCooldownSeconds(spellId: string): number | undefined {
  const eff = spellEffectData[spellId];
  if (!eff) return undefined;
  const cd = eff.cooldownSeconds;
  const recharge = eff.charges?.chargeCooldownSeconds;
  if (cd == null && recharge == null) return undefined;
  return Math.max(cd ?? 0, recharge ?? 0);
}

// ── CC full duration: one predicate ─────────────────────────────────────────
/**
 * Oppressing Roar (Evoker), the one effect that lengthens CC in arena: aura
 * 232 "mechanic duration mod" on every enemy within 30 yd for 10 s — DB2
 * SpellEffect@12.1.0.69404 EffectBasePointsF 50 × PvpMultiplier 0.6 = **+30 %
 * in PvP** while the debuff sits on the holder. User ruling 2026-09-02:
 * "羊本身永远是6秒 除非有龙给的加持续时间的debuff".
 */
export const OPPRESSING_ROAR_SPELL_ID = "372048";
/**
 * The ids the Roar's debuff is logged under. 406971 is the same spell in DB2
 * (name, 10 s, 120 s cooldown — `spellEffectGenerated.json`) cast by an
 * Evoker whose log shows no 372048 at all; read as one id, its lengthening
 * was invisible: of the 22 Terror of the Skies stuns that still outlived
 * their labelled length on the 605-file capture, 12 sat under a 406971
 * debuff applied by the caster 1.8–2.2 s earlier, 11 of them at 1.25–1.35 ×
 * (fix-FT/scripts/t09_terrorOutlived.ts). FLAG (Game-Behaviour Rule): the
 * aura-232 rows of 406971 are not in `talentEffectInventoryGenerated.json`
 * (0 rows; 372048 has 17), so the DB2 leg for this id is its identity with
 * 372048, not its own effect rows — the corpus leg carries it, and the
 * direction is the safe one (a control cannot outlive its duration: lengthen
 * on corpus evidence). Re-check with `buffDurationScan` at a data refresh.
 */
export const OPPRESSING_ROAR_AURA_IDS: ReadonlySet<string> = new Set([
  OPPRESSING_ROAR_SPELL_ID,
  "406971",
]);
export const OPPRESSING_ROAR_PVP_CC_DURATION_MULT = 1.3;
/**
 * What the Roar covers: aura 232 is keyed by SpellMechanic, one row per
 * mechanic (`EffectMiscValue_0`) — the 17 rows of 372048 in
 * `talentEffectInventoryGenerated.json` (build 12.1.5.70391), each 50 × 0.6:
 * charm 1, disorient 2, disarm 3, fear 5, root 7, silence 9, sleep 10,
 * snare 11, stun 12, freeze 13, knockout 14, polymorph 17, banish 18, turn 23,
 * interrupt 26, daze 27, sap 30. NOT on it: horror 24 (Mortal Coil) and
 * shackle 20 — every other id typed `cc` / `roots` in SPELL_CATEGORIES has a
 * listed mechanic (114 of 117; Holy Word: Chastise has no DB2 mechanic and no
 * fixed duration). A set of mechanic ids, not spell ids, so the spell-id
 * registry does not apply; `test/ccDuration.test.ts` pins it to the inventory
 * rows instead, so a data refresh that changes them turns CI red.
 */
export const OPPRESSING_ROAR_LENGTHENED_MECHANICS: ReadonlySet<number> =
  new Set([1, 2, 3, 5, 7, 9, 10, 11, 12, 13, 14, 17, 18, 23, 26, 27, 30]);

/**
 * GH #126: Prismatic Barrier (Arcane Mage) shortens every Magic effect that
 * lands on its holder while it is up — DB2 SpellEffect row 355854 of 235450
 * (`talentEffectInventoryGenerated.json`, build 12.1.5.70391): effect 3,
 * aura 245 "mod aura duration by dispel type", misc0 1 (Magic), basePoints
 * −25 × PvpMultiplier 0.6 = **−15 % in PvP**, activation whileAura.
 * `test/ccDuration.test.ts` pins both numbers to that row, so a data refresh
 * that changes it turns CI red (the Roar's pattern: the inventory is a
 * datagen artefact, not a runtime table).
 *
 * Corpus leg (605 + wide cap-final2, Arcane mages, applications that ran
 * out on their own): the Magic CCs that landed with the barrier up ran
 * 0.83–0.87 of their length (Binding Shot 4/4, Hammer of Justice 3/3,
 * Polymorph 1/1); the non-Magic ones under it ran their full length — see
 * the entry's note in `ccFullDurationForApplication`.
 *
 * Merely a Setback 449336 (the Arcane talent 449330's aura: applied in the
 * millisecond the barrier falls to damage, 8 s) carries the identical row —
 * DB2 SpellEffect 12.1.5.70391 row 1247362: effect 3, aura 245, misc0 1,
 * −25 × 0.6. The inventory has no row for it (it is the talent's triggered
 * aura, listed only as a label target), so `test/ccDuration.test.ts` pins its
 * generated 8 s length and spell name instead. Corpus leg: the Magic effects
 * that landed with the barrier itself down yet ran 0.85 of their length
 * landed inside a Merely a Setback (one ran 3.40 of 4 s, landing 6.6 s after
 * the barrier's REMOVED). 414663 (another barrier id with the same row) has
 * zero corpus occurrences and is left out.
 */
export const PRISMATIC_BARRIER_AURA_IDS: ReadonlySet<string> = new Set([
  "235450",
  "449336",
]);
export const PRISMATIC_BARRIER_DISPEL_TYPE = "Magic";
export const PRISMATIC_BARRIER_PVP_MAGIC_DURATION_MULT = 1 - (25 * 0.6) / 100;

/**
 * 虚无魔法的实测范围。驱散类型只能筛选候选，不足以确认时长。
 * DB2 1157779 (aura 245, misc 1), 12.1.7 PvP multiplier 0.8985.
 * Per aura: require a same-source application and removal within 50 ms of
 * the modified full duration on at least two holders in two archives.
 * Exclude resync starts, refreshes, breaks, dispels, target death and
 * nearby competing modifier events. 523 qualifying endpoints across 687 archives.
 * Keep other variants at their existing duration. Vortex root 460614
 * ran 3.007 s on a holder; its 2.600 s example was broken by damage.
 */
export const NULL_MAGIC_CONFIRMED_CONTROLS: ReadonlySet<string> = new Set([
  "118", "122", "339", "605", "853",
  "5484", "6789", "8122", "30283", "31661",
  "82691", "102359", "105421", "117526", "118699",
  "157997", "179057", "217832", "233395", "255941",
  "355689", "360806", "377048", "389831", "391622",
]);

/** Blessing of Sanctuary's aura-232 stun row (311322) gives −60% (PvP ×1).
 * Confirmed later landings with the buff active: Cheap Shot 1.604s / 0.806s
 * and Terror of the Skies 1.221s / 0.604s at full / half DR. */
export const SANCTUARY_PVP_CC_DURATION_MULT = 0.4;
export const SANCTUARY_DURATION_CONFIRMED_CONTROLS: ReadonlySet<string> =
  new Set(["1833", "372245"]);

/**
 * Full, undiminished PvP duration of a CC / root aura in seconds — the fact the
 * "Xs of CC wasted" estimate in ccBreakAnalysis rests on. Reads the official
 * DB2 duration (`durationSeconds`: PvPDurationIndex when the spell has one,
 * spellEffectOverrides layered on top) and falls back to the hand
 * `SPELL_CATEGORIES[id].duration` only for ids DB2 leaves blank
 * (combo-point-scaled Kidney Shot, cast-side ids that never appear as auras).
 *
 * 2026-09-02 S2 corpus check (605 archive files, APPLIED→REMOVED lifetime mode
 * per id): of the 22 hard-CC / root ids where the hand table and DB2
 * disagreed, 21 sided with DB2 (Polymorph family 8→6, Hex 8→6, Freezing Trap
 * 8→6, Entangling Roots 8→6, Hammer of Justice 6→5, Cyclone 6→5, Blind 6→5,
 * Blinding Light 6→4, Leg Sweep 3→4, Freeze 6→8, Imprison 6→3, …); the one
 * that did not — Binding Shot 117526, DB2 2 s vs observed 3.0 s ×1084 — is
 * corrected in `CORPUS_DURATION_PATCHES` (spellEffectOverrides.ts) so this
 * accessor still has a single source. The hand durations that DB2 covers were
 * removed from SPELL_CATEGORIES the same day (pinned by
 * `test/ccFullDuration.test.ts`), so the fallback cannot silently disagree.
 */
export function ccFullDurationSeconds(spellId: string): number | undefined {
  return (
    spellEffectData[spellId]?.durationSeconds ??
    SPELL_CATEGORIES[spellId]?.duration
  );
}

// ── Kick school lockout: one predicate ──────────────────────────────────────
/**
 * Kick -> school-lockout seconds. SPELL_INTERRUPT has only an event and no
 * aura, so the length is a lookup; the interruptInstances in
 * ccTrinketAnalysis and the cannot-cast intervals (dispel "locked out" gate,
 * healing-gap free time) share this one copy.
 *
 * Source order — official first, corpus as the verification gate (user ruling
 * 2026-09-04):
 *   1. DB2 `durationSeconds` of the kick spell itself — `genSpellEffects`
 *      prefers `SpellMisc.PvPDurationIndex`, and for kicks that IS the PvP
 *      lockout (Kick 1766: PvE index 32 = 6 s, PvP index 27 = 3 s). GH #62
 *      (2026-09-02) had concluded "DB2 has no lockout field" and built the
 *      corpus scan instead; the field was there all along, the generated
 *      table already carried Kick = 3.
 *   2. corpus-observed `KICK_LOCKOUT_OBSERVED` (kickLockoutScan.ts), kept as
 *      the fallback for a kick DB2 leaves blank;
 *   3. a hand `interrupts` duration in SPELL_CATEGORIES;
 *   4. 3 s.
 *
 * Verification (2026-09-04, S2 archive every-30th = 605 files, 5,322
 * interrupt→recast pairs): official vs the observed p25 agreed within 0.5 s
 * for all 14 kicks with n ≥ 100 (max |Δ| 0.45 s, Quell); the two visible
 * disagreements were scan artifacts on the bin MODE, not the lockout —
 * Counterspell mode 6 vs official 5 (p25 = 5.04 s: a quarter of victims
 * recast before 6 s, impossible under a 6 s lockout) and Axe Toss 3.5 vs 3
 * (n = 40). `test/kickLockout.test.ts` pins |official − p25| ≤ 0.5 s for
 * every observed kick with n ≥ 100 so a DB2 refresh that breaks the
 * agreement turns CI red instead of silently changing exemptions.
 * Direction of the change: Counterspell 6 → 5 s = one second less cannot-cast
 * exemption for its victims.
 *
 * 2026-09-18 (user ruling): Counterspell back to 6 s, as an explicit override
 * duration in `SPELL_EFFECT_OVERRIDES`. The "bin artifact" reading above does
 * not survive a look at all 17 kicks side by side: every other kick has
 * p25 ≈ lockout and p50 = lockout + 0.2–0.9 s, Counterspell alone has
 * p50 = 6.10 against an official 5 — a second population at 6 s, not a late
 * bin. The test gates the ruled value against the corpus MODE instead of p25.
 *
 * The override layer lists most kicks for their COOLDOWN
 * (`e("1766", "Kick", 15)`); until pipeline T599 the whole-object spread in
 * the merge then deleted the generated `durationSeconds`, and this function
 * read the two layers field by field to get past it. The merge now restores
 * the generated duration itself (GH #123 item 12), so the merged table
 * answers the same: an override that sets a kick duration explicitly still
 * wins (that is how a DB2 error would be patched); one that is silent on
 * duration falls through to the generated official value instead of to the
 * corpus table.
 */
export function kickLockoutOfficialSeconds(
  kickSpellId: string,
): number | undefined {
  return spellEffectData[kickSpellId]?.durationSeconds;
}

export function kickLockoutSeconds(kickSpellId: string): number {
  return (
    kickLockoutOfficialSeconds(kickSpellId) ??
    KICK_LOCKOUT_OBSERVED[kickSpellId]?.lockoutSeconds ??
    SPELL_CATEGORIES[kickSpellId]?.duration ??
    3
  );
}

/**
 * Talent-conditional CC duration modifiers: applied on top of
 * `ccFullDurationSeconds` when the CASTER holds the talent
 * (`utils/ccDuration.ts` → `ccFullDurationForCaster`, ownership via
 * `talentOwnershipOf`). Hand-keyed — registered in curatedIdRegistry. Every
 * entry needs both halves of the evidence: the DB2 modifier row (aura 108
 * SPELLMOD_DURATION on the spell's class mask) AND the corpus split (casters
 * whose aura lived the extended length vs the base length, by talent).
 *
 * 2026-09-02 (GH #44 tail, ccLifetimeScan FLAG): Intimidating Shout peaked at
 * 7 s against DB2's 6 s. DB2: Resonant Voice 1243660 (Warrior class tree, node
 * 108685, all three specs) carries aura 108 +20 % duration on the shout mask.
 * S2 605-file corpus: 79 % of casters whose Intimidating Shout lived ~7 s held
 * the talent, 0 % of those at ~6 s. The two other DB2 rows on the same mask —
 * Thundering Roar 322093 (+100 %) and Warchanter 266143 (+50 %) — are not in
 * the 12.1 talent trees and never separated any caster group, so they are not
 * registered. Chaos Nova / Void Nova (the other two FLAGs) showed NO separating
 * talent and no DB2 row — left on the DB2 value, recorded in BACKLOG.
 */
export const CC_DURATION_TALENT_MODIFIERS: Record<
  string,
  ReadonlyArray<{
    talentSpellId: string;
    /** DB2 aura 108 (percent) */
    pct?: number;
    /** DB2 aura 107 (flat ms) in seconds, added before percentages */
    addSeconds?: number;
    /**
     * The base duration (a CORPUS_DURATION_PATCHES value) already includes this
     * modifier because nearly every caster holds the talent. Holders and
     * unknowns get the base; only a definite non-holder gets base − addSeconds.
     */
    includedInBase?: boolean;
    /**
     * Written on legs (a)+(b) alone — the DB2 row, its mask on the target and
     * the tooltip — with no corpus split yet, because no caster in the corpus
     * holds the talent (user ruling 2026-11-06 for Airborne Irritant). The
     * season run of `durationTalentScan.ts --candidates` (runbook §7b) prints
     * every such entry under PENDING with its verdict, so the first holders
     * that show up are measured against it.
     */
    corpusPending?: string;
    note: string;
  }>
> = {
  "2094": [
    {
      talentSpellId: "200733",
      pct: -35,
      // Corpus split (Game-Behaviour Rule leg c), T595 2026-12-08: the 105
      // archive files (08-13..09-05) with a holder COMBATANT_INFO tuple or a
      // 427773 row — 81 files, 231 holder caster-rounds. Holder Blind 2094,
      // APPLIED → REMOVED with no BROKEN: 330 lifetimes, 172 at 3.25 ± 0.25 s,
      // 0 above 3.5 s (max 3.41 s); non-holders 47, 24 at 5.0 ± 0.25 s. Raw
      // rows and the parser + talentModifierOwnershipOf path agree row for
      // row (882 lifetimes, all paired). T76's 5.3–8 s holder tail is not in
      // these rows: no Blind of any caster lasts past 5.03 s. The 605, 1215
      // and wide-728 corpora hold no holder. `corpusPending` dropped.
      note: "Airborne Irritant (Rogue class node 90741, entry 117740, single rank) — DB2 row 1102512: aura 108 SPELLMOD_DURATION −70 % × PvpMultiplier 0.5 = −35 % on the Blind mask (2094, 427773); tooltip 「Blind has $s1% reduced cooldown, $s2% reduced duration, and applies to all nearby enemies」. 5 s → 3.25 s. User ruling 2026-11-05: a control shortened by the caster's talent is priced at the shortened length; 2026-11-06: add it on DB2 + tooltip alone (GH #123).",
    },
  ],
  "427773": [
    {
      talentSpellId: "200733",
      pct: -35,
      // The second Blind id on the same DB2 row (DB2 5 s; the nearby-enemy
      // copies). T595, the same 105 archive files: 394 holder lifetimes with
      // no BROKEN, 87 at 3.25 ± 0.25 s, 0 above 3.5 s (max 3.32 s).
      // `corpusPending` dropped with 2094's.
      note: "Airborne Irritant (Rogue class node 90741, entry 117740, single rank) — DB2 row 1102512: aura 108 SPELLMOD_DURATION −70 % × PvpMultiplier 0.5 = −35 % on the Blind mask (2094, 427773); tooltip 「Blind has $s1% reduced cooldown, $s2% reduced duration, and applies to all nearby enemies」. 5 s → 3.25 s. User ruling 2026-11-05: a control shortened by the caster's talent is priced at the shortened length; 2026-11-06: add it on DB2 + tooltip alone (GH #123).",
    },
  ],
  "117526": [
    {
      talentSpellId: "459460",
      addSeconds: 1,
      includedInBase: true,
      note: "Tar-Coated Bindings — Binding Shot stun +1 s, taken by ~91 % of Hunters; durationTalentScan (GH #96 M6, rule predeclared a76aabda) over 1/3 of the full new-season archive (21,101 files): holders 3,790 of 4,818 cells at 3.0 s, non-holders 410 of 473 at 2.0 s = DB2 2 s. The corpus patch keeps 3 s as the typical value; a definite non-holder is priced at 2 s.",
    },
  ],
  "132168": [
    {
      talentSpellId: "429639",
      addSeconds: 1,
      note: "Boneshaker — DB2 aura 107 +1000 ms on Shockwave (46968 / stun aura 132168), Warrior hero tree for Arms and Protection (choice node, maxRanks 1); durationTalentScan (GH #96 M5, rule predeclared a76aabda), S2 archive every 5: 3,627 files / 7,387 rounds: 76 of 97 holder cells at 3.0 s against 891 of 1,065 non-holder cells at 2.0 s; 2 + 1 = 3.",
    },
  ],
  "122": [
    {
      talentSpellId: "343183",
      addSeconds: 2,
      note: "Improved Frost Nova — tooltip 「冰霜新星的持续时间延长${$s1/1000}秒」 = +2 s (talentDurationTooltipsGenerated, GH #155); talentDurationVerify on 605 files: holders' full-run Frost Novas 60 at 8 s / 5 at 6 s, non-holders 1,155 at 6 s / 0 at 8 s. User ruling 2026-10-21: a control lengthened by the caster's talent is priced at that length (the official-duration rule stays for everything else)",
    },
  ],
  "5246": [
    {
      talentSpellId: "1243660",
      pct: 20,
      note: "Resonant Voice — DB2 aura 108 +20 % on the Warrior shout mask; S2 corpus 79 % of ~7 s casters vs 0 % of ~6 s casters",
    },
  ],
};

// 展开视界的复制盾沿用戒律的永恒屏障时长。神圣祷言触发的 1246768
// 虽在同一掩码里，但施法者不能选择这项戒律天赋。
const eternalBarrierDuration = {
  talentSpellId: "238135",
  specs: ["256"],
  untalentedBaseSeconds: 15,
  addSeconds: 5,
  note: "Eternal Barrier (T76, GH #123) — DB2 369065, aura 107, +5000 ms, PvP multiplier 1. Class mask word 0 bit 1 covers Power Word: Shield (17, priced by TOOLTIP_DURATION_ROWS), Void Shield 1253593 and both Unfolding Vision copies. The 605-file scan saw 334 clean Void Shields last 20 s. The 12.1.7 replay also shows copies lasting 20.012 and 20.090 s with positive absorption remaining and no refresh. Only the missing-end estimate changes.",
};

// 强化锁喉的光环与免冷却共用同一个基础时长和逐级增量。
export const improvedGarroteDuration = {
  talentSpellId: "108208",
  untalentedBaseSeconds: 6,
  addSeconds: 3,
  note: "Subterfuge — 71319 effect 322830, duration label 2890 includes 392401. Ranks 1/2 add 3/6 s. The observed 12 s plateau is rank 2, not the base.",
};

/**
 * Talent-conditional duration modifiers for NON-CC buffs — the buff/CD twin of
 * `CC_DURATION_TALENT_MODIFIERS`, applied by `utils/buffDuration.ts` →
 * `buffFullDurationForCaster`. Same evidence bar as the CC table: every entry
 * needs the DB2 modifier row (aura 107 SPELL_AURA_ADD_FLAT_MODIFIER or 108
 * ADD_PCT_MODIFIER with EffectMiscValue_0 = 1 = SPELLMOD_DURATION) AND a
 * corpus split of casters at the extended vs the base lifetime — plus, here,
 * the two must RECONCILE ARITHMETICALLY (base + modifier === the observed
 * plateau). Values are PER RANK: the DB2 row carries one rank's worth, so
 * `talentRankOf` multiplies it.
 *
 * Why it exists (2026-09-06): `spellEffectGenerated.json` stores the DB2 base
 * (PvP-duration-aware) duration and nothing consumed a talent layer, so
 * `extractOwnerCDBuffExpiry` computed `cast + base` for buffs the game runs
 * longer. Measured on the local 227-file / 23 GB log archive by pairing each
 * SPELL_AURA_APPLIED with its SPELL_AURA_REMOVED (refresh in between = the
 * sample is discarded), then taking each (match, caster) cell's modal
 * lifetime: the official value was essentially ABSENT from the corpus —
 * Barkskin's 8 s appeared in 2 of 280 caster-cells, Guardian Spirit's 10 s in
 * 1 of 142. A per-player split alone cannot see a talent this popular (there
 * is no control group), which is why the DB2 half of the evidence is what
 * identified the cause; a flat correction would have been wrong.
 *
 * Entries below reconcile exactly. DB2 rows read from the locally cached
 * SpellEffect 12.1.0.69404.
 *
 * THE MASK CHECK IS NOT OPTIONAL. A first pass that only required "a talent
 * with a SPELLMOD_DURATION row, held by ~all of the long group, whose value
 * makes the arithmetic work" produced 23 candidates and most were nonsense —
 * Tiger's Fury attributed to Improved Barkskin, Argus Domination to Demon
 * Skin — because a talent held by ~100 % of a class carries no discriminating
 * power and a free-floating base value can absorb any modifier. Constraining
 * the base to the table's own value cut it to 12; requiring
 * `SpellClassOptions.SpellClassMask` (fetched at the same build) to actually
 * cover the target spell cut it to 10, killing exactly the two the reviewer
 * had flagged by eye (Improved Garrote ← Razor Wire, and Way of the Crane
 * ← Thunder Focus Tea — a BASELINE ability every Mistweaver has, so its
 * "100 % of the long group holds it" meant nothing). The four pre-existing
 * entries were run through the same mask check as a negative control and all
 * four pass.
 *
 * Note the two shapes of `untalentedBaseSeconds` vs what `spellEffectData`
 * answers with no caster: for Barkskin / Guardian Spirit / Time Dilation the
 * table value is the TALENTED one (see above), while for every entry added on
 * 2026-09-06 the table value IS the untalented base, so those change nothing
 * for a caster-less caller. None of the ten is in `classMetadata`, so none
 * reaches `extractOwnerCDBuffExpiry` today: they are exact facts waiting for
 * their consumers to become caster-aware, not a live output change.
 *
 * RANKS ARE NOT UNIFORM IN DB2, AND THE TABLE CANNOT ASSUME THEY ARE.
 * `addSeconds`/`pct` are stated PER RANK and multiplied by `talentRankOf`,
 * which is right for Timeless Magic (the corpus separates Time Dilation at
 * 0 / 1 / 2 ranks: 8.0 / 9.0 / 10.5 s) and for Pain and Suffering — and WRONG
 * for Divine Wrath, Extended Flight and Rampaging Berserker, whose DB2 value
 * turns out to be the TOTAL at max rank (2 ranks buy +4 s, +4 s and +50 %
 * respectively, not double that). All three were registered per-rank on
 * 2026-09-07 and were wrong by a factor of two within the hour, caught only by
 * going back and reading the ranks out of the loadouts instead of inferring
 * them from the arithmetic. So: READ THE RANK FROM COMBATANT_INFO, never
 * infer it, and record the observed rank in the note. `buffDuration.test.ts`
 * pins every multi-rank entry at the rank the corpus actually shows.
 *
 * TWO SEARCH GAPS, both found by a user question on 2026-09-07 ("did you
 * actually read all the talents?") — the sweep above answers "which talent
 * LENGTHENS this spell", and that question is too narrow twice over:
 *
 *  1. A talent can PRODUCE the spell instead of lengthening it. Ascendance
 *     114052 was written off as "6 s observed vs DB2 15 s, a base-value
 *     problem" until the cast/application ratio was checked: 18 casts against
 *     1,684 applications. It is a Deeply Rooted Elements proc, and the proc
 *     carries its own duration — a mechanism no SPELLMOD_DURATION scan can
 *     see. `replaceSeconds` exists for this shape. Standing check before
 *     calling a duration mismatch unexplained: COUNT THE CASTS.
 *  2. Requiring the short group to NOT hold the talent silently discards
 *     every universally-taken talent. That filter is what hid Hover ←
 *     Extended Flight (6 + 4 = 10) and Recklessness ← Rampaging Berserker
 *     (DB2 12 × 1.5 = 18 — the hand override's 16 was ALSO wrong, so the
 *     arithmetic was being run against the wrong base). Ask DB2 first —
 *     "which modifiers' class masks can legally reach this spell" is a
 *     complete, small list — and use the corpus to choose among them, not to
 *     nominate them.
 *
 * That second query also closed Avenging Wrath's Holy half: 31884 is covered
 * by TWO +25 % rows (the talent 53376 and the spec passive 171648), so Holy
 * runs 20 × 1.5 = 30 s (42/42 caster-cells) while Retribution gets Divine
 * Wrath's +4 s (24 s, 72/74). It is still unregistered only because 171648 is
 * not in any talent tree, so `talentOwnershipOf` would answer "yes" for a
 * Retribution paladin too and double-count — the entry needs spec gating this
 * table does not have yet.
 *
 * NOT registered, evidence incomplete (do not add without closing the gap):
 *  · Shadow Blades 121471 (18 s in 65 of 75 cells) — NO talent with a
 *    SPELLMOD_DURATION row separates the groups at all (best +3 pp).
 *    RESOLVED 2026-09-22: cast copies run the DB2 16 s (176/187); the 18 s
 *    did not reproduce and the hand override 20 was the stale value → 16.
 *  · Survival of the Fittest 264735 for MARKSMANSHIP only — 108 caster-cells
 *    at 3.0 s that hold Lone Survivor 99 % and are plainly unaffected by it,
 *    against 6 s for the other two specs. Registered for BM/Survival, left
 *    alone for MM: the spec's own base is what disagrees, not a talent.
 *    RESOLVED 2026-09-22: not a spec base — a second producer (Smoke Screen:
 *    Exhilaration grants 3 s of it). Cast copies are 8 s for every spec.
 *  · Rallying Cry 97463's second tier — 29 caster-cells at 15.5 s that hold
 *    Battlefield Commander like the 13 s group does; no second modifier
 *    reaches the spell. Priced at 13 s, which is still nearer than 10.
 *  · Improved Garrote 392401 (6 → 12 s) and Way of the Crane 451084
 *    (10 → 5 s) — the arithmetic worked (Razor Wire +6000 ms; Thunder Focus
 *    Tea −50 %) and both talents were held by ~100 % of the group, but
 *    neither modifier's class mask covers the spell. Rejected BY the mask
 *    check, kept here as the worked example of why it exists.
 * Everything still open from this round is tracked in GH #65 (empower-scaled
 * durations, Marksmanship's Survival of the Fittest, Shadow Blades, the 34
 * weak-evidence ids, and the GAP list's shorter-direction cases). The
 * 2026-09-22 re-run on 2,111 files (GH #65 item 4) closed three of the
 * weak-evidence ids as talent modifiers (Mist Wrap, Anti-Magic Barrier,
 * Maneuverability — registered at the bottom of the table) and left 15
 * LONGER-direction ids still under the bar: Rip / Rupture (combo-point
 * scaled, DB2 4 s is the 0-point base — the same shape as empower), the
 * Evoker breaths, Corruption, Garrote, Rejuvenation, the Eclipses …
 * Recklessness' 24 s tier is Rampaging Berserker's TIERED node (maxRanks 4:
 * 12 × 2 = 24) and is a rank-reading question, not rot.
 *
 * NOT registered, continued:
 *  · The other 76 of the 88 durations that disagree with the corpus: no
 *    talent with a SPELLMOD_DURATION row reconciles them at all (Rip,
 *    Rejuvenation, Hover, Divine Steed, Avenging Crusader, Recklessness …).
 *    Whatever moves those is not a talent duration modifier, so they are not
 *    this table's problem — do not force them in.
 *    ── CORRECTION 2026-09-22: that "no talent" verdict was reached against
 *    the CLASS-MASK SpellMods only (aura 107/108). SpellMods keyed by
 *    SpellLabel (aura 218 pct / 219 flat) are a second, equally official
 *    encoding — the M6 inventory (`talentEffectInventoryGenerated.json`,
 *    2026-09-14) resolves 54 duration rows of that kind, and the 09-13
 *    catalog's `modsRaw` never listed them. Rejuvenation IS explained
 *    (Lingering Healing, registered below); so were 7 of the 20 "no talent
 *    explains" corpus patches of 2026-09-07. The user's question that found
 *    it: "did you actually read the talent description?" — the tooltip
 *    stated every one of them in one line. Standing rule: leg (a)+(b) of the
 *    evidence is answered from the INVENTORY (both encodings), never from
 *    the catalog's mask-only list; `durationCandidatesFromInventory.ts` +
 *    `durationTalentScan --candidates` is the re-runnable path.
 */
export const BUFF_DURATION_TALENT_MODIFIERS: Record<
  string,
  ReadonlyArray<{
    /**
     * The talent that carries the modifier. Omitted only by a pure
     * `specBaseSeconds` row, which states a spec's own duration and gates on
     * nothing else.
     */
    talentSpellId?: string;
    /**
     * This spec's own untamented base, replacing `untalentedBaseSeconds` when
     * the spec gate matches — for spells whose DB2 duration is right for
     * nobody because each spec runs its own number. Divine Steed is the worked
     * example: DB2 says 3 s, Retribution runs 6 s and Holy/Protection 5 s with
     * NO talent held by either group (254 and 162 caster-cells at 0 %), and
     * Unrelenting Charger's +2 s then lands on top of the Retribution 6 to
     * give the third observed tier at 8 s (11 cells, 91 % holding). Composes
     * with talent rows; `replaceSeconds` does not.
     */
    specBaseSeconds?: number;
    /** The DB2 passive a `specBaseSeconds` row is read from (Balance's
     * Moonfire 326646), when there is one: so the tools that list unpriced
     * (aura, talent) pairs know the pair is carried
     * (`durationPairCarriedBy`; codex 85-tk-L8-T290-1 #10). Not a gate. */
    specPassiveSpellId?: string;
    /** The row's length holds against PLAYERS only — on any other unit the
     * aura is permanent (Absolute Corruption: `is now permanent … Duration
     * reduced to N sec against players`). The model has no target type: a
     * reader that prices an application on a pet or a totem asks
     * `durationHoldsOnPlayersOnly` first (scan5/t290; codex
     * 85-tk-L8-T290-1 #4: a Felhunter's Corruption ticking at 25.9 s). */
    playerTargetsOnly?: true;
    /**
     * Restrict this modifier to these specs (`CombatUnitSpec` values). Needed
     * whenever a spell is shared by specs that modify it differently:
     * Avenging Wrath is Sanctified Wrath ×1.5 for Holy and Divine Wrath +4 s
     * for Retribution, and without the gate the Holy entry short-circuits a
     * Retribution caster on its rank-0 path before Divine Wrath is reached.
     * Omit when the modifier applies wherever the talent can be taken.
     */
    specs?: readonly string[];
    /**
     * The buff's duration with NONE of these talents — the DB2 value, which is
     * NOT always what `spellEffectData[id].durationSeconds` answers. That
     * accessor has no caster and therefore cannot know the rank, so for these
     * ids it deliberately keeps the value a TYPICAL caster gets (Barkskin 12,
     * not 8: ~100 % of the corpus's 280 caster-cells hold Improved Barkskin,
     * so the base would be wrong far more often than the talented value is).
     * The talent layer must start from this number instead, or it would add
     * the talent a second time. Pinned by `test/buffDuration.test.ts`.
     */
    untalentedBaseSeconds: number;
    /**
     * Absolute duration when the caster holds the talent — for the case where
     * the talent does not LENGTHEN the spell but PRODUCES it: a proc whose
     * trigger carries its own duration, so the spell's own DB2 duration
     * describes only the (rare) hard-cast version. Mutually exclusive with
     * `addSeconds`/`pct`; the aura-107/108 evidence rule does not apply to
     * these entries, which need the proc evidence instead (cast count vs
     * application count, and the trigger's own DB2 value).
     */
    replaceSeconds?: number;
    /** The row applies only to a caster who holds this talent as well (a
     * definite "no" skips it): Fire Breath's +4 s shows only on holders of
     * both Deep Exhalation and Blast Furnace (GH #183). */
    alsoRequiresTalentId?: string;
    /** Applies only when the application names its caster as the recipient. */
    selfOnly?: true;
    /** An unreadable rank of this talent leaves the row out and the rows
     * after it still price — the length the spell had before the row was
     * added — instead of falling back to the typical value (which would
     * throw away a reduction the caster is known to hold: Hatefury Rituals
     * behind Scalding Flames, codex 85-tk-L6-T474-1 #1). */
    unreadSkips?: true;
    /** Include the row and its base only for a uniquely recorded passive
     * purchase with a valid rank. Other casters keep the existing estimate. */
    requiresRecordedRank?: true;
    /** Seconds added per rank. Usually DB2 aura 107, EffectBasePointsF in ms. */
    addSeconds?: number;
    /** Percent added per rank (DB2 aura 108). Applied AFTER `addSeconds`. */
    pct?: number;
    note: string;
  }>
> = {
  "22812": [
    {
      talentSpellId: "327993",
      untalentedBaseSeconds: 8,
      addSeconds: 4,
      note: "Improved Barkskin — DB2 aura 107 +4000 ms, Druid class tree (all 4 specs), maxRanks 1; corpus 12.0 s in 278 caster-cells (Resto 104 / Feral 91 / Balance 83) holding it 100 % vs 0 % of the 2 cells at 8.0 s; 8 + 4 = 12",
    },
  ],
  "1253593": [eternalBarrierDuration],
  "1300008": [eternalBarrierDuration],
  "1300009": [eternalBarrierDuration],
  // 12.1.7，按施法者专精与已选等级修正标称时长。下列样本按
  // 独立应用→移除计数（约 ±0.2 s），不把提前消耗或取消视为自然结束。
  "1276767": [
    {
      talentSpellId: "1276748",
      specs: ["266"],
      untalentedBaseSeconds: 15,
      addSeconds: 5,
      note: "暴君的献祭 — DB2 1288756 label, 299/333 near 20 s vs 37/40 at 15 s without the talent. This is the aura, separate from the summon 265187.",
    },
  ],
  "205180": [
    {
      talentSpellId: "1279521",
      specs: ["265"],
      untalentedBaseSeconds: 20,
      addSeconds: 5,
      note: "召唤黑眼 — DB2 1292021 mask, 20/23 at 25 s vs 592/665 at 20 s. The same summoned GUID dealt damage at +23.642 s.",
    },
  ],
  "118323": [
    {
      talentSpellId: "462867",
      specs: ["262"],
      untalentedBaseSeconds: 30,
      pct: 20,
      note: "原始土元素 — DB2 1173081 mask, 41/48 at 36 s vs 173/201 at 30 s. Both the summon and the owner aura use this id.",
    },
  ],
  "1160": [
    {
      talentSpellId: "1243660",
      specs: ["73"],
      untalentedBaseSeconds: 8,
      pct: 20,
      note: "挫志怒吼 — DB2 1243998 mask, 61/62 at 9.6 s vs 21/23 at 8 s. Multiple recipients, only one caster on each side.",
    },
  ],
  "13750": [
    {
      talentSpellId: "1259465",
      specs: ["260"],
      untalentedBaseSeconds: 15,
      addSeconds: 4,
      note: "冲动 — DB2 1268591 mask, 40/43 near 19 s vs 440/463 at 15 s. One holder, same caster changed talents between rounds.",
    },
  ],
  "13877": [
    {
      talentSpellId: "272026",
      specs: ["260"],
      untalentedBaseSeconds: 10,
      addSeconds: 3,
      note: "剑刃乱舞 — DB2 722597 mask, 11/13 at 13 s vs 352/382 at 10 s. Same caster switched builds. An early cancellation can end either run.",
    },
  ],
  "47585": [
    {
      talentSpellId: "453729",
      specs: ["258"],
      untalentedBaseSeconds: 6,
      addSeconds: 2,
      note: "消散 — DB2 1155736 mask, 4/7 at 8 s vs 122/186 at 6 s. Same caster on both builds, healing still logged at +7.984 s.",
    },
  ],
  "258920": [
    {
      talentSpellId: "207548",
      specs: ["581"],
      untalentedBaseSeconds: 6,
      pct: 50,
      requiresRecordedRank: true,
      note: "苦痛之焰 — DB2 306962 mask, +50% duration. One rank-one Vengeance caster across six rounds: 27/29 at 8.994–9.019 s; two runs ended with round cleanup. No rank-zero Vengeance sample.",
    },
  ],
  "132404": [
    {
      talentSpellId: "386027",
      specs: ["73"],
      untalentedBaseSeconds: 6,
      addSeconds: 1,
      requiresRecordedRank: true,
      note: "持久防御 — DB2 1019796 mask, +1 s per rank. Two rank-two Protection casters, 38 single applications within 44 ms of 8 s. Ranks zero and one use the DB2 base and rank curve.",
    },
  ],
  "454863": [
    {
      talentSpellId: "205727",
      specs: ["251", "252"],
      untalentedBaseSeconds: 5,
      pct: 20,
      note: "弱效反魔法护罩 — DB2 726022 mask, PvP 40% × 0.5. All casters selected this talent, 38/129 near 6 s, including a fully unspent shield at +6.020 s.",
    },
  ],
  "1232310": [
    {
      talentSpellId: "1244295",
      specs: ["1480"],
      untalentedBaseSeconds: 6,
      addSeconds: 1,
      note: "灵魂盛宴 — DB2 1244971 label, +1 s per rank (curve 88297). Rank 2 only in the positive sample, 4/4 at 8 s across three casters vs 45/48 at 6 s.",
    },
  ],
  "364343": [
    {
      talentSpellId: "376240",
      specs: ["1468"],
      untalentedBaseSeconds: 15,
      pct: 15,
      note: "回响 — DB2 1003142 mask, +15% per rank. Unconsumed applications at 14.997 / 17.239 / 19.494 s. A heal usually consumes it much sooner.",
    },
  ],
  "366155": [
    {
      talentSpellId: "376240",
      specs: ["1468"],
      untalentedBaseSeconds: 12,
      pct: 15,
      note: "逆转 — DB2 1003142 mask, +15% per rank. Base modes 12 / 13.8 / 15.6 s before critical heals extend the run, distinct from the copied aura 367364.",
    },
  ],
  "47788": [
    {
      talentSpellId: "440738",
      untalentedBaseSeconds: 10,
      addSeconds: 2,
      note: "Foreseen Circumstances — DB2 aura 107 +2000 ms, Priest HERO tree (Discipline + Holy), maxRanks 1; corpus 12.0 s in 141 caster-cells (Holy 138 / Disc 3) holding it 99 % vs 0 % of the 1 cell at 10.0 s; 10 + 2 = 12",
    },
  ],
  "184364": [
    {
      talentSpellId: "383468",
      untalentedBaseSeconds: 8,
      addSeconds: 3,
      note: "Invigorating Fury — DB2 aura 107 +3000 ms, Fury spec tree, maxRanks 1; corpus 11.0 s in 27 caster-cells holding it 100 % vs 0 % of the 14 cells at 8.0 s; 8 + 3 = 11",
    },
  ],
  // GH #176: Preeminence on Healing Tide Totem (see its 114052 row)
  "108280": [
    {
      talentSpellId: "462443",
      specs: ["264"], // Shaman_Restoration
      untalentedBaseSeconds: 10,
      addSeconds: 3,
      note: "Preeminence (Farseer) — DB2 aura 107 +3000 ms, mask covers Healing Tide Totem (word 3 131072); corpus, 605 files: holders' totem 13.0 s ×3, non-holders' 10.0 s in 218 of 252",
    },
  ],
  // GH #176: Catlike Reflexes on Aspect of the Cheetah's first burst
  "186257": [
    {
      talentSpellId: "1258404",
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Catlike Reflexes — DB2 aura 107 misc 1 +2000 ms, mask 0/256/0/0 covering Aspect of the Cheetah (2097152/256); tooltip 'initial burst of speed is increased by 2 sec' (the tooltip's ${$s2/1000} reads the one effect). Corpus, 605 files: holders 5.0 s ×5 (all three specs), non-holders 3.0 s in 381 of 388",
    },
  ],
  // pipeline T40 (codex 85-tk-G-T40-1 #1): the second phase, the series'
  // follow-up (`PRESS_EFFECT_CHAIN_AURAS`)
  "186258": [
    {
      talentSpellId: "1219162",
      untalentedBaseSeconds: 9,
      addSeconds: 4,
      note: "Aspect of the Fox (PvP talent) — DB2 row 1204652, aura 219 misc 1 +4000 ms, targeting 186258 by label (talentEffectInventoryGenerated: via label). Corpus, 605 files: the hunter's own second phase ran 13.0 / 13.3 s in the two press facts of a holder (3cd1a2aa 13.006 s, COMBATANT_INFO lists the talent; af88cde7 — the two `pressChainLasts` residuals of 16.0 / 16.3 s against a printed 12), 9.0 s for the other 288 press facts",
    },
  ],
  // fact11 D18: the same burst's copy on the hunter's allies (DB2 3 s)
  "356781": [
    {
      talentSpellId: "1258404",
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Catlike Reflexes — the same DB2 row (1267050, aura 107 misc 1 +2000 ms, mask 0/256/0/0) covers 356781 too (talentEffectInventoryGenerated: via mask); 5b8e0ac4: a holder's allies' copies ran 5.0 s at both presses (54.595–59.599, 100.546–105.566), the `[PRESS]` line read this copy at the untalented 3 s",
    },
  ],
  "114052": [
    {
      talentSpellId: "378270",
      untalentedBaseSeconds: 15,
      replaceSeconds: 6,
      note: "Deeply Rooted Elements — NOT a duration modifier: the Restoration Shaman capstone PROCS Ascendance, and the proc carries its own length, so the spell's DB2 15 s (SpellMisc DurationIndex 8, no PvP variant) describes only the hard cast. Corpus: 1,684 aura applications against 18 casts of 114052, i.e. ~99 % are procs; 1,614 of 1,667 proc lifetimes are exactly 6.0 s; 162 of 162 caster-cells hold the talent. DRE's own DB2 effects carry dummy base points 6000 / 11.6 / 6 / 7 — the 6 is Restoration's (Enhancement 114051 is a normal cast, 672 casts vs 695 applications, 15.0 s, and stays on the base value).",
    },
    {
      talentSpellId: "462443",
      specs: ["264"], // Shaman_Restoration
      untalentedBaseSeconds: 15,
      addSeconds: 3,
      note: "Preeminence (Farseer, GH #176) — DB2 aura 107 misc 1 +3000 ms, class-mask word 3 131136 covering Ascendance (64) and Healing Tide Totem (131072); tooltip: 'while Ascendance or Healing Tide Totem is active … their durations are increased by 3 sec'. Corpus, 605 files: a PRESSED Ascendance by a holder lived 18.0 s ×2, a non-holder's 15.7 s ×1. Reached only by a press (`pressed`): the Deeply Rooted Elements row above returns the proc's 6 s first. Elemental's Ascendance (cast 114050, aura 1219480) is priced on its own rows below (T568)",
    },
  ],
  // pipeline T568 (GH #179.11): Preeminence on Elemental's Ascendance --
  // the same DB2 row as the 114052 entry above; the cast and its aura
  "114050": [
    {
      talentSpellId: "462443",
      specs: ["262"], // Shaman_Elemental
      untalentedBaseSeconds: 15,
      addSeconds: 3,
      note: "Preeminence (Farseer, GH #179.11) -- the 114052 entry's DB2 row 1172232 (aura 107 misc 1 +3000 ms, class-mask word 3 131136; talentEffectInventoryGenerated: 114050 and 1219480 via mask), Elemental's node 103640 entry 128224, single rank. Corpus, per-application lives of 1219480 ended in play (not at the owner's death, >= 1 s before the round end): 605 + 1215 (the 68 files with the aura), non-holders 307 of 311 at 15.0 s (605 121 of 123, 1215 186 of 188; the rest are re-stated tails such as ea013a89 r3) and none at 17.5 s or more, holders 1 of 1 at 18.0 s; #179's 2026-12-07 download set, holders 13 of 14 near 18 s, non-holders 0 of 9. 15 + 3 = 18. No other duration modifier covers either id (inventory: First Ascendant and 384444 are cooldown rows)",
    },
  ],
  "1219480": [
    {
      talentSpellId: "462443",
      specs: ["262"], // Shaman_Elemental
      untalentedBaseSeconds: 15,
      addSeconds: 3,
      note: "Preeminence (Farseer, GH #179.11) -- the 114052 entry's DB2 row 1172232 (aura 107 misc 1 +3000 ms, class-mask word 3 131136; talentEffectInventoryGenerated: 114050 and 1219480 via mask), Elemental's node 103640 entry 128224, single rank. Corpus, per-application lives of 1219480 ended in play (not at the owner's death, >= 1 s before the round end): 605 + 1215 (the 68 files with the aura), non-holders 307 of 311 at 15.0 s (605 121 of 123, 1215 186 of 188; the rest are re-stated tails such as ea013a89 r3) and none at 17.5 s or more, holders 1 of 1 at 18.0 s; #179's 2026-12-07 download set, holders 13 of 14 near 18 s, non-holders 0 of 9. 15 + 3 = 18. No other duration modifier covers either id (inventory: First Ascendant and 384444 are cooldown rows) (the aura Elemental's 114050 press puts up, `offensiveAuraOccurrences` twin)",
    },
  ],
  "31884": [
    {
      talentSpellId: "53376",
      specs: ["65"], // Paladin_Holy
      untalentedBaseSeconds: 20,
      pct: 50,
      note: "Sanctified Wrath — DB2 puts +25 % on the talent itself (53376) AND +25 % on the spec passive 171648, BOTH masks covering Avenging Wrath, so the talent is worth +50 % here; corpus agrees exactly: 42 of 42 caster-cells at 30.0 s hold it and 0 of the 4 at 20.0 s do (20 × 1.5 = 30)",
    },
    {
      talentSpellId: "406872",
      specs: ["70"], // Paladin_Retribution
      untalentedBaseSeconds: 20,
      addSeconds: 2,
      note: "Divine Wrath — DB2 aura 107 +4000 ms per rank, Paladin/Retribution (maxRanks 2), mask covers the spell; corpus 72 of 74 caster-cells at 24.0 s hold it AT RANK 2 vs 0 % of the Holy 30 s group, so two ranks buy +4 s in TOTAL (20 + 2×2 = 24). DB2 states 4000 ms and it is NOT per rank here — unlike Timeless Magic, which the corpus separates cleanly at 0 / 1 / 2 ranks (8.0 / 9.0 / 10.5). Rank 1 is unobserved and priced at +2 s",
    },
    {
      talentSpellId: "1241511",
      specs: ["65"], // Paladin_Holy
      untalentedBaseSeconds: 20,
      addSeconds: -4,
      note: "Call of the Righteous (2 ranks; T89) — tooltip: \"Avenging Wrath's cooldown is reduced … but its duration is reduced by N sec. Avenging Crusader's … duration is reduced by N sec\"; DB2 1241511 aura 107 misc 1 rows −5000 (mask word 1 256) and −3000 (word 3 64). Ranks from COMBATANT_INFO; the reduction comes off BEFORE Sanctified Wrath's ×1.5. Corpus (605 files + 1 wide file, text pass over every cast-backed run): Avenging Wrath rank 2 = 18.0 s (2 casters, 11 runs; (20 − 8) × 1.5), rank 1 = 24.0 s (1 run; (20 − 4) × 1.5), rank 1 without Sanctified Wrath = 16.0 s (1 run); Avenging Crusader rank 1 = 18.75 s (15 runs; (15 − 2.5) × 1.5), rank 2 = 15.0 s (1 run; (15 − 5) × 1.5). FLAG — the per-rank numbers are the corpus's, not the DB2 points: they reconcile only as −(5 + 3) s at max rank for Avenging Wrath and −5 s for Avenging Crusader (halved at rank 1, like the cooldown half's valueByRank), which is not what the two masks say. Downward from the untalented reading, with the tooltip as the mechanism.",
    },
  ],
  "216331": [
    {
      talentSpellId: "53376",
      specs: ["65"], // Paladin_Holy
      untalentedBaseSeconds: 15,
      pct: 50,
      note: "Sanctified Wrath — corpus is unambiguous and matches Avenging Wrath's ×1.5 exactly: 102 of 102 caster-cells at 22.5 s hold it, the 15 s group 2 of 5 (15 × 1.5 = 22.5). DB2 only accounts for HALF of it here — 216331's class mask is 0/0/0/64 and the second +25 % row (171648) carries 0/256/0/0, so only the talent's own +25 % legally reaches it. Mechanism (user-supplied research, 2026-10-21): Patch 12.0.0 notes — 'Sanctified Wrath … now increases the duration of Avenging Wrath by 50% (was 25%)', and its Holy text names Avenging Crusader too ($?c1 branch of 53376); the client's effect row still carries 25 (Wowhead's spell details show the same), so the +50 % is the live server value, not a second talent. Do not look for another +25 % row.",
    },
    {
      talentSpellId: "1241511",
      specs: ["65"], // Paladin_Holy
      untalentedBaseSeconds: 15,
      addSeconds: -2.5,
      note: "Call of the Righteous (2 ranks; T89) — tooltip: \"Avenging Wrath's cooldown is reduced … but its duration is reduced by N sec. Avenging Crusader's … duration is reduced by N sec\"; DB2 1241511 aura 107 misc 1 rows −5000 (mask word 1 256) and −3000 (word 3 64). Ranks from COMBATANT_INFO; the reduction comes off BEFORE Sanctified Wrath's ×1.5. Corpus (605 files + 1 wide file, text pass over every cast-backed run): Avenging Wrath rank 2 = 18.0 s (2 casters, 11 runs; (20 − 8) × 1.5), rank 1 = 24.0 s (1 run; (20 − 4) × 1.5), rank 1 without Sanctified Wrath = 16.0 s (1 run); Avenging Crusader rank 1 = 18.75 s (15 runs; (15 − 2.5) × 1.5), rank 2 = 15.0 s (1 run; (15 − 5) × 1.5). FLAG — the per-rank numbers are the corpus's, not the DB2 points: they reconcile only as −(5 + 3) s at max rank for Avenging Wrath and −5 s for Avenging Crusader (halved at rank 1, like the cooldown half's valueByRank), which is not what the two masks say. Downward from the untalented reading, with the tooltip as the mechanism.",
    },
  ],
  "358267": [
    {
      talentSpellId: "375517",
      untalentedBaseSeconds: 6,
      addSeconds: 2,
      note: "Extended Flight — DB2 aura 107 +4000 ms per rank, Evoker class tree (maxRanks 2), mask covers the spell; corpus 219 caster-cells at 10.0 s hold it AT RANK 2, so two ranks buy +4 s in TOTAL (6 + 2×2 = 10); DB2 states 4000 ms and it is not per rank here either. No untalented control group at all — the same shape as Improved Barkskin. Open: 6 Augmentation cells sit at 10.5 s.",
    },
  ],
  "1719": [
    {
      talentSpellId: "1269310",
      specs: ["72"], // Warrior_Fury
      untalentedBaseSeconds: 12,
      pct: 50,
      note: "Rampaging Berserker — DB2 aura 108 +50 %, Warrior/Fury spec tree (tiered node 110412, entry 137002, maxRanks 1), mask covers the spell; corpus 59 of 89 caster-cells at 18.0 s hold it at rank 1 (12 × (1 + 0.50×1) = 18). DB2 states 50 % and it is rank 1; the earlier 25 % was compensating for talentRankOf overreading rank 2 across unsegmented tiered nodes (GH #102). The 20–24 s tier is the Fury 12.1 2-piece set bonus 1296645 (Raging Blow / Crushing Blow while it is up: +2 s per landed press, up to 6 s), read from the gear COMBATANT_INFO lists and priced press by press: `SET_BONUS_PER_EVENT_DURATIONS` (classSetBonuses.ts, GH #175). The 5 s tier is Enduring Rage (411764 PvP talent proc); KNOWN RESIDUAL: pressed runs ending at the priced length plus 5 s multiples — 49 of 189 runs of Enduring Rage holders (+5 s 37, +10 s 10, +15 s 2; none carries a REFRESH row) and 0 of 91 non-holder runs on the 605, holders read from the PvP talent (T56, GH #218 12.2): the proc landing on a running Recklessness. The number of procs inside a run is not in the log before the aura's own REMOVED; not priced.",
    },
  ],
  // ── 2026-09-23 (GH #65 item 1): talent layers on the CAST-PARAMETER auras.
  // Their base comes from `CAST_PARAM_DURATIONS` (empower level / combo points)
  // when the producing cast is readable; `untalentedBaseSeconds` is the
  // no-caster value (DB2's placeholder) so the no-caster path is unchanged.
  "1079": [
    {
      talentSpellId: "400320",
      specs: ["103"], // Druid_Feral
      untalentedBaseSeconds: 4,
      pct: -20,
      note: "Circle of Life and Death on Rip — DB2 aura 108 −20 %, Feral (maxRanks 1), mask covers Rip; on the combo-point base: CP5 19.0 s ×105 = 24 × 0.8 (castParamDurationScan, 2026-09-23).",
    },
    {
      talentSpellId: "391978",
      specs: ["103"],
      untalentedBaseSeconds: 4,
      pct: 25,
      note: "Veinripper — DB2 aura 108 +25 %, Feral choice node (maxRanks 1), mask covers Rip; holders 48/50 at 24.0 s = 24 × 0.8 × 1.25 with Circle of Life and Death — the pair MULTIPLIES (additive would be 25.2), non-holders 13/20 at 19.",
    },
  ],
  "32645": [
    {
      talentSpellId: "1298812",
      untalentedBaseSeconds: 0,
      addSeconds: -2,
      note: "Unstable Toxin — REDUCTION with mechanism: DB2 aura 107 −2000 ms, Assassination (maxRanks 1), mask covers Envenom; on the combo-point base: CP7 5.0 s ×111 = 7 − 2, holders 34/37 at 5 vs non-holders 110/132 at 7 (inventory scan, 2026-09-22). untalentedBaseSeconds 0: DB2 carries no Envenom duration, the base is always the combo-point formula.",
    },
  ],
  "355941": [
    {
      talentSpellId: "1264321",
      untalentedBaseSeconds: 2,
      addSeconds: 6,
      note: "Deep Exhalation — DB2 aura 107 +6000 ms, Evoker HERO tree Flameshaper (Devastation + Preservation, maxRanks 1), mask covers Dream Breath; on the empower base: L1 22.0 s ×257 = 16 + 6 (castParamDurationScan); holders 23/44 at 22 on the pooled inventory scan, the rest at other levels.",
    },
  ],
  // GH #183: Fire Breath's DoT, on the empower base (castParamDurations)
  "357209": [
    {
      talentSpellId: "1264321",
      alsoRequiresTalentId: "375510",
      specs: ["1467", "1468"],
      untalentedBaseSeconds: 2,
      addSeconds: 4,
      note: "Deep Exhalation + Blast Furnace — both tooltips read 「Fire Breath's damage over time lasts $s1 sec longer」 with effect 0 a dummy (aura 4) of 4, no class mask: a scripted +4 s. Corpus (89 files of the 605 set with an Evoker [PRESS] fault, lives that ran out, on the empower base 30 − 6 × level): holders of BOTH 34 lives at base + 4 (6 Devastation, 28 Preservation) and 10 at base; holders of only one 592 at base and 0 at + 4 (Blast Furnace alone 387, Deep Exhalation alone 205). The pair is what the log shows; why one alone adds nothing is not known. Closes the 28 s L1 tier castParamDurations left open.",
    },
  ],
  "376788": [
    {
      talentSpellId: "1264321",
      untalentedBaseSeconds: 16,
      addSeconds: 6,
      note: "Deep Exhalation on the echo copy of Dream Breath — same row as 355941. untalentedBaseSeconds 16 = the 09-07 corpus patch (the L1 untalented value), which stays as the no-caster answer.",
    },
  ],
  "5672": [
    {
      talentSpellId: "382201",
      untalentedBaseSeconds: 15,
      addSeconds: 3,
      note: "Totemic Focus — DB2 aura 219 +3000 ms keyed by SpellLabel (Healing Stream / Tremor / Poison Cleansing / Wind Rush), Shaman class tree (maxRanks 1). Measured on the TOTEM (totemLifetimeScan: summon → the totem's own last heal, killed totems excluded, every 60th archive file, 2026-09-22): non-holders 15.0 s (111 + 38 at 14.5 of 162) = DB2, holders without Supportive Imbuements 18.0 s (1,149 + 334 at 17.5 of 1,742); 15 + 3 = 18. The 09-07 corpus patch 21.5 was these two talents together and stays as the typical value (TYPICAL_IS_TALENTED).",
    },
    {
      talentSpellId: "445033",
      untalentedBaseSeconds: 15,
      addSeconds: 3.5,
      note: "Supportive Imbuements — Totemic HERO tree (Restoration): teaches the Tidecaller's Guard imbue, 'your Healing Stream Totem lasts 3 s longer'. The extension is carried by the imbue (457481, a script dummy in DB2), so no SpellMod row exists in either encoding and the milliseconds cannot be read — the +3.5 is CORPUS-MEASURED: holders 21.5 s ×1,666 of 1,942 vs non-holders 18.0 s (Totemic Focus) / 15.0 s; 15 + 3 + 3.5 = 21.5, exactly the 09-07 patch. Same standing as Sanctified Wrath (registered on corpus evidence where DB2 only partially speaks); if a future build exposes the imbue's value, replace the 3.5 with it.",
    },
  ],
  "1267765": [
    {
      talentSpellId: "382201",
      untalentedBaseSeconds: 15,
      addSeconds: 3,
      note: "Totemic Focus on Stormstream Totem (the Restoration totem that takes Healing Stream's place) — the same DB2 aura 219 +3000 ms SpellLabel row as 5672 (talentEffectInventory candidate 382201 → 1267765). The aura is applied by the totem, so the scans saw 0 caster cells until they read a summon as its owner (T76, 2026-11-11); on the 605 since: 132 Restoration holder cells, 92 at 21.5 s and 40 at 18 s, none at 15. The flat 21.5 s corpus patch priced those 40 cells 3.5 s long; it stays as the typical value with no caster.",
    },
    {
      talentSpellId: "445033",
      untalentedBaseSeconds: 15,
      addSeconds: 3.5,
      note: "Supportive Imbuements — the same corpus-measured +3.5 s as Healing Stream 5672 (the imbue is a script dummy in DB2, see that entry): 15 + 3 + 3.5 = 21.5.",
    },
  ],
  "264735": [
    {
      talentSpellId: "388039",
      untalentedBaseSeconds: 6,
      addSeconds: 2,
      note: "Lone Survivor — DB2 aura 107 +2000 ms, Hunter class tree (maxRanks 1), mask covers the spell; every CAST copy of the buff, all three specs, runs 6 + 2 = 8: auraProducerScan (every 60th archive file, 2026-09-22) — casts of 264735 give 8.0 s for Beast Mastery 1,099/1,142, Marksmanship 320/353, Survival 273/349 (Survival's 6.0 s ×71 are non-holders). RESOLVED 2026-09-22 (GH #65 item 2): the Marksmanship 3.0 s tier this entry used to price as a 'spec base' is a SECOND PRODUCER — Smoke Screen 430709 (Dark Ranger hero talent, BM + MM): 'Exhilaration grants you 3 s of Survival of the Fittest'; Exhilaration-produced copies are 3.0 s ×50/51 on Marksmanship. That copy is not a cast of 264735, so no cast-keyed consumer prices it, and the interval cap at 8 s never cuts it (its REMOVED comes at 3). Game-Behaviour Rule 6 again — count the producers before calling a tier a base.",
    },
  ],
  "102342": [
    {
      talentSpellId: "392116",
      specs: ["105"],
      untalentedBaseSeconds: 12,
      addSeconds: 4,
      note: "Regenerative Heartwood — DB2 aura 107 +4000 ms on Ironbark, Restoration spec tree (maxRanks 1); durationTalentScan (GH #96 M5) over the FULL new-season archive (63,303 files, sharded, same predeclared rule): 56 of 56 holder cells at 16.0 s against 3,966 of 3,968 non-holder cells at 12.0 s; 12 + 4 = 16. Did not reach 20 holder cells on the every-5 slice (4).",
    },
  ],
  "288613": [
    {
      talentSpellId: "1253830",
      specs: ["254"],
      untalentedBaseSeconds: 15,
      addSeconds: 2,
      note: "Can't Miss, Won't Miss — DB2 aura 107 +2000 ms on Trueshot (effect 2; effect 3 is the Takedown row already registered), Hunter hero tree (maxRanks 1); durationTalentScan (GH #96 M5, rule predeclared a76aabda), S2 archive every 5: 3,627 files / 7,387 rounds: 58 of 58 holder cells at 17.0 s, non-holders 27 cells at 15.0 s; 15 + 2 = 17.",
    },
  ],
  "265187": [
    {
      talentSpellId: "1276748",
      specs: ["266"],
      untalentedBaseSeconds: 15,
      addSeconds: 5,
      note: "Reign of Tyranny — DB2 aura 107 +5000 ms, Demonology spec tree (maxRanks 1); durationTalentScan (GH #96 M5, rule predeclared a76aabda), S2 archive every 5: 3,627 files / 7,387 rounds: 40 of 40 holder cells at 20.0 s, non-holders 76 cells at 15.0 s; 15 + 5 = 20.",
    },
  ],
  "97463": [
    {
      talentSpellId: "424742",
      untalentedBaseSeconds: 10,
      addSeconds: 3,
      note: "Battlefield Commander — DB2 aura 107 +3000 ms, Warrior class tree (maxRanks 1), mask covers the spell; corpus 221 caster-cells at 13.0 s hold it 100 % vs 8 at 10.0 s holding it 12 % (10 + 3 = 13).",
    },
    {
      talentSpellId: "1243660",
      untalentedBaseSeconds: 10,
      pct: 20,
      note: "Resonant Voice — the 15.5 s tier buffDurationScan kept FLAGging. DB2 aura 108 +20 %, Warrior class tree (maxRanks 1), mask covers Rallying Cry as well as Intimidating Shout; corpus 29 of 29 caster-cells at 15.5 s hold it against 0 of 221 at 13.0 s, and (10 + 3) × 1.2 = 15.6. Same talent and same value as the CC table's only entry — an independent cross-check of both.",
    },
  ],
  "221883": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed's own duration is spec-dependent and the DB2 3 s matches no spec: Retribution runs 6 s (254 caster-cells, 0 % holding any reachable modifier) and Holy/Protection 5 s (162 cells, likewise 0 %). Unrelenting Charger then adds +2 s on top of the Retribution base, which is the third observed tier at 8 s (11 cells, 91 % holding it at rank 1). The eight ids are mount-model variants of one ability and every one of them is used by BOTH specs, so a flat corpus patch could only ever be right for one. The third tier buffDurationScan first FLAGged (3.5 s Retribution) turned out to be Divine Spurs — registered below, and the scan is clean on this id since.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "221885": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "221886": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "221887": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "254472": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "254474": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "254471": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant (GH #176: missing from this table, so its presses read the DB2 3 s; 605 samples run Retribution 6.0 s and Holy 5.0 s on it) — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "254473": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant (GH #176: missing from this table, so its presses read the DB2 3 s; 605 samples run Retribution 6.0 s and Holy 5.0 s on it) — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "294133": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant (GH #176: missing from this table, so its presses read the DB2 3 s; 605 samples run Retribution 6.0 s and Holy 5.0 s on it) — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "363608": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant (GH #176: missing from this table, so its presses read the DB2 3 s; 605 samples run Retribution 6.0 s and Holy 5.0 s on it) — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "453804": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant (pipeline T586: missing from this table, so once castEffectAuraGenerated listed it under 190784 its presses printed the DB2 3 s; 605 check T586-6: four Holy presses on it lived 5.0 s) — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "276111": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "276112": [
    {
      specs: ["70"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 6,
      note: "Divine Steed mount-model variant — measurement on 221883.",
    },
    {
      specs: ["65", "66"],
      untalentedBaseSeconds: 3,
      specBaseSeconds: 5,
      note: "Divine Steed — Holy/Protection run 5 s (162 caster-cells at 0 % modifier holding).",
    },
    {
      talentSpellId: "469409",
      untalentedBaseSeconds: 3,
      pct: -40,
      note: "Divine Spurs — the 3.5 s tier buffDurationScan FLAGged. DB2 aura 108 −40 %, Paladin class tree all three specs (maxRanks 1), mask covers the spell; corpus separates it 100 %/0 % on every tier that has it: Retribution 3.5 s ×3 (6 × 0.6 = 3.6), Holy 3.0 s ×2 and Protection 3.0 s ×1 (5 × 0.6 = 3.0), Protection 4.0 s ×1 with Unrelenting Charger too ((5 + 2) × 0.6 = 4.2) — and 0 % across the 254 + 162 + 11 cells of the untouched tiers. Small n per tier, but the split is exact and one-sided.",
    },
    {
      talentSpellId: "432990",
      specs: ["70", "66"],
      untalentedBaseSeconds: 3,
      addSeconds: 2,
      note: "Unrelenting Charger — DB2 aura 107 +2000 ms, Paladin hero tree (maxRanks 1), mask covers the spell; 11 caster-cells at 8.0 s hold it at rank 1 on top of the Retribution 6 s base (91 %) against 0 % of the 254 at 6.0 s.",
    },
  ],
  "454351": [
    {
      talentSpellId: "406872",
      specs: ["70"],
      untalentedBaseSeconds: 8,
      addSeconds: 2,
      note: "Divine Wrath on the Retribution-only Avenging Wrath id — corpus 225 of 226 caster-cells at 12.0 s hold it AT RANK 2 (8 + 2×2 = 12), all Retribution; same two-ranks-buy-+4 s semantics as 31884.",
    },
  ],
  "357170": [
    {
      talentSpellId: "376240",
      untalentedBaseSeconds: 8,
      pct: 15,
      note: "Timeless Magic — DB2 aura 108 +15 % PER RANK, Preservation spec tree, maxRanks 2; corpus shows all three tiers of Time Dilation: 8.0 s × 7 cells (0 ranks, talent held by 0 %), 9.0 s × 5 (rank 1 → 8 × 1.15 = 9.2), 10.5 s × 143 (rank 2 → 8 × 1.30 = 10.4, talent held by 100 %)",
    },
  ],
  "589": [
    {
      talentSpellId: "390689",
      untalentedBaseSeconds: 16,
      addSeconds: 2,
      note: "Pain and Suffering — DB2 aura 107 +2000 ms, Priest/Discipline[spec] (maxRanks 2), mask covers the spell; 61 caster-cells at 20.0 s hold it 93 %, 34 at 16.0 s hold it 0 %; 16 + 2 × 2 = 20",
    },
    {
      talentSpellId: "238558",
      specs: ["258"], // Priest_Shadow
      untalentedBaseSeconds: 16,
      addSeconds: 5,
      note: "Misery on Shadow Word: Pain — DB2 effect 1, aura 107 misc 1 (duration) +5000 ms, class mask 32768 covers 589 (inventory target via mask), maxRanks 1, rank read from COMBATANT_INFO; pipeline T290, scan5/t290 on the 605 (the 12.1.5 files have no holder): 195 holder applications, last tick past the priced length 44 at 16 s -> 19 at 21 s, ended on the priced length 0 -> 13. Upward (Game-Behaviour rule 7). OPEN: the 19 still past (1-21 s over) are FLAGged by scan5/t290 dotPastOfficial, mechanism not identified (T332)",
    },
  ],
  "262115": [
    {
      talentSpellId: "383154",
      untalentedBaseSeconds: 6,
      pct: 33,
      note: "Bloodletting — DB2 aura 108 +33 %, Warrior/Arms[spec] (maxRanks 1), mask covers the spell; 245 caster-cells at 8.0 s hold it 100 %, 63 at 6.0 s hold it 0 %; 6 × (1 + 33% × 1) = 8",
    },
  ],
  "2983": [
    {
      talentSpellId: "423683",
      untalentedBaseSeconds: 8,
      addSeconds: 4,
      note: "Featherfoot — DB2 aura 107 +4000 ms, Rogue/Assassination[class],Rogue/Outlaw[class],Rogue/Subtlety[class] (maxRanks 1), mask covers the spell; 154 caster-cells at 12.0 s hold it 100 %, 15 at 8.0 s hold it 0 %; 8 + 4 × 1 = 12",
    },
    {
      talentSpellId: "197000",
      untalentedBaseSeconds: 8,
      pct: -50,
      note: "Maneuverability — the 6.0 s tier buffDurationScan FLAGged on the 2026-09-22 re-run (13 of 301 cells). PvP talent (equipped = rank 1), DB2 aura 108 −50 %, mask covers Sprint (09-13 catalog); corpus split is exact and one-sided: 8 of 8 holder caster-cells at 6.0 s (Assassination 4 / Outlaw 3 / Subtlety 1) against 0 of 162 non-holder cells, every one of which sits at 12.0 s or 8.0 s; (8 + 4) × 0.5 = 6. A reduction, registered because it carries its mechanism (Game-Behaviour Rule 7).",
    },
  ],
  "215769": [
    {
      talentSpellId: "196707",
      untalentedBaseSeconds: 6,
      pct: 50,
      note: "Afterlife — DB2 aura 108 +50 %, Priest/Holy[spec] (maxRanks 1), mask covers the spell; 132 caster-cells at 9.0 s hold it 98 %, 2 at 6.0 s hold it 0 %; 6 × (1 + 50% × 1) = 9",
    },
  ],
  "49039": [
    {
      talentSpellId: "389682",
      untalentedBaseSeconds: 10,
      addSeconds: 2,
      note: "Unholy Endurance — DB2 aura 107 +2000 ms, Death Knight/Blood[class],Death Knight/Frost[class],Death Knight/Unholy[class] (maxRanks 1), mask covers the spell; 108 caster-cells at 12.0 s hold it 100 %, 1 at 10.0 s hold it 0 %; 10 + 2 × 1 = 12",
    },
  ],
  "217200": [
    {
      talentSpellId: "424557",
      untalentedBaseSeconds: 12,
      addSeconds: 2,
      note: "Savagery — DB2 aura 107 +2000 ms, Hunter/Beast Mastery[spec] (maxRanks 1), mask covers the spell; 114 caster-cells at 14.0 s hold it 99 %, 2 at 12.0 s hold it 0 %; 12 + 2 × 1 = 14",
    },
  ],
  "5217": [
    {
      talentSpellId: "202021",
      untalentedBaseSeconds: 10,
      addSeconds: 5,
      note: "Predator — DB2 aura 107 +5000 ms, Druid/Feral[spec] (maxRanks 1), mask covers the spell; 96 caster-cells at 15.0 s hold it 100 % (no control group in the corpus); 10 + 5 × 1 = 15",
    },
  ],
  "1250646": [
    {
      talentSpellId: "1253830",
      untalentedBaseSeconds: 8,
      addSeconds: 2,
      note: "Can't Miss, Won't Miss — DB2 aura 107 +2000 ms, Hunter/Marksmanship[hero],Hunter/Survival[hero] (maxRanks 1), mask covers the spell; 65 caster-cells at 10.0 s hold it 100 %, 13 at 8.0 s hold it 15 %; 8 + 2 × 1 = 10",
    },
  ],
  "155777": [
    {
      talentSpellId: "231040",
      untalentedBaseSeconds: 12,
      addSeconds: 3,
      note: "Lingering Healing — DB2 aura 107 +3000 ms, Druid/Balance[class],Druid/Feral[class],Druid/Guardian[class],Druid/Restoration[class] (maxRanks 1), mask covers the spell; 14 caster-cells at 15.0 s hold it 100 %, 2 at 14.0 s hold it 0 %; 12 + 3 × 1 = 15",
    },
  ],
  "367364": [
    {
      talentSpellId: "376240",
      untalentedBaseSeconds: 12,
      pct: 15,
      note: "Timeless Magic — DB2 aura 108 +15 %, Evoker/Preservation[spec] (maxRanks 2), mask covers the spell; 8 caster-cells at 15.5 s hold it 100 %, 4 at 17.5 s hold it 0 %; 12 × (1 + 15% × 2) = 15.5",
    },
  ],
  // ── 2026-09-22 batch (GH #65 item 4): the three GAP nominations of the
  // 2,111-file re-run that a DB2 duration modifier explains. Leg (a)+(b) from
  // the 09-13 talent catalog's mask-resolved target lists, leg (c) from
  // buffDurationScan --detail (holder × spec × month split, every 60th file).
  "124682": [
    {
      talentSpellId: "197900",
      untalentedBaseSeconds: 6,
      addSeconds: 1,
      note: "Mist Wrap — DB2 aura 107 +1000 ms, Monk/Mistweaver[spec] (maxRanks 1), mask covers Enveloping Mist; GAP row 2026-09-22: 7.0 s in 208 caster-cells vs the DB2 6 s, modal clean lifetime 7.0 s = 63 % of 2,758. Split: 94 of 101 holder cells at 7.0 s (the other 7 at 11 s) against 0 of 8 non-holder cells (6 s / 4 s); 6 + 1 = 7. KNOWN RESIDUAL: the 11 s tier (5 of 53 cells on the post-registration re-run, all holders) is the +4000 ms the Invoke Yu'lon / Chi-Ji rows (322118 / 325197 effect 4, same mask) put on Enveloping Mist WHILE THE CELESTIAL IS UP — state-conditional, no shape in this table; the scan keeps FLAGging it on purpose.",
    },
  ],
  // ── pipeline T48 (GH #123.10): duration REDUCTIONS, each with its DB2 row as
  // the mechanism (Game-Behaviour Rule 7); the corpus leg is scan5/t48.
  "325197": [
    {
      talentSpellId: "388212",
      specs: ["270"], // Monk_Mistweaver
      untalentedBaseSeconds: 25,
      addSeconds: -13,
      note: "Gift of the Celestials on Invoke Chi-Ji (pipeline T48, GH #123.10) — REDUCTION with mechanism: DB2 aura 107 misc 1 −13000 ms, Mistweaver (maxRanks 1), class mask 8/0/0/0 covers the four Invoke spells; tooltip: the cooldown is cut by 1 min 'but the duration is shortened to ${($s4+$s2)/1000} sec' = (25000 − 13000) / 1000 = 12. The celestial is a summon with no aura, its life is SPELL_SUMMON → UNIT_DIED: 605 files (scan5/t48, 2026-11-10), 47 holder lives: 35 at 12 s, the other 12 at 12.602–12.865 s (none ended early — GH #218 12.1), 0 at 25 s; the non-holders of the fact12 library run 25.0–25.8 s ×12",
    },
  ],
  "322118": [
    {
      talentSpellId: "388212",
      specs: ["270"], // Monk_Mistweaver
      untalentedBaseSeconds: 25,
      addSeconds: -13,
      note: "Gift of the Celestials on Invoke Yu'lon (pipeline T48, GH #123.10) — REDUCTION with mechanism: DB2 aura 107 misc 1 −13000 ms, Mistweaver (maxRanks 1), class mask 8/0/0/0 covers the four Invoke spells; tooltip: the cooldown is cut by 1 min 'but the duration is shortened to ${($s4+$s2)/1000} sec' = (25000 − 13000) / 1000 = 12. The celestial is a summon with no aura, its life is SPELL_SUMMON → UNIT_DIED: no holder summoned Yu'lon on the 605 — priced on the same DB2 row, mask and tooltip sentence as Chi-Ji 325197 (35 of 47 holder lives at 12 s, 0 at 25 s)",
    },
  ],
  "41425": [
    {
      talentSpellId: "1250315",
      untalentedBaseSeconds: 30,
      addSeconds: -10,
      note: "Frost Conditioning on Hypothermia — REDUCTION with mechanism: DB2 SpellEffect 1254377, aura 219 misc 1 −10000 ms on Hypothermia's SpellLabel (label encoding, not the class mask); pipeline T48, scan5/t48 on the 605, holder lives at the cut length / at the uncut one / all: 76 / 0 / 76 (30 − 10 = 20). `hypothermiaUntil` reads the logged REMOVED first; this row is the cap when the log wrote none",
    },
  ],
  "164812": [
    {
      specs: ["102"], // Druid_Balance
      specBaseSeconds: 22,
      specPassiveSpellId: "326646",
      untalentedBaseSeconds: 18,
      note: "Moonfire from Balance runs 22 s — the spec passive Moonfire 326646: DB2 effect 0, aura 107 misc 1 (duration) +4000 ms, class mask covers 164812 (inventory target via mask). Not in a talent tree, so a spec base and no rank to read. Pipeline T290, scan5/t290, Balance applications whose last tick lies past the priced length, 18 s -> 22 s: 605 386 -> 2 of 1,757 (ended on the priced length 14 -> 336); 12.1.5 597 -> 5 of 2,742 (16 -> 541); the other specs 2 of 2,754 and 0 of 512 past 18 s. Upward (Game-Behaviour rule 7)",
    },
    {
      talentSpellId: "400320",
      untalentedBaseSeconds: 18,
      pct: -20,
      note: "Circle of Life and Death on Moonfire's debuff 164812 — REDUCTION with mechanism: DB2 aura 108 −20 % (effect 2), mask covers it, the same row as Rip 1079 and the bear-form Moonfire 155625; pipeline T48, scan5/t48 on the 605, holder lives at the cut length / at the uncut one / all: 8 / 0 / 9 (18 × 0.8 = 14.4)",
    },
  ],
  "192090": [
    {
      talentSpellId: "400320",
      untalentedBaseSeconds: 15,
      pct: -20,
      note: "Circle of Life and Death on Thrash's bleed 192090 — REDUCTION with mechanism: DB2 aura 108 −20 % (effect 2), mask covers it; pipeline T48, scan5/t48 on the 605, holder lives at the cut length / at the uncut one / all: 18 / 0 / 18 (15 × 0.8 = 12)",
    },
  ],
  "274838": [
    {
      talentSpellId: "400320",
      untalentedBaseSeconds: 6,
      pct: -20,
      note: "Circle of Life and Death on Feral Frenzy's bleed 274838 — REDUCTION with mechanism: DB2 aura 108 −20 % (effect 2), mask covers it; pipeline T48, scan5/t48 on the 605, holder lives at the cut length / at the uncut one / all: 5 / 0 / 5 (6 × 0.8 = 4.8). Tear 391356 is on the same row: priced below (pipeline T319)",
    },
  ],
  "391356": [
    {
      talentSpellId: "400320",
      untalentedBaseSeconds: 8,
      pct: -20,
      note: "Circle of Life and Death on Tear 391356 — REDUCTION with mechanism: DB2 aura 108 misc 1 −20 % (effect 2), class mask covers it (inventory target via mask), the same row as Rip, Rake, Thrash and Feral Frenzy; tooltip `damage over time effects deal their damage in $s1% less time`; maxRanks 1, rank read from COMBATANT_INFO. Pipeline T319, scan5/t48 shortenedDuration, holder lives at the cut length / at the uncut one / all: 605 4 / 0 / 4 (two archives), the 12.1.5 files 12 / 0 / 12 (one archive) — 16 lives at 6.4–6.5 s = 8 × 0.8, none at 8 s. T48 had left it under its 5-life bar on the 605 alone. On the same scan and still FLAGged, not priced: Meteor Storm 1240262 on Starfall 191034 (aura 108 −50 %, mask covers it; one life, 4.0 s = 8 × 0.5 — under the bar) and Gorefiend's Avarice 1270701 on Drain Life 234153 (aura 108 −50 %; 122 holder lives, 9 within 0.6 s of 2.5 s and those at 1.9–2.1 s: a hasted channel, the arithmetic does not reconcile)",
    },
  ],
  "451084": [
    {
      talentSpellId: "450391",
      untalentedBaseSeconds: 10,
      pct: -50,
      note: "Chi Wave on Path of Resurgence — REDUCTION with mechanism: DB2 aura 218 misc 1 −50 % on the aura's SpellLabel (label encoding); pipeline T48, scan5/t48 on the 605, holder lives at the cut length / at the uncut one / all: 13 / 0 / 13 (10 × 0.5 = 5)",
    },
  ],
  "146739": [
    {
      talentSpellId: "196103",
      untalentedBaseSeconds: 14,
      addSeconds: 10,
      playerTargetsOnly: true,
      note: "Absolute Corruption on Corruption — against players it lasts 24 s, the same sentence and DB2 value as the Wither row below (`is now permanent … Duration reduced to $s1 sec against players`, effect 0 basePoints 24, a scripted dummy). Written as 14 + 10; maxRanks 1, rank read from COMBATANT_INFO, an unread loadout keeps 14 s. Pipeline T290, scan5/t290, holder applications whose last tick lies past the priced length, 14 s -> 24 s: 605 947 -> 33 of 1,854 (ended on the priced length 27 -> 480); 12.1.5 1,031 -> 29 of 2,008 (21 -> 548); non-holders 10 of 272 and 0 of 114 past 14 s. Upward (Game-Behaviour rule 7)",
    },
  ],
  "445474": [
    {
      talentSpellId: "196103",
      untalentedBaseSeconds: 18,
      addSeconds: 6,
      playerTargetsOnly: true,
      note: "Absolute Corruption on Wither — against players it lasts 24 s (tooltip: `[Wither][Corruption] is now permanent … Duration reduced to $s1 sec against players`, $s1 = DB2 effect 0 basePoints 24; a scripted dummy, aura 4, so no aura-107/108 row carries it — the two aura-108 rows are damage). Written as 18 + 6 so the next row's percent applies to it. Corpus (codex 85-tk-G-T48-1c #1, 605): a holder of this and Hatefury Rituals, nine Wither lives at 20.36–20.48 s = 24 × 0.85 in two archives; without this row they were modelled 18 s, and 15.3 s once Hatefury's cut was priced alone. Upward (Game-Behaviour rule 7). Corruption 146739 under the same talent is not priced here (pipeline T48 scope: Wither, where the reduction row needs the right base)",
    },
    {
      talentSpellId: "388832",
      untalentedBaseSeconds: 18,
      addSeconds: 3,
      specs: ["267"],
      unreadSkips: true,
      note: "Scalding Flames on Wither — Immolate's +3 s carried onto Wither, which replaces Immolate for a Destruction Hellcaller (pipeline T474, GH #256 / T469 side finding). DB2 12.1.5.70391: 388832 effect 2, aura 107 misc 1 (duration) +3000 ms, its class mask [16,0,0,0] covers 445474 (inventory target via mask; the same row Immolate 157736 is priced on in TOOLTIP_DURATION_ROWS, tooltip `持续时间延长${$s3/1000}秒`); Destruction only. Corpus split (scratchpad t474/wither2.ts, fresh Wither applications of casters without Absolute Corruption, the rows read as production reads them: a cast-backed re-broadcast pair is a REFRESH, the rest dropped — withReapplicationRefreshes, dropAuraRebroadcasts; life = last periodic row − application): Destruction holders' modal life 21 s (605 271 | 1215 265 lives), Affliction non-holders' 18 s (71 | 82); holders of Hatefury Rituals too sit at 18 s = (18 + 3) × 0.85 (1215 31), so this row is written before the percent. Every Destruction Hellcaller in both corpora holds it (no control group; Game-Behaviour rule 3). Example: 1215 3409b19c r0, a Destruction holder's Wither applied 1:39.181, last tick +21.03 s, REMOVED 2:00.207 (21.03 s; priced 18 s before this row). Upward (rule 7). FLAG, still open after this row (fresh applications past the priced length + 0.5 s, same reading, 605 592 -> 248 of 1,808 | 1215 628 -> 264 of 2,057): Destruction 188 (players 128, pets 60) | 205 (155 / 50), Destruction with Hatefury 0 | 16 (11 / 5), Affliction 52 (44 / 8) | 31 (31 / 0), Affliction with Hatefury 8 (8 / 0) | 12 (12 / 0). A Conflagrate (17962, by id) inside the Destruction stretch in 46 | 60 (Roaring Blaze 1244310's spread, pipeline T343); the rest has no DB2 duration row on Wither and no mechanism yet (scratchpad probe t474/wither2.ts; codex 85-tk-L6-T474-1 #2: the first count read refreshes as fresh)",
    },
    {
      talentSpellId: "440048",
      untalentedBaseSeconds: 18,
      pct: -15,
      note: "Hatefury Rituals on Wither — REDUCTION with mechanism: DB2 aura 218 misc 1 −15 % on Wither's SpellLabel (label encoding); pipeline T48, scan5/t48 on the 605, holder lives at the cut length / at the uncut one / all: 15 / 0 / 31 (18 × 0.85 = 15.3); nine of the other 16 are an Absolute Corruption holder at 20.4 s = 24 × 0.85 (the row above), the rest end early",
    },
  ],
  "155722": [
    {
      talentSpellId: "400320",
      specs: ["103"], // Druid_Feral
      untalentedBaseSeconds: 15,
      pct: -20,
      note: "Circle of Life and Death on Rake's bleed — REDUCTION with mechanism: DB2 aura 108 −20 % (effect 2), mask covers 155722, the same row as Rip 1079; pipeline T48, scan5/t48 on the 605: 443 holder lives, 97 at 12 s (15 × 0.8) and 324 at 15 s — the Veinripper holders of the next row.",
    },
    {
      talentSpellId: "391978",
      specs: ["103"],
      untalentedBaseSeconds: 15,
      pct: 25,
      note: "Veinripper on Rake — DB2 aura 108 +25 %, mask covers 155722 (the Rip row's talent, same effect); with Circle of Life and Death 15 × 0.8 × 1.25 = 15, which is why most holders of that talent still read 15 s. 605 (scan5/t48): 422 of 455 clean Rake lives of Circle of Life and Death holders sit at the model's length with both rows, 98 sat at 12 s against a flat 15 before them.",
    },
  ],
  "410358": [
    {
      talentSpellId: "205727",
      untalentedBaseSeconds: 5,
      pct: 20,
      note: "Anti-Magic Barrier — DB2 aura 108 +40 % with PvpMultiplier bringing it to +20 % in PvP (the PvP value is the official one, user ruling 2026-09-04), Death Knight class tree all three specs (maxRanks 1), mask covers both Anti-Magic Shell ids; GAP row 2026-09-22: 6.0 s in 247 caster-cells, modal lifetime 6.0 s = 69 % of 1,991. Split: 129 of 137 holder cells at 6.0 s across Unholy/Frost × Aug/Sep; NO non-holder cell exists — the talent is universally taken, and Rule 3 says a control group is not required; 5 × 1.2 = 6.",
    },
  ],
  "444741": [
    {
      talentSpellId: "205727",
      untalentedBaseSeconds: 5,
      pct: 20,
      note: "Anti-Magic Barrier on the DOMINANT Anti-Magic Shell aura (cast 444740 → aura 444741) — same DB2 row (205727 eff1 aura 108 +40, PvpMultiplier 0.5) and mask (131072); corpusFactScan 2026-10-21: 2,284 of 2,366 runs at 6.0 s on the 605-file capture. It had no entry, so every reader of it (the kit's `lasts`, the expiry) priced the DB2 5 s; 5 × 1.2 = 6.",
    },
  ],
  "48707": [
    {
      talentSpellId: "205727",
      untalentedBaseSeconds: 5,
      pct: 20,
      note: "Anti-Magic Barrier on the second Anti-Magic Shell id — same DB2 row and mask as 410358; GAP row 2026-09-22: 6.0 s in 69 caster-cells, modal lifetime 6.0 s = 80 % of 541; 32 of 32 holder cells at 6.0 s, no non-holder cells; 5 × 1.2 = 6.",
    },
  ],
  // ── 2026-09-22 batch 2 (GH #65, user ruling "都把它改了"): every DB2
  // duration SpellMod in the M6 inventory — class-mask (aura 107/108) AND
  // SpellLabel-keyed (aura 218/219, the half the 09-13 catalog never listed)
  // — run as (talent → aura) pairs through durationTalentScan's predeclared
  // rule on every 60th archive file (1,056 files / 1,946 rounds;
  // `durationCandidatesFromInventory.ts` → `--candidates`). PROMOTE rows below
  // are increases; the REDUCTION rows carry their mechanism (row + mask/label
  // + holder split on the arithmetic), which is what Rule 7 asks of a shorter
  // number. Numbers are holder cells near expected / holder cells, then
  // non-holder cells at base / non-holder cells.
  "8936": [
    {
      talentSpellId: "400320",
      specs: ["103"],
      untalentedBaseSeconds: 6,
      pct: -15,
      note: "愈合（野性） — DB2 1045216 mask, 6 × 0.85. 938/981 near 5.1 s vs 5/7 at 6 s without the talent. Other specs keep their own rules.",
    },
    {
      talentSpellId: "231040",
      specs: ["102", "105"], // Balance, Restoration
      untalentedBaseSeconds: 6,
      addSeconds: 3,
      selfOnly: true,
      unreadSkips: true,
      note: "Lingering Healing (GH #238) — DB2 scripted effect 1194457 is +3000 ms, and the Regrowth tooltip branch requires a self-cast. Balance: 29/32 complete self-casts by rank-1 holders at 9 ±0.3 s across the archive and download samples. ff511764 r0 still ticks at 32.864 s after applying at 24.613 s. Restoration: ranks stack with Thriving Vegetation. Feral is outside the verified scope.",
    },
    {
      talentSpellId: "447131",
      specs: ["105"], // Restoration
      untalentedBaseSeconds: 6,
      addSeconds: 3,
      unreadSkips: true,
      note: "Thriving Vegetation (GH #238) — DB2 effect 1144923 is a +3000 ms duration SpellMod whose class mask covers Regrowth. At rank 2, direct casts on an ally end at 12 ±0.3 s in 95/247 archive and 257/889 download runs. With Lingering Healing on self, 22/60 and 49/133 end at 15 ±0.3 s. FLAG: longer runs are outside this Restoration model.",
    },
  ],
  "774": [
    {
      talentSpellId: "231040",
      untalentedBaseSeconds: 12,
      addSeconds: 3,
      note: "Lingering Healing — DB2 aura 107 +3000 ms, Druid class tree (maxRanks 1), mask covers Rejuvenation; corpus 75/82 holder cells at 15.0 s (16 s ×2), 6/10 non-holders at 12.0 s; 12 + 3 = 15. Same talent as the Germination-Rejuvenation entry 155777.",
    },
    {
      talentSpellId: "400320",
      untalentedBaseSeconds: 12,
      pct: -15,
      note: "Circle of Life and Death on Rejuvenation — REDUCTION with mechanism: DB2 aura 108 −15 % (effect 3, the healing-over-time half), mask covers it; pipeline T48, scan5/t48 on the 605, holder lives at the cut length / at the uncut one / all: 8 / 0 / 8, on Lingering Healing holders ((12 + 3) × 0.85 = 12.75). Germination 155777 is on the same row; no holder life on the 605, not priced",
    },
  ],
  "392401": [improvedGarroteDuration],
  "703": [
    {
      talentSpellId: "1249802",
      untalentedBaseSeconds: 18,
      addSeconds: 6,
      note: "Razor Wire — DB2 aura 107 +6000 ms, Rogue/Assassination[spec] (maxRanks 1), mask covers Garrote; corpus 38/41 holder cells at 24.0 s, 5/5 non-holders at 18.0 s; 18 + 6 = 24. (The 09-07 note's 'Razor Wire rejected by the mask check' was about Improved Garrote 392401, which it does not reach; 392401 is extended by Subterfuge.)",
    },
  ],
  "198103": [
    {
      talentSpellId: "462867",
      untalentedBaseSeconds: 30,
      pct: 20,
      note: "Everlasting Elements — live 12.1.5 tooltip 'Increases the duration of your Elementals by $s1%'; DB2 aura 108 SPELLMOD_DURATION +20 %, Shaman/Elemental[spec] (maxRanks 1), mask covers Earth Elemental 198103 / 188616; pipeline T273, raw rows of the 605 + the 285-file 12.1.5 set (talents read per round): holders 4 of 6 runs at 36.0 s (the other two cut at 10 / 24 s), all in one archive (2c8867a8); non-holders 158 of 178 at 30.0 s and none longer. A thin holder sample: the tooltip and the DB2 row carry it, upward. 30 × 1.2 = 36.",
    },
  ],
  "382024": [
    {
      talentSpellId: "445028",
      untalentedBaseSeconds: 6,
      addSeconds: 3,
      note: "Imbuement Mastery — DB2 aura 219 +3000 ms keyed by SpellLabel (invisible to the class-mask sweep the 09-07 batch relied on, which is why this sat as a flat 9 s corpus patch), Shaman HERO tree Totemic (Enhancement + Restoration, maxRanks 1); corpus 257/257 holder cells at 9.0 s, 183/183 non-holder cells at 6.0 s = DB2, both months; 6 + 3 = 9. The talent tooltip says it in one line: 你的大地生命效果的持续时间延长3秒.",
    },
  ],
  "212431": [
    {
      talentSpellId: "471369",
      untalentedBaseSeconds: 3,
      addSeconds: 1,
      note: "Precision Detonation — DB2 aura 107 +1000 ms, Hunter/Marksmanship[spec] (maxRanks 1), mask covers Explosive Shot; corpus 172/172 holder cells within 0.5 s of 4.0 s (4.0 ×110, 4.5 ×62), 62 non-holders at 3.0 / 3.5 s; 3 + 1 = 4. The 4.5 s cells are the Marksmanship 12.1 2pc 1296633's +0.5 s (`SET_BONUS_DURATION_ROWS`, GH #175 row 7): on the 605 files carrying it, 119 of 119 2-piece lifetimes exact — 117 at 4.5 s, 2 at 3.5 s without Precision Detonation.",
    },
  ],
  "1280172": [
    {
      talentSpellId: "1228516",
      untalentedBaseSeconds: 5,
      pct: 20,
      note: "Subservient Shadows — DB2 aura 218 +20 % keyed by SpellLabel ('召唤的爪牙持续时间额外延长20%'), Priest/Shadow[spec] (maxRanks 1); corpus 41/42 holder cells at 6.0 s, 7/7 non-holders at 5.0 s = DB2; 5 × 1.2 = 6. Was a flat 5 → 6 corpus patch for a few hours on 2026-09-22 — the same 'no talent explains' mistake as Earthliving, caught the same day.",
    },
  ],
  "373277": [
    {
      talentSpellId: "1228516",
      untalentedBaseSeconds: 20,
      pct: 20,
      note: "Subservient Shadows on Thing from Beyond — same DB2 row/label as 1280172; corpus 15/15 holder cells at 24.0 s and 8/8 non-holders at 20.0 s = DB2 on the every-60 slice (under the scan's 20-cell rule, registered on the Divine Spurs precedent: exact and one-sided), and 27 cells at 24 s vs 15 at 20 s by value on the 2,111-file run; 20 × 1.2 = 24. Replaces the 09-07 flat 24 s patch.",
    },
  ],
  "466772": [
    {
      talentSpellId: "384444",
      untalentedBaseSeconds: 8,
      addSeconds: 2,
      note: "Thorim's Invocation — DB2 aura 219 +2000 ms keyed by SpellLabel, Shaman/Enhancement[spec] (maxRanks 1); corpus 46/46 holder cells at 10.0 s, 4/4 non-holders at 8.0 s = DB2; 8 + 2 = 10. The 09-07 batch dropped Doom Winds from the patch list by SPELL_CATEGORIES membership (it is buffs_offensive, not control) — moot now that the mechanism is a talent.",
    },
  ],
  "1269042": [
    {
      talentSpellId: "1268903",
      untalentedBaseSeconds: 9,
      addSeconds: 5,
      note: "Eternal Hunger — DB2 aura 219 +5000 ms keyed by SpellLabel, Warlock HERO tree Soul Harvester (Affliction + Demonology, maxRanks 1); corpus 20/20 holder cells at 14.0 s, no non-holder cell observed (Rule 3); 9 + 5 = 14. The 09-07 corpus patch 14 stays as the TYPICAL value (Barkskin shape, see buffDuration.test.ts TYPICAL_IS_TALENTED); a definite non-holder is priced at 9.",
    },
  ],
  "445584": [
    {
      talentSpellId: "1270718",
      untalentedBaseSeconds: 12,
      addSeconds: 6,
      note: "Deadly Focus — DB2 aura 219 +6000 ms keyed by SpellLabel, Warrior HERO tree Slayer (Arms + Fury, maxRanks 1); corpus 23/23 holder cells at 18.0 s, no non-holder observed; 12 + 6 = 18. Patch 18 stays as the TYPICAL value, see 1269042.",
    },
  ],
  "374349": [
    {
      talentSpellId: "375574",
      untalentedBaseSeconds: 20,
      addSeconds: -4,
      note: "Foci of Life — REDUCTION with mechanism: DB2 aura 107 −4000 ms, Evoker class tree (maxRanks 1), mask covers Renewing Blaze; corpus 28/28 holder cells at 16.0 s, 25/26 non-holders at 20.0 s = DB2; 20 − 4 = 16.",
    },
  ],
  "155625": [
    {
      talentSpellId: "400320",
      untalentedBaseSeconds: 18,
      pct: -20,
      note: "Circle of Life and Death — REDUCTION with mechanism: DB2 aura 108 −20 %, Druid/Feral[spec] (maxRanks 1), mask covers Feral Moonfire; corpus 57/59 holder cells at 14.5 s, 5/5 non-holders at 18.0 s; 18 × 0.8 = 14.4.",
    },
  ],
  "439531": [
    {
      talentSpellId: "439880",
      untalentedBaseSeconds: 6,
      addSeconds: 2,
      note: "Resilient Flourishing — DB2 aura 219 +2000 ms keyed by SpellLabel, Druid HERO tree Wildstalker (Feral + Restoration, maxRanks 1); TWO modifiers stack on Bloodseeker Vines and the single-talent scan could only see one at a time: cells holding Resilient Flourishing alone sit at 8.0 s (18), holding it plus Circle of Life and Death at 6.5 s (75; (6 + 2) × 0.8 = 6.4), holding neither at 6.0 s (6) = DB2.",
    },
    {
      talentSpellId: "400320",
      untalentedBaseSeconds: 6,
      pct: -20,
      note: "Circle of Life and Death on Bloodseeker Vines — REDUCTION with mechanism, DB2 aura 108 −20 %, mask covers the spell; applied after Resilient Flourishing's +2 s: 75/83 holder cells at 6.5 s ((6 + 2) × 0.8 = 6.4), 18/24 non-holders at 8.0 s.",
    },
  ],
  "439530": [
    {
      talentSpellId: "439880",
      untalentedBaseSeconds: 6,
      addSeconds: 2,
      note: "Resilient Flourishing on Symbiotic Blooms — same DB2 row/label as 439531; cells holding it alone at 8.0 s (47), plus Circle of Life and Death (Restoration row −15 %) at 7.0 s (49; (6 + 2) × 0.85 = 6.8), holding neither at 6.0 s (49) = DB2. Was a 'weak evidence' GAP row (8 s vs 6 s, mode 39 %) — the mix is these three tiers.",
    },
    {
      talentSpellId: "400320",
      untalentedBaseSeconds: 6,
      pct: -15,
      note: "Circle of Life and Death (Restoration row) on Symbiotic Blooms — REDUCTION with mechanism, DB2 aura 108 −15 %, mask covers the spell; 49 holder cells at 7.0 s on top of Resilient Flourishing ((6 + 2) × 0.85 = 6.8).",
    },
  ],
  "1271863": [
    {
      talentSpellId: "400320",
      untalentedBaseSeconds: 6,
      pct: -20,
      note: "Circle of Life and Death on Unseen Slash — same row; corpus 148/148 holder cells at 5.0 s, 5/5 non-holders at 6.0 s; 6 × 0.8 = 4.8.",
    },
  ],
  "48438": [
    {
      talentSpellId: "400320",
      untalentedBaseSeconds: 7,
      pct: -15,
      note: "Circle of Life and Death (the Restoration row, −15 %) on Wild Growth — DB2 aura 108 −15 %, mask covers the spell; corpus 51/52 holder cells at 6.0 s, 502/513 non-holders at 7.0 s = DB2; 7 × 0.85 = 5.95.",
    },
  ],
  "450538": [
    {
      talentSpellId: "449634",
      untalentedBaseSeconds: 10,
      pct: -20,
      note: "Quietus — REDUCTION with mechanism: DB2 aura 218 −20 % keyed by SpellLabel, Warlock HERO tree Soul Harvester (maxRanks 1); corpus 260/265 holder cells at 8.0 s, no non-holder observed; 10 × 0.8 = 8. Was a 'shorter — needs a mechanism' GAP row on the 2,111-file run.",
    },
  ],
  "55095": [
    {
      talentSpellId: "441894",
      untalentedBaseSeconds: 24,
      pct: -50,
      note: "Wither Away — REDUCTION with mechanism: DB2 aura 108 −50 %, Death Knight HERO tree Deathbringer (Blood + Frost, maxRanks 1), mask covers Frost Fever; corpus 55/60 holder cells at 12.0 s, no non-holder observed; 24 × 0.5 = 12.",
    },
  ],
  "25771": [
    {
      talentSpellId: "469445",
      untalentedBaseSeconds: 30,
      addSeconds: -10,
      note: "Holy Reprieve — REDUCTION with mechanism: DB2 aura 107 −10000 ms, Paladin class tree (maxRanks 1), mask covers Forbearance; corpus 81/81 holder cells at 20.0 s, 165/166 non-holders at 30.0 s = DB2; 30 − 10 = 20.",
    },
  ],
  "11426": [
    {
      talentSpellId: "1220739",
      untalentedBaseSeconds: 60,
      addSeconds: -56,
      note: "Overpowered Barrier — REDUCTION with mechanism: PvP talent (equipped = rank 1), DB2 aura 107 −56000 ms, mask covers the three Mage barriers; corpus 44/69 holder cells at 4.0 s (14 at 0.5 s, 6 at 0 s — consumed, not expired), 0/1 non-holders; 60 − 56 = 4.",
    },
  ],
  "235313": [
    {
      talentSpellId: "1220739",
      untalentedBaseSeconds: 60,
      addSeconds: -56,
      note: "Overpowered Barrier on Blazing Barrier — same row; corpus 147/160 holder cells at 4.0 s, no non-holder observed; 60 − 56 = 4.",
    },
  ],
  "235450": [
    {
      talentSpellId: "1220739",
      untalentedBaseSeconds: 60,
      addSeconds: -56,
      note: "Overpowered Barrier on Prismatic Barrier — same row; corpus 60/61 holder cells at 4.0 s, 3 non-holders scattered; 60 − 56 = 4.",
    },
  ],
  "61295": [
    {
      talentSpellId: "381946",
      untalentedBaseSeconds: 18,
      addSeconds: 3,
      note: "Wavespeaker's Blessing — DB2 aura 107 +6000 ms, Shaman/Restoration[spec] (maxRanks 2), mask covers Riptide. The rank READ from COMBATANT_INFO (Rule 4) says the DB2 6000 is the TOTAL at max rank, i.e. +3 s per rank: rank-2 cells 51/52 at 24.0 s, rank-1 cells 6/6 at 21.0 s, 217/220 non-holders at 18.0 s = DB2 (--detail rank split, 2026-09-22); 18 + 3 × 2 = 24.",
    },
  ],
  "393831": [
    {
      talentSpellId: "203550",
      untalentedBaseSeconds: 2,
      pct: 10,
      note: "Blind Fury — DB2 aura 108 +10 %, Demon Hunter/Havoc[spec] (maxRanks 2), mask covers Fel Devastation; PER RANK by the rank read: rank-2 cells 21/21 at 2.5 s (2 × 1.2 = 2.4), rank-1 cells 7/7 at 2.0 s (2.2 rounds down on the 0.5 s grid), 10/10 non-holders at 2.0 s = DB2. Small numbers on a 2 s channel — registered because the split is exact, no consumer depends on it.",
    },
  ],
  // pipeline T193. Ebon Fever's second encoding: DB2 207269 aura 108 misc 1
  // −25 % whose class mask covers both plagues (the label row above covers
  // Infected Claws) — and the 27 s Virulent Plague variant 441277.
  "191587": [
    {
      talentSpellId: "207269",
      untalentedBaseSeconds: 24,
      pct: -25,
      note: "Ebon Fever — REDUCTION with mechanism: DB2 aura 108 −25 % on the class mask, Death Knight/Unholy[spec] (maxRanks 1), mask covers Virulent Plague; 24 × 0.75 = 18. 605-file scan5 shortenedDuration (2026-11-24): 1,399 holder lives, 149 at 18 s against 36 at 24 s; raw histogram of 3,016 lives with no REFRESH row peaks at 18 s (176; 48–88 on the neighbouring seconds) and has no peak at 24 s (53, as 23 s). No non-holder observed (taken by every Unholy in the corpus). Lives run past 18.6 s with no REFRESH row (1,249 of the 3,016) — something extends the plague without one, under either length; an end the log never showed follows the ticks (buildAuraIntervals).",
    },
  ],
  "441277": [
    {
      talentSpellId: "207269",
      untalentedBaseSeconds: 27,
      pct: -25,
      note: "Ebon Fever — REDUCTION with mechanism: the same DB2 aura 108 −25 % row, mask covers this Virulent Plague variant (DB2 27 s); 27 × 0.75 = 20.25. No corpus leg: its one occurrence on the 605 files ended 1.0 s in with its carrier's death. Listed on the mechanism (rule 7).",
    },
  ],
  "1240996": [
    {
      talentSpellId: "207269",
      untalentedBaseSeconds: 24,
      pct: -25,
      note: "Ebon Fever — REDUCTION with mechanism: the same DB2 aura 108 −25 % row, mask covers Dread Plague; 24 × 0.75 = 18. Corpus leg is thin: 460 holder lives, 14 at 18 s against 9 at 24 s, no peak at either in the raw histogram (1,143 lives) — the plague is spread and re-applied too often to live out. Listed on the mechanism (rule 7).",
    },
  ],
  "1241786": [
    {
      talentSpellId: "207269",
      untalentedBaseSeconds: 12,
      pct: -25,
      note: "Ebon Fever — REDUCTION with mechanism: DB2 aura 218 −25 % keyed by SpellLabel, Death Knight/Unholy[spec] (maxRanks 1); corpus 31/31 holder cells at 9.0 s, no non-holder observed; 12 × 0.75 = 9. Was a 'shorter — needs a mechanism' GAP row.",
    },
  ],
  "1282501": [
    {
      talentSpellId: "1276222",
      untalentedBaseSeconds: 10,
      addSeconds: 4,
      note: "Dominion of Argus: Lady Sacrolash — DB2 aura 219 +4000 ms keyed by SpellLabel, Warlock tiered node 110404 entry 136978 (maxRanks 1); corpus 14 s matches 10 + 4 (GH #102). Patch stays in CORPUS_DURATION_PATCHES as fallback typical value.",
    },
  ],
  "1282502": [
    {
      talentSpellId: "1276222",
      untalentedBaseSeconds: 10,
      addSeconds: 4,
      note: "Dominion of Argus: Grand Warlock Alythess — DB2 aura 219 +4000 ms keyed by SpellLabel, Warlock tiered node 110404 entry 136978 (maxRanks 1); corpus 14 s matches 10 + 4 (GH #102). Patch stays in CORPUS_DURATION_PATCHES as fallback typical value.",
    },
  ],
  "404977": [
    {
      talentSpellId: "412723",
      untalentedBaseSeconds: 2,
      addSeconds: 1,
      note: "Tomorrow, Today — DB2 aura 107 misc0 1 +1000 ms, mask covers Time Skip (fact10 D17: 461265d4 1:05 printed 2 s, the channel ran 3.0 s). The tooltip-duration generator does not read its 'channels for 1 sec longer'. Corpus split on the 32 files holding a Time Skip (605 set, downloads, fact10 library; clean APPLIED → REMOVED, own aura): holders 38 lifetimes, longest 3.01 s, 25 at 3 s; non-holders 7, longest 2.01 s, 5 at 2 s = DB2 (a channel can be cut short).",
    },
  ],
};

// Loaded in the background rather than via a top-level await: TLA would make
// the entire module graph (including the renderer's first paint) serialize
// behind the 12MB table finishing its load — and the first screen (the match
// list) never looks up spell names at all. Evaluating this module kicks off
// the load and returns immediately; until it completes, getEnglishSpellName
// falls back down the fallback chain.
// The prompt path may NOT degrade: you must await ensureSpellNames() before
// building a prompt (the aggregate entry point is in data/ensure.ts).
let spellNamesMap: Record<string, string> = {};
let spellNamesLoaded = false;
const spellNamesLoad = import("./spellNames.json").then((m) => {
  spellNamesMap = (m.default ?? m) as unknown as Record<string, string>;
  spellNamesLoaded = true;
});

// a failed load is told to whoever awaits it; until someone does it is no
// unhandled rejection
spellNamesLoad.catch(() => {});
export const ensureSpellNames = (): Promise<void> => spellNamesLoad;

/** Whether spellNames has finished loading in the background (the gate for
 * spellNameLookup to build its index; do NOT test emptiness with Object.keys —
 * that counts 410k keys every single time). */
export const spellNamesReady = (): boolean => spellNamesLoaded;
export function getSpellNamesSnapshot(): Record<string, string> {
  return spellNamesMap;
}

/** Any character outside ASCII — a localized client's letter. */
// eslint-disable-next-line no-control-regex
const NON_ASCII = /[^\x00-\x7F]/;

export function getEnglishSpellName(
  spellId: string,
  fallback?: string | null,
): string {
  return (
    spellNamesMap[spellId] ??
    SPELL_NAME_PATCHES[spellId] ??
    spellEffectData[spellId]?.name ??
    // the log's own name is the recording client's: a zhCN / zhTW / koKR
    // client writes it in its script, and an id the name table lacks (a
    // renumbered or retired one — Unstable Affliction 316099 in 2024 zhTW
    // logs) printed `痛苦動盪` on [KICK] lines. Such a name falls back to the
    // id, as a missing one does (`CJK_LEAK`, the gate's own regex). D4
    // (user 2026-10-24): so does any name with a non-ASCII letter — a
    // French / German / Spanish / Portuguese client's accented name passed
    // `CJK_LEAK` unseen (the forward check found 6 of 5,362 observed ids
    // with no English name). An unaccented localized name still cannot be
    // told from English: the log does not say which locale wrote it.
    (fallback && !CJK_LEAK.test(fallback) && !NON_ASCII.test(fallback)
      ? fallback
      : undefined) ??
    spellId
  );
}

/** The talent under which this aura's priced length holds against players
 * only (`playerTargetsOnly`), or undefined: on any other unit a holder's
 * copy is permanent and no length is to be checked. */
export function durationHoldsOnPlayersOnly(
  auraSpellId: string,
): string | undefined {
  return (BUFF_DURATION_TALENT_MODIFIERS[auraSpellId] ?? []).find(
    (m) => m.playerTargetsOnly,
  )?.talentSpellId;
}
