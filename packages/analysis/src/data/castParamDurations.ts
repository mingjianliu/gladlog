/**
 * Auras whose length is set by a parameter OF THE CAST that produced them —
 * empower level (Evoker breaths) or combo points spent (finishers). GH #65
 * item 1; user ruling 2026-09-22: the two are one shape, done together.
 *
 * No single number describes these: `spellEffectData[id].durationSeconds` is
 * DB2's 0-point / placeholder value (Rip 4, Dream Breath 2) and the corpus mode
 * only ever held 13–57 % of lifetimes. The formula below is the base the
 * talent layer (`BUFF_DURATION_TALENT_MODIFIERS`) then stacks on, exactly like
 * `untalentedBaseSeconds`.
 *
 *   duration = baseSeconds + perUnitSeconds × parameter
 *
 * Every row is a corpus fit that is EXACT on every parameter value the corpus
 * shows (castParamDurationScan.ts, every 60th archive file = 1,056 files /
 * 1,946 rounds, 2026-09-23); the counts are in each note. The parameter is
 * read by `utils/castParam.ts` → `castParamAt`, never inferred.
 */
interface ICastParamDuration {
  param: "empower" | "combo";
  /** Spell ids whose cast carries the parameter (the empower press, or the
   * finisher itself). */
  castIds: readonly string[];
  baseSeconds: number;
  perUnitSeconds: number;
  /** empower only: the level a cast of each id goes out at when it skips
   * the empower — Tip the Scales 「…instantly at its maximum empower level」
   * — 3, or 4 for the Font of Magic id (its tooltip's level IV). Such a cast
   * logs SPELL_CAST_SUCCESS and its effect with no SPELL_EMPOWER_START /
   * END (GH #183: 146 of 146 in 44 files consumed Tip the Scales 370553). */
  maxLevelByCastId?: Readonly<Record<string, number>>;
  /** combo only: a finisher in `castIds` that applies the aura on its own
   * formula, by cast id */
  byCastId?: Readonly<
    Record<string, { baseSeconds: number; perUnitSeconds: number }>
  >;
  note: string;
}

export const CAST_PARAM_DURATIONS: Record<string, ICastParamDuration> = {
  "1079": {
    param: "combo",
    castIds: ["1079", "285381"],
    baseSeconds: 4,
    perUnitSeconds: 4,
    // Primal Wrath 285381: 「applies Rip to all enemies within $A1 yards …
    // 1 point: Rip for ${$s2*2} sec … 5 points: ${$s2*6} sec」, effect 1
    // basePoints 2 — 2 × (CP + 1), half of Rip's own. Pipeline T290,
    // scan5/t290: every Rip applied with no Rip press beside it had a
    // Primal Wrath press there (605 11 of 11, 12.1.5 176 of 179) and was
    // priced at DB2's 4 s; 11 and 144 of them ticked past that, the longest
    // run 12 s (43 applications) = the 5-point length.
    byCastId: { "285381": { baseSeconds: 2, perUnitSeconds: 2 } },
    note: "Rip — 4 × (CP + 1): CP1 8 s ×8/10, CP2 12 ×15/21, CP3 16 ×23/32, CP4 20 ×45/70, CP5 24 ×417/690; the CP5 second tier 19 s ×105 is Circle of Life and Death ×0.8 (24 × 0.8 = 19.2), Veinripper holders sit at 24 = 24 × 0.8 × 1.25 (talent layer, multiplicative). DB2's 4 s is the 0-point base. Applied by Primal Wrath it runs 2 × (CP + 1) (`byCastId`).",
  },
  "1943": {
    param: "combo",
    castIds: ["1943"],
    baseSeconds: 4,
    perUnitSeconds: 4,
    note: "Rupture — 4 × (CP + 1): CP1 8 s ×14/15, CP2 12 ×21/32, CP3 16 ×41/53, CP4 20 ×61/92, CP5 24 ×97/184, CP6 28 ×170/328, CP7 32 ×361/865. No duration talent reaches it.",
  },
  "32645": {
    param: "combo",
    castIds: ["32645"],
    baseSeconds: 0,
    perUnitSeconds: 1,
    note: "Envenom — 1 s per CP: CP1 1 s ×12/12, CP2 2 ×23/25, CP3 3 ×15/18, CP4 4 ×34/38, CP5 5 ×85/107, CP6 6 ×176/224, CP7 7 ×473/605; the CP7 second tier 5 s ×111 is Unstable Toxin −2 s (talent layer). DB2 carries no duration for it.",
  },
  "315341": {
    param: "combo",
    castIds: ["315341"],
    baseSeconds: 2,
    perUnitSeconds: 2,
    note: "Between the Eyes — its own tooltip (12.1.5.70391 zhCN): 1 CP 4 s, 2 6 s, 3 8 s, 4 10 s, 5 12 s, 6 14 s, 7 16 s = 2 + 2 × CP (GH #176, 2026-11-02; 605 file 0284fcd9: lived 16.0 s at 7 CP and 14.0 s at 6 CP). DB2's 2 s is the 0-point base. Applications stack (「多次施加可以重叠生效」).",
  },
  "355941": {
    param: "empower",
    castIds: ["355936", "382614"],
    maxLevelByCastId: { "355936": 3, "382614": 4 },
    baseSeconds: 20,
    perUnitSeconds: -4,
    note: "Dream Breath HoT — 20 − 4 × level: L1 16 s ×467/1,118, L2 12 ×69/101, L3 8 ×49/103, L4 4 ×4/8 (a HIGHER empower heals more up front and leaves a SHORTER HoT); the L1 second tier 22 s ×257 is Deep Exhalation +6 s (talent layer). DB2's 2 s is not the HoT length.",
  },
  "376788": {
    param: "empower",
    castIds: ["355936", "382614"],
    maxLevelByCastId: { "355936": 3, "382614": 4 },
    baseSeconds: 20,
    perUnitSeconds: -4,
    note: "Dream Breath (the echo copy) — same ladder as 355941: L1 16 s ×190/692, L2 12 ×26/46, L3 8 ×7/14, L4 4 ×2/4; Deep Exhalation +6 on top.",
  },
  "357209": {
    param: "empower",
    castIds: ["357208", "382266"],
    maxLevelByCastId: { "357208": 3, "382266": 4 },
    baseSeconds: 30,
    perUnitSeconds: -6,
    note: "Fire Breath DoT — 30 − 6 × level: L1 24 s ×503/1,182, L2 18 ×41/81, L3 12 ×79/172, L4 6 ×7/7. The L1 second tier at 28 s ×81 (+4) is Deep Exhalation with Blast Furnace, a scripted +4 s on both tooltips (talent layer, `BUFF_DURATION_TALENT_MODIFIERS` 357209, GH #183).",
  },
};

