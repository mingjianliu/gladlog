import {
  HOTFIX_2026_08_25_EPOCH_MS,
  type ILogDatedNumber,
  logDatedNumberAt,
  logIsFrom,
  type LogInstant,
  UNDATED_LOG_INSTANT,
} from "../utils/logEra";
import { ownEffectAurasKeyedBy } from "./castEffectAuras";
import generated from "./mitigationGenerated.json";

interface IRegionalRollout {
  lastBeforeMs: number;
  firstSinceMs: number;
}

export interface IMitigationEntry {
  /** Base table value, 0–100; immunities = 100. Dated rows keep this value
   * for membership and read their application value through `mitigationPctBoundsFor`. */
  pct: number;
  /** PvP base reduction by log date, before adding caster talent modifiers. */
  datedPct?: ILogDatedNumber & {
    /** Observed bounds on this rule's rollout, in stated log instants. */
    regionalRollouts?: Readonly<Partial<Record<string, IRegionalRollout>>>;
  };
  /** School mask this applies to, same bit semantics as the log's
   * spellSchoolId (0x7F all / 0x7E magic only / 0x1 physical only). */
  schoolMask: number;
  /**
   * Applies only to units standing inside the spell's area; consumers MUST
   * combine it with a coordinate check (advanced position data) before counting
   * this mitigation — without that check it must not be counted.
   */
  positional?: true;
  /**
   * Damage-reduction percentage the SAME aura is worth when it sits on a unit
   * other than its caster. Only for spells a talent lets the caster share with
   * an ally at reduced effectiveness (Flameshaper Obsidian Scales: 30 % on the
   * Evoker, 15 % on the ally it was cast on). Absent = the aura is worth `pct`
   * on whoever carries it. Read through `mitigationPctFor` — never directly —
   * so every consumer that prices an aura found ON a unit agrees.
   */
  pctOnOthers?: number;
  /**
   * The aura deflects every DIRECT attack and spell aimed at its carrier, and
   * nothing else: periodic damage already on the unit keeps landing. No
   * immunity — `IMMUNITY_IDS` / `FULL_IMMUNITY_IDS` leave it out, its
   * `[ENEMY DEF]` line says what it does. User ruling 2026-10-21 (round-3
   * q2, 「dot的确不免疫」) on Aspect of the Turtle: fact3 D38, 35 DoT
   * ticks (~152k) landed during one.
   */
  deflectsDirectAttacks?: true;
  /**
   * The whole reduction is this talent's: the caster's holding it is worth
   * `pct`, not holding it 0, unknown ownership 0–`pct` (`resolveMitigation`).
   * Fade 586 → Translucent Image 373446 (GH #126 row 203). `pct` stays the
   * talented value — the number the verdict book (`mitigationVerdicts.ts`)
   * signed and every positive-only reader of this table expects.
   */
  wholeReductionTalentId?: string;
  /**
   * With `wholeReductionTalentId`: an aura whose caster provably lacks the
   * talent is the off-table mechanic it was before the row existed — the
   * death audit's "active Ns … not modeled" row, not a silent skip. Blessing
   * of Sacrifice, whose 30 % transfer stays out of the table (GH #126 row
   * 170).
   */
  unheldIsMechanic?: true;
}

/**
 * Curated override layer (always wins): every entry states its source and why
 * it overrides. Entries the generation layer cannot extract (unresolved / zero
 * hits) or extracts wrongly (contradicting game facts) are pinned here.
 *
 * Evidence basis (2026-07 human review of the full SpellEffect table; the
 * aura-87 / 39 / 40 rows of every id this file names were re-read on the live
 * build 12.1.5.70391 on 2026-11-25, pipeline T250):
 * - "aura39/40" = DB2 school-immunity / damage-immunity rows (immunities are
 *   pct=100 per the spec decision);
 * - "DR aura <id>" = the cast id itself has no aura-87 row; the actual
 *   mitigation aura hangs off a different id, that id has been observed in this
 *   library's real match logs (observedSpellIdsGenerated.json), and the value is
 *   taken from that aura id's current DB2 aura-87 row;
 * - the 4 pending entries (115203/357170/196718/374227) were each decided by the
 *   user on 2026-07-30; conclusions are in the inline "user decision" comments
 *   and in task-2-report.md. 196718 was originally ruled no-mitigation and then
 *   overturned by the user — see that entry's comment.
 */
