import { COMPANION_CAST_ROW_MS,companionTriggerOf } from "@gladlog/analysis/src/utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { REFORESTATION_PROOF } from "@gladlog/analysis/src/utils/hiddenPress";
import { OVERGROWTH_BUFF_ID } from "@gladlog/analysis/src/utils/overgrowthBundle";
import { recordedPassiveRank } from "@gladlog/analysis/src/utils/talentOwnership";
import { parseLine } from "@gladlog/parser";
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import type { AreaPress, AreaReceipt } from "./actionAreaReceipt";
import { forestGrant } from "./actionForestReceipt";

export type GerminationProof = {
  selected: string;
  recipient: string;
  originLine: number;
  grantLine: number;
  spentLine: number;
  castLine: number;
  castMs: number;
  companionLine: number;
  companionMs: number;
  selectedAuraLine: number;
  selectedAuraMs: number;
};

// A single Power of the Archdruid batch can write several Germination
// successes. The retained row can even name a pet. Neither its selection
// nor the nominal cost of the companion is a receipt for this player.
export function germinationReceipt(
  caster: ICombatUnit, ally: ICombatUnit, actual: readonly AreaPress[], until: number,
  team: readonly ICombatUnit[], lines: readonly string[], effect: string, event: string,
): AreaReceipt | undefined {
  const owner = caster.id, recipient = ally.id;
  if (!team.includes(caster) || !team.includes(ally) ||
      !owner.startsWith("Player-") || !recipient.startsWith("Player-")) return;
  const presses = actual.filter(p => p.actorId === owner && p.spellId === effect);
  if (presses.length !== 1) return;
  const { line: pressLine, atMs: first, selectedTargetId: selected } = presses[0];
  if (pressLine == null || !selected || selected === recipient ||
      !(selected.startsWith("Pet-") || team.some(u => u.id === selected))) return;

  const nearby = caster.spellCastEvents.filter(c => c.srcUnitId === owner &&
    c.timestamp < until && Math.abs(c.timestamp - first) <= CAST_ROW_LAG_MAX_MS);
  const companions = nearby.filter(c => c.spellId === "774");
  if (companions.length !== 1 || companions[0].destUnitId !== recipient) return;
  const companion = companions[0];
  const cast = companionTriggerOf(companion, nearby);
  const castLine = cast?.logLine.lineIndex, companionLine = companion.logLine.lineIndex;
  if (!cast || castLine == null || companionLine == null || cast.destUnitId !== recipient ||
      cast.spellId !== effect || cast.timestamp < first || cast.timestamp - first > COMPANION_CAST_ROW_MS ||
      companion.timestamp < cast.timestamp || companion.timestamp - cast.timestamp > COMPANION_CAST_ROW_MS ||
      castLine >= companionLine) return;

  const forest = forestGrant(caster, cast.timestamp, castLine, until, first);
  if (!forest || recordedPassiveRank(forest.loadout, "155675")?.count !== 1) return;
  const { origin, grant, spent, casts, restated } = forest;
  const originLine = origin.logLine.lineIndex!, grantLine = grant.logLine.lineIndex!;
  const spentLine = spent.logLine.lineIndex!;
  const germs = casts.filter(c => c.spellId === effect);
  if (germs.length < 2 || germs.length > 3 || casts.length !== germs.length + 1 ||
      new Set(germs.map(c => c.destUnitId)).size !== germs.length ||
      germs[0].logLine.lineIndex !== pressLine || germs[0].destUnitId !== selected ||
      germs[0].timestamp !== first || !(grantLine < pressLine && pressLine < spentLine) ||
      germs.some(c => c !== cast && (c.logLine.lineIndex == null || c.logLine.lineIndex >= spentLine ||
        c.timestamp < first || c.timestamp > cast.timestamp)) ||
      actual.some(p => p.actorId === owner && p.spellId === "774" && forest.close(p.atMs))) return;

  // Check raw order and identity through the receipt, including any other
  // competing caster-side spend, invalidation or additional application.
  const byLine = new Map(casts.map(c => [c.logLine.lineIndex, c]));
  if (byLine.size !== casts.length || !byLine.has(companionLine) || !byLine.has(castLine)) return;
  const targets = new Set(germs.map(c => c.destUnitId));
  if ([...targets].some(id => !id?.startsWith("Pet-") && !team.some(u => u.id === id))) return;
  const applications = new Map<string, { line: number; ms: number }>();
  let previous = origin.timestamp;
  let checked = 0;
  for (let i = originLine; i < lines.length; i++) {
    const row = parseLine(lines[i]);
    if (!row || !(row.timestamp >= previous)) return;
    const ms = row.timestamp;
    previous = ms;
    if (ms >= until || ms - first > CAST_ROW_LAG_MAX_MS) break;
    const [src, , , , dest, , , , id] = row.params;
    if ((dest === owner || targets.has(dest)) &&
        ["UNIT_DIED", "UNIT_DESTROYED", "SPELL_RESURRECT"].includes(row.eventName)) return;
    if (i === originLine || i === grantLine || i === spentLine) {
      const e = i === originLine ? origin : i === grantLine ? grant : spent;
      if (src !== owner || dest !== e.destUnitId || ms !== e.timestamp ||
          e.logLine.timestamp !== ms || row.eventName !== e.logLine.event || id !== e.spellId) return;
    }
    const expected = byLine.get(i);
    if (expected) {
      const cost = row.castCosts?.[0];
      if (src !== owner || expected.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
          dest !== expected.destUnitId || id !== expected.spellId ||
          row.eventName !== LogEvent.SPELL_CAST_SUCCESS || ms !== expected.timestamp ||
          ms !== expected.logLine.timestamp || row.castCosts?.length !== 1 || !cost ||
          cost.powerType !== 0 || (id === effect ? cost.cost !== 0 : !(cost.cost > 0))) return;
      checked++;
      continue;
    }
    if (src !== owner) continue;
    if (row.eventName === LogEvent.SPELL_CAST_SUCCESS && [effect, "774", "8936"].includes(id)) return;
    if (!forest.close(ms)) continue;
    if (id === OVERGROWTH_BUFF_ID || id === REFORESTATION_PROOF.tree || id === "117679") return;
    if ((id !== effect && id !== "774") || !row.eventName.startsWith("SPELL_AURA_")) continue;
    if (dest === selected || dest === recipient) {
      if (id !== effect || row.eventName !== event || row.params[11]?.trim() !== "BUFF" ||
          applications.has(dest) || i <= (dest === selected ? pressLine : companionLine)) return;
      applications.set(dest, { line: i, ms });
    }
    if (row.eventName === event || row.eventName === LogEvent.SPELL_AURA_REFRESH) targets.add(dest);
  }
  const original = applications.get(selected), received = applications.get(recipient);
  if (!received || !original || checked !== casts.length || targets.size > 3 ||
      restated(ally, received.ms) || restated(caster, first)) return;
  const retained = team.find(u => u.id === selected);
  if (retained && restated(retained, original.ms)) return;
  const matches = ally.auraEvents.filter(a => a.srcUnitId === owner && a.destUnitId === recipient &&
    a.spellId === effect && forest.close(a.timestamp));
  const aura = matches[0];
  if (matches.length !== 1 || aura.auraType !== "BUFF" || aura.logLine.event !== event ||
      aura.timestamp !== received.ms || aura.logLine.timestamp !== received.ms ||
      aura.logLine.lineIndex !== received.line) return;
  return {
    pressLine, line: received.line, atMs: received.ms, spellId: effect, event,
    germination: { selected, recipient, originLine, grantLine, spentLine, castLine, castMs: cast.timestamp,
      companionLine, companionMs: companion.timestamp, selectedAuraLine: original.line, selectedAuraMs: original.ms },
  };
}