/**
 * Auras whose presses each run their own length, the aura up while any of
 * them runs: Between the Eyes' own tooltip (12.1.5 zhCN) 「多次施加可以重叠
 * 生效」. The 12.1.5 log re-states the aura as REMOVED + APPLIED at every
 * press and writes one REMOVED when the last of them ends, so a press made
 * while an earlier one still runs is up until the later of the two ends.
 * Pipeline T397 (ruling 2026-11-30, A1): a `[PRESS]` line's `lasts` is how
 * long the buff stays up after the press — the longest of its own length and
 * what the caster's earlier presses of it still had to run
 * (`pressDuration`). Raw rows of the 605 and the 285-file 12.1.5 set, the
 * `lastsBeyond` cases on nb/b277: 8 of 26 end within 0.01 s of an earlier
 * press's own end (0f780baf r1: a 5-point press printed 12 s, the 7-point
 * one 1 s before it ran on to 15.0 s after it). Registered in
 * curatedIdRegistry.
 */
export const PRESS_APPLICATIONS_OVERLAP: ReadonlySet<string> = new Set([
  "315341", // Between the Eyes
]);

/**
 * Supercharger 470347 (Rogue class tree, 2 ranks) — live 12.1.5 tooltip:
 * "[Shadow Dance / Adrenaline Rush / Kingsbane] supercharges $m1 combo
 * point(s). Damaging finishing moves consume a supercharged combo point to
 * function as if they spent $m2 additional combo points." DB2: effect 0 bp 1
 * (per rank), effect 1 bp 2. Forced Induction 470668: "Increase the bonus
 * granted when a damaging finishing move consumes a supercharged combo point
 * by $s1" (bp 1). The log has no aura for a supercharged point, so it is
 * read off the presses: the charging press leaves `rank` points, each
 * damaging finisher after it takes one.
 *
 * Outlaw only — the spec the corpus shows it on (pipeline T273): Between the
 * Eyes pressed at 7 points on a charged point runs 22.0 s = 2 + 2 × (7 + 3),
 * not 16. Raw rows of the 605 and the 285-file 12.1.5 set, per press the
 * aura instance that expires at 2 + 2 × points (presses a death or the
 * round's end cut are left out): holders, charged — 129 of 142 at points +
 * 3; holders, no point left — 417 of 446 at the points spent; non-holders
 * 279 of 294 at the points spent. Every holder in both sets has both
 * Supercharger ranks and Forced Induction, so one point per rank is seen at
 * rank 2 only and the + 2 without Forced Induction rests on the tooltip.
 * A charging press with points in hand adds to them; counted as replacing
 * them instead, the same presses fit (532 of 574 either way).
 * Open, left flagged (codex 85-tk-L1-T273-1 #4, -1b #2): the points are
 * counted from zero each round, and two presses read as if one had been
 * carried over from the round before — Adrenaline Rush, two finishers,
 * then a Between the Eyes at six points that ran 20.0 s (2d4d9d9d r2) and
 * one at seven that ran 22.0 s (d9ed7bd2 r2). Carrying a surviving rogue's
 * unused points into the next round fits those two and prices a third
 * press 6 s long (e9306c04 r4, 14.0 s): 533 of 574 against 532. The
 * reviewer's rule for the third — a talent change between the rounds
 * clears the points — is an inference from that one press, on no tooltip
 * sentence, and this reader sees one round's presses only: not modelled.
 * Subtlety (Shadow Dance) and Assassination (Kingsbane) are the same
 * tooltip with no corpus split yet: not listed. The cooldown ledger reads
 * this table and the same walk with one point a press
 * (`superchargedFinisherRows`; Restless Blades, talentScriptedCooldowns.ts).
 */
export const SUPERCHARGED_FINISHERS = {
  talentSpellId: "470347",
  /** combo points one consumed supercharged point stands for */
  pointsPerCharge: 2,
  /** Forced Induction: + 1 to it */
  bonusTalentSpellId: "470668",
  bonusPoints: 1,
  bySpec: {
    "260": {
      /** Adrenaline Rush */
      chargeCastIds: ["13750"],
      /** Dispatch, Between the Eyes, Killing Spree, Coup de Grace */
      finisherCastIds: ["2098", "315341", "51690", "441776"],
    },
  } as Readonly<
    Record<
      string,
      { chargeCastIds: readonly string[]; finisherCastIds: readonly string[] }
    >
  >,
} as const;
