import { EVENT_LEGEND } from "./coachingBatches";
import { decisionSignals } from "./decisionEvidence";
import { legacyDecisionSignals } from "./legacyDecisionNotes";
import type { CandidateEvent } from "./types";

// Separate from the menu so these observations neither create accusations
// nor change the count, ordering or interpolation keys of citable events.
const PREFIX = "Decision evidence ";
export function decisionLines(events: readonly CandidateEvent[]): string[] {
  const lines = events.flatMap((e) =>
    e.decisionNotes?.length && events.filter((x) => x.id === e.id).length === 1
      ? [PREFIX + JSON.stringify([e.id, ...e.decisionNotes])]
      : [],
  );
  if (!lines.length) return [];
  return [
    "For each cited event, use its decision evidence to check your reasoning. These are observations, not extra mistakes or placeholders. Keep times and recipients separate. A response may be worth reviewing without blaming the player. A ready spell does not prove a usable window. Distinguish an option then from a different plan next time.",
    ...lines,
  ];
}

/** Only for captures from before decisionArchive. */
export function restoreDecisionNotes(prompt: string, events: CandidateEvent[]) {
  const byId = new Map(events.map((e) => [e.id, e]));
  const legend = prompt.indexOf("\n" + EVENT_LEGEND + "\n");
  if (legend < 0) return;
  for (const line of prompt.slice(legend).split("\n")) {
    if (!line.startsWith(PREFIX)) continue;
    const row: unknown = JSON.parse(line.slice(PREFIX.length));
    if (
      !Array.isArray(row) ||
      row.length < 2 ||
      !row.every((s) => typeof s === "string" && s.length)
    )
      throw new Error("Malformed decision evidence");
    const event = byId.get(row[0]);
    if (
      !event ||
      events.filter((x) => x.id === event.id).length !== 1 ||
      event.decisionNotes
    )
      throw new Error("Unbound or repeated decision evidence");
    event.decisionNotes = row.slice(1);
    if (!event.decisionEvidence) {
      const signals = legacyDecisionSignals(event.decisionNotes);
      if (signals) event.archivedDecisionSignals = signals;
      if (signals?.releases.length) {
        const names = (event.facts.chain ?? "").split("; ")
          .map(link => link.replace(/ \d+(?:\.\d+)?[-–]\d+(?:\.\d+)?$/, "").toLowerCase());
        const repeated = names.filter((n, i) => names.indexOf(n) < i);
        if (repeated.length) event.repeatedControls = repeated;
      }
    }
  }
}

// Keep the decision check next to the output contract, separate from
// interpolatable facts. Only ask about observations present in this round.
export function decisionReview(events: readonly CandidateEvent[]): string[] {
  const kinds = new Set(events.flatMap((event) => decisionSignals(event).kinds));
  if (!kinds.size && !events.some(e => e.decisionNotes?.length)) return [];
  const checks = [
    kinds.has("friendlyBurst") &&
      'For kick-eaten, match each effect to its source on that event. Only [self] means your own effect. Use "your team" for mixed or unknown sources, including in titles. Never call the entire {{ourBurst}} list your own unless every source is [self]. An active effect alone does not establish a button press or its recipient.',
    kinds.has("refusal") &&
      "For a refused cast with unknown target, explicitly say the target is unknown. Never assign it to the eventual heal recipient, even if spell and timing match.",
    kinds.has("save") &&
      "Name the logged save and who received it before discussing an earlier timing. Distinguish the specific control that allowed the spell from the next restriction. Never imply the save went unused.",
    kinds.has("trinket") &&
      "State what actually ended the control and when the trinket succeeded relative to death. Do not infer remaining natural duration or prior availability.",
    kinds.has("opener") &&
      "Name the opening control and the overlapping contribution separately. Overlap alone proves no added duration, including in the title.",
    kinds.has("crisis") &&
      "Include the response at the earlier low point, even if the player survived. Separate later rejections or death from that response. A nearby cast does not establish its target.",
    kinds.has("laterCast") &&
      "Name the actual healing during the crisis and the later cooldown. Explain the tradeoff of moving that cooldown earlier.",
    kinds.has("allyCopy") &&
      "Name who received the copied effect and distinguish it from a different cooldown still on the list.",
    kinds.has("redistribution") &&
      "Identify who gained and lost health separately from who had damage reduction.",
    kinds.has("backlash") &&
      "Mention recurring backlash on the same target while judging only the cited dispel.",
    kinds.has("channel") &&
      "Discuss the named channel on the victim and a possible interrupt only as a conditional plan, without asserting a usable kick.",
    kinds.has("cover") &&
      "Do not recommend a pillar route unless cover is documented against the specific caster at that time.",
  ].filter((s): s is string => typeof s === "string");
  return [
    "Final evidence check before writing JSON: for each cited decision, explain the observed response or constraint that changes your advice, then give the adjustment. Prefer a concrete action over population statistics. Use the matching event ID only. Keep evidence times and amounts qualitative unless a matching facts placeholder exists.",
    ...checks.map((line) => "- " + line),
  ];
}
