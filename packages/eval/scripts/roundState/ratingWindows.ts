import { hastePercentFromRating } from "@gladlog/analysis/src/data/hasteRating";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

// SimC 6c33301, Omnium level 289. These are hypotheses, not observed
// player stats. SpellEffect 1306139 (scale -7), 1305510 and 1361883.
export const runeRating = Math.floor(235.7593689 * 0.996836226 * 0.1983923167) * 1.7;
export const runeId = "1287774";
type Layer = { from: number; to: number; line: number };

// Independent lifetimes. REMOVED_DOSE is followed by a REFRESH of the
// remaining stack in real logs. That row does not grant a new ten seconds.
export function ratingWindows(u: ICombatUnit, since: number, start: number, end: number) {
  const layers: Layer[] = [];
  const live: Layer[] = [];
  let last = -Infinity,
    line = -1,
    invalid = false;
  for (const a of u.auraEvents) {
    const t = a.timestamp;
    if (a.spellId !== runeId || a.destUnitId !== u.id || t >= end) continue;
    if (t < since) {
      if (t + 10000 > start) invalid = true;
      continue;
    }
    const { event, lineIndex, timestamp } = a.logLine;
    if (t < last || lineIndex == null || lineIndex <= line || t !== timestamp || a.srcUnitId !== u.id) return;
    line = lineIndex;
    last = t;
    if (event === LogEvent.SPELL_AURA_REFRESH) {
      if (!live.length) invalid = true;
      continue;
    }
    if (event === LogEvent.SPELL_AURA_REMOVED) {
      if (!live.length && t > start) invalid = true;
      for (const l of live) l.to = Math.min(l.to, t);
      live.length = 0;
      if (t <= start) invalid = false;
      continue;
    }
    if (event === LogEvent.SPELL_AURA_REMOVED_DOSE) {
      const first = live.shift();
      if (!first || a.amount !== live.length) invalid = true;
      if (first) first.to = Math.min(first.to, t);
      continue;
    }
    if (event === LogEvent.SPELL_AURA_APPLIED || event === LogEvent.SPELL_AURA_APPLIED_DOSE) {
      if (
        event === LogEvent.SPELL_AURA_APPLIED
          ? live.length !== 0
          : a.amount !== live.length + 1 || !live.length
      )
        invalid = true;
      if (t + RESYNC_BATCH_SPAN_MS >= end || isResyncBatchAt(u, t)) invalid = true;
      const layer = { from: t, to: Math.min(t + 10000, end), line };
      live.push(layer);
      layers.push(layer);
    } else invalid = true;
  }
  if (invalid) return;
  const relevant = layers.filter((l) => l.to > start && l.to > l.from);
  const cuts = [...new Set([start, end, ...relevant.flatMap((l) => [Math.max(start, l.from), l.to])])].sort(
    (a, b) => a - b,
  );
  return cuts.slice(1).flatMap((to, i) => {
    const from = cuts[i];
    const lines = relevant.filter((l) => l.from <= from && l.to >= to).map((l) => l.line);
    return lines.length ? [{ id: runeId, from, to, lines }] : [];
  });
}

// Add all layers *before* the secondary-stat curve, then divide out the
// rating already in the ledger. Percent haste stays multiplicative.
export function ratingDeltaPct(base: number, delta: number) {
  return 100 * ((100 + hastePercentFromRating(base + delta)) / (100 + hastePercentFromRating(base)) - 1);
}
