/**
 * Dispel-backlash CCs — the ONE table for "which aura lands on a dispeller as a
 * backlash, and what CC it is". Consumed by dispelAnalysis (the dispel verdict),
 * ccTrinketAnalysis (which auras become a CC instance) and the timeline's
 * `[CC ON TEAM] … [DISPEL BACKLASH CC: <type>]` tag (CLAUDE.md Shared-Predicate
 * Rule). Dependency-free so every layer can import it without a cycle.
 *
 * Keys are the dispelled debuff, values the aura that lands on the dispeller.
 * Both rows are corpus-established, not assumed:
 *   - 1259790 Unstable Affliction → 196364 (Shadow, `Apply Aura: Silence`, 4 s):
 *     of 528 UA dispels, 406 (76.9 %) put 196364 on the DISPELLER within 3 s.
 *     The pre-12.1 rows (316099/342938 → 196363 "Eye Beam") were deleted
 *     2026-08-21 — 0 occurrences in 10,682 S2 matches.
 *   - 34914 Vampiric Touch → 87204 Sin and Punishment (Magic horror, 3.0 s
 *     observed ×151): archive 1/3 subset, 7,971 VT dispels — 87204 within 3 s
 *     88.3 %, 34914 on the dispeller 0.4 % (GH #80 model run, 2026-09-12).
 *
 * GH #103 (2026-09-23): ccTrinketAnalysis and matchTimeline used to hardcode
 * `"196364" || "34914"` for "a backlash CC is possible" — 34914 is the Vampiric
 * Touch DoT itself, so every VT application/refresh on a teammate became a
 * `[CC ON TEAM] ← Vampiric Touch | 0s [DISPEL BACKLASH CC]` line (2,769 lines
 * in 3,520 archive owner contexts) while the real backlash, 87204, was never
 * tagged. Both sites now read BACKLASH_AURA_CC_TYPE.
 */
export type BacklashCcType = "silence" | "horror";

/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const BACKLASH_CC_SPELL_IDS = new Map<
  string,
  { backlashSpellId: string; ccType: BacklashCcType }
>([
  ["34914", { backlashSpellId: "87204", ccType: "horror" }],
  ["1259790", { backlashSpellId: "196364", ccType: "silence" }],
]);

/** The tag a line carries for a backlash aura: `[DISPEL BACKLASH CC: silence]`. */
export function backlashCcTag(type: BacklashCcType): string {
  return ` [DISPEL BACKLASH CC: ${type}]`;
}

/** Backlash aura id (the one on the dispeller) → the CC it applies. */
export const BACKLASH_AURA_CC_TYPE: ReadonlyMap<string, BacklashCcType> =
  new Map(
    [...BACKLASH_CC_SPELL_IDS.values()].map((v) => [
      v.backlashSpellId,
      v.ccType,
    ]),
  );

/** Backlash aura id → the dispelled debuff it answers (196364 → 1259790). */
export const BACKLASH_DEBUFF_OF: ReadonlyMap<string, string> = new Map(
  [...BACKLASH_CC_SPELL_IDS].map(([debuff, v]) => [v.backlashSpellId, debuff]),
);

/** User ruling R126 (2026-12-02, GH #258 A9, 「单列，仍算总伤害」): the damage
 * a backlash deals under its own id is its own ability when it would
 * otherwise print under the debuff's name — Unstable Affliction's 196364 is
 * named "Unstable Affliction" like the DoT 1259790, so a Top-sources entry
 * summed the dispeller's backlash into the warlock's DoT (f7a1d2c2 r0
 * 1:42–1:52: 510k, 327k of it the backlash). It still counts in every total.
 * The suffix the label takes. */
export const BACKLASH_DAMAGE_SUFFIX = " (dispel backlash)";

/** R126: does this damage spell take `BACKLASH_DAMAGE_SUFFIX` — a backlash
 * aura whose English name is its debuff's (196364 "Unstable Affliction" like
 * the DoT 1259790; Sin and Punishment keeps its own name)? `englishNameOf`
 * resolves an id (this module stays dependency-free). The one test of
 * `damageSpellLabel` (prompt) and the desktop's `spellLabel` /
 * `displaySpellName` (user ruling 12-05 「桌面也单列」). */
export function backlashSharesDebuffName(
  spellId: string,
  englishNameOf: (id: string) => string,
): boolean {
  const debuff = BACKLASH_DEBUFF_OF.get(spellId);
  return (
    debuff !== undefined && englishNameOf(debuff) === englishNameOf(spellId)
  );
}

/** Pipeline T392, user ruling 2026-11-30: is this aura a dispel backlash —
 * the control a unit takes from its own dispel (Sin and Punishment 87204,
 * the Unstable Affliction silence 196364)? Such a control is the dispeller's
 * own doing, not the enemy's pressure: it never counts toward how dangerous
 * a burst was (`ccSecondsInSpan`, the burst healer-CC share). */
export function isDispelBacklashAura(spellId: string): boolean {
  return BACKLASH_AURA_CC_TYPE.has(spellId);
}