export const MITIGATION_OVERRIDES: Record<string, IMitigationEntry> = {
  // —— Immunities (spec decision: immunity = pct 100 + the correct school mask) ——
  "642": { pct: 100, schoolMask: 0x7f }, // Divine Shield: full immunity; DB2 aura39 misc0=127+126; zero hits in the generation layer (immunities don't use aura87)
  "45438": { pct: 100, schoolMask: 0x7f }, // Ice Block: full immunity; DB2 aura39 misc0=1+127
  "1022": { pct: 100, schoolMask: 0x1 }, // Blessing of Protection: physical immunity only; DB2 aura39 misc0=1 (its aura87 points=0 row is a leftover dead slot, Task 1 unresolved)
  "204018": { pct: 100, schoolMask: 0x7e }, // Blessing of Spellwarding: magic immunity only; DB2 aura39 misc0=126
  "31224": { pct: 100, schoolMask: 0x7e }, // Cloak of Shadows: magic immunity only; DB2 aura186 points=-200 (spell hit -200%); spec decision; the aura87 0 row is a dead slot
  "186265": { pct: 100, schoolMask: 0x7f, deflectsDirectAttacks: true }, // Aspect of the Turtle (user ruling 2026-10-21: no immunity — direct attacks deflected, DoTs land; `deflectsDirectAttacks`): deflection = immunity (DB2 aura184/185/186 are all -200% hit); the spec decision overrides the generation layer's 30 with immunity semantics (that 30 is the residual mitigation on damage that isn't deflected)

  // —— A talent's whole reduction (the spell itself reduces nothing) ——
  "586": { pct: 10, schoolMask: 0x7f, wholeReductionTalentId: "373446" }, // Fade: the generated 10 % is Translucent Image 373446's ("Fade reduces damage you take by 10%"), not Fade's — GH #126 row 203 (2026-11-05): priests on the 605 new-season files under Fade, holders 0.900 (Discipline 76 units, Holy 133, Shadow 111; 90 % intervals inside 0.897–0.909), non-holders 1.000 (617 units). `resolveMitigation` prices a non-holder 0
  // Feint and Evasion: the 20 % is Elusiveness 79008's, "Evasion also reduces damage taken by $s2%, and Feint also reduces non-area-of-effect damage taken by $s1%" — DB2 SpellEffect 68339 (aura 107, −20, class mask 134217728 = Feint) and 1018818 (aura 107, −20, mask 32 = Evasion) fill the cast ids' 0-point aura-87 slots (2026-08-12 audit). Corpus 2026-09-26: holders 0.800 (Feint 483 units / 231 players, Evasion 324 / 163), non-holders 0.999 / 1.000. Feint's own AoE-only reduction (aura 229) stays out, as Zephyr's does. Verdicts signed 2026-11-05 (mitigationVerdicts.ts); out of the wall family (`MITIGATION_WALL_IDS`) — see there
  "1966": { pct: 20, schoolMask: 0x7f, wholeReductionTalentId: "79008" }, // Feint
  "5277": { pct: 20, schoolMask: 0x7f, wholeReductionTalentId: "79008" }, // Evasion (its dodge is no percentage: the verdict book's melee reading carries it)
  // Blessing of Sacrifice: its own 30 % is a transfer (aura 81 — the spec keeps transfers out of the table, and the ally's damage row reads the whole hit: non-holders 1.000); the 15 % is Echoing Blessings 387801's, DB2 effect #4 aura 107 op 32 (effect #3) −15 through mask 8192 into 6940's 0-point aura 87 slot. GH #126 row 170 (2026-11-08, 605 new-season files, `mitigationTalentScan`): on the ally, holders 0.854 (90 % 0.850–0.874), 72 units / 30 players, non-holders 1.000 (521); the paladin's own link (`isCasterSideLinkAura`) 1.002 (57 units) — `resolveMitigation` prices that end 0. `unheldIsMechanic`: a non-holder's aura keeps the death audit's off-table row
  "6940": {
    pct: 15,
    schoolMask: 0x7f,
    wholeReductionTalentId: "387801",
    unheldIsMechanic: true,
  },

  // —— A talent's own aura ——
  // 387804 Echoing Protection — no override since GH #266 / pipeline T681:
  // the 12.1.7 generated layer carries the same row (15 %, mask 127), so the
  // row follows DB2 (`MITIGATION_TABLE`; pinned in mitigationData.test.ts).
  // The evidence stays here and in mitigationVerdicts.ts: the 8 s linger of Echoing Blessings 387801 ("These effects linger for 8 sec after the Blessing ends"), its own aura — DB2 387804 effect #0 aura87 −15 misc 127, PvpMultiplier 1. GH #126 rows 170 / 171 (2026-11-08, 605 new-season files): carriers 0.855 (90 % 0.850–0.869), 75 units / 34 players (`mitigationTalentScan`); applied within 2 s of a holder's Blessing of Protection (33 of 35), Spellwarding (18 / 19), Ultimate Sacrifice 199448 (15 / 15) or Sacrifice (106 / 222, the rest being the paladin's own link) ending, after no non-holder's (0 / 2,102). The aura proves the talent, so no ownership gate

  // —— The mitigation aura hangs off a different id (the generation layer can't find it by cast id) ——
  "51052": { pct: 30, schoolMask: 0x7e }, // Anti-Magic Zone: DR aura 145629 (observed), aura87 −15/126 × PvpMultiplier 2 = 30 % in PvP (2026-09-04 user ruling "PvP 值为官方值", BACKLOG #41; was 15 = the PvE number); the same-named 332831 (-20) is not observed and judged not live
  // Blur casts 198589, which triggers 212800's all-school aura 87 (−25).
  // GH #247: both specs' PvP auras (1256955 / 1256964) add +10 to that
  // signed effect through class mask 67108864 after the August 25 hotfix.
  // Use the August 25 cutover for the existing fallback. EU and CN maintenance
  // is bracketed by damage readings on either side (#247). The gap between
  // these stated log instants leaves the base uncertain; the rollout is
  // specific to Blur so the other August 25 rules keep their own dating.
  "198589": {
    pct: 25,
    schoolMask: 0x7f,
    datedPct: {
      cutoverEpochMs: HOTFIX_2026_08_25_EPOCH_MS,
      before: 25,
      since: 15,
      regionalRollouts: {
        EU: {
          lastBeforeMs: Date.UTC(2026, 7, 26, 0, 39, 32, 984),
          firstSinceMs: Date.UTC(2026, 7, 26, 3, 6, 34, 154),
        },
        CN: {
          lastBeforeMs: Date.UTC(2026, 7, 26, 14, 4, 14, 926),
          firstSinceMs: Date.UTC(2026, 7, 27, 12, 11, 41, 865),
        },
      },
    },
  },
  // NOT Greater Invisibility 110959 (user ruling R58, 2026-11-18): it had a 60 % row here from
  // 2026-09-26 on the strength of buff 113862 (`aura87 pts=-60 misc=127`). Nothing triggers that
  // buff (110959 triggers 110960 only, 110960 triggers nothing; DB2 12.1.5.70391), the 110959 tooltip
  // names no reduction, 113862 has 0 rows in 605 files / 713 casts, and damage taken with 110960
  // up and for 3 s after is 0.98x baseline. It is not a wall; the press stays a defensive press
  // (invisibility) for the cooldown ledger. Supersedes the 2026-09-26 row and the 2026-09-30 keep.
  "62618": { pct: 40, schoolMask: 0x7f }, // Power Word: Barrier: DR aura 81782 (observed), aura87 −20/127 × PvpMultiplier 2 = 40 % in PvP (2026-09-04 user ruling, BACKLOG #41; was 20 = the PvE number)
  "98008": { pct: 10, schoolMask: 0x7f }, // Spirit Link Totem: DR aura 325174 (observed), currently -10/127 (98007 has the same value but is not observed)
  "61336": { pct: 50, schoolMask: 0x7f }, // Survival Instincts: the cast id is dummy only (points=50); same-named 50322/236157 are both currently -50/127; stable at 50% long-term
  "115203": { pct: 20, schoolMask: 0x7f }, // Fortifying Brew: the cast id's dummy effect is ±20 (wowhead currently shows -20 too); the actual buff 120954 has aura87 base value 0 filled in by script, and a separate -15 variant exists (243435, not observed). 2026-07-30 user decision: take 20%; GH #125 2026-11-02: corpus without Ironshell Brew 0.80, the PvP 30 does not reach the buff (Ironshell +10: talentMitigationModifiers)
  "357170": { pct: 50, schoolMask: 0x7f }, // Time Dilation: mechanic = proportional absorb (aura69 all schools + dummy points=50); the absorbed 50% is re-settled later (time shift) so total damage is unchanged, but on a death/burst-window basis it is equivalent to 50% mitigation. 2026-07-30 user decision: adopt that basis (the strict total-damage no-mitigation alternative was presented and rejected). 2026-10-30 (measured, 138 October files: the take-back starts ~1 s after the first hit it holds, not ~10 s later — 43 % of it lands while the buff is up; user: no 50 % in the prompt, tell the model how much damage was actually taken): the 50 here is the share each hit defers and the wall door (≥ 30 %); no prompt number is priced from it any more — the `[ENEMY DEF]` line prints what it held back (`defers Nk`), the mitigation audit and stacked defensives read its SPELL_ABSORBED rows, the counterfactual prices a missed one by what would still be held back at the death (`deferralShield.ts`)
  // Ice Cold (T61, user ruling R25 2026-11-11): the talent 414659 turns Ice
  // Block into this press — 6 s, DB2 SpellEffect 1083953 (414658, aura 87
  // −70, misc 127), no immunity row (Ice Block's aura 39 is gone). No
  // override since GH #266 / pipeline T681: the 12.1.7 generated layer
  // carries the row (70 %, mask 127), so it follows DB2 (`MITIGATION_TABLE`;
  // pinned in mitigationData.test.ts).

  // —— Talent-shared personal walls: one aura id, two values depending on who carries it ——
  "363916": { pct: 30, schoolMask: 0x7f, pctOnOthers: 15 }, // Obsidian Scales: generated layer has the caster's 30 % (DB2 aura87 on the cast id); the Flameshaper hero tree lets the Evoker cast it ON an ally at 15 % with a reduced Renewing Blaze (EliteDamit 2026-08-22 06:30, A-tier tooltip `hi/t402.jpg`). Corpus 2026-09-12 (7,533 archive matches / 7,783 Preservation caster-cells): Flameshaper 14,179 casts → 45,205 SPELL_AURA_APPLIED (3.19 per cast), **48.9 % on a unit other than the caster**; Chronowarden 5,495 casts → 9,561 applications, 1.4 % on others. The log shape is a SPELL_CAST_SUCCESS whose dest is the ally plus an APPLIED on the caster and one on the ally at the same instant (match 4a7858a1, 14:09:19.995). Before this field every consumer priced the ally's copy at 30 % — exactly the burst-into-mitigation door (BURST_INTO_MITIGATION_MIN_PCT = 30), so bursting into a 15 % ally-copy was reported as bursting into a 30 % wall. The node is Lifecinders (444322, Flameshaper hero choice vs Draconic Instincts 445958): 1,500-file split, 512 Flameshaper cells holding Lifecinders put 48.9 % of their applications on others, the 6 holding Draconic Instincts 0 % (12/12 self) — no talent gate is needed here because the log itself says who carries the aura (dest ≠ caster), the split is recorded as the Game-Behaviour Rule's corpus evidence. Verified on the S2 archive every-30 (605 matches): dps:burst-into-mitigation 143 → 141, context lines naming Obsidian Scales 3,349 → 3,320 (kill-attempt "popped Obsidian Scales" on ally copies gone; mitigation-audit rows re-priced 30/70 → 15/85), every other candidate count unchanged.
  "386208": { pct: 15, schoolMask: 0x7f }, // Defensive Stance: DB2 aura87 on the cast id itself is -15/127, alongside a 0/126 dead slot — the generator rejects the pair as "multiple-conflicting-87-rows", the same dead-slot pattern already documented for Blessing of Protection and Cloak of Shadows (2026-08-12 audit)

  // —— Modifier-delivered mitigation (the cast id modifies another aura's value; there is no readable id) ——
  "31821": { pct: 24, schoolMask: 0x7f }, // Aura Mastery: **2026-09-04 用户改裁「是我错了,是 24」** —— 官方 PvP 链路:虔诚光环 465 aura87 −3 + 光环大师 31821 aura107 −9 × PvpMultiplier 2.34 = −21.06 → 3 + 21 = 24%(talentMitigationGenerated 同日 9 → 21)。原 2026-08-22 裁定「光掌是大技能,20% 全团」时官方链路只能推到 12%(虔诚光环 465 的 aura87 = -3/127,光环大师 31821 自己没有减伤行,只有 aura107 pts=-9 misc=3 的平坦修正,3+9=12);**没能验证的一环**是 SpellModOp 码 3 是否指「光环的效果数值」,DB2 里也没有任何一个 -12 的可观测 id 可以对账 —— 这正是 Darkness(196718)那条「用户推翻推导值」的同类先例。语料实证(250 场):光环大师施放 192 次,虔诚光环 465 的光环事件 2,729 次 vs 专注光环 317920 的 170 次,即这套语料里跑的基本都是减伤那一路;另一路(专注光环 → 大师给的是 317929,aura77 misc=9/26 免沉默+免打断,根本不是减伤)只占约 10%,不进这张表
  // —— Conditional mitigation (only in specific positions/conditions; consumers must evaluate the condition themselves) ——
  "196718": { pct: 40, schoolMask: 0x7f, positional: true }, // Darkness: 2026-07-30 user reversal — count it as 40% (a major cooldown cannot count as 0), but position MUST be evaluated: not standing in the Darkness means it doesn't count. The dividing line is whether the condition is decidable from the log: Darkness's condition (position) is, hence a value + positional; Zephyr's (374227) condition (whether the damage is AoE) is not, so it stays omitted
};

