/**
 * Talent value-modifiers on MITIGATION_TABLE auras — GH #96 M3b (design
 * docs/superpowers/specs/2026-09-13-talent-integration-design.md D3/D7).
 *
 * Each row is a DB2 SpellEffect (aura 107, SpellModOp on the effect index that
 * carries the reduction) whose class mask reaches the aura, found by the talent
 * catalog × gap audit. Game-Behaviour Rule: DB2 row + mask are the first two
 * legs; the third is `packages/eval/scripts/mitigationTalentScan.ts` under the
 * band predeclared in the design doc BEFORE it ran (2a23b9da).
 *
 * `validation`:
 *  - "promoted"    — the scan's 90 % interval sat inside ±0.04 of the expected
 *                    pass-through with ≥ 20 holder units. The resolver may
 *                    raise the component's LOWER bound for a caster who holds
 *                    the talent.
 *  - "unvalidated" — anything else. The resolver may only widen the UPPER
 *                    bound (pctMax); no claim that needs the lower bound moves.
 *
 * Talent modifiers add percentage points to the component they target
 * (Barkskin 20 + Oakskin 10 = 30), design D3.
 */
import type { ILogDatedNumber } from "../utils/logEra";

type TalentMitigationValidation = "promoted" | "unvalidated";

/**
 * The 2026-08-25 PvP hotfix (Blizzard's hotfix notes: "Divine Protection now
 * reduces damage taken by 20% in PvP combat (was 25%)" — server-side, not in
 * DB2). Read at the North American hotfix hour, 15:00 UTC, as
 * `HOTFIX_2026_08_18_EPOCH_MS`; `logDatedNumberAt` gives the old number only
 * to a log certainly before it in every zone.
 */
export const HOTFIX_2026_08_25_EPOCH_MS = Date.UTC(2026, 7, 25, 15, 0, 0);

/**
 * The 2026-09-01 PvP hotfix to Feral's Survival Instincts (Blizzard, "Hotfixes:
 * September 1, 2026", section "September 1, 2026" > Player versus Player >
 * Druid > Feral: "Survival Instincts reduces damage taken by 40% in PvP
 * combat (was 50%)." — server-side, not in DB2: build 12.1.5.70391 still
 * has 50322 at −50 and Feral's PvP aura 1256992 reaches no Survival
 * Instincts). It went live region by region; read off Feral Oakskin
 * holders' pass-through (codex 85-tk-L3-T247-1): US 0.400 at 13:40 UTC and
 * 0.500 at 16:13 UTC on 09-01, EU still 0.406 at 20:39 UTC on 09-01 and
 * 0.500 at 12:00 UTC on 09-02. So a log before 13:40 is before it, one from
 * 09-02 12:00 after it, and one between is neither (`rolloutEndEpochMs`):
 * user ruling via the coordinator, T296.
 */
export const HOTFIX_2026_09_01_FERAL_SI_FROM_EPOCH_MS = Date.UTC(
  2026,
  8,
  1,
  13,
  40,
  0,
);
export const HOTFIX_2026_09_01_FERAL_SI_UNTIL_EPOCH_MS = Date.UTC(
  2026,
  8,
  2,
  12,
  0,
  0,
);

interface ITalentMitigationModifier {
  auraSpellId: string;
  talentSpellId: string;
  /** set when the source is a spec passive (DB2 SpecializationSpells — a
   * spec's PvP aura), not a talent: every player of these specs owns it, and
   * it sits in no talent tree, so `talentModifierOwnershipOf` would say "no"
   * to everyone. Same contract as `ICDModifier.specIds` (GH #163). */
  specIds?: string[];
  /** school mask the modified effect covers */
  schoolMask: number;
  /** today's value — what the resolver uses for a log it cannot date */
  modPct: number;
  /** a value a dated change moved (`logDatedNumberAt`; `since` equals
   * `modPct`): the resolver reads it at the match's date */
  datedModPct?: ILogDatedNumber;
  validation: TalentMitigationValidation;
  /** "promoted" holds for casters of these specs only (the ones the scan
   * measured); any other spec reads the row as "unvalidated". Absent = every
   * spec. */
  promotedSpecIds?: string[];
  /** the modifier fills an aura 87 slot of its own (a different effect index
   * from the one the table row prices), so the game multiplies the two
   * instead of adding points: Evasion's magic with Elusiveness 20 and Bait
   * and Switch 15 reads 0.80 × 0.85 = 0.68 (GH #126 row 234). Absent = the
   * modifier adds points to the row's own effect (Barkskin + Oakskin) */
  ownEffectSlot?: true;
  /** scan evidence: holder unit median, 90 % interval, units (or why not) */
  evidence: string;
}

