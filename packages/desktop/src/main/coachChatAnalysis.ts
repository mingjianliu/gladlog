import { recordProductionFailure } from "@gladlog/analysis/src/utils/productionDiagnostics";

import type { ChatEvidence } from "../shared/chatProtocol";
import {
  type AnalysisStep,
  type CitedEvent,
  citedEvents,
  type EvidenceRef,
  normalizeAnalysisSteps,
} from "../shared/matchRecord";

/**
 * The analysis block of a coach-chat answer (GH #262, user ruling 2026-12-08:
 * the chat itself produces the analysis steps and their citations).
 *
 * Every question goes out with ANALYSIS_BLOCK_INSTRUCTION appended, in both
 * languages alike (the system prompt's language line decides the language of
 * the answer and of the steps' text). The model answers as before and appends
 * one `<analysis-steps>` block; main cuts the block off the text the player
 * sees, checks every citation against the match (ChatEvidence), and stores
 * the steps with the turn. A missing or unreadable block is an answer with no
 * steps -- never a failed turn.
 */
export const ANALYSIS_BLOCK_OPEN = "<analysis-steps>";
export const ANALYSIS_BLOCK_CLOSE = "</analysis-steps>";

export const ANALYSIS_BLOCK_INSTRUCTION = [
  `After your answer, append one final block in exactly this form, with nothing after it:`,
  `${ANALYSIS_BLOCK_OPEN}[{"text": "...", "evidence": [{"event": "<event id>"}, {"unit": "<unit name>", "from": <seconds>, "to": <seconds>}]}]${ANALYSIS_BLOCK_CLOSE}`,
  `It is a JSON array with one element per step of the analysis behind your answer. "text": what you checked, what you observed, and what that supports, in the language of your answer. "evidence": what that step rests on — {"event": id} names an event by its id from this match's event menu; {"unit": name, "from": s, "to": s} names a span of that unit's health line, the unit written as in the match context and the bounds in whole seconds from the match start. Cite only what the step actually used; a step with nothing to point at has "evidence": []. If the answer needed no look at the match, write ${ANALYSIS_BLOCK_OPEN}[]${ANALYSIS_BLOCK_CLOSE}.`,
  `The block is read by the app and never shown: do not mention it in your answer, and do not put it in a code fence.`,
].join("\n");

/** The question as sent to the model: the player's words, then the block
 * instruction. The stored question stays the player's own words. */
export function withAnalysisBlockInstruction(question: string): string {
  return `${question}\n\n${ANALYSIS_BLOCK_INSTRUCTION}`;
}

/** The event menu a freshly seeded session is given, so it has ids to cite (a
 * resumed analysis session already holds the full menu). Empty when there is
 * nothing to list. */
export function chatEventMenu(evidence: ChatEvidence | undefined): string {
  const events = evidence?.events ?? [];
  if (events.length === 0) return "";
  return events
    .map(
      (e) =>
        `  - id=${e.id} type=${e.type} ${
          e.t !== undefined ? `t=${e.t}s` : "t=whole-round"
        } units=${e.unitNames.join("/")}`,
    )
    .join("\n");
}

// A code fence line a model may put around the block despite the instruction.
const FENCE_BEFORE = /(?:```[a-zA-Z]*[ \t]*\r?\n)?[ \t]*$/;
const FENCE_AFTER = /^[ \t]*(?:\r?\n```)?/;