/**
 * Whitelisted entries that genuinely have no (percentage-type) mitigation
 * attribute — pure absorb shields / healing / damage-transfer effects, each with
 * its reason. Mutually exclusive with MITIGATION_TABLE; the anti-rot test
 * guards that there is no third state.
 */
export const NO_MITIGATION_IDS: ReadonlySet<string> = new Set([
  // Greater Invisibility: a defensive press with no reduction (user ruling
  // R58, 2026-11-18 — see the note in MITIGATION_OVERRIDES). Not a
  // `SELF_SAVE_IDS` member either (`INVISIBLE_FACT_LINE_IDS`, ruling R61).
  "110959",
  "19236", // Desperate Prayer: pure healing + max health, DB2 has no aura87 row at all
  "47788", // Guardian Spirit: +60% healing received (aura118) + death prevention, no percentage mitigation (the same-named new id 1247928 has a -10 row but is not observed, see the pending-decision section note)
  "97462", // Rallying Cry: +10% max health (the actual buff is 97463), no mitigation
  "116849", // Life Cocoon: pure absorb shield (aura69) + healing bonus, no percentage mitigation
  "122470", // Touch of Karma: absorb + damage transfer to the target (aura69), not percentage mitigation
  "11426", // Ice Barrier: absorb shield (aura69); its only aura87 row is a 0-point dead slot. Absorbs are accounted for as effective HP from the log's own SPELL_ABSORBED events, not through this percentage table (2026-08-12)
  "974", // Earth Shield: the cast id's aura87 is a 0-point dead slot; the same-named -10/-15/-20 ids belong to other spells and none is corroborated by this library's logs, so no value is pinned (2026-08-12 audit)
  "17", // Power Word: Shield: pure absorb (aura69) — accounted as effective HP from SPELL_ABSORBED, see absorbShields.ts (2026-08-12)
  "421453", // Ultimate Penitence: pure absorb (aura69), same accounting (2026-08-12)
  "108416", // Dark Pact: absorb plus self-heal (aura69 + periodic), no percentage component (2026-08-12)
  "374348", // Renewing Blaze 复苏烈焰:把受到的伤害转成随时间回复的治疗,不是百分比减伤 —— 归档 400 文件里光环 374349 有 3,145 条 SPELL_PERIODIC_HEAL、零减伤证据,官方也只有一条 `aura4 pts=100` 的 dummy。2026-08-23 用户裁定「是大技能,虽然不是减伤」
  "374227", // Zephyr: only 20% AoE mitigation (aura229, not aura87); this table's shape cannot express conditional mitigation. 2026-07-30 user decision: no-mitigation, better omitted (196718 Darkness is also conditional, but its condition — position — is decidable from the log, so it was moved into MITIGATION_OVERRIDES; see the comment there)
]);

