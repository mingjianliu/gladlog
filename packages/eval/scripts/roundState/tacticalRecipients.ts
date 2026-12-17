import type { TimingInput } from "./tacticalPreflight";

// Link the owner bar directly to the interrupt, including pet interrupts.
// Never use the eventual aura, the attacker's destination or a later cast.
export function recipients(i: TimingInput) {
  return i.events
    .filter((e) => e.type === "kick-eaten" && e.id.split(":")[1] === i.owner)
    .map((e) => {
      const at = Math.round(e.t * 1000);
      const event = e.id,
        spell = e.facts?.interrupted;
      const missing = { event, spell, target: null, line: null };
      if (!spell || !e.facts?.kick) return missing;
      const hits = i.actions.filter(
        (a) => a.kind === "SPELL_INTERRUPT" && a.dst === i.owner && a.at === at,
      );
      if (hits.length !== 1 || hits[0].name !== e.facts.kick) return missing;
      const spans = [...i.bars, ...i.channels].filter(
        (s) => s.src === i.owner && s.at >= 0 && s.at < at && s.to === at,
      );
      if (spans.length !== 1) return missing;
      const span = spans[0],
        bar = i.bars.includes(span);
      if (
        bar ? span.end !== "kicked" : !["removed", "broken"].includes(span.end)
      )
        return missing;
      const starts = i.actions.filter(
        (a) =>
          a.src === i.owner &&
          a.id === span.id &&
          a.at === span.at &&
          a.name === spell &&
          a.kind === (bar ? "SPELL_CAST_START" : "SPELL_CAST_SUCCESS"),
      );
      if (starts.length !== 1 || starts[0].line >= hits[0].line) return missing;
      const ids = Object.keys(i.roster).filter(
        (pid) => i.roster[+pid] === starts[0].dst,
      );
      return {
        event,
        spell,
        target: ids.length === 1 ? +ids[0] : null,
        line: starts[0].line,
      };
    });
}
export type Recipients = ReturnType<typeof recipients>;
export function withRecipients(prompt: string, rows: Recipients) {
  if (!rows.length) return prompt;
  const at = prompt.lastIndexOf("Before writing each finding, check whether");
  if (
    at < 0 ||
    !prompt.includes("Claim limits (private") ||
    prompt.includes("Start recipients (private")
  )
    throw Error("Expected claim limits");
  return (
    prompt.slice(0, at) +
    [
      "Start recipients (private). Each target is the roster ID on that interrupted cast's own opening record only. Null means unknown. Do not guess a healer, name or role from context. For unknowns write only what was interrupted. Do not infer that the caster could see a target. A suggested future target is separate.",
      JSON.stringify(rows.map(({ event, target }) => ({ event, target }))),
      "Write independent sentences. Skip explanations about why distance or moving would or would not work. Give one specific cue and an alternative. For a concrete cast plan, use the actual actor and intended recipient if known, and a recorded cue only if relevant. Check cooldown, control, lockout, reach and sight. If uncertain, state the prerequisite, keep the suggestion conditional and offer a fallback. Never assume the next cast was possible immediately after an interrupt.",
      prompt.slice(at),
    ].join("\n")
  );
}
