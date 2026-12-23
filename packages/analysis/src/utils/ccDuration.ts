import { CombatUnitSpec, ICombatUnit } from "@gladlog/parser-compat";

import {
  CC_DURATION_TALENT_MODIFIERS,
  ccFullDurationSeconds,
  NULL_MAGIC_CONFIRMED_CONTROLS,
  OPPRESSING_ROAR_LENGTHENED_MECHANICS,
  OPPRESSING_ROAR_PVP_CC_DURATION_MULT,
  PRISMATIC_BARRIER_DISPEL_TYPE,
  PRISMATIC_BARRIER_PVP_MAGIC_DURATION_MULT,
  SANCTUARY_DURATION_CONFIRMED_CONTROLS,
  SANCTUARY_PVP_CC_DURATION_MULT,
  spellEffectData,
} from "../data/spellEffectData";
import { ccMechanicOf } from "./spellMechanics";
import { recordedPassiveRank, talentModifierOwnershipOf } from "./talentOwnership";

/**
 * Full (undiminished) PvP duration of a CC / root aura AS CAST BY THIS UNIT:
 * `ccFullDurationSeconds` (official DB2, overrides layered) times every
 * `CC_DURATION_TALENT_MODIFIERS` entry the caster is known to hold
 * (`talentModifierOwnershipOf` === "yes"; flat seconds before percentages; "unknown" never lengthens — a claim about a
 * longer CC must rest on evidence the player has the talent). Without a caster
 * it is the plain base duration.
 *
 * GH #44 tail (2026-09-02): the first entry is Resonant Voice → Intimidating
 * Shout 6 → 7.2 s. Consumer: ccBreakAnalysis (the "Xs of CC wasted" estimate
 * — a Warrior with the talent whose Intimidating Shout got broken at 6.5 s
 * used to be told the break wasted nothing).
 */
export function ccFullDurationForCaster(
  spellId: string,
  caster: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> | undefined,
): number | undefined {
  const base = ccFullDurationSeconds(spellId);
  if (base === undefined || !caster) return base;
  let add = 0;
  let mult = 1;
  // talentModifierOwnershipOf, not talentOwnershipOf: a hero talent such as
  // Boneshaker is outside the Fury tree, and the plain predicate's baseline
  // step would call every Fury warrior a holder (GH #96 M3b run 1)
  for (const m of CC_DURATION_TALENT_MODIFIERS[spellId] ?? []) {
    const own = talentModifierOwnershipOf(caster, m.talentSpellId);
    if (m.includedInBase) {
      // the typical base already carries it: only a definite "no" shortens
      if (own === "no") add -= m.addSeconds ?? 0;
      continue;
    }
    if (own === "yes") {
      add += m.addSeconds ?? 0;
      mult *= 1 + (m.pct ?? 0) / 100;
    }
  }
  return (base + add) * mult;
}

/** Does Oppressing Roar on the target lengthen this CC — is the CC's DB2
 * mechanic on one of the Roar's aura-232 rows
 * (`OPPRESSING_ROAR_LENGTHENED_MECHANICS`)? A CC whose mechanic DB2 cannot
 * name is not lengthened: a claim about a longer CC rests on evidence, the
 * rule `ccFullDurationForCaster` applies to an unknown talent. */
export function oppressingRoarLengthens(spellId: string): boolean {
  const mech = ccMechanicOf(spellId);
  return mech !== undefined && OPPRESSING_ROAR_LENGTHENED_MECHANICS.has(mech);
}

/** What sat on the TARGET as a CC landed that changes how long that
 * application runs (read by `ccLandingStateAt` / `ccLandingStateAtMs`,
 * ccBreakAnalysis.ts). */
export interface ICcLandingState {
  /** Oppressing Roar's debuff (`oppressingRoarOnAt`) */
  roar: boolean;
  /** Prismatic Barrier (`prismaticBarrierOnAtMs`, GH #126) */
  prismaticBarrier: boolean;
  /** Confirmed Blessing of Sanctuary already active on a later stun. */
  sanctuary?: boolean;
}

/** Nothing on the target that changes the length. */
export const NO_CC_LANDING_STATE: ICcLandingState = Object.freeze({
  roar: false,
  prismaticBarrier: false,
});

/** Does Prismatic Barrier shorten this CC — is the CC's DB2 dispel type the
 * barrier's aura-245 one (Magic)? No dispel type → not shortened. */
export function prismaticBarrierShortens(spellId: string): boolean {
  return spellEffectData[spellId]?.dispelType === PRISMATIC_BARRIER_DISPEL_TYPE;
}

type CcDurationRecipient = Pick<ICombatUnit, "id" | "spec" | "info">;

const NULL_MAGIC_TALENT_ID = "454842";
// DB2 row 1157779, aura 245, misc0 1 (Magic), passive -35% × PvP 0.29.
const NULL_MAGIC_PVP_DURATION_MULT = 1 - (35 * 0.29) / 100;

