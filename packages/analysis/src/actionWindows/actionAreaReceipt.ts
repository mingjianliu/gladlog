import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { getNpcIdFromGuid, SPIRIT_LINK_TOTEM_NPC_ID } from "../context/timelineHelpers";
import { CAST_ROW_LAG_MAX_MS } from "../utils/castRowLag";
import { isResyncBatchAt } from "../utils/resyncBatch";
import routes from "./actionAreaReceipts.json";
import { type AreaRefreshProof, reviewAreaRefresh } from "./actionAreaRefresh";
import { forestDelivery } from "./actionForestReceipt";
import { type GerminationProof, germinationReceipt, mixedRejuvenationReceipt } from "./actionGerminationReceipt";

export type AreaPress = {
  spellId: string;
  actorId: string;
  atMs: number;
  line: number | null;
  selectedTargetId?: string | null;
};

export type AreaReceipt = {
  germination?: GerminationProof;
  refresh?: AreaRefreshProof;
  summon?: { line: number; atMs: number; owner: string; creature: string; recipient: string };
  pressLine: number;
  line: number;
  atMs: number;
  event: string;
  spellId: string;
};

// Reviewed friendly routes only. SpellEffect 12.1.7 includes direct
// heals, applied buffs, one-hop pulse spells and a separate Holy Nova
// heal. Rallying Cry uses the established 97462 -> 97463 aura mapping.
// No generic "a heal nearby" or later periodic tick is a receipt.
const effects = new Map(Object.entries(routes));

// Only the initial buff from this newly summoned Spirit Link Totem.
// A later pulse, health transfer or a nearby shaman's cast is not evidence.
function linkReceipt(
  caster: ICombatUnit, ally: ICombatUnit, actual: readonly AreaPress[], until: number,
  team: readonly ICombatUnit[], lines: readonly string[], effect: string, event: string,
): AreaReceipt | undefined {
  if (!team.includes(caster) || !team.includes(ally) ||
      !caster.id.startsWith("Player-") || !ally.id.startsWith("Player-")) return;
  const owner = caster.id, recipient = ally.id;
  const presses = actual.filter(p => p.actorId === owner && p.spellId === "98008");
  if (presses.length !== 1) return;
  const p = presses[0];
  const start = p.line;
  if (start === null || !Number.isSafeInteger(start) || start < 0 || start >= lines.length ||
      p.selectedTargetId !== null || p.atMs >= until) return;
  if (start > 0) {
    const prior = parseLine(lines[start - 1]);
    if (!prior || prior.timestamp > p.atMs) return;
  }
  const cast = parseLine(lines[start]);
  if (!cast || cast.timestamp !== p.atMs || cast.eventName !== "SPELL_CAST_SUCCESS" ||
      cast.params[0] !== owner || cast.params[8] !== p.spellId || cast.params[4] !== "0000000000000000") return;

  const close = (at: number) => at < until && Math.abs(at - p.atMs) <= CAST_ROW_LAG_MAX_MS;
  const applications = ally.auraEvents.filter(a => a.spellId === effect && a.destUnitId === recipient &&
    a.logLine.event === event && a.timestamp >= p.atMs && close(a.timestamp));
  for (const aura of applications) {
    const creature = aura.srcUnitId, line = aura.logLine.lineIndex;
    if (line == null || !Number.isSafeInteger(line) || line <= start || line >= lines.length ||
        aura.timestamp !== aura.logLine.timestamp || aura.auraType !== "BUFF" ||
        !/^Creature-\d+-\d+-\d+-\d+-\d+-[0-9a-fA-F]+$/.test(creature) ||
        getNpcIdFromGuid(creature) !== SPIRIT_LINK_TOTEM_NPC_ID) continue;
    if (applications.some(a => a !== aura && a.srcUnitId === creature)) continue;
    const buff = parseLine(lines[line]);
    if (!buff || buff.eventName !== event || buff.timestamp !== aura.timestamp ||
        buff.params[0] !== creature || buff.params[4] !== recipient ||
        buff.params[8] !== effect || buff.params[11]?.trim() !== "BUFF") continue;
    // A previously seen GUID cannot be the new summon. Search by exact
    // fields, not name or NPC type. An overlapping cast has no unique parent.
    let ambiguous = false;
    for (let i = 0; i < start; i++) {
      const text = lines[i];
      if (!text.includes(creature) && !(text.includes(owner) && text.includes(p.spellId))) continue;
      const row = parseLine(text);
      if (row && (row.params[0] === creature || row.params[4] === creature ||
          (row.params[0] === owner && row.params[8] === p.spellId && close(row.timestamp) &&
          (row.eventName === "SPELL_CAST_SUCCESS" || row.eventName === "SPELL_SUMMON")))) {
        ambiguous = true;
        break;
      }
    }
    if (ambiguous) continue;
    let previous = p.atMs;
    let summon: AreaReceipt["summon"];
    for (let i = start + 1; i < lines.length; i++) {
      const row = parseLine(lines[i]);
      if (!row || !(row.timestamp >= previous)) return;
      if (!close(row.timestamp)) {
        if (i <= line) return;
        break;
      }
      previous = row.timestamp;
      const [src, , , , dest, , , , id] = row.params;
      if (row.eventName === "SPELL_CAST_SUCCESS" && src === owner && id === p.spellId) return;
      if (row.eventName === "SPELL_SUMMON" && (dest === creature || (src === owner && id === p.spellId))) {
        if (summon || i >= line || dest !== creature || src !== owner || id !== p.spellId) {
          ambiguous = true;
          break;
        }
        summon = { line: i, atMs: row.timestamp, owner, creature, recipient };
      } else if (!summon && (src === creature || dest === creature)) {
        ambiguous = true;
        break;
      }
      if (i < line && [owner, recipient, creature].includes(dest) &&
          ["UNIT_DIED", "UNIT_DESTROYED", "SPELL_RESURRECT"].includes(row.eventName)) return;
      if (i !== line && src === creature && dest === recipient && id === effect &&
          (row.eventName === event || (i < line && row.eventName.startsWith("SPELL_AURA_")))) return;
    }
    if (ambiguous || !summon) continue;
    const anchors = [p.atMs, summon.atMs, aura.timestamp];
    const restated = [caster, ally].some(holder => {
      const prefix = { id: holder.id, auraEvents: holder.auraEvents.filter(a => a.logLine.timestamp < until) };
      return anchors.some(t => isResyncBatchAt(prefix, t));
    });
    if (!restated) return { pressLine: start, line, atMs: aura.timestamp, event, spellId: effect, summon };
  }
}

