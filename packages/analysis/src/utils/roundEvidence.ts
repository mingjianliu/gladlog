import { type AtomicArenaCombat, LogEvent } from "@gladlog/parser-compat";

import { allyCopyEvidence } from "./allyCopyWall";
import { companionTriggerOf, noPressForUnit } from "./castPress";
import {
  buildRescueState,
  isAutomaticRoundEffect,
  stasisCastKind,
} from "./rescueState";
import type { roundState } from "./roundState";

// Shared with the raw witness check for immediate post-success effects.
export const IMMEDIATE_EFFECT_MS = 150;

type Replay = ReturnType<typeof roundState>;
type EvidenceKind = "cast" | "companion" | "automatic" | "replay" | "uncertain";

/** Post-round only. Keep the original event even if the rescue menu has no
 * entry for it. A matching heal is corroboration, never proof of intent. */
export function roundEvidence(
  combat: AtomicArenaCombat,
  replay: Replay,
  api = buildRescueState(combat, replay),
) {
  const entries: {
    actor: string;
    target: string;
    id: string;
    name: string;
    second: number;
    line: number | null;
    kind: EvidenceKind;
    triggerLine: number | null;
    effectTargetId: string | null;
    effectLine: number | null;
    healLine: number | null;
    rangeReference: ReturnType<
      typeof api.inspect
    >["positionEvidence"]["rangeReference"];
    distance: number | null;
    observed: boolean;
    auraLine: number | null;
    cooldownBefore: string | null;
    beforeRead: ReturnType<typeof api.inspect>["cooldownEvidence"]["before"];
    withinSlack: boolean;
    position: Pick<
      ReturnType<typeof api.inspect>["positionEvidence"],
      "actor" | "target"
    > | null;
    obstacle: boolean;
    outside: boolean;
    missing: boolean;
    observedOnly: boolean;
  }[] = [];
  const end = combat.startTime + Math.round(replay.duration * 1000);
  for (const p of replay.players) {
    if (!p.healer) continue;
    const actor = combat.units[p.id]!;
    const team = replay.players
      .filter((x) => x.side === p.side)
      .map((x) => combat.units[x.id]!);
    const friends = new Set(team.map((x) => x.id));
    const rows = actor.spellCastEvents.filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        e.srcUnitId === p.id &&
        e.timestamp >= combat.startTime &&
        e.timestamp <= end,
    );
    const noPress = noPressForUnit(actor, rows, end);
    for (const e of rows) {
      if (e.destUnitId === p.id || !friends.has(e.destUnitId)) continue;
      const dest = combat.units[e.destUnitId]!;
      const heal = dest.healIn.find(
        (h) =>
          h.srcUnitId === p.id &&
          h.destUnitId === dest.id &&
          h.spellId === e.spellId &&
          h.timestamp >= e.timestamp &&
          h.timestamp <= Math.min(end, e.timestamp + 1500),
      );
      const second = (e.timestamp - combat.startTime) / 1000;
      const trigger = companionTriggerOf(e, rows);
      const kind: EvidenceKind = trigger
        ? "companion"
        : isAutomaticRoundEffect(e.spellId)
          ? "automatic"
          : noPress(e)
            ? "uncertain"
            : stasisCastKind(actor, e, "review");
      const copy = allyCopyEvidence(p.id, e, team);
      // The audit sees later companion rows. A live query cannot look ahead.
      // Never borrow another success's observation at the same millisecond.
      const sample =
        kind === "cast"
          ? api.inspect(second, "live", p.id, e.spellId, dest.id)
          : null;
      // Keep position conflicts on the past-only sampling grid. A review
      // can also resolve a row when later evidence reassigns a stored dose.
      const q =
        sample && sample.status !== "observed"
          ? api.inspect(second, "review", p.id, e.spellId, dest.id)
          : sample;
      const line = e.logLine.lineIndex ?? null;
      const observed =
        q?.status === "observed" &&
        (line === null || q.castLine === line || q.castLines.includes(line));
      const listed =
        q && !observed
          ? api.spells(p.id, second, "review").some((s) => s.id === e.spellId)
          : observed;
      // An immediate aura corroborates an effect, never a manual press.
      // Do not associate it across repeated successes with overlapping windows.
      const aura =
        !listed &&
        (kind === "cast" || kind === "automatic") &&
        !heal &&
        !copy &&
        !rows.some(
          (other) =>
            other !== e &&
            Math.abs(other.timestamp - e.timestamp) <= IMMEDIATE_EFFECT_MS &&
            other.spellId === e.spellId &&
            other.destUnitId === e.destUnitId,
        )
          ? dest.auraEvents.filter(
              (a) =>
                a.srcUnitId === p.id &&
                a.destUnitId === dest.id &&
                a.spellId === e.spellId &&
                a.logLine.timestamp >= e.timestamp &&
                a.logLine.timestamp <=
                  Math.min(end, e.timestamp + IMMEDIATE_EFFECT_MS) &&
                (a.logLine.timestamp > e.timestamp ||
                  (line !== null &&
                    a.logLine.lineIndex !== undefined &&
                    a.logLine.lineIndex > line)) &&
                (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
                  a.logLine.event === LogEvent.SPELL_AURA_REFRESH),
            )
          : [];
      const position = sample?.positionEvidence;
      entries.push({
        auraLine:
          aura.length === 1 ? (aura[0]!.logLine.lineIndex ?? null) : null,
        beforeRead: observed ? (sample?.cooldownEvidence.before ?? null) : null,
        cooldownBefore: observed ? (sample?.cooldownBefore ?? null) : null,
        withinSlack: !!(
          observed && sample?.cooldownEvidence.before?.returnWithinSlack
        ),
        position: position
          ? { actor: position.actor, target: position.target }
          : null,
        actor: p.id,
        target: dest.id,
        id: e.spellId,
        name: e.spellName,
        second,
        line,
        kind: kind === "cast" && !listed && !heal && !copy ? "uncertain" : kind,
        triggerLine: trigger?.logLine.lineIndex ?? null,
        effectTargetId: copy?.unit.id ?? null,
        effectLine: copy?.line ?? null,
        healLine: heal?.logLine.lineIndex ?? null,
        rangeReference: observed ? q!.positionEvidence.rangeReference : null,
        distance: sample?.distance ?? null,
        observed,
        obstacle: sample?.geometry === "sample-obstacle",
        outside: sample?.outOfRange ?? false,
        missing: kind === "cast" && !listed && (!!heal || !!copy),
        observedOnly: !!q?.observedOnly,
      });
    }
  }
  return entries.sort(
    (a, b) => a.second - b.second || (a.line ?? 0) - (b.line ?? 0),
  );
}