const gen = (
  generated as unknown as {
    entries: Record<string, IMitigationEntry>;
  }
).entries;

/** Merged table: generated base + curated overrides always winning (same
 * two-layer scheme as spellEffectData). */
// 2026-08-21 S2 corpus scan (10,682 matches): removed Netherwalk 196555 — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const MITIGATION_TABLE: Record<string, IMitigationEntry> = {
  ...gen,
  ...MITIGATION_OVERRIDES,
};

/**
 * The spell itself carries no percentage: a `NO_MITIGATION_IDS` member, or a
 * row whose whole reduction is a talent's and whose aura is otherwise the
 * off-table mechanic (`unheldIsMechanic`: Blessing of Sacrifice, moved into
 * the table for Echoing Blessings — GH #126 row 170). For the readers that
 * ask it of the id alone (`SELF_SAVE_IDS`), so the move changes none of them.
 */
/** Does an immunity over school mask `immunityMask` stop a hit of school mask
 * `hitSchoolMask`? Only when it covers EVERY school of the hit: a
 * physical+fire hit lands through Cloak of Shadows' magic immunity. The one
 * mask reading for `immunityStopsSpellSchool` (enemyDefensives.ts) and
 * `componentForSchool` (codex review 85-tk-C-T27-2 #3). */
export const immunityMaskStopsSchool = (
  immunityMask: number,
  hitSchoolMask: number,
): boolean => (hitSchoolMask & ~immunityMask) === 0;

