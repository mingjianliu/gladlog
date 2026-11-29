import kitRaw from "./interruptKitGenerated.json";
import baselineRaw from "./ownCooldownSilencesGenerated.json";
import { effectiveCooldownSeconds, spellEffectData } from "./spellEffectData";
import { officialSilenceIds } from "./spellTags";

const KICK_KIT_IDS = new Set(
  Object.keys((kitRaw as { interrupts: Record<string, unknown> }).interrupts),
);

/**
 * Silences that are a button of their own (pipeline T254, user ruling R107,
 * GH #225-A3: 「带独立冷却的沉默算进 CC USE 和技能清单」): the official DR
 * `silence` category (DB2 `SpellCategories.DiminishType`, `officialSilenceIds`)
 * ∩ a cooldown of its own in DB2 (`effectiveCooldownSeconds`) − the interrupt
 * kit (`interruptKitGenerated.json`: a kick that also silences — Avenger's
 * Shield, Shield of Virtue — stays a kick). Derived, no hand list: Priest
 * Silence 15487 (30 s) and Strangulate 47476 (45 s) among the ids players
 * press; a silence that rides on another cast (Garrote - Silence, Spider
 * Venom, Tightening Grasp) has no cooldown and stays out. Searing Glare and
 * Spell Reflection are not silences in DB2 and were never in. The NPC and
 * variant ids the two official tables also pass never reach a ledger: the
 * cooldown ledger takes a row from this set on the unit's own evidence only
 * (`extractMajorCooldowns`).
 */
export const OWN_COOLDOWN_SILENCE_IDS: ReadonlySet<string> = new Set(
  [...officialSilenceIds].filter(
    (id) =>
      !KICK_KIT_IDS.has(id) &&
      spellEffectData[id] !== undefined &&
      (effectiveCooldownSeconds(id) ?? 0) > 0,
  ),
);

/**
 * Does `spec` (a `CombatUnitSpec` value — the spec id) own the silence as a
 * baseline button? DB2 SpecializationSpells (`genOwnCooldownSilences.ts` →
 * `ownCooldownSilencesGenerated.json`): Shadow owns Silence, so a Shadow
 * Priest who never pressed it still has it (codex 85-tk-L6-T254-1 #1:
 * 2aded593 r13 had no row, r14 — five presses — had one).
 */
export function specOwnsCooldownSilence(
  spellId: string,
  spec: string | undefined,
): boolean {
  if (spec === undefined) return false;
  const row = (
    baselineRaw as {
      specBaseline: Record<string, { specBaseline: number[] }>;
    }
  ).specBaseline[spellId];
  return row?.specBaseline.includes(Number(spec)) ?? false;
}
