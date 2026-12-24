import { parseLine } from "@gladlog/parser";
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import { castCompletionTimes, JUKE_LOOKBACK_MS } from "../utils/castBarOutcomes";
import { parseRawTimestamp } from "../utils/rawStreams";
import { lowerBound, RESYNC_BATCH_MIN_APPLIED, RESYNC_BATCH_SPAN_MS, upperBound } from "../utils/resyncBatch";
import { uniqueOpeningRoster } from "./actionOpening";

type NextUse = { node: number; entry: number; talent: string };
type Source = { aura: string; consumers: string[]; nextUse?: NextUse };
// 71319 Regrowth. Share possible consumers and the selected entry across
// cast time (170811) and Mana (170814). Each effect still needs its own proof.
export const regrowthConsumers = [8936, 200293, 1236647, 1264664];
export const rootsConsumers = [339, 235963, 330873, 460614];
export const naturesSwiftness = {
  aura: "132158",
  nextUse: { node: 82050, entry: 103101, talent: "132158" },
  consumers: [...regrowthConsumers, ...rootsConsumers, 20484, 33786, 33891, 461623, 473909],
};

const combatBoundary = / {2}(?:ARENA_MATCH_START|ARENA_MATCH_END|PLAYER_REGEN_ENABLED)(?:,|$)/;
const relevantEvent = / {2}(?:UNIT_DIED|SPELL_(?:RESURRECT|AURA_[A-Z_]+|DISPEL|STOLEN|CAST_[A-Z_]+|EMPOWER_[A-Z_]+)),/;
const span = RESYNC_BATCH_SPAN_MS;

export function buildNextUseProof(combat: AtomicArenaCombat, unit: ICombatUnit) {
  type AuraRow = ICombatUnit["auraEvents"][number];
  function buildHistory() {
    const boundaries: number[] = [];
    const entries = (combat.rawLines ?? []).flatMap((text, lineIndex) => {
      const boundary = combatBoundary.exec(text);
      if (boundary) {
        const at = parseRawTimestamp(text.slice(0, boundary.index));
        if (at !== null) boundaries.push(at);
      }
      if (!text.includes(unit.id) || !relevantEvent.test(text)) return [];
      const raw = parseLine(text);
      if (!raw) return [];
      const own = raw.params[0] === unit.id;
      const target = raw.params[4] === unit.id;
      const event = raw.eventName;
      return [{ raw, own, target, event, lineIndex, timestamp: raw.timestamp, spellId: String(raw.spell?.spellId ?? "") }];
    });
    const starts = entries.filter(x => x.own && (x.event === "SPELL_CAST_START" || x.event === "SPELL_EMPOWER_START"));
    const successes = entries.filter(x => x.own && x.event === "SPELL_CAST_SUCCESS");
    const ends = castCompletionTimes(starts, successes, JUKE_LOOKBACK_MS);
    const applications = entries.filter(x => x.target && x.event === "SPELL_AURA_APPLIED")
      .map(x => x.timestamp).sort((a, b) => a - b);
    const relevant = entries.filter(x =>
      x.target && /^(UNIT_DIED|SPELL_RESURRECT|SPELL_AURA_|SPELL_DISPEL|SPELL_STOLEN)/.test(x.event) ||
      x.own && /^SPELL_(CAST_|EMPOWER_)/.test(x.event));
    return { rows: new Map(relevant.map(x => [x.lineIndex, x])), starts, ends, applications, relevant, boundaries };
  }
  let history: ReturnType<typeof buildHistory> | undefined;

  return function nextUseProof(source: Source, gain: AuraRow, at: number, since: number) {
    const talent = source.nextUse;
    if (!talent) return;
    const roster = uniqueOpeningRoster(combat, unit, at);
    if (!roster || String(roster.info.specId) !== String(unit.spec)) return;
    const choice = roster.info.talents.filter(([node]) => node === talent.node);
    if (choice.length !== 1 || choice[0]![1] !== talent.entry || choice[0]![2] !== 1) return;

    history ??= buildHistory();
    const applied = gain.logLine.lineIndex == null ? undefined : history.rows.get(gain.logLine.lineIndex);
    if (!applied?.own || !applied.target || applied.spellId !== source.aura || applied.event !== "SPELL_AURA_APPLIED" ||
        applied.raw.params[11]?.trim() !== "BUFF" || applied.timestamp !== gain.timestamp) return;
    const visible = history.relevant.filter(x => x.timestamp >= since && x.timestamp <= at);
    const activations = visible.filter(x => x.own && x.spellId === source.aura && x.event === "SPELL_CAST_SUCCESS" &&
      Math.abs(x.timestamp - applied.timestamp) <= span);
    if (activations.length !== 1) return;
    const activation = activations[0]!;

    // The activation row can precede the aura row. Either endpoint can
    // already be within the grant batch, so reject competing events from
    // the earlier endpoint, including that entire millisecond.
    const opened = Math.min(applied.timestamp, activation.timestamp);
    if (history.boundaries.some(t => opened <= t && t <= at)) return;
    const visibleApplications = history.applications.slice(lowerBound(history.applications, opened - span),
      upperBound(history.applications, at));
    if (visibleApplications.some(t => t >= opened &&
        upperBound(visibleApplications, t + span) - lowerBound(visibleApplications, t - span) >= RESYNC_BATCH_MIN_APPLIED)) return;

    const consumers = new Set(source.consumers);
    if (visible.some(x => x.timestamp >= opened && (
      x.target && (
        x.event === "UNIT_DIED" || x.event === "SPELL_RESURRECT" ||
        x.spellId === source.aura && x.event.startsWith("SPELL_AURA_") && x !== applied ||
        (x.event === "SPELL_DISPEL" || x.event === "SPELL_STOLEN") && String(x.raw.extraSpell?.extraSpellId) === source.aura
      ) ||
      x.own && (consumers.has(x.spellId) || !x.spellId) &&
        (/^SPELL_(CAST_(START|SUCCESS)|EMPOWER_)/.test(x.event) || x.event === "SPELL_CAST_FAILED" && x.timestamp === at)
    ))) return;
    const { starts, ends } = history;
    if (starts.some((x, index) => x.timestamp >= at - JUKE_LOOKBACK_MS && x.timestamp <= at &&
      (ends[index] ?? Infinity) >= at)) return;

    return ["L" + activation.lineIndex, "roster-relative-line:" + roster.row, "talent:" + talent.talent];
  };
}
