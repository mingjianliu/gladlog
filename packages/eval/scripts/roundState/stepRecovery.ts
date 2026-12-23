import { hasteRatingOf, ratingHasteFactorOf } from "@gladlog/analysis/src/data/hasteRating";
import { spellEffectData } from "@gladlog/analysis/src/data/spellEffectData";
import { type Boost, percentageWindows, rechargeWork } from "@gladlog/analysis/src/utils/rechargeHaste";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { CombatUnitSpec as Spec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

// Build 71319, PowerType 19, Power Swell effect 1004197.
// Same-spell refresh extends one modifier. Never stack successive grants.
const powerSwell = "376850";
const essencePerSecond = 0.2;
function swellWindows(unit: ICombatUnit, since: number, start: number, end: number, sourceLine: number) {
  const boosts: Boost[] = [];
  let active: Boost | undefined;
  let prev = -Infinity;
  let prevLine = -1;
  for (const a of unit.auraEvents) {
    const t = a.timestamp;
    if (a.spellId !== powerSwell || a.destUnitId !== unit.id || t < since || t >= end) continue;
    const { event, lineIndex: line, timestamp } = a.logLine;
    const duration = spellEffectData[powerSwell]?.durationSeconds;
    if (a.srcUnitId !== unit.id || a.auraType !== "BUFF" || duration !== 4 ||
        t !== timestamp || t <= prev || line == null || line <= prevLine ||
        (t < start && line >= sourceLine) || (t > start && line <= sourceLine) ||
        end - t <= RESYNC_BATCH_SPAN_MS || isResyncBatchAt(unit, t)) return;
    prev = t;
    prevLine = line;
    if (event === LogEvent.SPELL_AURA_APPLIED) {
      if (active) return;
      active = { id: powerSwell, from: t, to: t + duration * 1000, pct: 100, lines: [line] };
      boosts.push(active);
    } else if (event === LogEvent.SPELL_AURA_REFRESH && active && t < active.to) {
      active.lines.push(line);
      active.to = t + duration * 1000;
    } else if (event === LogEvent.SPELL_AURA_REMOVED && active) {
      active.lines.push(line);
      active.to = Math.min(active.to, t);
      active = undefined;
    } else return;
  }
  return boosts.filter(b => b.to > start).map(b => ({ ...b, from: Math.max(start,b.from), to: Math.min(end,b.to) }));
}

// A payer's pre-spend integer cannot reveal fractional progress. Report
// the interval under known modifiers, never as observed or spendable power.
export function essenceRecovery(unit: ICombatUnit, since: number, start: number, end: number,
  sourceLine: number, nominalBalance: number, cap: number,
  discount?: { aura: string; effect: number; units: number; line: number } |
    { talent: string; effect: number; units: number }) {
  const afterDebit = nominalBalance + (discount?.units ?? 0);
  if (unit.spec !== Spec.Evoker_Preservation && unit.spec !== Spec.Evoker_Augmentation &&
      unit.spec !== Spec.Evoker_Devastation) return;
  const base = ratingHasteFactorOf(unit);
  // SimC uses attack haste here. Do not borrow a divergent spell rating.
  if (!base || unit.info?.statValues?.at(-9) !== hasteRatingOf(unit) ||
      end - start <= RESYNC_BATCH_SPAN_MS || isResyncBatchAt(unit,start)) return;
  const span = percentageWindows(unit,since,start,end,0,0);
  const swell = swellWindows(unit,since,start,end,sourceLine);
  if (!span || span.unpricedAuraRows.length || !swell) return;
  const boosts = [...span.boosts,...swell];
  const work = rechargeWork(start,end,end-start,boosts);
  if (!work) return;
  const gain = work.segments.reduce((v,s) => v + (s.to - s.from) * s.factor,0) * base * essencePerSecond / 1000;
  if (!Number.isFinite(gain)) return;
  return { estimateOnly: true, ...(discount && { discount }), sourceLine, ageMs:end-start, afterDebit, cap, base, boosts, gain,
    low: Math.min(cap,afterDebit+Math.floor(gain)), high: Math.min(cap,afterDebit+Math.ceil(gain)) };
}
