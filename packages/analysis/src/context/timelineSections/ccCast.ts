/**
 * [CC CAST] — AoE CC cast by friendly players on enemies that no cast line
 * already carries (the owner / teammate cast lines consume the events they fold
 * in, through the shared `consumedAoeEvents`, so this runs after them).
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`. Output is pinned by the 605-file
 * acceptanceCapture context hash.
 */
import { fmtTime } from "../../utils/renderGrid";
import type { TimelineCtx } from "./ctx";

export function emitCcCastEntries(
  ctx: Pick<
    TimelineCtx,
    | "isLateCcSnapshot"
    | "aoeCCEvents"
    | "consumedAoeEvents"
    | "actorLabel"
    | "enemyPid"
    | "addEntry"
  >,
): void {
  const { aoeCCEvents, consumedAoeEvents, actorLabel, enemyPid, addEntry } =
    ctx;

  if (aoeCCEvents.length > 0) {
    for (const event of aoeCCEvents) {
      if (consumedAoeEvents.has(event)) continue;
      // the aura rows' own source, as the landing's `(by …)` reads it: a
      // summon's control names the summon (GH #225 B7, pipeline T375 —
      // 95d4affb 1:06 read `(by 2(SPriest))` beside the landing's
      // `(by 2(SPriest)'s guardian)`)
      const casterLabel = actorLabel(
        event.casterName,
        "friendly",
        event.sourceUnitId,
      );
      const targets = event.targets.filter(
        (t) =>
          !ctx.isLateCcSnapshot(
            event.sourceUnitId,
            event.spellId,
            t.name,
            event.atSeconds,
          ),
      );
      if (!targets.length) continue;
      const targetLabels = targets.map((t) => enemyPid(t.name)).join(", ");
      const countNote =
        targets.length > 1 ? ` [${targets.length} enemies]` : "";
      addEntry(
        event.atSeconds,
        `${fmtTime(event.atSeconds)}  [CC CAST]   ${event.spellName} (by ${casterLabel}) → ${targetLabels}${countNote}`,
      );
    }
  }
}
