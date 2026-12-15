import { CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import routes from "./actionAreaReceipts.json";

type Press = {
  spellId: string;
  actorId: string;
  atMs: number;
  line: number | null;
};

export type AreaReceipt = {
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

export function areaReceipt(
  button: string | null,
  caster: ICombatUnit,
  ally: ICombatUnit,
  actual: readonly Press[],
  until: number,
): AreaReceipt | undefined {
  if (!button || caster.id === ally.id) return;
  const route = effects.get(button);
  if (!route) return;
  const [effect, event] = route;
  const rows = event === "SPELL_HEAL" ? caster.healOut : ally.auraEvents;
  for (const p of actual) {
    if (p.actorId !== caster.id || p.spellId !== button || p.line === null) continue;
    // Serenity (611) has a distinct nearby-ally heal through 1246517
    // (1254711, targets 132/31). Require the selected unit's primary
    // heal as well. The unselected recipient must have its own child row.
    if (button === "2050") {
      const cast = caster.spellCastEvents.find((c) =>
        c.srcUnitId === caster.id && c.spellId === button && c.timestamp === p.atMs &&
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && c.logLine.lineIndex === p.line,
      );
      const target = cast?.destUnitId;
      if (!target || /^0+$/.test(target) || target === ally.id) continue;
      const primary = caster.healOut.filter((h) =>
        h.srcUnitId === caster.id && h.destUnitId === target && h.spellId === button &&
        h.timestamp >= p.atMs && h.timestamp < until && h.timestamp - p.atMs <= CAST_ROW_LAG_MAX_MS &&
        h.logLine.event === LogEvent.SPELL_HEAL,
      );
      if (primary.length !== 1 || primary[0]!.logLine.lineIndex == null) continue;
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
}
