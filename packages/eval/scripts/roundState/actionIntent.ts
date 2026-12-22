import { abilityProfile } from "@gladlog/analysis/src/data/abilityProfile";
import { DRUID_FORM_AURA_IDS } from "@gladlog/analysis/src/data/druidForms";
import { aimedAtEnemyUnit } from "@gladlog/analysis/src/data/spellTargeting";
import { isHardCcAura } from "@gladlog/analysis/src/utils/cannotCastIntervals";
import { cdHelpsRecipient } from "@gladlog/analysis/src/utils/cooldowns";
import { ATTACKER_SIDE_ABSORB_IDS } from "@gladlog/analysis/src/utils/incomingPressure";
import { resyncBatchWitnessAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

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

export function balanceFormTransitions(unit: ICombatUnit): number[] {
  if (unit.spec !== CombatUnitSpec.Druid_Balance) return [];
  return unit.auraEvents.filter(r => r.srcUnitId === unit.id && r.destUnitId === unit.id &&
    DRUID_FORM_AURA_IDS.has(r.spellId)).map(r => r.timestamp).sort((a, b) => a - b);
}

// A Balance druid must already be in Bear Form to press Frenzied
// Regeneration. A proc heal is not evidence of a shift or an input.
export function balanceFormGate(unit: ICombatUnit, ms: number, since: number | null): AlternativeConstraint | undefined {
  if (unit.spec !== CombatUnitSpec.Druid_Balance) return;
  const refs = [unit.id + "@" + ms + "/22842"];
  const missing: AlternativeConstraint = {
    key: "form", state: "unknown", required: true, code: "bear-form-unconfirmed",
    reason: "A separate Bear Form shift must be established before Frenzied Regeneration", refs,
  };
  if (since == null) return missing;
  const rows = unit.auraEvents.filter(r => r.timestamp >= since && r.timestamp <= ms &&
    r.srcUnitId === unit.id && r.destUnitId === unit.id && DRUID_FORM_AURA_IDS.has(r.spellId));
  const last = rows.reduce((t, r) => Math.max(t, r.timestamp), -Infinity);
  if (last === ms) return missing;
  const batch = rows.filter(r => r.timestamp === last);
  const starts = batch.filter(r => r.logLine.event === LogEvent.SPELL_AURA_APPLIED);
  const latest = starts[0];
  if (!latest || starts.length !== 1 || latest.logLine.lineIndex == null || latest.auraType !== "BUFF" ||
      batch.some(r => r !== latest && (r.spellId === latest.spellId ||
        r.logLine.event !== LogEvent.SPELL_AURA_REMOVED))) return missing;
  if (unit.auraEvents.some(r => r.timestamp >= last && r.timestamp <= ms &&
    r.logLine.event === LogEvent.SPELL_AURA_APPLIED && (resyncBatchWitnessAt(unit, r.timestamp) ?? Infinity) <= ms))
    return missing;
  refs.push("L" + latest.logLine.lineIndex);
  if (latest.spellId === "5487") return;
  if (latest.spellId !== "24858") return missing;
  return { ...missing, state: "restricted", code: "moonkin-needs-bear",
    reason: "Moonkin Form requires a separate shift before Frenzied Regeneration" };
}
