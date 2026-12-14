import { ZONE_EXTERNAL_RADIUS_YD } from "@gladlog/analysis/src/analysis/candidates/death";
import { arenaObstacles } from "@gladlog/analysis/src/data/arenaGeometry";
import { allyTargetKind } from "@gladlog/analysis/src/data/spellAllyTargetKind";
import {
  hasOfficialTargeting,
  reachesAlly,
} from "@gladlog/analysis/src/data/spellTargeting";
import { firstSampleAfter } from "@gladlog/analysis/src/utils/binarySearch";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import {
  ALLY_REACH_GRANTED_BY_TALENT,
  FORBEARANCE_AURA_ID,
  FORBEARANCE_SECONDS,
  forbearanceBlocks,
  unitHoldsScriptedTalent,
} from "@gladlog/analysis/src/utils/cooldowns";
import { positionPairEvidence } from "@gladlog/analysis/src/utils/losAnalysis";
import {
  pastPositionAt,
  type PositionSampleEvidence,
} from "@gladlog/analysis/src/utils/replayPosition";
import type { buildRescueState } from "@gladlog/analysis/src/utils/rescueState";
import { ownSamples } from "@gladlog/analysis/src/utils/roundSamples";
import {
  isPlaceholderReach,
  RANGE_HITBOX_SLACK_YD,
  SPATIAL_PARADOX_HEALER_AURA_ID,
  spellRadiusForCaster,
  spellRangeForCaster,
  spellReachToAccuse,
} from "@gladlog/analysis/src/utils/spellRange";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import type { AlternativeConstraint } from "./alternatives";

type Candidate = {
  actorId: string;
  targetId: string;
  spellId: string | null;
};

type RescueRoster = Pick<ReturnType<typeof buildRescueState>, "players">;

// These placements use the listed cast range plus radius as a permissive
// maximum. No ground placement or channel/pulse recipient is inferred.
const PLACED_AREAS = new Set(["51052", "62618", "98008", "34861"]);
const CASTER_AREAS = new Set(["97462", "388615"]);

function pointEvidence(sample: PositionSampleEvidence) {
  return {
    point: sample.point ? { x: sample.point[0], y: sample.point[1] } : null,
    gap:
      sample.state === "fresh"
        ? undefined
        : (`${sample.state}-position` as const),
  };
}

function auraAt(rows: readonly ISpellEvent[], ms: number) {
  let latest: ISpellEvent | undefined;
  for (const row of rows) {
    if (row.timestamp > ms) break;
    latest = row;
  }
  // With no proposed cast line, all aura changes in this batch are ambiguous.
  if (latest?.timestamp === ms) return { ambiguous: true, latest };
  return {
    ambiguous: false,
    latest:
      latest?.logLine.event === LogEvent.SPELL_AURA_REMOVED
        ? undefined
        : latest,
  };
}

