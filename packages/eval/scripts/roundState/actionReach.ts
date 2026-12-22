import { arenaObstacles } from "@gladlog/analysis/src/data/arenaGeometry";
import { allyTargetKind } from "@gladlog/analysis/src/data/spellAllyTargetKind";
import {
  hasOfficialTargeting,
  reachesAlly,
} from "@gladlog/analysis/src/data/spellTargeting";
import {
  AURA_MASTERY_ID,
  CONCENTRATION_AURA_ID,
  DEVOTION_AURA_ID,
} from "@gladlog/analysis/src/utils/auraMasteryBranch";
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

import { missingAllyHealTalent } from "./actionAllyHeal";
import { areaRoute, assessArea, darknessRadius } from "./actionArea";
import { alliedConcentration, openingDevotion } from "./actionDevotion";
import {
  recipientControlIds,
  recipientControlMayRemain,
  timeStopAllowsLink,
} from "./actionRecipient";
import { swiftmendClosures } from "./actionSwiftmend";
import type { AlternativeConstraint } from "./alternatives";

type Candidate = {
  kind?: string;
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
    removed: latest?.logLine.event === LogEvent.SPELL_AURA_REMOVED,
    latest:
      latest?.logLine.event === LogEvent.SPELL_AURA_REMOVED
        ? undefined
        : latest,
  };
}

