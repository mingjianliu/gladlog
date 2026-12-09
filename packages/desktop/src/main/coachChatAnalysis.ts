import type { ChatEvidence } from "../shared/chatProtocol";
import {
  type AnalysisStep,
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

// The block, with the code fence a model may put around it despite the
// instruction. Greedy up to the LAST close tag after the LAST open tag.
const FENCE_OPEN = "(?:```[a-zA-Z]*[ \\t]*\\r?\\n)?[ \\t]*";
const FENCE_CLOSE = "[ \\t]*(?:\\r?\\n```)?";

/**
 * Split a reply into the answer the player sees and the raw block content.
 * The last opening tag starts the block; everything from it (and a fence
 * line directly before it) to the end of the reply is not part of the
 * answer, whether or not the block closes -- a half-written block must not
 * reach the screen. `block` is null when the reply has no opening tag, or
 * the tag never closes.
 */
export function splitAnalysisBlock(reply: string): {
  answer: string;
  block: string | null;
} {
  const open = reply.lastIndexOf(ANALYSIS_BLOCK_OPEN);
  if (open === -1) return { answer: reply, block: null };
  const head = reply
    .slice(0, open)
    .replace(new RegExp(`${FENCE_OPEN}$`), "")
    .trimEnd();
  const rest = reply.slice(open + ANALYSIS_BLOCK_OPEN.length);
  const close = rest.lastIndexOf(ANALYSIS_BLOCK_CLOSE);
  if (close === -1) return { answer: head, block: null };
  // Text after the block ("nothing after it" was not followed) stays part of
  // the answer; a closing fence line is dropped.
  const tail = rest
    .slice(close + ANALYSIS_BLOCK_CLOSE.length)
    .replace(new RegExp(`^${FENCE_CLOSE}`), "")
    .trim();
  return {
    answer: tail ? `${head}\n\n${tail}` : head,
    block: rest.slice(0, close),
  };
}

/** A cited unit is one of the match's players: the name as given, or its
 * part before the realm (`Name-Realm`). Returns the match's own spelling. */
function matchUnit(name: string, unitNames: readonly string[]): string | null {
  const wanted = name.trim();
  if (!wanted) return null;
  const bare = (n: string) => n.split("-")[0];
  return (
    unitNames.find((n) => n === wanted) ??
    unitNames.find((n) => bare(n) === bare(wanted)) ??
    null
  );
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

/** The evidence as it crossed the IPC boundary (untyped there): the parts
 * with the right shape, or undefined when it is not usable at all. */
export function readChatEvidence(v: unknown): ChatEvidence | undefined {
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
        },
      ];
    }),
    unitNames: strings(e.unitNames),
    durationS: e.durationS,
  };
}
