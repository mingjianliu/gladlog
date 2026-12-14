/** A two-sided check of live cooldown reads. A successful repeat press is
 * positive evidence. A "not ready" refusal is a review lead only (e.g. a
 * school lockout can also cause it). Preserve unknowns on both sides. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureAnalysisData } from "@gladlog/analysis";
import {
  INTENT_GUARD_GCD_S,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import {
  schoolLockedBy,
  spellSchoolMask,
} from "@gladlog/analysis/src/data/spellSchools";
import { castBarStartsOf } from "@gladlog/analysis/src/utils/castBarOutcomes";
import { makeReplayControl } from "@gladlog/analysis/src/utils/replayControl";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { isSchoolLockableCast } from "@gladlog/analysis/src/utils/spellMechanics";

import { roundRawStreams } from "../../src/corpus/appCandidates";
import { parseLogCombats } from "../../src/corpus/candidateMenu";
import { readLogLines } from "../../src/corpus/logLines";
import { splitTeams } from "../../src/explore/storeAccess";
import { isMainScan } from "../verify/scan";
import { readRoundManifest } from "./roundManifest";

// Fixed comparison cohort, independent of the version's enabled triggers.
const ids = new Set([
  "107574",
  "167105",
  "1719",
  "871",
  "446035",
  "33206",
  "88625",
  "2050",
  "34861",
]);

export function replayReturns({
  legacy: c,
  rawText,
}: ReturnType<typeof parseLogCombats>[number]) {
  const { friends, enemies } = splitTeams(c),
    end = roundEndMs(c);
  const rows = [];
  const fails = roundRawStreams(c, rawText)?.castFailed ?? [];
  for (const u of [...friends, ...enemies]) {
    const presses = u.spellCastEvents.filter(
      (e) =>
        e.srcUnitId === u.id &&
        e.logLine.event === "SPELL_CAST_SUCCESS" &&
        e.timestamp > c.startTime &&
        e.timestamp <= end,
    );
    if (!presses.some((e) => ids.has(e.spellId))) continue;
    const read = makeReplayCooldown(c, u);
    const at = (id: string, t: number) =>
      read(t, "live").find((x) => x.id === id);
    for (const e of presses) {
      if (
        !ids.has(e.spellId) ||
        at(e.spellId, e.timestamp)?.pressMs !== e.timestamp
      )
        continue;
      const prior = at(e.spellId, e.timestamp - 1);
      if (prior?.pressMs != null)
        rows.push({
          kind: "cast",
          unit: u.id,
          id: e.spellId,
          line: e.logLine.lineIndex,
          ms: e.timestamp - 1,
          state: prior.state,
          previous: prior.pressMs,
        });
    }
    const starts = castBarStartsOf(u, c.startTime);
    let control: ReturnType<typeof makeReplayControl> | undefined;
    for (const f of fails) {
      const ms = c.startTime + Math.round(f.tSeconds * 1000),
        id = String(f.spellId);
      if (
        f.unitGuid !== u.id ||
        !ids.has(id) ||
        !NOT_READY_REASONS.has(f.reason) ||
        ms > end ||
        presses.some(
          (p) =>
            p.timestamp <= ms && ms - p.timestamp < INTENT_GUARD_GCD_S * 1000,
        )
      )
        continue;
      const prior = at(id, ms);
      if (prior?.pressMs == null) continue;
      control ??= makeReplayControl(
        c,
        u,
        friends.includes(u) ? enemies : friends,
        fails,
      );
      const atRefusal = control(ms, "live");
      const mask = spellSchoolMask(id);
      // A failure has no reliable target. Record concurrent constraints
      // without attributing it to a unit or claiming they caused it.
      rows.push({
        kind: "refused",
        casting: atRefusal.castEvidence?.id ?? null,
        locked:
          mask === undefined
            ? null
            : isSchoolLockableCast(id) &&
              atRefusal.locks.some((lock) =>
                schoolLockedBy(mask, lock.schoolMask),
              ),
        // Keep these in the denominator. A cast in progress or a
        // school lock can explain a failure even if the timer returned.
        recentStarts: starts.filter(
          (s) => s.t <= f.tSeconds && f.tSeconds - s.t < INTENT_GUARD_GCD_S,
        ),
        recentInterrupts: u.actionIn
          .filter(
            (e) =>
              e.logLine.event === "SPELL_INTERRUPT" &&
              e.timestamp <= ms &&
              e.timestamp > prior.pressMs!,
          )
          .map((e) => e.logLine.lineIndex),
        unit: u.id,
        id,
        ms,
        state: prior.state,
        previous: prior.pressMs,
      });
    }
  }
  return rows;
}

if (isMainScan(import.meta.url)) {
  const [list, out, part] = process.argv.slice(2);
  if (!/^[0-3]$/.test(part)) throw Error("Shard must be 0..3");
  await ensureAnalysisData();
  mkdirSync(out, { recursive: true });
  for (const [i, [file, selected]] of [...readRoundManifest(list)].entries()) {
    if (i % 4 !== Number(part)) continue;
    const missing = new Set(selected);
    const parsed = parseLogCombats(readLogLines(file, { crlf: true }));
    for (const match of parsed) {
      const start = match.legacy.startTime;
      if (selected.size && !selected.has(start)) continue;
      missing.delete(start);
      writeFileSync(
        join(out, start + ".json"),
        JSON.stringify({ start, rows: replayReturns(match) }),
        { flag: "wx" },
      );
    }
    if (!parsed.length || missing.size)
      throw Error("Missing rounds in file " + i);
  }
}
