import type { CandidateEvent } from "./types";

// Only add evidence instructions. No batch can create a finding or edit its facts.
interface EvidenceBatch {
  component:
    "attempts" | "ownership" | "availability" | "defense" | "relationships";
  applies: (event: Readonly<CandidateEvent>) => boolean;
  instruction: string | ((events: readonly CandidateEvent[]) => string);
}

function sourceNote(events: readonly CandidateEvent[]) {
  const lines = events.map((e) => {
    const src = e.ourBurstSources;
    const normalized = (text: string) => text.replace(/,\u00a0/g, ", ");
    if (
      !src?.length ||
      src.some(
        (s) =>
          !["self", "teammate", "unknown"].includes(s.source) ||
          !/^\d+$/.test(s.spellId) ||
          /[\r\n]/.test(s.spell),
      ) ||
      normalized([...new Set(src.map((s) => s.spell))].join(" + ")) !==
        normalized(e.facts.ourBurst)
    )
      throw new Error("Missing or inconsistent burst sources: " + e.id);
    const labels = new Set(src.map((s) => s.spell + " [" + s.source + "]"));
    return e.facts.t + "s: " + [...labels].join(" + ");
  });
  return (
    "- kick-eaten ourBurst sources by kick time (offensive effects, not proof of a manual press or recipient): " +
    lines.join("; ")
  );
}

const registry = {
  "kick-sources": {
    component: "ownership",
    applies: (e) => e.type === "kick-eaten" && !!e.facts.ourBurst,
    instruction: sourceNote,
  },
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
      const matched = events.filter(batch.applies);
      return {
        id,
        component: batch.component,
        instruction:
          typeof batch.instruction === "string"
            ? batch.instruction
            : batch.instruction(matched),
        eventIds: matched.map((e) => e.id),
      };
    })
    .filter((note) => note.eventIds.length > 0);
}
