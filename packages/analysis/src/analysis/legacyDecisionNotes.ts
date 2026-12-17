import type { DecisionSignals } from "./decisionEvidence";

// Frozen decoder for pre-structure prompt-only captures. Never infer raw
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
