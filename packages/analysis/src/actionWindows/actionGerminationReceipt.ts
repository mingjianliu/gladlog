import { parseLine } from "@gladlog/parser";
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { COMPANION_CAST_ROW_MS, companionTriggerOf } from "../utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "../utils/castRowLag";
import { REFORESTATION_PROOF } from "../utils/hiddenPress";
import { OVERGROWTH_BUFF_ID } from "../utils/overgrowthBundle";
import { recordedPassiveRank } from "../utils/talentOwnership";
import type { AreaPress, AreaReceipt } from "./actionAreaReceipt";
import { forestGrant } from "./actionForestReceipt";

export const competingHealCasts = ["774", "8936"];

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
    if (row.eventName === LogEvent.SPELL_CAST_SUCCESS && [effect, ...competingHealCasts].includes(id)) return;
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

// A paid Rejuvenation on one teammate can deliver 774 to another while
// Germination lands on the caster. The zero-cost self row alone cannot
// identify that ally. Bind all three NEW buffs and their immediate ticks.
// Keep the original paid row and its selection even when this succeeds.
export function mixedRejuvenationReceipt(
  caster: ICombatUnit, ally: ICombatUnit, actual: readonly AreaPress[], until: number,
  team: readonly ICombatUnit[], lines: readonly string[],
): AreaReceipt | undefined {
  const owner = caster.id;
  const casts = actual.filter(p => p.actorId === owner && p.spellId === "774");
  const [press] = casts;
  const line = press?.line;
  const selected = team.find(u => u.id === press?.selectedTargetId);
  if (casts.length !== 1 || !press || line == null || !selected || !team.includes(ally) ||
      !team.includes(caster) || new Set([owner, selected.id, ally.id]).size !== 3 ||
      ![owner, selected.id, ally.id].every(id => id.startsWith("Player-"))) return;
  const at = press.atMs;
  const germ = "155777";
  const copies = actual.filter(p => p.actorId === owner && p.spellId === germ &&
    Math.abs(p.atMs - at) <= CAST_ROW_LAG_MAX_MS);
  const [copy] = copies;
  if (copies.length !== 1 || !copy || copy.selectedTargetId !== owner || copy.line == null ||
      copy.line >= line || copy.atMs > at || at - copy.atMs > COMPANION_CAST_ROW_MS ||
      at + CAST_ROW_LAG_MAX_MS >= until) return;
  const forest = forestGrant(caster, copy.atMs, line, until);
  if (!forest || recordedPassiveRank(forest.loadout, "155675")?.count !== 1 ||
      forest.casts.length !== 2 || forest.spent.logLine.lineIndex! <= copy.line) return;
  const { origin, grant, spent } = forest;
  const expected = new Map([origin, grant, spent, ...forest.casts].map(e => [e.logLine.lineIndex, e]));
  if (expected.size !== 5 || !expected.has(copy.line) || !expected.has(line)) return;
  const recipients = new Map([[owner, germ], [ally.id, "774"], [selected.id, "774"]]);
  const applications = new Map<string, number>();
  const ticks = new Set<string>();
  let previous = origin.timestamp;
  for (let i = origin.logLine.lineIndex!; i < lines.length; i++) {
    const row = parseLine(lines[i]);
    if (!row || row.timestamp < previous) return;
    previous = row.timestamp;
    if (previous > at + CAST_ROW_LAG_MAX_MS) {
      if (expected.size || ticks.size !== recipients.size) return;
      return { pressLine: line, line: applications.get(ally.id)!, atMs: at,
        spellId: "774", event: LogEvent.SPELL_AURA_APPLIED };
    }
    const [src, , , , dest, , , , id] = row.params;
    if (recipients.has(dest) && ["UNIT_DIED", "UNIT_DESTROYED", "SPELL_RESURRECT"].includes(row.eventName)) return;
    const e = expected.get(i);
    if (e) {
      if (src !== owner || dest !== e.destUnitId || id !== e.spellId || e.timestamp !== previous ||
          e.logLine.timestamp !== previous || e.logLine.event !== row.eventName) return;
      if (i === line || i === copy.line) {
        const cost = row.castCosts?.[0];
        const parent = i === line;
        if (row.eventName !== LogEvent.SPELL_CAST_SUCCESS || !cost || row.castCosts?.length !== 1 ||
            cost.powerType !== 0 || (parent ? !(cost.cost > 0) : cost.cost !== 0) ||
            (parent ? id !== "774" || dest !== selected.id || previous !== at
              : id !== germ || dest !== owner || previous !== copy.atMs)) return;
      }
      expected.delete(i);
      continue;
    }
    if (src !== owner) continue;
    if (row.eventName === LogEvent.SPELL_CAST_SUCCESS &&
        [germ, ...competingHealCasts, REFORESTATION_PROOF.swiftmend].includes(id)) return;
    if (id === REFORESTATION_PROOF.soulOfTheForest || id === OVERGROWTH_BUFF_ID ||
        (forest.close(previous) && (id === REFORESTATION_PROOF.tree || id === "117679"))) return;
    if (id !== "774" && id !== germ) continue;
    if (!forest.close(previous)) continue;
    const who = team.find(u => u.id === dest);
    if (row.eventName === LogEvent.SPELL_AURA_APPLIED) {
      if (!who || recipients.get(dest) !== id || applications.has(dest) || row.params[11]?.trim() !== "BUFF" ||
          forest.restated(who, previous) ||
          (dest === owner ? previous !== copy.atMs || i >= copy.line : previous !== at || i <= line)) return;
      const hits = who.auraEvents.filter(a => a.srcUnitId === owner && a.destUnitId === dest &&
        a.spellId === id && forest.close(a.timestamp));
      const [hit] = hits;
      if (hits.length !== 1 || !hit || hit.logLine.lineIndex !== i || hit.timestamp !== previous ||
          hit.logLine.timestamp !== previous || hit.auraType !== "BUFF" || hit.logLine.event !== row.eventName) return;
      applications.set(dest, i);
    } else if (row.eventName === LogEvent.SPELL_PERIODIC_HEAL &&
        ((id === germ && previous === copy.atMs) || (id === "774" && previous === at))) {
      // A bare event name is not a periodic heal. Use the logged amount,
      // including overheal, strictly as a witness, never as an effect estimate.
      if (row.params.length < 17 || !row.heal || !(row.heal.amount > 0) ||
          !Number.isSafeInteger(row.heal.amount) ||
          recipients.get(dest) !== id || !applications.has(dest) || ticks.has(dest) ||
          (id === germ && i >= copy.line)) return;
      ticks.add(dest);
    } else if (row.eventName.startsWith("SPELL_AURA_")) return;
  }
}
