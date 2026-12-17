import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { EVENT_LEGEND } from "../src/analysis/coachingBatches";
import {
  decisionLines,
  decisionReview,
  restoreDecisionNotes,
} from "../src/analysis/decisionNotes";
import { ReviewDecisions } from "../src/analysis/reviewDecisions";
import type { CandidateEvent } from "../src/analysis/types";

const owner = {
  id: "a",
  name: "A",
  info: {},
  reaction: 1,
  spellCastEvents: [],
} as unknown as ICombatUnit;
const combat = {
  startTime: 1000,
  endTime: 91000,
  units: { a: owner },
} as unknown as AtomicArenaCombat;
function waste(): CandidateEvent {
  return {
    type: "cd-waste",
    t: 0,
    unitNames: ["A"],
    facts: { spell: "Wall", unit: "A" },
    spellId: "7",
    id: "w",
  };
}
it("keeps separate crises and does not convert a response into a mistake", () => {
  const reviews = new ReviewDecisions();
  for (const time of [12, 48, 52])
    reviews.responded.push({
      unit: owner,
      time,
      hp: 60 - time,
      ready: [{ id: "7", name: "Wall" }],
    });
  const events = [waste(), { ...waste(), id: "d", type: "death", t: 50 }];
  const base = JSON.stringify(events);
  reviews.attach(combat, owner, events, 51000, {
    available: true,
    manaSamples: [],
    castFailed: [
      ["a", 4],
      ["b", 5],
      ["a", 51],
    ].map(([unit, t]) => ({
      unitGuid: String(unit),
      tSeconds: Number(t),
      spellId: 7,
      spellName: "Wall",
      reason: "unknown",
    })),
  });
  expect(events[0]!.decisionNotes?.join(" ")).toContain("at 12s");
  expect(events[0]!.decisionNotes?.join(" ")).toContain("seconds): 4.");
  expect(events[1]!.decisionNotes?.join(" ")).toContain("at 48s");
  expect(JSON.stringify(events)).not.toContain("at 52s");
  expect(events.map(({ decisionNotes: _notes, ...e }) => e)).toEqual(
    JSON.parse(base),
  );
});
it("binds restored evidence only to a unique menu id after the legend", () => {
  const row = { ...waste(), decisionNotes: ["example"] };
  const prompt = ["", EVENT_LEGEND, ...decisionLines([row])].join("\n");
  const restored = waste();
  restoreDecisionNotes(prompt, [restored]);
  expect(restored).toEqual(row);
  expect(decisionLines([row, row])).toEqual([]);
  expect(() => restoreDecisionNotes(prompt, [])).toThrow();
  expect(() => restoreDecisionNotes(prompt, [waste(), waste()])).toThrow();
  expect(() => restoreDecisionNotes(prompt, [restored])).toThrow();
});

it("limits final checks to the applicable evidence", () => {
  expect(decisionReview([waste()])).toEqual([]);
  const checks = decisionReview([
    {
      ...waste(),
      decisionNotes: [
        "Holy Shock rejected (target not in line of sight; target unknown)",
      ],
    },
  ]).join(" ");
  expect(checks).toContain("target is unknown");
  expect(checks).not.toContain("trinket");
});

it("binds the owner's and teammate's burst to the same kick without changing the menu", () => {
  const kick: CandidateEvent = {
    id: "kick-eaten:a:47",
    type: "kick-eaten",
    t: 46.5,
    unitNames: ["A"],
    facts: {
      t: "46.5",
      ourBurst: "Avenging Wrath + Power Infusion + Voidform",
    },
    ourBurstSources: [
      { spell: "Avenging Wrath", spellId: "31884", source: "teammate" },
      { spell: "Power Infusion", spellId: "10060", source: "self" },
      { spell: "Voidform", spellId: "194249", source: "self" },
    ],
  };
  const before = structuredClone(kick);
  const reviews = new ReviewDecisions();
  reviews.attach(combat, owner, [kick], 91000);
  reviews.attach(combat, owner, [kick], 91000);
  expect(kick.decisionNotes).toEqual([
    "Active friendly effects at this interrupt: Avenging Wrath [teammate] + Power Infusion [self] + Voidform [self]",
  ]);
  expect({ ...kick, decisionNotes: undefined }).toEqual(before);
  const text = decisionLines([kick]).join("\n");
  expect(text).toContain(kick.id);
  const restored = structuredClone(before);
  restoreDecisionNotes("menu\n" + EVENT_LEGEND + "\n" + text, [restored]);
  expect(decisionReview([restored]).join(" ")).toContain("your team");
  for (const bad of [
    undefined,
    before.ourBurstSources!.slice(1),
    before.ourBurstSources!.map((s) => ({ ...s, source: "opponent" as const })),
  ]) {
    const row = { ...before, ourBurstSources: bad };
    reviews.attach(combat, owner, [row], 91000);
    expect(row.decisionNotes).toBeUndefined();
  }
  reviews.attach(combat, owner, [before, { ...before }], 91000);
  expect(before.decisionNotes).toBeUndefined();
});
