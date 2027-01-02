import type { Finding } from "@gladlog/analysis/src/analysis/types";

import type { AnalysisFallbackReason } from "./analysisFallback";

/**
 * The per-match review record (GH #262): one self-contained document per
 * match, linked to the stored match by `matchId`. Its head is the latest
 * successful audit report; below it the coach Q&A turns in the order they
 * happened. The analysis cache (`analysis-v2.<lang>.json`, per language and
 * per model) and the chat threads (`coachChat.<lang>.json`, per language and
 * per backend) stay what the panels read; this record is the one place a
 * later reader finds "what this match's review says now" without knowing
 * which language, backend or model produced it.
 *
 * Pure types and shape checks only (no fs / path): safe for both main and
 * renderer. The file itself is read and written by `main/matchRecord.ts`.
 */
export const MATCH_RECORD_SCHEMA_VERSION = 1;

/**
 * Where a piece of evidence sits in the match. An event is named by its id
 * within this match; a health-line span by the unit and the span's start and
 * end in seconds from the match start.
 */
export type EvidenceRef =
  | { kind: "event"; eventId: string }
  | { kind: "hpRange"; unit: string; startS: number; endS: number };

/** One step of the analysis shown to the player in a turn: what was checked
 * and observed, and the evidence that step rests on (may be none). */
export type AnalysisStep = { text: string; evidenceRefs: EvidenceRef[] };

/**
 * An event as it stood when a report or an answer cited it. The match's
 * facts are rebuilt by every new version, and an event can be reworded or
 * gone by then (0.3.2 -> 0.4.0: 2 of 78 ids gone, 41 of the other 76 with
 * other facts), so the words that rest on it keep their own copy.
 */
export type CitedEvent = {
  id: string;
  type: string;
  /** Seconds from the round's start; absent for a whole-round event. */
  t?: string;
  unitNames: string[];
  spell?: string;
  facts: Record<string, string>;
};

/** The cited ones of `events`, once each, in the order they are cited. */
export function citedEvents(
  ids: readonly string[],
  events: readonly CitedEvent[],
): CitedEvent[] {
  const byId = new Map(events.map((e) => [e.id, e]));
  return [...new Set(ids)].flatMap((id) => {
    const e = byId.get(id);
    if (!e) return [];
    const { type, t, unitNames, spell, facts } = e;
    return [
      {
        id,
        type,
        ...(t !== undefined ? { t } : {}),
        unitNames,
        ...(spell !== undefined ? { spell } : {}),
        facts,
      },
    ];
  });
}

export type MatchRecordAudit = {
  /** When the report was produced (ms since epoch). */
  auditedAt: number;
  /** The backend and model that actually produced it. */
  backend: string;
  model: string;
  /** The findings as finally shown (after the audit, the self-review and any
   * deep dive). */
  findings: Finding[];
  /** Kept when the report is empty and says why. */
  fallbackReason?: AnalysisFallbackReason;
  /** The events the findings cite, and the prompt version that worded them.
   * Absent on a report recorded before they were kept. */
  cited?: CitedEvent[];
  promptVersion?: number;
};

export type MatchRecordTurn = {
  /** Stable id of the turn; never reused or rewritten. */
  turnId: string;
  /** When the player asked (ms since epoch). */
  askedAt: number;
  /** The backend and model that actually answered. */
  backend: string;
  model: string;
  /** The player's question, verbatim. */
  question: string;
  /** The analysis the turn returned, step by step; empty when it returned
   * none. */
  analysis: AnalysisStep[];
  /** The final answer, verbatim. */
  answer: string;
  /** As on the audit: the events the steps cite, as they were then. */
  cited?: CitedEvent[];
  promptVersion?: number;
};

export type MatchRecord = {
  schemaVersion: typeof MATCH_RECORD_SCHEMA_VERSION;
  matchId: string;
  /** The latest successful report; null until one exists. */
  audit: MatchRecordAudit | null;
  turns: MatchRecordTurn[];
};

export function emptyMatchRecord(matchId: string): MatchRecord {
  return {
    schemaVersion: MATCH_RECORD_SCHEMA_VERSION,
    matchId,
    audit: null,
    turns: [],
  };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

/** The ref as stored, or null when it does not locate anything: an unknown
 * kind, an empty id or unit, or a span that is not two finite seconds in
 * order from the match start. */
export function normalizeEvidenceRef(v: unknown): EvidenceRef | null {
  if (!isObject(v)) return null;
  if (v.kind === "event")
    return typeof v.eventId === "string" && v.eventId !== ""
      ? { kind: "event", eventId: v.eventId }
      : null;
  if (v.kind === "hpRange")
    return typeof v.unit === "string" &&
      v.unit !== "" &&
      isTime(v.startS) &&
      isTime(v.endS) &&
      v.startS >= 0 &&
      v.endS >= v.startS
      ? { kind: "hpRange", unit: v.unit, startS: v.startS, endS: v.endS }
      : null;
  return null;
}

/**
 * The analysis steps as stored. A step keeps its text verbatim; refs that do
 * not locate anything are dropped, so a step without usable evidence has an
 * empty `evidenceRefs`. A step without text is not a step.
 */
export function normalizeAnalysisSteps(v: unknown): AnalysisStep[] {
  if (!Array.isArray(v)) return [];
  const steps: AnalysisStep[] = [];
  for (const s of v) {
    if (!isObject(s) || typeof s.text !== "string" || s.text === "") continue;
    const refs = Array.isArray(s.evidenceRefs) ? s.evidenceRefs : [];
    steps.push({
      text: s.text,
      evidenceRefs: refs
        .map(normalizeEvidenceRef)
        .filter((r): r is EvidenceRef => r !== null),
    });
  }
  return steps;
}

function isAudit(v: unknown): v is MatchRecordAudit {
  return (
    isObject(v) &&
    isTime(v.auditedAt) &&
    typeof v.backend === "string" &&
    typeof v.model === "string" &&
    Array.isArray(v.findings)
  );
}

function isTurn(v: unknown): v is MatchRecordTurn {
  return (
    isObject(v) &&
    typeof v.turnId === "string" &&
    isTime(v.askedAt) &&
    typeof v.backend === "string" &&
    typeof v.model === "string" &&
    typeof v.question === "string" &&
    Array.isArray(v.analysis) &&
    typeof v.answer === "string"
  );
}

/** What a parsed record file is: a record of this schema version, one written
 * by a newer app (left alone, never overwritten), or not a record at all. */
export type ParsedMatchRecord =
  | { status: "ok"; record: MatchRecord }
  | { status: "newer"; schemaVersion: number }
  | { status: "invalid" };

export function parseMatchRecord(
  raw: unknown,
  matchId: string,
): ParsedMatchRecord {
  if (!isObject(raw) || typeof raw.schemaVersion !== "number")
    return { status: "invalid" };
  if (raw.schemaVersion > MATCH_RECORD_SCHEMA_VERSION)
    return { status: "newer", schemaVersion: raw.schemaVersion };
  if (
    raw.schemaVersion !== MATCH_RECORD_SCHEMA_VERSION ||
    raw.matchId !== matchId ||
    !(raw.audit === null || isAudit(raw.audit)) ||
    !Array.isArray(raw.turns) ||
    !raw.turns.every(isTurn)
  )
    return { status: "invalid" };
  return { status: "ok", record: raw as unknown as MatchRecord };
}