function hasRecordedNullMagic(target: CcDurationRecipient): boolean {
  return (
    target.id.startsWith("Player-") &&
    (target.spec === CombatUnitSpec.DeathKnight_Blood ||
      target.spec === CombatUnitSpec.DeathKnight_Frost ||
      target.spec === CombatUnitSpec.DeathKnight_Unholy) &&
    recordedPassiveRank(target, NULL_MAGIC_TALENT_ID)?.count === 1
  );
}

/** Target-side duration factors for an observed application. The recipient
 * opt-in is for factual readings: existing control inference, eligibility and
 * coaching thresholds still use the original factors. */
export function ccApplicationDurationMultiplier(
  spellId: string,
  landing: ICcLandingState,
  factRecipient?: CcDurationRecipient,
): number {
  const roar = landing.roar && oppressingRoarLengthens(spellId);
  const magic = prismaticBarrierShortens(spellId);
  const barrier = landing.prismaticBarrier && magic;
  const existing =
    (roar ? OPPRESSING_ROAR_PVP_CC_DURATION_MULT : 1) *
    (barrier ? PRISMATIC_BARRIER_PVP_MAGIC_DURATION_MULT : 1);
  if (
    !roar &&
    !barrier &&
    factRecipient &&
    landing.sanctuary &&
    SANCTUARY_DURATION_CONFIRMED_CONTROLS.has(spellId)
  )
    return SANCTUARY_PVP_CC_DURATION_MULT;
  // The archive establishes Null Magic in isolation. Keep the existing
  // length when an applicable active modifier makes the combination unknown.
  if (
    !roar && !barrier && magic && factRecipient &&
    NULL_MAGIC_CONFIRMED_CONTROLS.has(spellId) &&
    hasRecordedNullMagic(factRecipient)
  )
    return NULL_MAGIC_PVP_DURATION_MULT;
  return existing;
}

/**
 * Full (undiminished) length of ONE application of a CC / root:
 * `ccFullDurationForCaster` × Oppressing Roar's +30 % when the debuff was on
 * the TARGET as the CC landed (`oppressingRoarOnAt`, ccBreakAnalysis.ts) and
 * the Roar covers the CC's mechanic, × Prismatic Barrier's −15 % when the
 * target's barrier was up at the landing and the CC is a Magic effect
 * (GH #126, `PRISMATIC_BARRIER_PVP_MAGIC_DURATION_MULT`). The caller applies the DR share
 * (`drDurationFactor`). This is what the game did at that application, read
 * from the log — the official number of the spell itself
 * (`ccFullDurationSeconds`, the kit lines, the `[DR: …]` tags) is untouched:
 * "羊本身永远是6秒 除非有龙给的加持续时间的debuff" (user ruling 2026-09-02).
 * Factual readers can also supply the recipient for the verified Null Magic
 * and Blessing of Sanctuary effects.
 *
 * The one arithmetic for "how long was this application going to run":
 * `ccRemainingSeconds` (`[CC BROKEN]` / `[CC REMOVED]`), the incoming-CC
 * `expectedDurationSeconds` (`analyzePlayerCCAndTrinket` — the break binder's
 * "time left" and the "cut short of its official end" test) and the enemy
 * healer lock's `endedBy` (`enemyHealerCcWindows`). Until FT-T07 (D9,
 * 2026-10-10) only the first one applied the Roar, so a Terror of the Skies
 * landing under it read as outliving its own length.
 *
 * Evidence, FT-T07 (605 S2 files, `t07_cc_outlive.py`: applications with a
 * logged REMOVED and no REFRESH): Terror of the Skies 372245 (stun, DB2 3 s)
 * — of the 20 that ran past 3.3 s, 14 had the Roar on the target at the
 * landing; of the 194 at 2.9–3.1 s, none had. 3 × 1.3 = 3.9 s is the long
 * plateau (×16). One caster in one file (7b07c1dee3f0): 3.90 s on the target
 * carrying the Roar and 3.00 s on a totem without it from the same breath;
 * 3.00 s on all three targets in a later round, 8 s after the Roar ran out.
 * The 6 long ones "with no Roar" were the Roar under its other id, 406971
 * (`OPPRESSING_ROAR_AURA_IDS`; 7951f46fcfb3: 3.91 s, the 406971 debuff
 * applied 1.8 s before the stun) — read since FT-T09's follow-up. What is
 * left on the 605 files: 10 Terror of the Skies instances the log REFRESHes
 * mid-stun (two applications inside one APPLIED → REMOVED span;
 * `t09_terrorOutlived.ts`), which this per-application length does not cover.
 */
export function ccFullDurationForApplication(
  spellId: string,
  caster: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> | undefined,
  landing: ICcLandingState,
  factRecipient?: CcDurationRecipient,
): number | undefined {
  const full = ccFullDurationForCaster(spellId, caster);
  return full === undefined
    ? undefined
    : full * ccApplicationDurationMultiplier(spellId, landing, factRecipient);
}