export function buildActionReach(
  combat: AtomicArenaCombat,
  rescue: RescueRoster,
) {
  const roster = new Map(rescue.players.map((p) => [p.id, p.side]));
  const positions = new Map<string, ReturnType<typeof ownSamples>>();
  const auras = new Map<string, ISpellEvent[]>();
  const rangeBySpell = new Map<
    string,
    { nominal: number | null; upper: number | null }
  >();
  const zone = combat.startInfo.zoneId;

  function position(unit: ICombatUnit, ms: number) {
    let rows = positions.get(unit.id);
    if (!rows) {
      rows = ownSamples(unit).filter((r) => r.timestamp <= combat.endTime);
      positions.set(unit.id, rows);
    }
    const end = firstSampleAfter(rows, ms);
    const last = rows[end - 1];
    const sample = pastPositionAt(ms, last);
    // A timestamp gives no order relative to the hypothetical action. Do not
    // use a coordinate when the same batch puts this unit in another place.
    const lines: number[] = [];
    if (sample.point && last) {
      for (let i = end - 2; rows[i]?.timestamp === last.timestamp; i--) {
        const row = rows[i]!;
        if (
          row.advancedActorPositionX === sample.point[0] &&
          row.advancedActorPositionY === sample.point[1]
        )
          continue;
        if (row.logLine.lineIndex != null) lines.push(row.logLine.lineIndex);
        return { ...sample, point: null, conflicting: true, lines };
      }
    }
    return { ...sample, conflicting: false, lines };
  }

  function aura(unit: ICombatUnit, id: string, ms: number) {
    const key = `${unit.id}/${id}`;
    let rows = auras.get(key);
    if (!rows) {
      rows = unit.auraEvents
        .filter(
          (row) =>
            row.spellId === id &&
            row.destUnitId === unit.id &&
            row.timestamp >= combat.startTime &&
            (row.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
              row.logLine.event === LogEvent.SPELL_AURA_REFRESH ||
              row.logLine.event === LogEvent.SPELL_AURA_REMOVED),
        )
        .sort(
          (a, b) =>
            a.timestamp - b.timestamp ||
            (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
        );
      auras.set(key, rows);
    }
    return auraAt(rows, ms);
  }

  function ranges(caster: ICombatUnit, id: string) {
    const key = `${caster.id}/${id}`;
    let known = rangeBySpell.get(key);
    if (!known) {
      const areaRadius = ZONE_EXTERNAL_RADIUS_YD[id];
      known = {
        nominal: isPlaceholderReach(id)
          ? null
          : spellRangeForCaster(caster, id),
        upper:
          areaRadius !== undefined
            ? areaRadius + RANGE_HITBOX_SLACK_YD
            : isPlaceholderReach(id)
              ? null
              : spellReachToAccuse(caster, id),
      };
      rangeBySpell.set(key, known);
    }
    return known;
  }

  return (
    { actorId, targetId, spellId: id }: Candidate,
    ms: number,
    liveSkill = false,
  ): AlternativeConstraint[] | undefined => {
    const actor = combat.units[actorId],
      target = combat.units[targetId];
    if (
      !id ||
      !actor ||
      !target ||
      !roster.has(actorId) ||
      !roster.has(targetId)
    )
      return;
    if (!Number.isFinite(ms) || ms < combat.startTime || ms > combat.endTime)
      return;
    const refs = [`${actorId}@${ms}/${id}`, `${targetId}@${ms}`];
    const check = (
      key: string,
      state: AlternativeConstraint["state"],
      code: string,
      reason: string,
    ): AlternativeConstraint => ({
      key,
      state,
      code,
      reason,
      refs: [...refs],
      required: true,
    });

    const same = actorId === targetId;
    if (roster.get(actorId) !== roster.get(targetId))
      return [
        check(
          "target",
          "restricted",
          "not-friendly",
          "The proposed recipient is on the opposing team",
        ),
      ];
    const grant = ALLY_REACH_GRANTED_BY_TALENT[id];
    if (!same && grant) {
      // A copied aura need not follow the selected cast target. Even a
      // verified talent does not establish which ally would receive it.
      const held = unitHoldsScriptedTalent(actor, grant);
      if (held) refs.push("talent:" + grant);
      return [
        check(
          "reach",
          "unknown",
          held ? "ally-copy-recipient" : "ally-copy-talent",
          held
            ? "A talent allows an ally copy but does not identify its recipient"
            : "An ally copy requires a verified talent and recipient",
        ),
      ];
    }
    if (!same && hasOfficialTargeting(id) && !reachesAlly(id))
      return [
        check(
          "target",
          "restricted",
          "no-friendly-effect",
          "The official effect table has no effect on another ally",
        ),
      ];

    if (forbearanceBlocks(actor, id)) {
      const gate = aura(target, FORBEARANCE_AURA_ID, ms);
      if (gate.latest) {
        const row = gate.latest;
        const inOwnBatch =
          row.srcUnitId === actorId &&
          ms - row.timestamp <= AURA_BEFORE_CAST_ROW_MAX_MS;
        const duration =
          buffFullDurationForCaster(
            FORBEARANCE_AURA_ID,
            combat.units[row.srcUnitId ?? ""],
            row.timestamp,
          ) ?? FORBEARANCE_SECONDS;
        if (
          row.logLine.lineIndex != null &&
          !gate.ambiguous &&
          !inOwnBatch &&
          ms - row.timestamp < duration * 1000
        ) {
          refs.push(`L${row.logLine.lineIndex}`);
          return [
            check(
              "target",
              "restricted",
              "recipient-forbearance",
              "A prior Forbearance application still prevents this spell on the recipient",
            ),
          ];
        }
      }
    }
    if (same) return;

    const unitTarget = allyTargetKind(id) === "unit";
    const casterArea = id in ZONE_EXTERNAL_RADIUS_YD || CASTER_AREAS.has(id);
    const placedArea = PLACED_AREAS.has(id);
    if (!unitTarget && !casterArea && !placedArea) return;
    const paradox = aura(actor, SPATIAL_PARADOX_HEALER_AURA_ID, ms);
    // A selected unit effect can have a second splash route to the recipient.
    // Keep the existing model rather than interpreting its cast range as that
    // route's coverage or caster-to-recipient LoS.
    if (unitTarget && spellRadiusForCaster(actor, id) !== null) return;
    if (unitTarget && liveSkill && !paradox.latest) return;

    const a = position(actor, ms);
    const b = position(target, ms);
    for (const row of [a, b]) {
      if (row.sampleLine != null) refs.push(`L${row.sampleLine}`);
      refs.push(...row.lines.map((line) => `L${line}`));
    }
    const conflict = a.conflicting || b.conflicting;

    const pa = pointEvidence(a);
    const pb = pointEvidence(b);
    const { distance, lineOfSight, gap } = positionPairEvidence(
      zone,
      { raw: pa, selected: pa },
      { raw: pb, selected: pb },
    ).selected;
    const { nominal, upper } = ranges(actor, id);
    if (paradox.latest?.logLine.lineIndex != null)
      refs.push(`L${paradox.latest.logLine.lineIndex}`);
    const rangeText = conflict
      ? "Conflicting coordinates in the sampled millisecond"
      : distance === null
        ? (gap ?? "No sampled pair")
        : `Sample distance ${distance.toFixed(1)} yd`;

    if (!unitTarget) {
      const beyond = distance !== null && upper !== null && distance > upper;
      const outside =
        beyond &&
        !paradox.latest &&
        a.sampleMs === ms &&
        b.sampleMs === ms &&
        a.sampleLine !== null &&
        b.sampleLine !== null;
      const areaReason = casterArea
        ? "area coverage at effect time"
        : "ground placement and coverage";
      return [
        check(
          "reach",
          outside ? "restricted" : "unknown",
          outside ? "area-upper-bound" : "area-coverage-unresolved",
          beyond
            ? `${rangeText}; beyond the ${upper} yd area bound including slack${outside ? "" : `; ${areaReason} unresolved`}`
            : `${rangeText}; ${areaReason} unresolved`,
        ),
      ];
    }

    const inside = distance !== null && nominal !== null && distance <= nominal;
    const beyond = distance !== null && upper !== null && distance > upper;
    // Filled-in scope for direct-unit spells that the rescue list does not
    // cover. Positions/open polygons can support the model; a sampled miss
    // does not establish that a later button would be refused.
    const checks = [
      check(
        "target",
        "supported",
        "direct-friendly-target",
        "The spell accepts a selected friendly unit",
      ),
      check(
        "range",
        inside ? "supported" : "unknown",
        paradox.latest && !inside
          ? "range-aura-unresolved"
          : beyond
            ? "sampled-unit-range-over-bound"
            : "sampled-unit-range",
        `${rangeText}; nominal cast range ${nominal ?? "unknown"} yd`,
      ),
      check(
        "sight",
        !paradox.latest && lineOfSight === true ? "supported" : "unknown",
        paradox.latest
          ? "sight-aura-unresolved"
          : lineOfSight === false
            ? "sampled-unit-sight-obstacle"
            : "sampled-unit-sight",
        paradox.latest
          ? "Spatial Paradox changes the casting geometry"
          : lineOfSight !== null
            ? lineOfSight
              ? "sample-open"
              : "sample-obstacle"
            : conflict
              ? "position-conflict"
              : (gap ??
                (arenaObstacles[zone]?.length
                  ? "height-ambiguous"
                  : "unmapped-arena")),
      ),
    ];
    return checks;
  };
}