export const TALENT_MITIGATION_MODIFIERS: readonly ITalentMitigationModifier[] =
  [
    {
      auraSpellId: "22812",
      talentSpellId: "449191",
      schoolMask: 127,
      modPct: 10,
      validation: "promoted",
      evidence:
        "Barkskin + Oakskin: holders 0.688 (90% 0.682–0.697), 302 units, expected 0.70; S2 archive every 30, run 2 2026-09-13. Pooled over every druid spec; split by spec (`--split-spec`, new-season archive every 30, 2026-10-27): Balance 0.704 (0.700–0.712, 103 units), Feral 0.700 (0.700–0.703, 76) — Restoration 0.600 is the next row. Re-run with Restoration excluded (`exceptSpecs`, GH #163 codex astra): 0.700 (0.700–0.705), 179 units / 98 players",
    },
    {
      // GH #163: the Restoration PvP aura's effect #10 (aura 646, the flat PvP
      // modifier) −10 on Barkskin's reduction; its class mask reaches 22812.
      // A spec passive, not a talent — owned by every Restoration druid.
      auraSpellId: "22812",
      talentSpellId: "1256995",
      specIds: ["105"],
      schoolMask: 127,
      modPct: 10,
      validation: "promoted",
      evidence:
        "Barkskin + Oakskin + Restoration PvP aura: Restoration holders 0.600 (90% 0.600–0.603), 123 units / 95 players (player-clustered 0.600–0.603), every one a proven Oakskin holder (the scan counts only those: base 30 assumes it), expected 0.60 (20 + 10 + 10), non-holders (Balance / Feral) 0.70; new-season archive every 30, 2026-10-27. Independent: Restoration Druid study (eval-private runs/rdruid-pvp-2026-10-27, R7) 39.1 % on 2,207 non-crit magic hits, Aug–Oct",
    },
    {
      auraSpellId: "22812",
      talentSpellId: "393618",
      schoolMask: 127,
      modPct: 10,
      validation: "unvalidated",
      evidence:
        "Barkskin + Reinforced Fur (Guardian): 0 holder units with Barkskin as the only table aura; S2 archive every 30, run 2 2026-09-13",
    },
    {
      auraSpellId: "498",
      talentSpellId: "1261562",
      schoolMask: 127,
      modPct: 10,
      validation: "unvalidated",
      evidence:
        "Divine Protection + Shield of Vengeance (Retribution): 0 holder units on aura 498 (Retribution's copy is 403876, not a table entry); S2 archive every 30, run 2 2026-09-13",
    },
    {
      // GH #157 / cat1 #2 (user ruling 2026-11-05: work out the mechanism
      // first). Retribution's own copy, 403876: DB2 aura 87 −20, and
      // 1261562 (aura 107 misc 3 −10, class mask [0, 0, 256, 0] — 498 /
      // 403876 / 1261559) adds 10 points. The corpus took less until the
      // 2026-08-25 PvP hotfix ("Divine Protection now reduces damage taken by
      // 20% in PvP combat (was 25%)", Blizzard hotfix notes; the server-side
      // PvP tuning DB2 does not carry): Retribution holders 0.75–0.77 a day
      // from 08-14 to 08-24, 0.70–0.72 a day from 08-26 to 11-05, while
      // Holy's 498 (the control, same method) stays 0.62–0.66 throughout.
      // So the talent adds 5 points to a log from before the hotfix (25 %,
      // the notes' "was 25%"; measured 24.2) and 10 from it on — user ruling
      // 2026-11-05: price it by date.
      auraSpellId: "403876",
      talentSpellId: "1261562",
      schoolMask: 127,
      modPct: 10,
      datedModPct: {
        cutoverEpochMs: HOTFIX_2026_08_25_EPOCH_MS,
        before: 5,
        since: 10,
      },
      validation: "promoted",
      evidence:
        "Divine Protection (Retribution) + Shield of Vengeance: holders 0.701 (median of unit medians), 480 unit-rounds, every Retribution DP caster a holder, 12.1.5 downloads 10-06..11-05, expected 0.70 (20 + 10); archive 08-26..09-05 0.70–0.72 a day (~260 unit-rounds). Before the 2026-08-25 PvP hotfix 0.758 (605 set, 225 unit-rounds, 08-14..08-24). Control Holy 498 (35 %): 0.649 (256) before, 0.645 (153) after. eval-private runs/cat1-2026-11-05/dp, tmp/dpScan.ts (mitigationTalentScan's per-hit method), 2026-11-05",
    },
    {
      auraSpellId: "33206",
      talentSpellId: "440738",
      schoolMask: 127,
      modPct: 10,
      validation: "promoted",
      evidence:
        "Pain Suppression + 洞悉大局: holders 0.500 (0.500–0.500), 205 units, non-holders 0.600 (70), expected 0.50; S2 archive every 30, run 2 2026-09-13",
    },
    {
      auraSpellId: "264735",
      talentSpellId: "472707",
      schoolMask: 127,
      // DB2 472707 effect #0 (aura 107, op 3, −10, mask reaches 264735) adds
      // to the wall's own −30 BEFORE the wall's PvpMultiplier 0.8333 prices
      // the sum: (30 + 10) × 0.8333 = 33.33, so the talent is worth 8.33
      // points in PvP, not 10 (pipeline T247). The 2026-09-13 scan had it to
      // the digit — holders 0.667 (0.667–0.667) — and was demoted for not
      // reconciling with 0.65; `MITIGATION_TABLE`'s 25 is the same product
      // (2026-09-04 user ruling "PvP 值为官方值"). Whole points, like every
      // row a line prints: 33, the floor of 33.33 — a lower bound either way
      modPct: 8,
      validation: "promoted",
      evidence:
        "Survival of the Fittest + Shell Cover: holders 0.667 (0.667–0.667), 230 units, non-holders 0.752 (217), expected (1 − 40 × 0.8333 / 100) = 0.667; S2 archive every 30, run 2 2026-09-13. Demoted that day against an expected 0.65 (10 points added after the PvP multiplier); promoted 2026-11-25 (pipeline T247) once the arithmetic reconciled: the PvP multiplier applies to base + talent. scan5 talentWallPrinted read at the wall's edges: 112 of the 184 disputed walls on the 605 measured 33 % against a printed 25 %.",
    },
    {
      auraSpellId: "363916",
      talentSpellId: "441180",
      schoolMask: 127,
      modPct: 10,
      validation: "promoted",
      evidence:
        "Obsidian Scales + Hardened Scales: holders 0.600 (0.600–0.612), 42 units, non-holders 0.701 (102), expected 0.60; S2 archive every 30, run 2 2026-09-13",
    },
    {
      auraSpellId: "104773",
      talentSpellId: "317138",
      schoolMask: 127,
      modPct: 15,
      validation: "promoted",
      evidence:
        "Unending Resolve + Strength of Will: holders 0.600 (0.600–0.604), 229 units, non-holders 0.750 (27), expected 0.60; S2 archive every 30, run 2 2026-09-13",
    },
    {
      auraSpellId: "31224",
      talentSpellId: "457034",
      schoolMask: 1,
      modPct: 20,
      validation: "promoted",
      evidence:
        "Cloak of Shadows physical + Bait and Switch: holders 0.707 (0.657–0.800), 23 units, non-holders 0.989 (222), expected 0.80 — interval wider than ±0.04 on S2 every 30 (run 2). PROMOTED on the full new-season archive 2026-09-14 (63,303 files, sharded, same band): holders 0.800 (0.795–0.800), 2,395 units / 1,811 players, non-holders 0.988 (14,793 units)",
    },
    {
      // FLAG (known open deviation, measured 2026-11-19, pipeline T209): on
      // the 605 new-season files the holders read 0.820 on 22 units / 14
      // players, 90 % interval 0.809–0.850 — outside the declared band
      // 0.810–0.890 (expected 0.85 ± 0.04), so this run does not confirm the
      // S2 reading below. DB2's 15 % kept: the unit medians show no plateau
      // and no mechanism supports another value (Game-Behaviour rule 7)
      auraSpellId: "1022",
      talentSpellId: "387801",
      schoolMask: 126,
      modPct: 15,
      validation: "promoted",
      evidence:
        "Blessing of Protection magic + Echoing Blessings: holders 0.845 (0.814–0.875), 23 units, non-holders 0.983 (135), expected 0.85; S2 archive every 30, run 2 2026-09-13",
    },
    {
      // GH #126 row 234 (2026-11-08): Bait and Switch 457034 effect #0, aura
      // 107 op 23 (effect #2) −15 through mask 32 on Evasion's magic aura 87
      // slot ("Magical damage taken reduced by $w3%") — not Elusiveness's
      // effect #1, so the two multiply
      auraSpellId: "5277",
      talentSpellId: "457034",
      schoolMask: 126,
      modPct: 15,
      ownEffectSlot: true,
      validation: "promoted",
      evidence:
        "Evasion magic + Bait and Switch, Elusiveness holders: 0.680 (90% 0.680–0.689), 33 units / 17 players, non-holders 0.800 (258), expected 0.68 = 0.80 × 0.85 (additive would be 0.65); 605 new-season files, 2026-11-08. No holder without Elusiveness on that set (0 units)",
    },
    {
      auraSpellId: "108271",
      talentSpellId: "377933",
      schoolMask: 127,
      modPct: 20,
      validation: "promoted",
      evidence:
        "Astral Shift + Astral Bulwark: holders 0.400 (0.398–0.409), 34 units, non-holders 0.600 (171), expected 0.40; S2 archive every 30, run 2 2026-09-13",
    },
    {
      // Oakskin −10 on Survival Instincts' reduction (DB2 449191 effect #0,
      // aura 107 op 3, class mask [0,262144,128,0] reaching 50322 / 61336:
      // talentEffectInventoryGenerated row 1148134). Demoted 2026-10-30 when
      // the September and later logs read 0.50 for holders; that was Feral's
      // own 50 → 40 hotfix (next row), not the talent.
      auraSpellId: "61336",
      talentSpellId: "449191",
      schoolMask: 127,
      modPct: 10,
      validation: "promoted",
      // user ruling 2026-11-26 (T296): measured on Feral; Oakskin on a
      // Guardian's Survival Instincts keeps a range
      promotedSpecIds: ["103"],
      evidence:
        "Survival Instincts + Oakskin, Feral holders by date (`mitigationTalentScan --split-spec`, 2026-10-31): Aug 13–23 0.400 (24 units / 21 players) = 1 − (50 + 10) %, Sep 0.500 (16 / 8), Oct 1–9 0.514 (15 / 11), Oct 10–19 0.509 (25 / 11), Oct 20–25 0.497 (5 / 4) = 1 − (40 + 10) % after the 2026-09-01 hotfix to Feral's base (next row); Barkskin + Oakskin 0.70 in every slice. Earlier pooled: holders 0.401 (0.400–0.405), 103 units / 80 players, new-season archive every 10 (1,814 files), talent impact audit 2026-09-26. Per hit after the hotfix (fact7, 2026-10-29): 0.376 / 0.743 in Bear, 0.383 / 0.767 in Cat. T296 count (2026-11-26): every self-applied 61336 of the 605 (54) and the 12.1.5 set (47) is a Feral Oakskin holder; Guardian 0 applications (unmeasured: the DB2 row is the only leg)",
    },
    {
      // T296: the 2026-09-01 PvP hotfix (HOTFIX_2026_09_01_FERAL_SI_*), Feral
      // only — server-side, so no DB2 row; carried on Feral's PvP aura
      // 1256992 (the Restoration Barkskin precedent: 1256995) so it reaches
      // Feral alone. Before it 0, from it −10; inside the rollout unsettled.
      auraSpellId: "61336",
      talentSpellId: "1256992",
      specIds: ["103"],
      schoolMask: 127,
      modPct: -10,
      datedModPct: {
        cutoverEpochMs: HOTFIX_2026_09_01_FERAL_SI_FROM_EPOCH_MS,
        before: 0,
        since: -10,
        rolloutEndEpochMs: HOTFIX_2026_09_01_FERAL_SI_UNTIL_EPOCH_MS,
      },
      validation: "promoted",
      evidence:
        'Feral Survival Instincts 50 → 40 % in PvP (Blizzard "Hotfixes: September 1, 2026", section September 1, 2026 > Player versus Player > Druid > Feral). Feral Oakskin holders (base + Oakskin): Aug 13–23 0.400 (24 units / 21 players), Sep–Oct 0.497–0.514 (61 units); rollout per region from codex 85-tk-L3-T247-1: US 0.400 at 09-01 13:40 UTC / 0.500 at 16:13, EU 0.406 at 09-01 20:39 / 0.500 at 09-02 12:00. T296 count (log-stated UTC instants, 2026-11-26): the 605 54 applications all before 09-01 13:40, the 12.1.5 set 47 all from 09-02 12:00, 0 inside the rollout',
    },
    {
      auraSpellId: "186265",
      talentSpellId: "1267218",
      schoolMask: 127,
      modPct: 20,
      validation: "unvalidated",
      evidence:
        "Aspect of the Turtle + 甲壳壁垒: 1 holder unit; S2 archive every 30, run 2 2026-09-13",
    },
    {
      // GH #125: keyed by the table's cast id; the buff on the monk is 120954,
      // which is why the 2026-09-26 scan on 115203 read "no holders". A choice
      // node against Expeditious Fortification 388813. Brewmaster unmeasured.
      auraSpellId: "115203",
      talentSpellId: "388814",
      schoolMask: 127,
      modPct: 10,
      validation: "promoted",
      evidence:
        "Fortifying Brew + Ironshell Brew: Windwalker holders 0.700 (0.696–0.700), 98 units / 68 players, non-holders 0.800 (38); Mistweaver holders 0.700 (0.657–0.816), 5 units, non-holders 0.804 (54), expected 0.70; newseason every 10, 2026-11-02",
    },
    {
      // GH #164 (2026-11-05): Desperate Instincts 205411, aura 107 misc 23 on
      // effect 3 of 212800 (Blur's −25), class mask covering 198589 and
      // 212800. Every Havoc demon hunter of the 605 files holds it; the
      // Devourer's Blur (no holders) is the control. Keyed by the table's
      // cast id, as Ironshell Brew is.
      auraSpellId: "198589",
      talentSpellId: "205411",
      schoolMask: 127,
      modPct: 10,
      validation: "promoted",
      evidence:
        "Blur + Desperate Instincts: Havoc holders 0.650 (90% 0.650–0.652), 139 units / 82 players (player-clustered 0.650–0.652), expected 0.65; Devourer non-holders 0.750 (46 units); new-season 605 files, 2026-11-05 (runs/cat1-2026-11-05/dur/mt-605.txt). The Havoc and Devourer PvP auras' Blur rows (expected 0.85) are out of band on both specs and not modelled",
    },
  ];

const BY_AURA = new Map<string, ITalentMitigationModifier[]>();
for (const row of TALENT_MITIGATION_MODIFIERS) {
  const list = BY_AURA.get(row.auraSpellId) ?? [];
  list.push(row);
  BY_AURA.set(row.auraSpellId, list);
}

export function talentMitigationModifiersFor(
  auraSpellId: string,
): readonly ITalentMitigationModifier[] {
  return BY_AURA.get(auraSpellId) ?? [];
}
