import type { CandidateEvent } from "./types";

// Only add evidence instructions. No batch can create a finding or edit its facts.
interface EvidenceBatch {
  component:
    "attempts" | "ownership" | "availability" | "defense" | "relationships";
  applies: (event: Readonly<CandidateEvent>) => boolean;
  instruction: string;
}

const registry = {
  "kick-ownership": {
    component: "ownership",
    applies: (e) => e.type === "kick-eaten" && !!e.facts.ourBurst,
    instruction:
      "- For kick-eaten, facts.ourBurst is team context. Say “your team” unless the timeline explicitly identifies the player as the source. A teammate's burst is not the player's cooldown. If the source is unclear, keep it at team level.",
  },
} satisfies Record<string, EvidenceBatch>;

export type CoachingBatch = keyof typeof registry;
export const EVENT_LEGEND = "Event legend:";

export function evidenceNotes(
  events: readonly CandidateEvent[],
  batches: readonly string[],
) {
  const seen = new Set<string>();
  return batches
    .map((id) => {
      if (!Object.hasOwn(registry, id) || seen.has(id))
        throw new Error("Unknown or repeated batch: " + id);
      seen.add(id);
      const batch = registry[id as CoachingBatch];
      return {
        id,
        component: batch.component,
        instruction: batch.instruction,
        eventIds: events.filter(batch.applies).map((e) => e.id),
      };
    })
    .filter((note) => note.eventIds.length > 0);
}
