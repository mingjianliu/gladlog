import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { REFORESTATION_PROOF, REFORESTATION_SOTF_LAG_MS } from "@gladlog/analysis/src/utils/hiddenPress";
import { OVERGROWTH_BUFF_ID } from "@gladlog/analysis/src/utils/overgrowthBundle";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { recordedPassiveRank } from "@gladlog/analysis/src/utils/talentOwnership";
import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

// Germination can write the retained row just before the Soul removal.
// Only that reader supplies a separate, validated batch start.
export function forestGrant(
  caster: ICombatUnit, at: number, line: number, until: number, firstAt = at,
) {
  if (caster.spec !== CombatUnitSpec.Druid_Restoration) return;
  const close = (ms: number) => ms < until && Math.abs(ms - at) <= CAST_ROW_LAG_MAX_MS;
  // Channeled copies are ambiguous even after the channel's start.
  // Do not infer its end from an absent aura or a later heal.
  if (caster.spellCastEvents.some((e) =>
    e.srcUnitId === caster.id && e.timestamp < until && e.timestamp <= at + CAST_ROW_LAG_MAX_MS &&
    (e.spellId === "391528" || e.spellId === "323764")
  )) return;
  const nearby = caster.spellCastEvents.filter((e) =>
    e.srcUnitId === caster.id && close(e.timestamp),
  );
  if (nearby.some((e) =>
    e.spellId === REFORESTATION_PROOF.tree || e.spellId === "117679" || e.spellId === "203651"
  )) return;
  const casts = nearby.filter((e) =>
    (e.spellId === "774" || e.spellId === "8936" || e.spellId === "155777"),
  );
  const loadout = { ...caster, spellCastEvents: [], auraEvents: [] };
  if (recordedPassiveRank(loadout, "392302")?.count !== 1) return;
  const soul = REFORESTATION_PROOF.soulOfTheForest;
  const own = caster.auraEvents.filter((e) =>
    e.destUnitId === caster.id && e.timestamp < until && e.timestamp <= at + CAST_ROW_LAG_MAX_MS,
  );
  if (own.some((e) => close(e.timestamp) &&
    (e.spellId === OVERGROWTH_BUFF_ID || e.spellId === REFORESTATION_PROOF.tree || e.spellId === "117679")
  )) return;
  const buffs = own.filter((e) => e.spellId === soul);
  const grant = buffs.at(-2), spent = buffs.at(-1);
  const duration = buffFullDurationForCaster(soul, loadout);
  const restated = (u: ICombatUnit, ms: number) => isResyncBatchAt({
    id: u.id, auraEvents: u.auraEvents.filter((e) => e.timestamp < until),
  }, ms);
  if (
    !duration || !grant || !spent ||
    grant.srcUnitId !== caster.id || spent.srcUnitId !== caster.id ||
    grant.auraType !== "BUFF" || spent.auraType !== "BUFF" ||
    grant.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
    spent.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
    grant.logLine.lineIndex == null || spent.logLine.lineIndex == null ||
    grant.logLine.lineIndex >= spent.logLine.lineIndex || spent.logLine.lineIndex >= line ||
    spent.timestamp !== at || at - grant.timestamp <= CAST_ROW_LAG_MAX_MS ||
    at - grant.timestamp >= duration * 1000 - CAST_ROW_LAG_MAX_MS ||
    restated(caster, grant.timestamp) || restated(caster, at)
  ) return;

  const swiftmends = caster.spellCastEvents.filter((e) =>
    e.srcUnitId === caster.id && e.spellId === REFORESTATION_PROOF.swiftmend &&
    e.logLine.event === LogEvent.SPELL_CAST_SUCCESS && e.timestamp <= grant.timestamp &&
    grant.timestamp - e.timestamp <= REFORESTATION_SOTF_LAG_MS,
  );
  const [origin] = swiftmends;
  if (
    swiftmends.length !== 1 || !origin || origin.logLine.lineIndex == null ||
    origin.logLine.lineIndex >= grant.logLine.lineIndex
  ) return;
  if (caster.spellCastEvents.some((e) =>
    e.srcUnitId === caster.id && e.timestamp >= origin.timestamp && e.timestamp < firstAt &&
    (e.spellId === "774" || e.spellId === "8936" || e.spellId === "155777")
  )) return;

  return { origin, grant, spent, casts, loadout, restated, close };
}

// Spell 392302 and the 114108 aura text refer to SpellEffect 1030404
// for two extra Rejuvenation or Regrowth targets. Require the same effect
// on both recipients. A second HoT alone is not a cast on this ally.
export function forestDelivery(
  caster: ICombatUnit,
  primary: ICombatUnit,
  ally: ICombatUnit,
  id: string,
  at: number,
  line: number,
  until: number,
  team: readonly ICombatUnit[],
) {
  if (primary.id === ally.id) return;
  const forest = forestGrant(caster, at, line, until);
  if (!forest) return;
  const { casts, restated, close } = forest;
  const [cast] = casts;
  if (
    casts.length !== 1 || !cast || cast.spellId !== id || cast.destUnitId !== primary.id ||
    cast.timestamp !== at || cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
    cast.logLine.lineIndex !== line
  ) return;

  // SpellEffect 1030404 permits two additional allies at most.
  const recipients = team.filter((u) => u.auraEvents.some((e) =>
    e.srcUnitId === caster.id && e.destUnitId === u.id && e.spellId === id && close(e.timestamp) &&
    (e.logLine.event === LogEvent.SPELL_AURA_APPLIED || e.logLine.event === LogEvent.SPELL_AURA_REFRESH),
  ));
  if (recipients.length > 3) return;
  const used = new Set([line]);
  for (const unit of [primary, ally]) {
    const rows = unit.auraEvents.filter((e) =>
      e.srcUnitId === caster.id && e.destUnitId === unit.id && e.spellId === id && close(e.timestamp),
    );
    const [row] = rows;
    if (
      rows.length !== 1 || !row || row.auraType !== "BUFF" || row.logLine.lineIndex == null ||
      row.logLine.lineIndex <= line || used.has(row.logLine.lineIndex) || row.timestamp < at ||
      row.logLine.event !== LogEvent.SPELL_AURA_APPLIED || restated(unit, row.timestamp)
    ) return;
    used.add(row.logLine.lineIndex);
    if (id === "8936") {
      const hits = caster.healOut.filter((e) =>
        e.srcUnitId === caster.id && e.destUnitId === unit.id && e.spellId === id &&
        e.logLine.event === LogEvent.SPELL_HEAL && close(e.timestamp),
      );
      const [hit] = hits;
      if (
        hits.length !== 1 || !hit || hit.timestamp < at || hit.logLine.lineIndex == null ||
        hit.logLine.lineIndex <= line || used.has(hit.logLine.lineIndex)
      ) return;
      used.add(hit.logLine.lineIndex);
    }
    if (unit === ally) return row;
  }
}
