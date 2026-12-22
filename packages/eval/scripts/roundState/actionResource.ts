import inventory from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, CombatUnitPowerType, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { uniqueOpeningRoster } from "./actionOpening";
import { prefixUnit } from "./actionUnitPrefix";

const surge = "114255";
const consumers = new Set([2061, 1262763, 596, 186263]);
const mana = CombatUnitPowerType.Mana;
// 71319 SpellPower 10191. Success rows retain the nominal cost even
// when Surge (114255, effects 2–4) halves the actual mana debit.
const nominal = 10000;
const discounted = 5000;
type Sample = { sampleMs: number | null; sampleLine: number | null };

export function buildActionResource(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  clock: (ms: number) => number | null,
) {
  const lines = combat.rawLines ?? [];
  type Entry = {
    time: number;
    line: number;
    kind: string;
    spell: number | undefined;
    actor: boolean;
    power: { current: number; max: number } | undefined;
  };
  let activity: Entry[] | undefined;
  function rawActivity() {
    return lines.flatMap((raw, line) => {
      if (!raw.includes(unit.id)) return [];
      const row = parseLine(raw);
      if (!row) return [];
      const actor = row.params[0] === unit.id;
      const target = row.params[4] === unit.id;
      const cast = row.eventName === "SPELL_CAST_START" || row.eventName === "SPELL_CAST_SUCCESS" ||
        row.eventName === "SPELL_CAST_FAILED";
      const steals = row.eventName === "SPELL_DISPEL" || row.eventName === "SPELL_STOLEN";
      const reset = row.eventName === "UNIT_DIED" || row.eventName === "SPELL_RESURRECT";
      const transfer = /^SPELL_(?:PERIODIC_)?(?:DRAIN|LEECH|ENERGIZE)$/.test(row.eventName);
      const relevant = cast ? actor : target && (reset || transfer || (steals && row.params[11] === surge));
      const power = row.advanced?.actorGuid === unit.id
        ? row.advanced.powers.find((p) => p.powerType === mana)
        : undefined;
      if (!relevant && !power) return [];
      return [{ time: row.timestamp, line, kind: relevant ? row.eventName : "sample",
        spell: row.spell?.spellId, actor, power }];
    });
  }
  return (id: string, ms: number, sample: Sample, price: number, current: number) => {
    const { sampleMs, sampleLine } = sample;
    if (inventory._meta.build !== "12.1.7.71319" || id !== "186263" || String(unit.spec) !== "256" || price !== nominal ||
        current < discounted || current >= nominal || sampleMs == null || sampleLine == null ||
        !Number.isFinite(current) || ms > sampleMs + 300 ||
        ms <= sampleMs + RESYNC_BATCH_SPAN_MS ||
        isResyncBatchAt(unit, sampleMs))
      return;
    const since = clock(ms);
    if (since == null || sampleMs < since) return;

    const opening = uniqueOpeningRoster(combat, unit, ms);
    // Spell 109186, Discipline tree node 82716, entry 103868. The exact
    // selected entry must already be recorded in this player's opening row.
    if (!opening || opening.info.specId !== 256 ||
        opening.info.talents.filter(([node]) => node === 82716).length !== 1 ||
        !opening.info.talents.some(([node, entry, rank]) =>
          node === 82716 && entry === 103868 && rank === 1)) return;

    const changes = unit.auraEvents.filter((row) =>
      row.spellId === surge && row.destUnitId === unit.id && row.timestamp >= since &&
      row.timestamp <= ms,
    );
    const appliedIndex = changes.map(row => row.logLine.event).lastIndexOf(LogEvent.SPELL_AURA_APPLIED);
    if (appliedIndex < 0) return;
    const activeRows = changes.slice(appliedIndex);
    const [applied, gained, spent, refresh, extra] = activeRows;
    if (!applied || extra || activeRows.some((row) =>
      row.srcUnitId !== unit.id || row.auraType !== "BUFF" || row.logLine.lineIndex == null ||
      row.timestamp !== row.logLine.timestamp || ms <= row.timestamp + RESYNC_BATCH_SPAN_MS ||
      isResyncBatchAt(unit, row.timestamp),
    )) return;
    const duration = buffFullDurationForCaster(surge, prefixUnit(unit, applied.timestamp), applied.timestamp);
    if (duration !== 20 || ms >= applied.timestamp + duration * 1000) return;
    activity ??= rawActivity();
    const consumingCast = spent && activity.find((event) =>
      event.actor && event.kind === "SPELL_CAST_SUCCESS" && !!event.spell && consumers.has(event.spell) &&
      event.line > applied.logLine.lineIndex! && event.line < spent.logLine.lineIndex! &&
      event.time <= spent.timestamp && spent.timestamp - event.time <= 1,
    );
    if (gained && (
      gained.logLine.event !== LogEvent.SPELL_AURA_APPLIED_DOSE || gained.amount !== 2 ||
      !spent || spent.logLine.event !== LogEvent.SPELL_AURA_REMOVED_DOSE || spent.amount !== 1 ||
      gained.timestamp < applied.timestamp || gained.logLine.lineIndex! <= applied.logLine.lineIndex! ||
      spent.logLine.lineIndex! <= gained.logLine.lineIndex! || spent.timestamp < gained.timestamp ||
      (refresh && (refresh.logLine.event !== LogEvent.SPELL_AURA_REFRESH ||
        refresh.timestamp !== spent.timestamp || refresh.logLine.lineIndex! <= spent.logLine.lineIndex!)) ||
      !consumingCast
    )) return;
    const proven = refresh ?? spent ?? applied;
    const rawSample = lines[sampleLine];
    const row = rawSample && parseLine(rawSample);
    const pools = row && row.advanced?.actorGuid === unit.id
      ? row.advanced.powers.filter((p) => p.powerType === mana)
      : [];
    const [pool] = pools;
    if (!row || row.timestamp !== sampleMs || row.eventName === "SPELL_CAST_SUCCESS" ||
        pools.length !== 1 || pool.current !== current ||
        !Number.isFinite(pool.max) || pool.max < current) return;
    // Include the whole query millisecond when excluding same-instant debits.
    // Casts without a decoded cost still veto this short monotonic interval.
    // A later raw observation can also contradict the sampled lower bound
    // without a separately classified resource event.
    if (activity.some((event) => {
      if (event.time > ms) return false;
      const reset = event.kind === "UNIT_DIED" || event.kind === "SPELL_RESURRECT";
      if (reset && event.line > applied.logLine.lineIndex!) return true;
      if (event.kind === "sample") {
        return event.line > sampleLine && event.power !== undefined &&
          (!Number.isFinite(event.power.current) || event.power.current < current ||
           event.power.max !== pool.max || event.power.current > pool.max);
      }
      return event.time >= sampleMs ||
        ((event.line > proven.logLine.lineIndex! || event.time > proven.timestamp) &&
         (event.kind === "SPELL_DISPEL" || event.kind === "SPELL_STOLEN" ||
          (event.actor && event.kind.startsWith("SPELL_CAST_") &&
           (!event.spell || consumers.has(event.spell)))));
    })) return;
    return ["DB2:SpellPower/10191", "DB2:Spell/114255",
      "roster-relative-line:" + opening.row,
      ...(consumingCast ? ["L" + consumingCast.line] : []),
      ...activeRows.map((e) => "L" + e.logLine.lineIndex),
      "L" + sampleLine, "mana:" + current + "/" + discounted];
  };
}
