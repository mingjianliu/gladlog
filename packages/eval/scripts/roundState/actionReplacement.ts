import { reviewedBuild } from "@gladlog/analysis/src/data/mechanismBuilds";
import inventory from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";
import { PATCH_121_GOLIVE_EPOCH_MS } from "@gladlog/analysis/src/utils/drAnalysis";
import { logDatedAt, logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import { getPlayerTalentRanks } from "@gladlog/analysis/src/utils/talents";
import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { OPENING_BATCH_SKEW_MS, uniqueOpeningRoster } from "./actionOpening";
import type { AlternativeConstraint } from "./alternatives";

// TraitNodeEntry 124904 -> TraitDefinition 129742. The other definition
// of 399491 (106394) does not replace Vivify. Check the actual entry.
// The general replacement table deliberately omits short cooldowns.
export function actionReplacement(combat: AtomicArenaCombat, unit: ICombatUnit) {
  if (!reviewedBuild("vivifyReplacement", inventory._meta.build) || Number(unit.spec) !== 270) return;
  const start = combat.startTime;
  // Both IDs and the override agree across 12.1.0, 12.1.5 and 12.1.7.
  // Earlier and uncertain log dates cannot establish this replacement.
  if (!logDatedAt({
    cutoverEpochMs: PATCH_121_GOLIVE_EPOCH_MS,
    before: false, since: true, uncertainTakes: "before",
  }, logInstantOf(combat, start))) return;
  const end = start + OPENING_BATCH_SKEW_MS;
  const roster = uniqueOpeningRoster(combat, unit, end + 1);
  if (!roster || roster.info.specId !== 270) return;
  const choices = roster.info.talents.filter(([node]) => node === 101120);
  if (choices.length !== 1 || choices[0]![1] !== 124904 || choices[0]![2] !== 1) return;
  const talents = roster.info.talents.map(([id1, id2, count]) => ({ id1, id2, count }));
  if (getPlayerTalentRanks(270, talents)?.get("399491") !== 1) return;

  // A failed request can carry the old ID even when the player actually
  // presses the replacement. A start, success or fresh roster vetoes it.
  let veto = Infinity;
  for (const [index, raw] of (combat.rawLines ?? []).entries()) {
    if (index + 1 === roster.row || !raw.includes(unit.id)) continue;
    if (!raw.includes("COMBATANT_INFO,") && !raw.includes(",116670,")) continue;
    const line = parseLine(raw);
    if (!line || line.timestamp < start || line.params[0] !== unit.id) continue;
    if (line.eventName === "COMBATANT_INFO" ||
        ((line.eventName === "SPELL_CAST_START" || line.eventName === "SPELL_CAST_SUCCESS") &&
          String(line.params[8]) === "116670"))
      veto = Math.min(veto, line.timestamp);
  }
  for (const event of [...(unit.castStartEvents ?? []), ...unit.spellCastEvents])
    if (event.srcUnitId === unit.id && event.spellId === "116670" && event.timestamp >= start &&
        (event.logLine.event === LogEvent.SPELL_CAST_START || event.logLine.event === LogEvent.SPELL_CAST_SUCCESS))
      veto = Math.min(veto, event.timestamp);

  return (id: string, ms: number): AlternativeConstraint | undefined => {
    if (id !== "116670" || ms <= end || ms >= veto || ms > combat.endTime ||
        !uniqueOpeningRoster(combat, unit, ms)) return;
    return {
      key: "button-stock", code: "opening-button-replaced", required: true,
      state: "restricted",
      reason: "This opening Mistweaver talent replaces Vivify with Sheilun's Gift",
      refs: [unit.id + "@" + ms + "/" + id, "roster-relative-line:" + roster.row,
        "DB2:" + inventory._meta.build, "DB2:TraitNodeEntry/124904",
        "DB2:TraitDefinition/129742", "talent:101120/124904/1", "replaced-by:399491"],
    };
  };
}
