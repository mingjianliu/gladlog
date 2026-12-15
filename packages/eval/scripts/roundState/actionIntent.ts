import { abilityProfile } from "@gladlog/analysis/src/data/abilityProfile";
import { aimedAtEnemyUnit } from "@gladlog/analysis/src/data/spellTargeting";
import { isHardCcAura } from "@gladlog/analysis/src/utils/cannotCastIntervals";
import { cdHelpsRecipient } from "@gladlog/analysis/src/utils/cooldowns";
import { ATTACKER_SIDE_ABSORB_IDS } from "@gladlog/analysis/src/utils/incomingPressure";

import effects from "./actionEffects.json";
import type { AlternativeConstraint } from "./alternatives";

const periodic = new Set(effects.unpricedHealth);
const chains = new Map(Object.entries(effects.triggeredAbsorbs));

/** A spell's profile describes all recipients, not just the pressing unit.
 * A negative is about the proposed self intervention, never the button. */
export function selfIntervention(id: string, kind: string, ref: string): AlternativeConstraint[] {
  if (kind !== "defensive" && kind !== "heal") return [];
  const issue = (key: "target" | "effect", state: "restricted" | "unknown",
    code: string, reason: string): AlternativeConstraint[] =>
    [{ key, state, required: true, code, reason, refs: [ref, "effect-route:" + id] }];
  if (!cdHelpsRecipient({ spellId: id }, true))
    return issue("target", "restricted", "external-only",
      "This external cannot be used to save its caster");
  const profile = abilityProfile(id);
  if (kind === "heal" && periodic.has(id) && profile.mitigationPct === undefined &&
      !profile.absorbs && profile.immuneSchools === undefined)
    return issue("effect", "unknown", "health-amount-unverified",
      "The only catalogued heal is a zero-base periodic modifier; a positive heal requires separate evidence");
  if (kind !== "defensive" || profile.mitigationPct !== undefined) return [];
  const enemy = aimedAtEnemyUnit(id);
  if (enemy && profile.immuneSchools !== undefined && isHardCcAura(id) && !profile.absorbs)
    return issue("target", "restricted", "hostile-control-immunity",
      "The immunity belongs to the controlled enemy, not the caster");
  if (!profile.absorbs) return [];
  const edges = chains.get(id);
  if (edges?.length && edges.every((child) => ATTACKER_SIDE_ABSORB_IDS.has(child)))
    return issue("target", "restricted", "attacker-side-absorb",
      "The absorb applies to an attacker's output, not a shield on the caster");
  if (enemy)
    return issue("target", "unknown", "hostile-anchor",
      "A caster-side absorb also requires a selectable enemy in reach");
  return [];
}
