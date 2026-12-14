import type { ICombatUnit } from "@gladlog/parser-compat";

import {
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionsFor,
  eventTriggersFor,
  type IEventTrigger,
  powerSpendTriggers,
} from "../data/talentScriptedCooldowns";
import {
  CD_INSTANT_SLACK_S,
  playerTalentIdSets,
  unitHoldsScriptedTalent,
} from "./cooldowns";

// Only rules with a directly observable cast or aura trigger. The ledger
// may look ahead to an aura's eventual removal or a nearby cast. Evaluate
// each trigger against its own prefix so later rows cannot change live reads.
const supported = new Set(
  ["152278", "444780", "373035", "63733", "390994", "200183"].map(
    (id) => EVENT_COOLDOWN_REDUCTIONS[id]!,
  ),
);
const targets = new Set([...supported].flatMap((rule) => rule.targets));

export function replayReductions(
  unit: ICombatUnit,
  opening: ICombatUnit,
  start: number,
  end: number,
) {
  const cache = new Map<
    (typeof EVENT_COOLDOWN_REDUCTIONS)[string],
    IEventTrigger[]
  >();
  const holds = (id: string) => unitHoldsScriptedTalent(opening, id);
  const rank = (id: string) =>
    playerTalentIdSets(opening).talentRanks?.get(id) ?? (holds(id) ? 1 : 0);
  return (id: string) => {
    if (!targets.has(id)) return [];
    const applicable = eventReductionsFor(
      id,
      holds,
      String(opening.spec),
    ).filter((r) => supported.has(r));
    return applicable
      .flatMap((rule) => {
        const prior = cache.get(rule);
        if (prior) return prior;
        const casts = unit.spellCastEvents.filter(
          (e) =>
            e.srcUnitId === unit.id &&
            e.logLine.timestamp >= start &&
            e.logLine.timestamp <= end,
        );
        // The log states pre-discount Rage. Bound the spent amount from
        // below by assuming every possible aura discount is active. Keep
        // the ledger's talent gates, exclusions, spec divisor and costs.
        // Anger Management has no free-cast credit or aura multiplier.
        const power = rule.triggerPowerSpend;
        if (power) {
          const floor = {
            ...power,
            costReductions: power.costReductions?.map((red) => ({
              ...red,
              whileAuraId: undefined,
            })),
          };
          const spec = String(opening.spec);
          const rows = powerSpendTriggers(
            { spellCastEvents: casts },
            floor,
            spec,
            holds,
          );
          // A cast's own sample is pre-spend. If the next sample shows
          // exactly the entire stated cost leaving the same pool, credit
          // the difference only when that evidence has arrived. Never
          // bridge a second press or reuse an ambiguous same-tick cost.
          const samples = (unit.advancedActions ?? []).filter(
            (a) => a.advancedActorId === unit.id && a.logLine.lineIndex != null,
          );
          const ordered = samples.sort(
            (a, b) => a.logLine.lineIndex! - b.logLine.lineIndex!,
          );
          const byLine = new Map(
            ordered.map((a, i) => [a.logLine.lineIndex, i]),
          );
          const successes = casts.filter(
            (e) => e.logLine.event === "SPELL_CAST_SUCCESS",
          );
          for (const e of successes) {
            if (
              !power.costReductions?.some(
                (red) => red.whileAuraId && red.castIds.includes(e.spellId),
              )
            )
              continue;
            const cost = e.powerCosts?.find(
              (p) => p.type === power.powerType,
            )?.cost;
            const i = byLine.get(e.logLine.lineIndex);
            if (!cost || i === undefined) continue;
            const first = ordered[i]!,
              next = ordered[i + 1];
            if (
              !next ||
              first.timestamp !== e.timestamp ||
              next.timestamp < e.timestamp ||
              next.timestamp > end ||
              next.timestamp - e.timestamp > CD_INSTANT_SLACK_S * 1000 ||
              successes.some(
                (other) =>
                  other !== e &&
                  other.timestamp >= e.timestamp &&
                  other.timestamp <= next.timestamp,
              )
            )
              continue;
            const prior = first.advancedActorPowers.find(
              (p) => p.type === power.powerType,
            );
            const post = next.advancedActorPowers.find(
              (p) => p.type === power.powerType,
            );
            if (
              !prior ||
              !post ||
              prior.max !== post.max ||
              prior.current - post.current !== cost
            )
              continue;
            const one = { spellCastEvents: [e] };
            const min = powerSpendTriggers(one, floor, spec, holds)[0];
            const full = powerSpendTriggers(
              one,
              { ...power, costReductions: [] },
              spec,
              holds,
            )[0];
            if (min && full && full.seconds > min.seconds)
              rows.push({
                atMs: next.timestamp,
                seconds: full.seconds - min.seconds,
                earnedAtMs: e.timestamp,
              });
          }
          cache.set(rule, rows);
          return rows;
        }
        const times = new Set<number>();
        for (const e of casts) {
          if (e.logLine.event !== "SPELL_CAST_SUCCESS") continue;
          if (rule.triggerCastIds.includes(e.spellId))
            times.add(e.logLine.timestamp);
        }
        for (const a of unit.auraEvents ?? []) {
          if (
            rule.triggerAuraConsumed?.auraIds.includes(a.spellId) ||
            rule.triggerSelfAuraAppliedIds?.includes(a.spellId)
          )
            times.add(a.logLine.timestamp);
        }
        const rows: IEventTrigger[] = [];
        for (const ms of times) {
          if (ms < start || ms > end) continue;
          const prefix = {
            ...opening,
            spellCastEvents: casts.filter((e) => e.logLine.timestamp <= ms),
            auraEvents: (unit.auraEvents ?? []).filter(
              (a) => a.logLine.timestamp <= ms,
            ),
          };
          for (const g of eventTriggersFor(
            prefix,
            [rule],
            holds,
            rank,
            ms,
            undefined,
            undefined,
            start,
          ))
            if (g.atMs === ms && g.seconds > 0 && (g.earnedAtMs ?? ms) >= start)
              rows.push(g);
        }
        cache.set(rule, rows);
        return rows;
      })
      .sort((a, b) => a.atMs - b.atMs);
  };
}
