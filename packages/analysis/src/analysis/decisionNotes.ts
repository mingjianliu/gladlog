import { decisionSignals } from "./decisionEvidence";
import type { CandidateEvent } from "./types";

// Separate from the menu so these observations neither create accusations
// nor change the count, ordering or interpolation keys of citable events.
export const DECISION_PREFIX = "Decision evidence ";
export function decisionLines(events: readonly CandidateEvent[]): string[] {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.id, (counts.get(e.id) ?? 0) + 1);
  const lines = events.flatMap((e) =>
    e.decisionNotes?.length && counts.get(e.id) === 1
      ? [DECISION_PREFIX + JSON.stringify([e.id, ...e.decisionNotes])]
      : [],
  );
  if (!lines.length) return [];
  return [
    "For each cited event, use its decision evidence to check your reasoning. These are observations, not extra mistakes or placeholders. Keep times and recipients separate. A response may be worth reviewing without blaming the player. A ready spell does not prove a usable window. Distinguish an option then from a different plan next time.",
    ...lines,
  ];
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
    kinds.has("heal") &&
      "Heal rows are when healing landed, not when a button was pressed or how fast anyone reacted. Where a note says sample only, other heals landed too: never call a listed heal the first, the only or a late response.",
    kinds.has("freeStretch") &&
      "For external-unused, facts.freeGapS is time outside the restrictions the log shows, not a continuous window to press: say what the evidence lists inside it. Off cooldown is the cooldown ledger's reading: do not call the external confirmed ready. A press refused after the death is not a press before it and does not show the external was unavailable before it.",
    // user rulings 2026-12-26 (questions 10 C and 18 B)
    kinds.has("pressOpportunities") &&
      "For external-unused with a press-opportunity note: the candidate stands as it is, and the note says what each moment before the lethal hit allowed. A computed gap is time the log shows nothing in the way — it does not show a press would have come in time, least of all a gap of a fraction of a second. An exchange means the external would have replaced the press named there: weigh what that press was for and both units' HP at that press before saying it should have been given up. Unknown stays unknown: do not turn it into could or could not. The [STATE] tick printed with a gap is a whole-second snapshot from before the gap, background only: it is not the HP at the gap's start, and it and the lowest reading inside the gap are different instants — a lowest reading above the tick is not a contradiction and does not show a heal. Judge each moment by the HP read up to it; a lowest reading inside a gap, or anything after it, came later and does not show the danger was visible then.",
    ["absorb", "ownPress", "reflect", "healsLanded"].some((kind) => kinds.has(kind as never)) &&
      "For slow-defensive-response, the decision evidence lists what else the log shows in the answer window besides the counted answers: shields, presses, reflects, landed heals. A listed press is an action, not proof that it protected anyone. Where anything is listed, never write that nobody did anything or that there was no effective answer: say which counted kind of answer was missing and name what did happen. A press said to be after the window is not inside it.",
    kinds.has("ownReflect") &&
      "For cd-hoarded with an own-reflect note: the candidate stands as it is. Say what the note lists — when the reflect was pressed against facts.t, the REFLECT rows logged while its aura was up (none logged: a press alone is no success), and the HP before, at and after the press, each at its own time. For rows the note lists as not attributed, the log does not tie them to this press: do not count them as its success or as its failure, and do not say what else turned them back. A low before the press is not after it. Do not give any later HP rise a cause — not the reflect, not anything else. Judge from the HP after the press, as far as the note read it, whether another defensive was still owed; where the note has no reading after the press, say it cannot be judged.",
    kinds.has("saveAllocation") &&
      "For cd-hoarded with a save-allocation note: the candidate stands as it is, and for this save the question is whom it should have gone to, not whether it was held — do not say it was held or unused. Weigh what the note lists as of the press: both units' HP up to it, the other saves each had by the cooldown ledger (a ledger reading, not a logged press), and whether Forbearance stopped the cast on the teammate. Say which recipient the readings favour, or that they do not settle it. What the note lists after the press was not known at the press: report it as what followed, never as proof of the better choice or of what the other choice would have done. A refused press names no target. Where the note says the teammate had died before the press, there was no choice between the two at that press: say so and judge nothing of it. A save or a Forbearance the note gives as not read is unknown: do not call it ready and do not call it blocked.",
    kinds.has("laterCast") &&
      "Name the actual healing during the crisis and the later cooldown. Explain the tradeoff of moving that cooldown earlier.",
    kinds.has("allyCopy") &&
      "Name who received the copied effect and distinguish it from a different cooldown still on the list.",
    kinds.has("redistribution") &&
      "Identify who gained and lost health separately from who had damage reduction.",
    kinds.has("backlash") &&
      "Mention recurring backlash on the same target while judging only the cited dispel.",
    kinds.has("channel") &&
      // advice repair N2: the note is evidence about the death, not a
      // request to talk about an interrupt
      "A channel note on a death is evidence about that death, not a request to discuss an interrupt. Raise an interrupt only as a conditional plan, never asserting a usable kick, and only where the note leaves room for one: not when it says you have no interrupt, that the caster was interrupt-immune from that cast until the channel ended or the death, or that no moment of the channel was open to your interrupt (outside an interrupt-immune stretch the note gives, and outside the time it says you could not use your interrupt, is the only room there is) — and weigh how long before the death the channel began.",
    kinds.has("cover") &&
      "Do not recommend a pillar route unless cover is documented against the specific caster at that time.",
  ].filter((s): s is string => typeof s === "string");
  return [
    "Final evidence check before writing JSON: for each cited decision, explain the observed response or constraint that changes your advice, then give the adjustment. Prefer a concrete action over population statistics. Use the matching event ID only. Keep evidence times and amounts qualitative unless a matching facts placeholder exists.",
    ...checks.map((line) => "- " + line),
  ];
}
