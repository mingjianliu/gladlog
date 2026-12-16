import { EVENT_LEGEND } from "./coachingBatches";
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
  }
}
