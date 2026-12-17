import { actionWindowNote } from "./actionWindow";
import { CD_HOARD_RESPONSE_S } from "./candidates/cooldownTiming";
import { isAttemptWindow } from "./defensiveAttempts";
import type { CandidateEvent } from "./types";

// Only add evidence instructions. No batch can create a finding or edit its facts.
interface EvidenceBatch {
  component:
    "attempts" | "ownership" | "availability" | "defense" | "relationships";
  applies: (event: Readonly<CandidateEvent>) => boolean;
  instruction: string | ((events: readonly CandidateEvent[]) => string);
}

// The experiment requires complete evidence. Production omits a note if
// the recorded effect list cannot be reconciled with the printed fact.
export function friendlyBurstLabels(e: CandidateEvent) {
  const src = e.ourBurstSources;
  const normalized = (text: string) => text.replace(/,\u00a0/g, ", ");
  if (
    !e.facts.ourBurst ||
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
    return undefined;
  const labels = new Set(src.map((s) => s.spell + " [" + s.source + "]"));
  return [...labels].join(" + ");
}

function sourceNote(events: readonly CandidateEvent[]) {
  const lines = events.map((e) => {
    const labels = friendlyBurstLabels(e);
    if (!labels)
      throw new Error("Missing or inconsistent burst sources: " + e.id);
    return e.facts.t + "s: " + labels;
  });
  return (
    "- kick-eaten ourBurst sources by kick time (offensive effects, not proof of a manual press or recipient): " +
    lines.join("; ")
  );
}

function defensiveNote(events: readonly CandidateEvent[]) {
  const time = (ms: number) => (ms / 1000).toFixed(3);
  const lines = events.map((e) => {
    // facts.t floors the exact death to tenths. The last 99 ms still
    // belong to that same displayed tenth; selection uses the exact death.
    const deathGrid = Math.round(Number(e.facts.t) * 1000);
    const within = (ms: number) =>
      Number.isSafeInteger(ms) &&
      ms >= Math.max(0, deathGrid - CD_HOARD_RESPONSE_S * 1000) &&
      ms < deathGrid + 100;
    const entries = e.defensiveAttempts!.map((a) => {
      if (
        !/^\d+$/.test(a.spellId) ||
        !a.spell ||
        /[\r\n]/.test(a.spell) ||
        !a.refused.length ||
        !a.refused.every(
          (r) => within(r.atMs) && r.why && !/[\r\n]/.test(r.why),
        ) ||
        !a.successesMs.every(within)
      )
        throw new Error("Invalid attempt evidence " + e.id);
      const refusals = a.refused.map((r) => time(r.atMs) + "s " + r.why);
      const successes = a.successesMs.map((ms) => time(ms) + "s");
      return (
        a.spell +
        " refused at " +
        refusals.join(" / ") +
        "; rejection target not recorded" +
        (successes.length
          ? "; success logged at " + successes.join(" / ")
          : "; no success logged in window")
      );
    });
    return "death at " + e.facts.t + "s: " + entries.join(" | ");
  });
  return (
    `- Your defensive attempts in the last ${CD_HOARD_RESPONSE_S}s through each listed friendly death (death time truncated to tenths). When discussing that defense, acknowledge its rejected presses. State the game message separately from the death. Never infer the intended target from who died or attribute the death to the refusal. A refusal alone does not establish cooldown status. Tied timestamps have no known order. A success need not be a retry. Missing evidence does not mean no attempt. ` +
    lines.join(" / ")
  );
}

const registry = {
  "external-window": {
    component: "availability",
    applies: (e) => e.type === "external-unused" && !!e.actionPoints?.length,
    instruction: actionWindowNote,
  },
  "death-attempts": {
    component: "attempts",
    applies: (e) => isAttemptWindow(e) && !!e.defensiveAttempts?.length,
    instruction: defensiveNote,
  },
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