export function buildActionReach(
  combat: AtomicArenaCombat,
  rescue: RescueRoster,
  clock?: (ms: number) => number | null,
) {
  const roster = new Map(rescue.players.map((p) => [p.id, p.side]));
  const positions = new Map<string, ReturnType<typeof ownSamples>>();
  const auras = new Map<string, ISpellEvent[]>();
  const rangeBySpell = new Map<
    string,
    {
      nominal: number | null;
      upper: number | null;
      area: ReturnType<typeof areaRoute>;
    }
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
      const areaRadius =
        id === "196718" ? darknessRadius(caster).maximum : undefined;
      known = {
        area: areaRoute(caster, id),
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

  // A real success can be logged against a banished target. This
  // withholds delivery support, never infers that a press was impossible.
  function recipient(target: ICombatUnit, ms: number, route: "area" | "unit",
    refs: string[], areaSpell?: string): AlternativeConstraint | undefined {
    let redistribution: AlternativeConstraint | undefined;
    for (const effect of recipientControlIds) {
      const row = aura(target, effect, ms).latest;
      if (!row || !recipientControlMayRemain(
        target, combat.units[row.srcUnitId], effect, row, ms,
      )) continue;
      const line = row.logLine.lineIndex;
      if (route === "area" && areaSpell && timeStopAllowsLink(areaSpell, effect)) {
        // Player ruling for 12.1.7: Link can redistribute health during
        // Time Stop. Still check other controls and require placement.
        redistribution = {
          key: "target", state: "supported", required: true, code: "link-redistribution-only",
          reason: "Time Stop permits health redistribution only. No mitigation or tick inferred.",
          refs: [...refs, "aura:" + effect, ...(line == null ? [] : ["L" + line])],
        };
        continue;
      }
      return {
        key: "target", state: "unknown", required: true,
        code: route + "-recipient-control",
        reason: `Recipient eligibility unresolved during control ${effect} or its event batch`,
        refs: line == null ? [...refs] : [...refs, "L" + line],
      };
    }
    return redistribution;
  }

  function directGate({ actorId, targetId, spellId }: Candidate, ms: number) {
    const target = combat.units[targetId];
    if (spellId && target && actorId !== targetId && allyTargetKind(spellId) === "unit")
      return recipient(target, ms, "unit", [actorId + "@" + ms + "/" + spellId, targetId + "@" + ms]);
  }

  function swiftmendGate({ actorId, targetId, spellId }: Candidate, ms: number): AlternativeConstraint | undefined {
    if (spellId !== "18562" || !clock || !Number.isFinite(ms) ||
        ms < combat.startTime || ms > combat.endTime ||
        !roster.has(actorId) || roster.get(actorId) !== roster.get(targetId)) return;
    const actor = combat.units[actorId], target = combat.units[targetId];
    if (!actor || !target) return;
    const closed = swiftmendClosures(actor, target, ms, clock(ms));
    if (!closed) return;
    return {
      key: "target", required: true,
      refs: [`${actorId}@${ms}/${spellId}`, `${targetId}@${ms}`, ...closed.refs],
      state: closed.pending ? "unknown" : "restricted",
      code: closed.pending ? "swiftmend-unconfirmed-recipient" : "swiftmend-effects-ended",
      reason: closed.pending
        ? "A later cast or heal does not confirm another eligible effect on this recipient"
        : "All four recorded eligible heal-over-time effects on this recipient have ended",
    };
  }

  const spatial = (
    { actorId, targetId, spellId: id, kind }: Candidate,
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
    if (!same && kind === "heal") {
      const missing = missingAllyHealTalent(actor, id, ms);
      if (missing) {
        refs.push(`loadout:${actorId}`, `absent-talent:${missing}`);
        return [
          check(
            "target",
            "restricted",
            "missing-ally-heal-talent",
            "The resolved loadout lacks Lightforged Blessing for this ally heal",
          ),
        ];
      }
    }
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
    const casterArea = id === "196718" || CASTER_AREAS.has(id);
    const placedArea = PLACED_AREAS.has(id);
    const paradox = aura(actor, SPATIAL_PARADOX_HEALER_AURA_ID, ms);
    // A selected unit effect can have a second splash route to the recipient.
    // Keep the existing model rather than interpreting its cast range as that
    // route's coverage or caster-to-recipient LoS.
    // A reviewed selected-centre route can supply a sufficient footprint
    // outside the live list. It must never replace the live reader or
    // reject a splash whose actual centre is unknown.
    const selectedArea = unitTarget && spellRadiusForCaster(actor, id) !== null;
    if (selectedArea && liveSkill) return;
    if (unitTarget && liveSkill && !paradox.latest) return;

    const { nominal, upper, area } = ranges(actor, id);
    if (selectedArea && area?.centre !== "unit") return;
    if (!unitTarget && !casterArea && !placedArea && !area) return;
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
    if (paradox.latest?.logLine.lineIndex != null)
      refs.push(`L${paradox.latest.logLine.lineIndex}`);
    const rangeText = conflict
      ? "Conflicting coordinates in the sampled millisecond"
      : distance === null
        ? (gap ?? "No sampled pair")
        : `Sample distance ${distance.toFixed(1)} yd`;

    if (!unitTarget || selectedArea) {
      // Keep the reason a known route lacks evidence separate from a
      // missing route. An unavailable witness is never a hard rejection.
      const unresolved = (gap: string) => [{
        ...check("reach", "unknown", "area-coverage-unresolved",
          `${rangeText}; coverage of the proposed recipient is unverified`),
        areaGap: gap,
        ...(area && { footprint: {
          centre: area.centre, effect: area.effect, radius: area.radius,
          cast: area.cast, distance, lineOfSight,
          actorAgeMs: a.ageMs, targetAgeMs: b.ageMs,
        } }),
      }];
      const witness = !area ? undefined
        : paradox.latest ? { gap: "range-aura-unresolved" }
        : conflict ? { gap: "position-conflict" }
        : a.sampleMs === null || b.sampleMs === null ? { gap: "missing-position" }
        : a.sampleMs < combat.startTime || b.sampleMs < combat.startTime ? { gap: "pre-round-position" }
        : assessArea(area, a, b, distance, lineOfSight);
      if (area && witness?.code) {
        refs.push(
          `footprint:${area.effect}`,
          `sample-ms:${a.sampleMs}/${b.sampleMs}`,
        );
        if (area.passiveTalent) refs.push("loadout:" + actorId, "talent:" + area.passiveTalent);
        if (area.activeTalent) refs.push("loadout:" + actorId, "active-talent:" + area.activeTalent);
        if (id === "196718" && actor.info?.pvpTalents?.includes("357419"))
          refs.push("talent:357419");
        if (id === AURA_MASTERY_ID) {
          // T213: only the caster's own Concentration selects the immunity
          // branch. Verify any other source with alliedConcentration.
          const concentration = aura(actor, CONCENTRATION_AURA_ID, ms).latest;
          let seed = false;
          let needsAllySeed = false;
          for (const unit of [actor, target]) {
            const devotion = aura(unit, DEVOTION_AURA_ID, ms);
            if (devotion.ambiguous || devotion.removed) return unresolved("aura-branch");
            const row = devotion.latest;
            if (!row) {
              seed = true;
              if (unit === target) needsAllySeed = true;
              continue;
            }
            if (row.srcUnitId !== actorId || row.logLine.lineIndex == null)
              return unresolved("aura-branch");
            refs.push(`L${row.logLine.lineIndex}`);
          }
          if (concentration) {
            if (seed) return unresolved("aura-branch");
            const foreign = alliedConcentration(combat, actor, target, concentration, ms);
            if (!foreign) return unresolved("aura-branch");
            refs.push(...foreign);
          }
          if (seed) {
            const opening = openingDevotion(
              combat,
              actor,
              target,
              ms,
              needsAllySeed,
            );
            if (!opening) return unresolved("aura-branch");
            refs.push(...opening);
          }
        }
        const path = witness.code === "sampled-caster-area-through-obstacle"
          ? "friendly pulse ignores the mapped obstacle"
          : "mapped path open";
        const checks = [
          check(
            "reach",
            "supported",
            witness.code,
            `${rangeText}, ${path}. ${witness.reason}`,
          ),
        ];
        // Geometry cannot settle eligibility. A roster ally may presently
        // be banished or controlled by the other team. The action is
        // hypothetical, so even a same-ms removal cannot clear the gate.
        const pending = recipient(target, ms, "area", refs, id);
        if (pending) checks.push(pending);
        return checks;
      }
      // No newly modelled route can reject an option. Preserve the original
      // permissive outer checks and the consumer's fallback otherwise.
      if (!casterArea && !placedArea)
        return witness?.gap ? unresolved(witness.gap) : undefined;
      const beyond = distance !== null && upper !== null && distance > upper;
      const outside =
        beyond &&
        !paradox.latest &&
        a.sampleMs === ms &&
        b.sampleMs === ms &&
        a.sampleLine !== null &&
        b.sampleLine !== null;
      if (!outside && witness?.gap) return unresolved(witness.gap);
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
    const pending = recipient(target, ms, "unit", refs);
    if (pending) checks[0] = pending;
    return checks;
  };
  function withRecipient(
    option: Candidate, ms: number, inspectSpatial: () => AlternativeConstraint[],
  ): AlternativeConstraint[] {
    const gate = swiftmendGate(option, ms);
    if (!gate) return inspectSpatial();
    if (gate.state === "restricted") return [gate];
    return [gate, ...inspectSpatial().filter((c) => c.code !== "direct-friendly-target")];
  }

  function read(option: Candidate, ms: number, liveSkill = false) {
    const result = withRecipient(option, ms, () => spatial(option, ms, liveSkill) ?? []);
    return result.length ? result : undefined;
  }
  return Object.assign(read, { directGate, spatial, withRecipient });
}

// Offline comparison only. A modeled finish is not a cast receipt. Never
// combine the best range at one endpoint with the best sight at another.
export function reviewCastEndpoints(
  option: Candidate & { snapshotMs: number | null; constraints: AlternativeConstraint[] },
  deadlineMs: number,
  readAt: (ms: number) => AlternativeConstraint[],
) {
  const { snapshotMs: start, spellId, constraints } = option;
  if (start === null || !spellId || option.actorId === option.targetId ||
      allyTargetKind(spellId) !== "unit") return;
  const bar = constraints.find((c) => c.key === "castTime");
  const finish = bar?.latestFinishMs;
  if (bar?.code !== "modeled-completion-in-time" || bar.state !== "supported" ||
      finish == null || !Number.isFinite(finish) || finish <= start || finish >= deadlineMs) return;

  function point(ms: number, rows: AlternativeConstraint[]) {
    const axis = (key: string) => {
      const row = rows.find((c) => c.key === key);
      return { state: row?.state ?? "unknown", code: row?.code ?? null, refs: row?.refs ?? [] };
    };
    return { ms, range: axis("range"), sight: axis("sight") };
  }
  // Ignore area / alternate routes, whose center may not be this unit.
  if (!constraints.some((c) => c.key === "range")) return;
  const opening = point(start, constraints);
  const estimatedEnd = point(finish, readAt(finish));
  return { opening, estimatedEnd };
}
