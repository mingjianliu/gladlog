import { isDeepStrictEqual } from "node:util";

import {
  auditFindings,
  buildFindingsPrompt,
  parseModelJsonArray,
} from "@gladlog/analysis";
import type {
  CandidateEvent,
  RawFinding,
} from "@gladlog/analysis/src/analysis/types";
import { type GladMatch, parseLine } from "@gladlog/parser";
import { parseOptionsOf } from "@gladlog/parser/src/l3/timezone";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";

import { digest } from "./coachingBatch";
import { menuOf } from "./menuOf";
import { renderAudit } from "./renderAudit";

// A death is an anchor for the window, never proof that a save was possible.
export function deathAnchor(
  match: GladMatch,
  combat: AtomicArenaCombat,
  owner: string,
  e: CandidateEvent,
) {
  if (e.type !== "death" && e.type !== "external-unused") return null;
  const victim = Object.values(combat.units).find(
    (u) =>
      e.id ===
      (e.type === "death"
        ? `death:${u.id}:${Math.round(e.t)}`
        : `external-unused:${owner}:${u.id}:${Math.round(e.t)}`),
  );
  if (!victim) return null;
  const timestamp = combat.startTime + Math.round(e.t * 1000);
  const rows = victim.deathRecords.filter((d) => d.timestamp === timestamp);
  const lineIndex = rows[0]?.lineIndex;
  if (rows.length !== 1 || lineIndex == null) return null;
  const line = match.rawLines[lineIndex];
  const row = line && parseLine(line, parseOptionsOf(match));
  if (
    !row ||
    row.eventName !== "UNIT_DIED" ||
    row.timestamp !== timestamp ||
    row.base?.destGuid !== victim.id
  )
    throw new Error("Death line mismatch: " + e.id);
  return { lineIndex, timestamp, victim: victim.id, lineHash: digest(line) };
}

export function traceFindings(
  matchId: string,
  prompt: string,
  raw: string,
  candidates: CandidateEvent[],
  rosterSpecs: string[],
) {
  const header = raw.split("\n")[0];
  if (header !== "MATCHID: " + matchId) throw new Error("Mismatched response");
  const menu = menuOf(prompt);
  const expected = menuOf(buildFindingsPrompt(candidates, "", ""));
  if (
    !isDeepStrictEqual(menu, expected) ||
    new Set(menu.map((e) => e.id)).size !== menu.length
  )
    throw new Error("Candidate menu mismatch or duplicate id");
  const parsed = parseModelJsonArray(raw.slice(header.length)) as
    RawFinding[] | null;
  if (parsed?.some((f) => f === null))
    throw new Error("Null finding cannot be audited");
  const audit = auditFindings(parsed ?? [], menu);
  const blocks = renderAudit(audit, new Map(menu.map((e) => [e.id, e])));
  const desktop = auditFindings(parsed ?? [], candidates, { rosterSpecs });
  // Dropped entries retain the original object; kept entries keep the
  // eventIds array by reference. Repeated citations, reordered results and
  // rewritten text cannot safely be joined by title or event-set equality.
  function decision(f: RawFinding, a: typeof audit) {
    const drop = a.dropped.find((d) => d.finding === f);
    if (drop) return { status: "dropped" as const, reason: drop.reason };
    const index = a.findings.findIndex((x) => x.eventIds === f.eventIds);
    if (index < 0) throw new Error("Lost audit identity");
    return {
      status: "kept" as const,
      rank: index + 1,
      finding: a.findings[index],
    };
  }
  const answers = (parsed ?? []).map((f, i) => {
    const result = decision(f, audit);
    return {
      rawIndex: i,
      raw: f,
      evalAudit: result,
      block: result.status === "kept" ? blocks[result.rank - 1] : null,
      desktopBeforeReview: decision(f, desktop),
    };
  });
  const events = menu.map((m, i) => ({
    candidate: candidates[i],
    menu: m,
    answerIndices: answers
      .filter(
        (x) => Array.isArray(x.raw.eventIds) && x.raw.eventIds.includes(m.id),
      )
      .map((x) => x.rawIndex),
  }));
  return {
    parseStatus: parsed ? "parsed" : "bad-json",
    events,
    answers,
    rendered:
      header +
      "\n\n" +
      (!parsed
        ? "(model output was not a JSON findings array)"
        : blocks.join("\n\n") || "(no findings survived the audit)") +
      "\n",
  };
}
