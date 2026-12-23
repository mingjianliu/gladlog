import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";

export const tempoRule = {
  key: "1250364", spec: "263", targets: ["60103", "17364", "115356"],
  relatedIds: ["1250364", "344179", "384143", "384149", "188196", "188443"],
};

type Cast = ICombatUnit["spellCastEvents"][number];
type Aura = ICombatUnit["auraEvents"][number];

// 12.1.7.71319, SimC consume_maelstrom_weapon. Storage (384143) and
// consumption (384149 modifying 187880 #2) are independent. Require a
// complete self stack history and full depletion on a compatible spell.
// This witnesses stacks spent even if the spell was triggered automatically.
export function indexTempo(unit: ICombatUnit, opening: ICombatUnit, casts: Cast[], start: number) {
  if (String(unit.spec) !== tempoRule.spec || talentRankOf(opening, tempoRule.key) !== 1) return;
  const cap = talentRankOf(opening, "384143") === 1 && talentRankOf(opening, "384149") === 1 ? 10 : 5;
  const rows = unit.auraEvents.filter(a => a.destUnitId === unit.id && a.spellId === "344179");
  const spells = casts.filter(c => c.srcUnitId === unit.id &&
    (c.spellId === "188196" || c.spellId === "188443"));
  const span = RESYNC_BATCH_SPAN_MS;
  function collect(end: number, beforeLine?: number) {
    const visible = (r: Pick<Aura, "timestamp" | "logLine">) => r.timestamp <= end &&
      (beforeLine === undefined || r.logLine.lineIndex == null || r.logLine.lineIndex < beforeLine);
    const holder = beforeLine === undefined ? unit : { id: unit.id, auraEvents: unit.auraEvents.filter(visible) };
    const uses = spells.filter(visible);
    const credits: RechargeEvidence[] = [];
    let previous: Aura | undefined;
    let chain: Aura[] = [];
    const history = rows.filter(visible);
    for (const [i, a] of history.entries()) {
      const t = a.timestamp, line = a.logLine.lineIndex;
      if (line == null || t !== a.logLine.timestamp ||
          (previous && (previous.timestamp > t || previous.logLine.lineIndex! >= line))) break;
      const event = a.logLine.event;
      const fresh = !previous || previous.logLine.event === LogEvent.SPELL_AURA_REMOVED;
      previous = a;
      if (t < start || a.srcUnitId !== unit.id || a.auraType !== "BUFF" || isResyncBatchAt(holder, t)) {
        chain = [];
      } else if (event === LogEvent.SPELL_AURA_APPLIED && fresh) {
        chain = [a];
      } else if (event === LogEvent.SPELL_AURA_APPLIED_DOSE && chain.length && a.amount === chain.length + 1) {
        chain.push(a);
      } else if (event === LogEvent.SPELL_AURA_REFRESH) {
        continue;
      } else {
        const stacks = chain;
        chain = [];
        const first = stacks[0], last = stacks.at(-1);
        if (event !== LogEvent.SPELL_AURA_REMOVED || !first || !last || stacks.length > cap ||
            (history[i + 1]?.timestamp ?? Infinity) <= t + span || t + span >= end || t - first.timestamp >= 30000 ||
            unit.deathRecords?.some(d => visible({ timestamp: d.timestamp, logLine: d }) &&
              d.timestamp >= first.timestamp && d.timestamp <= t + span)) continue;
        const matches = uses.filter(c => Math.abs(c.timestamp - t) <= span);
        const c = matches[0];
        if (matches.length !== 1 || !c || c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
            c.timestamp !== c.logLine.timestamp || c.timestamp > t || c.timestamp <= last.timestamp ||
            c.logLine.lineIndex == null || c.logLine.lineIndex <= last.logLine.lineIndex! ||
            c.logLine.lineIndex >= line) continue;
        credits.push({ kind: "talent", source: tempoRule.key, seconds: stacks.length * 300 / 1000,
          atMs: t, visibleAtMs: t + span + 1,
          lines: [...stacks.map(s => s.logLine.lineIndex!), c.logLine.lineIndex, line] });
      }
    }
    return credits;
  }
  // Each accepted chain depends only on its own closed batch. Rebuild for
  // a line cut because it can hide a competing receipt in that batch.
  const credits = collect(Infinity);
  return (end: number, beforeLine?: number) => beforeLine === undefined
    ? credits.filter(e => e.visibleAtMs! <= end)
    : collect(end, beforeLine);
}