export const hasNoOwnPercentage = (spellId: string): boolean =>
  NO_MITIGATION_IDS.has(spellId) ||
  MITIGATION_TABLE[spellId]?.unheldIsMechanic === true;

/** The floor of "a wall": a row of at least this percentage. */
export const MITIGATION_WALL_MIN_PCT = 20;

/**
 * The walls — every `MITIGATION_TABLE` row of 20–99 %. An immunity (pct 100)
 * is not one. The ONE slice behind the readers of "this unit has / had a
 * wall": the kill-opportunity tier's `WALL_IN_HAND_MIT_IDS` (an alias), the
 * `[ENEMY DEF]` line's and KILL ATTEMPTS' `MITIGATION_AURA_IDS` (a copy) and,
 * through that line's events of kind "self", the own walls a kill-window
 * span is cut on (`computeOffensiveWindows` step 2b). Until 2026-10-13 the
 * first two each spelled the filter out.
 *
 * A row whose whole reduction is a talent's (`wholeReductionTalentId`:
 * Feint / Evasion → Elusiveness 79008, 2026-11-05) is not in it: it is a wall
 * only on a unit holding the talent, and these readers ask "is X a wall" of
 * the id alone — the kit-line gate (`checkKillTierWallOwnership`) reads it
 * back off text that names no talent. Pricing reads it per unit
 * (`resolveMitigation`). Recorded in docs/predicate-index.md "Not yet
 * unified".
 *
 * It is NOT the kill-window roster (`KW_MAJOR_DEFENSIVE_IDS`, the spells the
 * span's state machine times): on 2026-10-13 that curated list holds 24 of
 * these 26 — all but Survival of the Fittest 264735 and Retribution's Divine
 * Protection 403876 — and whether it takes the other two is open, see
 * docs/predicate-index.md "Not yet unified".
 */
