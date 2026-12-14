import { type AtomicArenaCombat, LogEvent } from "@gladlog/parser-compat";

import { isNoPressRow } from "./castPress";
import { buildRescueState } from "./rescueState";
import type { roundState } from "./roundState";

type Replay = ReturnType<typeof roundState>;

/** Review-only comparison. Select targeted success rows independently of the
 * rescue menu. Same-spell heals corroborate an event, not player intent.
 * Map conflicts are diagnostics, never accusations or cooldown edits. */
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
    const friends = new Set(api.targets(p.id).map((x) => x.id));
    for (const e of actor.spellCastEvents) {
      if (
        e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
        e.srcUnitId !== p.id ||
        e.destUnitId === p.id ||
        !friends.has(e.destUnitId) ||
        e.timestamp < combat.startTime ||
        e.timestamp > end ||
        isNoPressRow(e, actor.spellCastEvents)
      )
        continue;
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
      const listed = api
        .spells(p.id, second, "live")
        .find((s) => s.id === e.spellId);
      if (!listed && !heal) continue;
      const q = api.inspect(second, "live", p.id, e.spellId, dest.id);
      if (!heal && q.status !== "observed") continue;
      entries.push({
        actor: p.id,
        target: dest.id,
        second,
        id: e.spellId,
        name: e.spellName,
        line: e.logLine.lineIndex ?? null,
        healLine: heal?.logLine.lineIndex ?? null,
        distance: q.distance,
        observed: q.status === "observed",
        obstacle: q.geometry === "sample-obstacle",
        outside: q.outOfRange,
        missing: !listed,
        observedOnly: !!listed?.observedOnly,
      });
    }
  }
  return entries.sort(
    (a, b) => a.second - b.second || (a.line ?? 0) - (b.line ?? 0),
  );
}