// The JSON a model fenced inside the tags.
const INNER_FENCE = /^```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/;

const parsesAsArray = (text: string): unknown[] | null => {
  try {
    const body = text.trim();
    const v: unknown = JSON.parse(INNER_FENCE.exec(body)?.[1] ?? body);
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

/**
 * Split a reply into the answer the player sees and the block content.
 *
 * A block is an opening tag, a JSON array, and a closing tag: the tags alone
 * do not make one, so the tag quoted inside the answer (or inside a step's
 * own text) is not mistaken for a delimiter. Every such block is cut out of
 * the answer, with a fence line around it, and their steps are joined in
 * order (`block` is one JSON array). Something that starts like a block --
 * an opening tag followed by `[` or `{` -- but never becomes readable JSON
 * is cut out too, through its closing tag or to the end of the reply: a
 * half-written or garbled block must not reach the screen, and gives no
 * steps. `block` is null when the reply has no readable block.
 */
export function splitAnalysisBlock(reply: string): {
  answer: string;
  block: string | null;
} {
  const steps: unknown[] = [];
  let found = false;
  let answer = "";
  let rest = reply;
  for (;;) {
    const open = rest.indexOf(ANALYSIS_BLOCK_OPEN);
    if (open === -1) break;
    const body = rest.slice(open + ANALYSIS_BLOCK_OPEN.length);
    // The nearest closing tag that leaves a JSON array in between.
    let end = -1;
    let parsed: unknown[] | null = null;
    for (
      let close = body.indexOf(ANALYSIS_BLOCK_CLOSE);
      close !== -1;
      close = body.indexOf(ANALYSIS_BLOCK_CLOSE, close + 1)
    ) {
      parsed = parsesAsArray(body.slice(0, close));
      if (parsed) {
        end = close + ANALYSIS_BLOCK_CLOSE.length;
        break;
      }
    }
    if (!parsed && /^\s*[[{]/.test(body)) {
      // Meant as a block, unreadable: drop it, through its own closing tag
      // (what follows -- more of the answer, another block -- is read on),
      // or to the end of the reply when it never closes.
      const ownClose = body.indexOf(ANALYSIS_BLOCK_CLOSE);
      end =
        ownClose === -1 ? body.length : ownClose + ANALYSIS_BLOCK_CLOSE.length;
    }
    if (end === -1) {
      // The tag as plain text: it stays in the answer.
      answer += rest.slice(0, open + ANALYSIS_BLOCK_OPEN.length);
      rest = body;
      continue;
    }
    if (parsed) {
      found = true;
      steps.push(...parsed);
    }
    answer += rest.slice(0, open).replace(FENCE_BEFORE, "");
    rest = body.slice(end).replace(FENCE_AFTER, "");
  }
  answer = (answer + rest).replace(/\n{3,}/g, "\n\n").trim();
  return { answer, block: found ? JSON.stringify(steps) : null };
}

/**
 * A cited unit is one of the match's players: the name exactly as the match
 * has it, or -- when the citation gives no realm -- the bare name, provided
 * it names exactly one player. A name with a realm that is not on the roster
 * is nobody, never "the first player called that". Returns the match's own
 * spelling.
 */
function matchUnit(name: string, unitNames: readonly string[]): string | null {
  const wanted = name.trim();
  if (!wanted) return null;
  if (unitNames.includes(wanted)) return wanted;
  if (wanted.includes("-")) return null;
  const sameBare = unitNames.filter((n) => n.split("-")[0] === wanted);
  return sameBare.length === 1 ? sameBare[0]! : null;
}

function toRef(raw: unknown, evidence: ChatEvidence): EvidenceRef | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.event === "string")
    return evidence.events.some((e) => e.id === r.event)
      ? { kind: "event", eventId: r.event }
      : null;
  if (typeof r.unit === "string") {
    const unit = matchUnit(r.unit, evidence.unitNames);
    const { from, to } = r;
    if (
      !unit ||
      typeof from !== "number" ||
      typeof to !== "number" ||
      !Number.isFinite(from) ||
      !Number.isFinite(to) ||
      from < 0 ||
      to < from ||
      // the last partial second of the match is still inside it
      to > Math.ceil(evidence.durationS)
    )
      return null;
    return { kind: "hpRange", unit, startS: from, endS: to };
  }
  return null;
}

/**
 * The steps to store for a reply's block. Unreadable JSON, or anything that
 * is not an array, is no steps. A step keeps its text; each citation is kept
 * only when the match confirms it -- the event id is on the match's menu, the
 * unit is one of its players and the span lies inside the match. Without
 * `evidence` nothing can be confirmed, so every step's citations are empty.
 */
export function parseAnalysisSteps(
  block: string | null,
  evidence: ChatEvidence | undefined,
): AnalysisStep[] {
  if (block === null) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(block.trim());
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return normalizeAnalysisSteps(
    raw.map((s: unknown) => {
      if (typeof s !== "object" || s === null) return null;
      const step = s as Record<string, unknown>;
      const cited = Array.isArray(step.evidence) ? step.evidence : [];
      return {
        text: typeof step.text === "string" ? step.text.trim() : "",
        evidenceRefs: evidence
          ? cited
              .map((c) => toRef(c, evidence))
              .filter((c): c is EvidenceRef => c !== null)
          : [],
      };
    }),
  );
}

/** The events `steps` cite, as this match's menu has them now. */
export function citedByTurn(
  steps: readonly AnalysisStep[],
  evidence: ChatEvidence | undefined,
): CitedEvent[] {
  return citedEvents(
    steps.flatMap((s) =>
      s.evidenceRefs.flatMap((r) => (r.kind === "event" ? [r.eventId] : [])),
    ),
    (evidence?.events ?? []).map((e) => ({ ...e, facts: e.facts ?? {} })),
  );
}

/** The evidence as it crossed the IPC boundary (untyped there): the parts
 * with the right shape, or undefined when it is not usable at all. */
export function readChatEvidence(v: unknown): ChatEvidence | undefined {
  try {
    return readChatEvidenceUnsafe(v);
  } catch {
    recordProductionFailure("coachChatAnalysis.evidence");
    // Evidence is optional: whatever is wrong with it, the question is
    // still answered, without citations.
    return undefined;
  }
}

function readChatEvidenceUnsafe(v: unknown): ChatEvidence | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const e = v as Record<string, unknown>;
  if (
    !Array.isArray(e.events) ||
    !Array.isArray(e.unitNames) ||
    typeof e.durationS !== "number" ||
    !Number.isFinite(e.durationS)
  )
    return undefined;
  const strings = (a: unknown): string[] =>
    Array.isArray(a) ? a.filter((s): s is string => typeof s === "string") : [];
  return {
    events: e.events.flatMap((ev: unknown) => {
      if (typeof ev !== "object" || ev === null) return [];
      const r = ev as Record<string, unknown>;
      if (typeof r.id !== "string" || typeof r.type !== "string") return [];
      return [
        {
          id: r.id,
          type: r.type,
          ...(typeof r.t === "string" ? { t: r.t } : {}),
          unitNames: strings(r.unitNames),
          ...(typeof r.spell === "string" ? { spell: r.spell } : {}),
          ...(typeof r.facts === "object" && r.facts !== null
            ? {
                facts: Object.fromEntries(
                  Object.entries(r.facts).filter(
                    (f): f is [string, string] => typeof f[1] === "string",
                  ),
                ),
              }
            : {}),
        },
      ];
    }),
    unitNames: strings(e.unitNames),
    durationS: e.durationS,
  };
}
