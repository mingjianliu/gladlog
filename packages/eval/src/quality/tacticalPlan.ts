import {
  type FindingsPromptParts,
  renderFindingsPrompt,
} from "@gladlog/analysis/src/analysis/buildFindingsPrompt";

type Stage = "timing" | "sequences" | "context" | "observations" | "selection" | "spacing" | "claims" | "recipients";
export interface TacticalDraft {
  parts: FindingsPromptParts;
  stages: ReadonlyMap<Stage, string>;
}

const requires: Partial<Record<Stage, Stage>> = {
  sequences: "timing", context: "timing", observations: "timing",
  selection: "timing", spacing: "selection", claims: "selection", recipients: "claims",
};

export function assertEvidenceStage(draft: TacticalDraft, stage: Stage): void {
  const prior = requires[stage];
  if (draft.stages.has(stage) || (prior && !draft.stages.has(prior)) ||
      (stage === "selection" && draft.stages.has("observations")) ||
      (stage === "observations" && draft.stages.has("selection"))) {
    throw Error("Invalid evidence stage: " + stage);
  }
}

export function appendEvidence(draft: TacticalDraft, stage: Stage, lines: string[], cc?: string): TacticalDraft {
  assertEvidenceStage(draft, stage);
  // No records is a caller-side skip, never a successful stage transition.
  if (!lines.some(line => line.trim())) throw Error("Empty evidence stage: " + stage);
  const parts = cc === undefined ? draft.parts : {
    ...draft.parts,
    body: draft.parts.body.map(line => typeof line === "string" ? line : { cc }),
  };
  return { parts, stages: new Map(draft.stages).set(stage, lines.join("\n")) };
}

export function withTacticalPlans(parts: FindingsPromptParts): TacticalDraft {
  return { parts: { ...parts, fields: parts.fields + ', "plan": null | { "eventId": string, "actor": integer, "target": integer|null, "kind": "cast"|"hold"|"move"|"coordinate"|"other", "action": string, "mode": "conditional"|"missed"|"credit", "cue": null | { "source": integer, "spell": string, "second": integer }, "timing": "before"|"at"|"after"|"general", "requires": string[], "quote": string }' }, stages: new Map() };
}

export function renderDraft({ parts, stages }: TacticalDraft) {
  return renderFindingsPrompt({
    ...parts,
    body: [
      ...parts.body,
      ...stages.values(),
      "Before writing each finding, check whether the action is possible at the time you recommend it. Check the recipient, control, readiness, prior attempts and what was knowable then. Credit an action already taken. Separate a cast from its effect. Do not imply an unseen target, a guaranteed outcome or a missed opportunity just because a cooldown was listed.",
      "Keep the full player-facing explanation and the original citation rules. Add one plan for its primary adjustment. Use null only for a purely descriptive finding. The plan is metadata, never mention it in prose. Copy quote verbatim from the explanation, including placeholders, selecting the shortest complete actionable sentence. Use the same language as the explanation for quote.",
      "eventId is one exact member of this finding's eventIds. actor and target are integer roster IDs from <unit> (the one performing the action and its intended recipient, including self). Use null for unknown or area target. action is the exact English game spell name for cast or hold, or a short English action for other kinds. Use conditional for a future option with prerequisites, missed only for a verified unused opportunity here, credit for a play already made. State required conditions as an array of short strings. A rejection or missing evidence is not proof of a missed press.",
      "cue identifies a recorded spell that anchors this adjustment in the cited episode. Use its source roster ID, exact English spell name, and whole elapsed second (floor seconds, e.g. 1:12 becomes 72). Use null for the entire cue if not known, never invent a timestamp. timing is relative to the cue, or general if cue is null. Avoid reacting to an event before it is observable. Metadata IDs and seconds are exempt from prose numeric rules.",
    ],
  });
}

/** Annotation on the raw answer only. Roster ordinals never leave the prompt
 * they were minted in. A syntactically bound plan is not a verified claim. */
export interface TacticalPlan {
  eventId: string;
  actor: number;
  target: number | null;
  kind: "cast" | "hold" | "move" | "coordinate" | "other";
  action: string;
  mode: "conditional" | "missed" | "credit";
  timing: "before" | "at" | "after" | "general";
  cue: null | { source: number; spell: string; second: number };
  requires: string[];
  quote: string;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function words(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
const member = (v: unknown, options: string[]) =>
  typeof v === "string" && options.includes(v);

export function readTacticalPlan(
  value: unknown,
  finding: { eventIds: string[]; explanation: string },
  roster: ReadonlyMap<number, string>,
) {
  const invalid = (reason: string) => ({ status: "invalid" as const, reason });
  const player = (n: unknown) =>
    typeof n === "number" && Number.isSafeInteger(n) && n > 0 && roster.has(n);
  if (value === null) return { status: "descriptive" as const };
  if (value === undefined) return { status: "missing" as const };
  if (!object(value) || Object.keys(value).length !== 10)
    return invalid("shape");
  if (!words(value.eventId) || !finding.eventIds.includes(value.eventId))
    return invalid("citation");
  if (!player(value.actor) || (value.target !== null && !player(value.target)))
    return invalid("roster");
  if (!words(value.quote) || !finding.explanation.includes(value.quote))
    return invalid("quote");
  if (
    !member(value.kind, ["cast", "hold", "move", "coordinate", "other"]) ||
    !words(value.action) ||
    !member(value.mode, ["conditional", "missed", "credit"]) ||
    !member(value.timing, ["before", "at", "after", "general"]) ||
    !Array.isArray(value.requires) ||
    !value.requires.every(words)
  )
    return invalid("action");
  const cue = value.cue;
  if (
    cue !== null &&
    (!object(cue) ||
      Object.keys(cue).length !== 3 ||
      !player(cue.source) ||
      !words(cue.spell) ||
      typeof cue.second !== "number" ||
      !Number.isSafeInteger(cue.second) ||
      cue.second < 0)
  )
    return invalid("cue");
  if ((cue === null) !== (value.timing === "general")) return invalid("timing");
  return { status: "bound" as const, plan: value as unknown as TacticalPlan };
}