export const MITIGATION_WALL_IDS: ReadonlySet<string> = new Set(
  Object.entries(MITIGATION_TABLE)
    .filter(
      ([, e]) =>
        e.pct >= MITIGATION_WALL_MIN_PCT &&
        e.pct < 100 &&
        e.wholeReductionTalentId === undefined,
    )
    .map(([id]) => id),
);

/**
 * The deflections — `MITIGATION_TABLE` rows marked `deflectsDirectAttacks`
 * (Aspect of the Turtle). Neither an immunity (`IMMUNITY_IDS` leaves them
 * out, user ruling 2026-10-21) nor a 20–99 % wall, so until fact4 D6 / D62
 * (2026-10-22) they fell out of both and the enemy's press had no
 * `[ENEMY DEF]` line and no KILL ATTEMPTS `popped` (30 rounds, 0 Turtle
 * lines). `MITIGATION_AURA_IDS` (the `[ENEMY DEF]` / KILL ATTEMPTS slice)
 * takes them as an own defensive; `WALL_IN_HAND_MIT_IDS` does not — the
 * kill-opportunity tier is "a 20–99 % wall in hand".
 */
export const DEFLECTION_IDS: ReadonlySet<string> = new Set(
  Object.entries(MITIGATION_TABLE)
    .filter(([, e]) => e.deflectsDirectAttacks === true)
    .map(([id]) => id),
);

