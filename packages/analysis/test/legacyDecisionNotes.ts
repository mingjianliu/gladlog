import { EVENT_LEGEND } from "../src/analysis/coachingBatches";
import type { DecisionSignals } from "../src/analysis/decisionEvidence";
import { DECISION_PREFIX as PREFIX } from "../src/analysis/decisionNotes";
import type { CandidateEvent } from "../src/analysis/types";

// Test-only frozen decoder for pre-structure prompt-only captures. Never infer raw
// events from old prose. Restore only the historical checks it could trigger.
const markers = {
  friendlyBurst: "Active friendly effects at this interrupt:",
  refusal: "; target unknown)",
  save: "logged press:",
  trinket: "trinket success:",
  opener: "Control opener:",
  crisis: "Crisis on ",
  laterCast: "outside this response window",
  allyCopy: "ally copy applied",
  redistribution: "Spirit Link redistribution",
  backlash: "with backlash at",
  channel: "(channel) on ",
  cover: "Check cover separately",
};

export function legacyDecisionSignals(notes: string[]): DecisionSignals | undefined {
  const kinds = (Object.keys(markers) as (keyof typeof markers)[])
    .filter(k => notes.some(s => s.includes(markers[k])));
  const out: DecisionSignals = {kinds, openers: [], releases: [], refusedSight: [], saves: []};
  const opener = notes.filter(note => /^Control opener:/i.test(note));
  const match = opener.length === 1 && opener[0]!.match(/^Control opener: (.+?) \(teammate\)\. Your contribution: (.+?) \(overlap\)\.$/i);
  if (match) out.openers.push({opener: match[1]!, overlap: match[2]!});
  for (const note of notes) {
    for (const m of note.matchAll(/(?:^|[;|]\s*)release: ([^;|]+?) at (\d+\.\d{3})s by PvP trinket \(cut short; had not expired\)/gi))
      out.releases.push({spell: m[1]!.trim(), seconds: Number(m[2])});
    if (note.startsWith("Observed responses — "))
      for (const m of note.matchAll(/(?:— |; )([^;]+?) rejected at [\d.]+s \(target not in line of sight; target unknown\)/g))
        if (!m[1]!.startsWith("later ")) out.refusedSight.push(m[1]!);
    for (const m of note.matchAll(/; logged press: ([^;]+?) on [^;]+? at [\d.]+s \(\d+ ms before death\)/g))
      out.saves.push(m[1]!);
  }
  return Object.values(out).some(items => items.length) ? out : undefined;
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
