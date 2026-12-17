import { isDeepStrictEqual } from "node:util";

import {
  auditFindings,
  buildFindingsPrompt,
  parseModelJsonArray,
} from "@gladlog/analysis";
import { replayFindingRepairs } from "@gladlog/analysis/src/analysis/findingRepair";
import {
  applySelfReview,
  SELF_REVIEW_PROMPT_VERSION,
} from "@gladlog/analysis/src/analysis/selfReview";
import type {
  CandidateEvent,
  Finding,
  RawFinding,
} from "@gladlog/analysis/src/analysis/types";
import { type GladMatch, parseLine } from "@gladlog/parser";
import { parseOptionsOf } from "@gladlog/parser/src/l3/timezone";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";

import {
  type AnalysisCacheDocV2,
  resolveActiveSlot,
} from "../../../desktop/src/shared/analysisSlots";
import { PROMPT_VERSION } from "../../../desktop/src/shared/promptVersion";
import { digest } from "./coachingBatch";
import { archiveDecisions } from "./decisionArchive";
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
  raw: string | null,
  candidates: CandidateEvent[],
  rosterSpecs: string[],
) {
  const header = (raw ?? "MATCHID: " + matchId).split("\n")[0];
  if (header !== "MATCHID: " + matchId) throw new Error("Mismatched response");
  const menu = menuOf(prompt, archiveDecisions(prompt, candidates));
  const source = new Map(candidates.map((e) => [e.id, e]));
  const rebuilt = buildFindingsPrompt(candidates, "", "");
  const expected = menuOf(rebuilt, archiveDecisions(rebuilt, candidates));
  if (
    source.size !== candidates.length ||
    menu.some((m) => !source.has(m.id)) ||
    !isDeepStrictEqual(menu, expected) ||
    new Set(menu.map((e) => e.id)).size !== menu.length
  )
    throw new Error("Candidate menu mismatch or duplicate id");
  const parsed =
    raw === null
      ? null
      : (parseModelJsonArray(raw.slice(header.length)) as RawFinding[] | null);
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
  const events = menu.map((m) => ({
    candidate: source.get(m.id)!,
    menu: m,
    answerIndices: answers
      .filter(
        (x) => Array.isArray(x.raw.eventIds) && x.raw.eventIds.includes(m.id),
      )
      .map((x) => x.rawIndex),
  }));
  return {
    parseStatus: raw === null ? "no-response" : parsed ? "parsed" : "bad-json",
    events,
    answers,
    rendered:
      raw === null
        ? null
        : header +
          "\n\n" +
          (!parsed
            ? "(model output was not a JSON findings array)"
            : blocks.join("\n\n") || "(no findings survived the audit)") +
          "\n",
  };
}

interface DesktopResult {
  repairSentence?: string;
  findings: Finding[];
  dropped: number;
  hadNarration: boolean;
  fallbackReason?: string;
  selfReview?: {
    version: number;
    status: "reviewed" | "failed" | "skipped";
    original?: Finding[];
  };
}
interface Identity {
  matchId: string;
  owner: string;
  promptHash: string;
  roundHash: string;
  responseHash: string | null;
}
interface Snapshot {
  schemaVersion: 1;
  identity: Identity;
  selfReviewOn: boolean;
  slotKey: string;
  language: string;
  cache: AnalysisCacheDocV2<DesktopResult>;
}

// A cache file alone carries neither match nor input hashes. Only a capture
// bound to the original input may supply evidence beyond the initial audit.
export function desktopEvidence(
  snapshot: Snapshot | undefined,
  identity: Identity,
  trace: ReturnType<typeof traceFindings>,
  candidates: CandidateEvent[],
  rosterSpecs: string[],
) {
  if (snapshot === undefined) return { status: "not-captured" as const };
  if (
    snapshot?.schemaVersion !== 1 ||
    !isDeepStrictEqual(snapshot.identity, identity)
  )
    throw new Error("Desktop input mismatch");
  const { cache, slotKey, language, selfReviewOn } = snapshot;
  if (
    cache?.schemaVersion !== 2 ||
    !slotKey ||
    cache.lastSlotKey !== slotKey ||
    !language ||
    language !== cache.language ||
    typeof selfReviewOn !== "boolean"
  )
    throw new Error("Desktop cache mismatch");
  const slot = resolveActiveSlot(cache);
  if (!slot || slot.promptVersion !== PROMPT_VERSION)
    throw new Error("Desktop prompt version mismatch");
  const result = slot.result;
  const review = result.selfReview;
  // Keep first-pass drops in the trace. Reconstruct the precise input to
  // self-review from the captured sentence, never from the final findings.
  const repair = replayFindingRepairs(
    trace.answers.map((answer) => answer.raw),
    candidates,
    { rosterSpecs },
    result.repairSentence === undefined
      ? undefined
      : JSON.stringify({ sentence: result.repairSentence }),
  );
  if (repair.sentence !== result.repairSentence)
    throw new Error("Desktop repair mismatch");
  const original = repair.audit.findings;
  const fallback =
    trace.parseStatus === "no-response"
      ? candidates.length
        ? "no-client"
        : "no-candidates"
      : trace.parseStatus === "bad-json"
        ? "bad-json"
        : !trace.answers.length
          ? "empty-reply"
          : undefined;
  if (
    result.fallbackReason !== fallback ||
    result.dropped !== repair.audit.dropped.length ||
    result.hadNarration !== result.findings.length > 0
  )
    throw new Error("Desktop audit mismatch");
  if (
    selfReviewOn
      ? review?.version !== SELF_REVIEW_PROMPT_VERSION ||
        !(original.length ? ["reviewed", "failed"] : ["skipped"]).includes(
          review.status,
        )
      : review !== undefined
  )
    throw new Error("Desktop review mismatch");
  // Deep dives are attached later and cannot be authenticated by the
  // initial narration. Only compare the narration that was under review.
  const final = result.findings.map((f) => {
    const copy = { ...f };
    delete copy.deepDive;
    return copy;
  });
  if (review?.status === "reviewed") {
    if (!isDeepStrictEqual(original, review.original))
      throw new Error("Desktop review original mismatch");
    const check = applySelfReview(original, { findings: final }, candidates, {
      rosterSpecs,
    });
    if (!check.ok || !isDeepStrictEqual(check.findings, final))
      throw new Error("Invalid desktop review result");
  } else if (!isDeepStrictEqual(original, final))
    throw new Error("Desktop result diverges without review");
  return {
    status: "captured" as const,
    slotKey,
    language,
    createdAt: slot.createdAt,
    promptVersion: slot.promptVersion,
    review: review?.status ?? "off",
    fallback: result.fallbackReason ?? null,
    repaired: repair.repaired,
    findings: final,
    differences: original.map((finding, i) => {
      const index = final.findIndex(
        (f) =>
          isDeepStrictEqual(f.eventIds, finding.eventIds) &&
          f.category === finding.category,
      );
      return {
        beforeRank: i + 1,
        afterRank: index < 0 ? null : index + 1,
        eventIds: finding.eventIds,
        change:
          index < 0
            ? "removed"
            : isDeepStrictEqual(finding, final[index])
              ? "unchanged"
              : "edited",
      };
    }),
  };
}
