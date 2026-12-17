import { renderDraft } from "../src/quality/tacticalPlan";
import { draftFixture } from "./tacticalFixture";
import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { expect, it } from "vitest";

import {
  claimCards,
  reviewClaims,
  withClaimCards,
} from "../scripts/roundState/tacticalClaims";

const event = {
  id: "kick-eaten:owner:341",
  type: "kick-eaten",
  facts: {
    ourBurst: "Avenging Wrath",
    enemyBurst: "Trueshot",
    sourceDistYd: "9.5",
    outRangeable: "no (inside kick range)",
  },
  ourBurstSources: [
    { spell: "Avenging Wrath", spellId: "454351", source: "teammate" as const },
  ],
  enemyBurstSources: [
    { spell: "Trueshot", spellId: "288613", source: "opponent" as const },
  ],
};
const cards = claimCards([event]);
const row = (explanation: string): RawFinding => ({
  title: "Interrupted",
  severity: "med",
  category: "interrupts",
  eventIds: [event.id],
  explanation,
});
const check = (text: string) => reviewClaims([row(text)], cards).held;
it("binds active effects by team without upgrading the team into the owner", () => {
  expect(cards[0].effects.map((e) => e.source)).toEqual([
    "teammate",
    "opponent",
  ]);
  expect(
    check("Your Avenging Wrath was running when the kick landed.")[0].reasons,
  ).toEqual(["burst-owner"]);
  expect(
    check("Your teammate’s Avenging Wrath and their Trueshot were active."),
  ).toEqual([]);
  expect(check("You pressed Trueshot.")).toHaveLength(1);
  expect(check("Your team's Avenging Wrath was active.")).toEqual([]);
  expect(check("Your Trueshot.")).toHaveLength(1);
});
it("keeps mixed, missing or mismatched ownership unresolved", () => {
  const self = { ...event.ourBurstSources[0], source: "self" as const };
  for (const ourBurstSources of [
    [],
    [self, ...event.ourBurstSources],
    [{ ...self, spell: "Different" }],
  ]) {
    const c = claimCards([{ ...event, ourBurstSources }]);
    expect(c[0].effects[0].source).toBe("unknown");
    expect(
      reviewClaims([row("Your Avenging Wrath was active.")], c).held,
    ).toEqual([]);
  }
  const both = claimCards([
    event,
    { ...event, id: "other", ourBurstSources: [self] },
  ]);
  expect(
    reviewClaims(
      [
        {
          ...row("Your Avenging Wrath was up."),
          eventIds: [event.id, "other"],
        },
      ],
      both,
    ).held,
  ).toEqual([]);
});
it("holds categorical movement claims but not timing or uncertainty", () => {
  for (const t of [
    "Your spell is shorter, so you can't get out of its range.",
    "Backing away would not have helped.",
    "Stepping out of range was not an option.",
    "You couldn't have stood out of range.",
  ])
    expect(check(t), t).toHaveLength(1);
  for (const t of [
    "The log can't show that moving away would have worked.",
    "Start once the kick is spent.",
    "Cyclone can't outrange Counter Shot.",
  ])
    expect(check(t)).toEqual([]);
});
it("preserves unrelated findings and never mutates the audit", () => {
  const rows = [
    row("You cannot outrange it."),
    { ...row("Your Trueshot."), eventIds: ["other"] },
  ];
  const out = reviewClaims(rows, cards);
  expect(out.held).toEqual([
    { findingIndex: 0, reasons: ["movement-verdict"] },
  ]);
  expect(out.retained).toEqual([rows[1]]);
  expect(rows).toHaveLength(2);
});
it("limits setup, impact and conditional spacing separately", () => {
  expect(
    claimCards([{ ...event, facts: { ...event.facts, outRangeable: "withhold (inside kick range)" } }])[0]
      .allowed.advice,
  ).toBe("timing only");
  expect(cards[0].allowed).toMatchObject({
    setupDistance: true,
    impactDistance: false,
    advice: "timing only",
    movementVerdict: false,
  });
  expect(
    claimCards([{ ...event, facts: { ...event.facts, outRangeable: "yes (possible)" } }])[0]
      .allowed.advice,
  ).toContain("conditional");
  const base =
    draftFixture("selection");
  const prompt = withClaimCards(base, cards);
  expect(renderDraft(prompt)).toContain("Only outRangeable=yes allows conditional spacing advice");
  expect(renderDraft(prompt)).toContain("Never interpret withheld advice as proof that movement or outranging was impossible");
  expect(renderDraft(prompt)).toContain("never after a channel began");
  expect(renderDraft(prompt)).toContain("teammate");
  expect(renderDraft(prompt)).not.toContain("454351");
  expect(() => withClaimCards(prompt, cards)).toThrow();
  expect(withClaimCards(base, [])).toBe(base);
});

it("distinguishes a conditional fallback from a categorical claim", () => {
  for (const t of [
    "You could not cast it out of their range.",
    "The kick can't be outranged.",
    "Backing off would not have kept you safe.",
    "You can't solve this kick with range.",
    "You couldn't have stayed out of range.",
  ])
    expect(check(t), t).toHaveLength(1);
  expect(check("If you can't outrange it, wait for control.")).toEqual([]);
});

it("does not assign a bare pronoun to a team or let a hedge mask the next clause", () => {
  expect(
    check("Your teammate was active. Their Avenging Wrath was up."),
  ).toEqual([]);
  expect(
    check("We can't tell why, but you couldn't outrange it."),
  ).toHaveLength(1);
});