/**
 * The percentage bounds an aura is worth on the unit that carries it — the single
 * predicate for pricing a mitigation aura found ON a unit (burst ledger
 * `defensivesHit`, the kill-attempt "popped a defensive" attribution, the
 * death-window mitigation audit). A cooldown IN HAND uses the caster's
 * own value; only an aura observed on somebody else can be the
 * shared copy, and only entries that declare `pctOnOthers` have one.
 */
export function mitigationPctBoundsFor(
  entry: IMitigationEntry,
  appliedToCaster: boolean,
  at: LogInstant = UNDATED_LOG_INSTANT,
): { pctMin: number; pctMax: number } {
  const dated = entry.datedPct;
  if (!appliedToCaster && entry.pctOnOthers !== undefined) {
    return { pctMin: entry.pctOnOthers, pctMax: entry.pctOnOthers };
  }
  if (
    dated &&
    typeof at === "object" &&
    at.region &&
    Number.isFinite(at.statedMs)
  ) {
    const rollout = dated.regionalRollouts?.[at.region];
    if (rollout) {
      // These endpoints come from the same stated clock as the query. The
      // observed old and new applications themselves have known strengths.
      if (at.statedMs <= rollout.lastBeforeMs)
        return { pctMin: dated.before, pctMax: dated.before };
      if (logIsFrom(at, rollout.firstSinceMs))
        return { pctMin: dated.since, pctMax: dated.since };
      return {
        pctMin: Math.min(dated.before, dated.since),
        pctMax: Math.max(dated.before, dated.since),
      };
    }
  }
  const pct = dated ? logDatedNumberAt(dated, at) : entry.pct;
  return { pctMin: pct, pctMax: pct };
}

/** The lower bound of the same carrier pricing, for scalar callers. */
export function mitigationPctFor(
  entry: IMitigationEntry,
  appliedToCaster: boolean,
  at: LogInstant = UNDATED_LOG_INSTANT,
): number {
  return mitigationPctBoundsFor(entry, appliedToCaster, at).pctMin;
}

/**
 * A personal wall whose table row is keyed by the CAST id while the log
 * carries a different AURA id on the caster (logged aura → table key). The
 * enemy-save predicate (`utils/enemyDefensives.ts`) matches aura intervals,
 * so without this link an enemy Blur or Greater Invisibility never rendered
 * and never counted in KILL ATTEMPTS (triage 2026-09-29, enemy-def F-E1a).
 * Both aura ids are observed (605-file capture: 212800 428 applications for
 * 448 casts of 198589; 110960 714 for 713 of 110959). Greater Invisibility's
 * 60 % is the user's kept verdict, see the FLAG on its row above.
 * FT-T05 (2026-10-09): Fortifying Brew was the third and was missing — its
 * row is keyed by the cast 115203, the buff on the monk is 120954
 * (`castEffectAuraGenerated.json`: 562 of 563 casts; the 60 re-eval logs: 29
 * casts, 28 applications of 120954, none of 115203), so an enemy monk's brew
 * never rendered: 605-file capture, 217 friendly cast lines against 0
 * `[ENEMY DEF]` lines. `test/enemyDefensives.test.ts` now checks the whole
 * table against the generated cast→aura table, so a fourth cannot hide.
 * fact2 C10 (2026-10-20): no longer a hand list. It is DERIVED from the one
 * cast→effect table — every aura that is a row's own same-named effect
 * (`ownEffectAurasKeyedBy`, the rule the FT-T05 forward test already used),
 * so a fourth cannot be missed: Blur, Greater Invisibility, Fortifying Brew
 * and Spirit Link Totem's 325174 (an area save: no `[ENEMY DEF]` wall line —
 * its row is under the 20 % wall floor — but priced by the readers that
 * resolve an aura through `castKeyOfAura`). The friendly pricing readers
 * (the death-window audit, the stacked-defensives record, the burst ledger)
 * resolve the same way since fact2 C10.
 */
export const SELF_WALL_AURA_TO_CAST_ID: Readonly<Record<string, string>> =
  ownEffectAurasKeyedBy((id) => id in MITIGATION_TABLE);
