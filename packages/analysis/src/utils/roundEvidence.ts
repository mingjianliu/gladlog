import { type AtomicArenaCombat, LogEvent } from "@gladlog/parser-compat";

import { allyCopyEvidence } from "./allyCopyWall";
import { companionTriggerOf, isNoPressRow } from "./castPress";
import { buildRescueState, stasisCastKind } from "./rescueState";
import type { roundState } from "./roundState";

type Replay = ReturnType<typeof roundState>;
type EvidenceKind = "cast" | "companion" | "replay" | "uncertain";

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
    distance: number | null;
    observed: boolean;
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
        : isNoPressRow(e, rows)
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
      entries.push({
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
