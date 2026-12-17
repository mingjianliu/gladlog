import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  combatUpToRoundOver,
  createRoundDefense,
  ensureAnalysisData,
  roundEvidence,
  roundState,
} from "@gladlog/analysis";
import { getSortedAdvancedActions } from "@gladlog/analysis/src/utils/advancedActions";
import { hasLineOfSight } from "@gladlog/analysis/src/utils/losAnalysis";
import { pastPositionAt } from "@gladlog/analysis/src/utils/replayPosition";
import {
  HEALER_REACH_SPELLS,
  isPlaceholderReach,
  spatialParadoxActive,
  spellReachToAccuse,
} from "@gladlog/analysis/src/utils/spellRange";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { roundRawStreams } from "../../src/corpus/appCandidates";
import { parseLogCombats } from "../../src/corpus/candidateMenu";
import { readLogLines } from "../../src/corpus/logLines";
import { splitTeams } from "../../src/explore/storeAccess";
import { forEachContext, listContextFiles } from "../verify/rounds";
import { isMainScan } from "../verify/scan";

// Only instantaneous relocation candidates. A cast is not proof of arrival.
const transfers = new Set(["119996", "1953", "212653", "48020", "36554"]);
export function spaceReader(unit: ICombatUnit) {
  const rows = getSortedAdvancedActions(unit).filter(
    (r) => r.advancedActorId === unit.id,
  );
  const moves = unit.spellCastEvents.filter(
    (e) =>
      e.srcUnitId === unit.id &&
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      transfers.has(e.spellId),
  );
  return (ms: number, line: number | null) => {
    let lo = 0,
      hi = rows.length;
    while (lo < hi) {
      const m = (lo + hi) >>> 1;
      if (rows[m].timestamp <= ms) lo = m + 1;
      else hi = m;
    }
    const sample = pastPositionAt(ms, rows[lo - 1]);
    const move = moves.find(
      (e) =>
        sample.point &&
        sample.sampleMs !== null &&
        e.timestamp >= sample.sampleMs &&
        (e.timestamp < ms ||
          (e.timestamp === ms &&
            line !== null &&
            e.logLine.lineIndex != null &&
            e.logLine.lineIndex < line)),
    );
    return { point: sample.point, move: move?.spellId ?? null };
  };
}
export type Outcome = "success" | "range" | "sight";
function capture(combat: AtomicArenaCombat) {
  const readers = new Map<ICombatUnit, ReturnType<typeof spaceReader>>();
  function at(u: ICombatUnit, ms: number, line: number | null) {
    if (!readers.has(u)) readers.set(u, spaceReader(u));
    return readers.get(u)!(ms, line);
  }
  return (
    a: ICombatUnit,
    b: ICombatUnit,
    ms: number,
    line: number | null,
    spell: string,
    outcome: Outcome,
    only = false,
  ) => {
    const x = at(a, ms, line),
      y = at(b, ms, line),
      zone = combat.startInfo.zoneId;
    const distance =
      x.point && y.point
        ? Math.hypot(x.point[0] - y.point[0], x.point[1] - y.point[1])
        : null;
    const sight =
      x.point && y.point
        ? hasLineOfSight(
            zone,
            { x: x.point[0], y: x.point[1] },
            { x: y.point[0], y: y.point[1] },
          )
        : null;
    const upper =
      only || isPlaceholderReach(spell) ? null : spellReachToAccuse(a, spell);
    const aura = spatialParadoxActive(a, {
      combat,
      timestamp: ms,
      lineIndex: line ?? undefined,
    });
    return {
      zone,
      ms,
      line,
      spell,
      outcome,
      distance,
      sight,
      upper,
      aura,
      move: x.move ?? y.move,
    };
  };
}
export type SpaceRow = ReturnType<ReturnType<typeof capture>> & {
  // Absent in older captures and in the explicit failure controls.
  rangeReference?: ReturnType<typeof roundEvidence>[number]["rangeReference"];
};
function controls(combat: Parameters<typeof splitTeams>[0]) {
  const read = capture(combat),
    rows: SpaceRow[] = [];
  const { friends, enemies } = splitTeams(combat);
  for (const team of [friends, enemies]) {
    if (team.length !== 2) continue;
    for (const a of team) {
      const b = team.find((u) => u.id !== a.id)!;
      const heals = HEALER_REACH_SPELLS[String(a.spec)] ?? [];
      for (const e of [
        ...a.actionOut.filter(
          (e) => e.logLine.event === LogEvent.SPELL_CAST_FAILED,
        ),
        ...a.spellCastEvents.filter(
          (e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
        ),
      ]) {
        const t = e.timestamp,
          s = e.spellId,
          success = e.logLine.event === LogEvent.SPELL_CAST_SUCCESS;
        if (
          !heals.includes(s) ||
          ["20473", "361469"].includes(s) ||
          b.deathRecords?.some((x) => x.timestamp <= t) ||
          e.srcUnitId !== a.id ||
          t < combat.startTime ||
          t > combat.endTime
        )
          continue;
        if (success && e.destUnitId !== b.id) continue;
        const reason = String(e.logLine.parameters[11]);
        const outcome = success
          ? "success"
          : reason === "Out of range"
            ? "range"
            : [
                  "Target not in line of sight",
                  "Ziel ist nicht im Sichtfeld.",
                  "Cible hors du champ de vision",
                  "目标不在视野中",
                  "目標不在視野中",
                  "대상이 시야에 없습니다.",
                  "Alvo fora do campo de visão.",
                ].includes(reason)
              ? "sight"
              : null;
        if (outcome)
          rows.push(read(a, b, t, e.logLine.lineIndex ?? null, s, outcome));
      }
    }
  }
  return rows;
}
function successes(
  combat: Parameters<typeof splitTeams>[0],
  streams: Parameters<typeof roundState>[4],
) {
  const { friends, enemies } = splitTeams(combat);
  const replay = roundState(
    combat,
    friends,
    enemies,
    createRoundDefense(combat, friends, enemies),
    streams,
  );
  const read = capture(combat);
  const rows = roundEvidence(combat, replay)
    .filter((e) => e.observed)
    .map((e) => {
      const r = read(
        combat.units[e.actor]!,
        combat.units[e.target]!,
        combat.startTime + Math.round(1000 * e.second),
        e.line,
        e.id,
        "success",
        e.observedOnly,
      );
      if (
        (r.sight === false) !== e.obstacle ||
        (r.upper !== null && r.distance !== null && r.distance > r.upper) !==
          e.outside
      )
        throw Error("Baseline drift at " + e.line);
      return { ...r, rangeReference: e.rangeReference };
    });
  return rows;
}
if (isMainScan(import.meta.url)) {
  await ensureAnalysisData();
  const [kind, input, output, part] = process.argv.slice(2);
  if (!/^[0-3]$/.test(part ?? "")) throw Error("Shard must be 0 through 3");
  mkdirSync(output, { recursive: true });
  function save(start: number, rows: SpaceRow[]) {
    writeFileSync(join(output, start + ".json"), JSON.stringify(rows), {
      flag: "wx",
    });
  }
  if (kind === "control" || kind === "matches") {
    for (const [i, path] of readFileSync(input, "utf8")
      .trim()
      .split(/\r?\n/)
      .entries()) {
      if (i % 4 !== Number(part)) continue;
      for (const { legacy, rawText } of parseLogCombats(
        readLogLines(path, { crlf: true }),
      )) {
        const combat = combatUpToRoundOver(legacy);
        if (kind === "matches")
          save(
            legacy.startTime,
            successes(legacy, roundRawStreams(legacy, rawText)),
          );
        else if (combat.startInfo.bracket === "2v2")
          save(combat.startTime, controls(combat));
      }
    }
  } else if (kind === "sample") {
    const missing: string[] = [];
    forEachContext(
      input,
      listContextFiles(input).filter((f) => f.shard === "s" + part),
      (c) => {
        save(
          c.legacy.startTime,
          successes(c.legacy, roundRawStreams(c.logged, c.rawAbsolute())),
        );
      },
      missing,
    );
    if (missing.length) throw Error(JSON.stringify(missing));
  } else throw Error("Expected sample, matches or control");
}