export function areaReceipt(
  button: string | null,
  caster: ICombatUnit,
  ally: ICombatUnit,
  actual: readonly AreaPress[],
  until: number,
  team: readonly ICombatUnit[],
  lines?: readonly string[],
  review?: AtomicArenaCombat,
): AreaReceipt | undefined {
  if (!button || caster.id === ally.id) return;
  const route = effects.get(button);
  if (!route) return;
  const [effect, event] = route;
  if (typeof effect !== "string" || typeof event !== "string") return;
  if (button === "155777")
    return lines && germinationReceipt(caster, ally, actual, until, team, lines, effect, event);
  if (button === "98008")
    return lines && linkReceipt(caster, ally, actual, until, team, lines, effect, event);
  const rows = event === "SPELL_HEAL" ? caster.healOut : ally.auraEvents;
  for (const p of actual) {
    if (p.actorId !== caster.id || p.spellId !== button || p.line === null) continue;
    // A shared 392302 cast still selects exactly one player. Bind
    // each additional same-spell application without changing selection.
    if (button === "774" || button === "8936") {
      const primary = team.find((u) => u.id === p.selectedTargetId);
      if (!primary || !team.includes(caster) || !team.includes(ally)) continue;
      const row = forestDelivery(caster, primary, ally, button, p.atMs, p.line, until, team);
      if (row?.logLine.lineIndex != null)
        return { pressLine: p.line, line: row.logLine.lineIndex, atMs: row.timestamp, event, spellId: button };
      continue;
    }
    // 298593 is the Radiance splash. A simultaneous Evangelism can
    // independently generate the same heal; the paid parent is ambiguous.
    if (button === "194509" && caster.spellCastEvents.some((c) =>
      c.srcUnitId === caster.id && c.spellId === "472433" &&
      c.timestamp < until && Math.abs(c.timestamp - p.atMs) <= CAST_ROW_LAG_MAX_MS,
    )) continue;
    // 1180294 -> 762229 is Ascendance's immediate split, not its later
    // restorative ticks. A proc can also open the form without a press.
    if (button === "114052") {
      const forms = caster.auraEvents.filter((a) =>
        a.srcUnitId === caster.id && a.destUnitId === caster.id && a.spellId === button &&
        a.timestamp < until && Math.abs(a.timestamp - p.atMs) <= CAST_ROW_LAG_MAX_MS,
      );
      const [form] = forms;
      if (
        forms.length !== 1 || !form || form.auraType !== "BUFF" ||
        form.logLine.event !== LogEvent.SPELL_AURA_APPLIED || form.logLine.lineIndex == null
      ) continue;
    }
    for (const r of rows) {
      const line = r.logLine.lineIndex;
      if (
        line == null || line === p.line ||
        r.srcUnitId !== caster.id || r.destUnitId !== ally.id ||
        r.spellId !== effect || r.logLine.event !== event ||
        r.timestamp < p.atMs || r.timestamp >= until ||
        r.timestamp - p.atMs > CAST_ROW_LAG_MAX_MS
      ) continue;
      // Reject an ambiguous parent, including a second success that
      // was filtered from the manual press inventory.
      if (caster.spellCastEvents.some((other) =>
        other.srcUnitId === caster.id && other.spellId === button &&
        other.logLine.lineIndex !== p.line && other.timestamp < until &&
        Math.abs(other.timestamp - r.timestamp) <= CAST_ROW_LAG_MAX_MS,
      )) continue;
      return { pressLine: p.line, line, atMs: r.timestamp, event, spellId: effect };
    }
  }
  if (button === "774" && lines)
    return mixedRejuvenationReceipt(caster, ally, actual, until, team, lines);
  // Explicitly enabled by the retrospective producer and its raw trace.
  if (review && route[2] === "SPELL_AURA_REFRESH")
    return reviewAreaRefresh(button, caster, ally, actual, until, team, review);
}
