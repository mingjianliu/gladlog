import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { expect, it } from "vitest";

import { claimCards } from "../scripts/roundState/tacticalClaims";
import type { TimingInput } from "../scripts/roundState/tacticalPreflight";
import {
  recipients,
  withRecipients,
} from "../scripts/roundState/tacticalRecipients";
import {
  feasibility,
  reviewRevision,
} from "../scripts/roundState/tacticalRevision";
import { checkPlan, type PlanEvidence } from "../src/quality/structuredTactics";
import { renderDraft } from "../src/quality/tacticalPlan";
import { draftFixture } from "./tacticalFixture";

const event = {
  id: "kick-eaten:me:2",
  type: "kick-eaten",
  t: 2,
  facts: { kick: "Kick", interrupted: "Hex" },
};
const start = {
  kind: "SPELL_CAST_START",
  at: 1000,
  line: 2,
  src: "me",
  dst: "enemy",
  id: "1",
  name: "Hex",
};
const kick = {
  kind: "SPELL_INTERRUPT",
  at: 2000,
  line: 3,
  src: "pet",
  dst: "me",
  id: "2",
  name: "Kick",
};
const input: TimingInput = {
  start: 0,
  owner: "me",
  roster: { 1: "me", 2: "enemy", 3: "pet" },
  enemies: ["enemy"],
  actions: [start, kick],
  controls: [],
  windows: [],
  bars: [{ src: "me", id: "1", at: 1000, to: 2000, end: "kicked" }],
  channels: [],
  events: [event],
};
const c: PlanEvidence = {
  roster: new Map([
    [1, "me"],
    [2, "enemy"],
    [3, "pet"],
  ]),
  actors: new Set(["me"]),
  durationMs: 2300,
  actions: [kick, { ...start, at: 2150 }],
  inspect: (_, __, ___, ms) =>
    ms === 2151
      ? { state: "observed" }
      : {
          state: "restricted",
          locked: true,
          control: ["4"],
          forbidden: true,
          cooldown: "on-cooldown-modeled",
          distanceYd: 35,
          limitYd: 30,
        },
};
const quote = "Wait for Kick before casting Hex.";
const verdict = "Moving away won't keep you out of it.";
const row: RawFinding = {
  eventIds: [event.id],
  title: "Interrupted",
  category: "interrupts",
  severity: "med",
  explanation: verdict + " " + quote,
};
const plan = {
  actor: 1,
  target: 2,
  eventId: event.id,
  action: "Hex",
  timing: "after",
  kind: "cast",
  mode: "conditional",
  cue: { source: 3, spell: "Kick", second: 2 },
  requires: ["in range"],
  quote,
};
const bound = (override = {}) =>
  checkPlan({ ...row, plan: { ...plan, ...override } }, c);
it("binds a pet interrupt only to the exact owner opener", () => {
  expect(recipients(input)[0]).toMatchObject({ target: 2, line: 2 });
  for (const actions of [
    [start, kick, kick],
    [start, start, kick],
    [{ ...start, src: "other" }, kick],
    [{ ...start, line: 4 }, kick],
    [{ ...start, id: "9" }, kick],
    [
      { ...start, dst: "0" },
      kick,
      { ...start, kind: "SPELL_CAST_SUCCESS", at: 2010 },
    ],
  ])
    expect(recipients({ ...input, actions })[0].target).toBeNull();
  expect(
    recipients({
      ...input,
      bars: [],
      channels: [{ ...input.bars[0], end: "removed" }],
      actions: [{ ...start, kind: "SPELL_CAST_SUCCESS" }, kick],
    })[0].target,
  ).toBe(2);
  const prompt = withRecipients(
    draftFixture("claims"),
    recipients(input),
  );
  expect(renderDraft(prompt)).toContain('"target":2');
  expect(() => withRecipients(prompt, recipients(input))).toThrow();
});
it("bounds the diagnostic sample, retaining independent restrictions and exact successes", () => {
  const r = feasibility(bound(), c);
  expect(r.samples?.map((s) => s.ms)).toEqual([2001, 2150, 2151, 2300]);
  expect(r.samples?.[0].limits).toEqual([
    "restricted",
    "control",
    "school-lock",
    "target-restriction",
    "cooldown-on-cooldown-modeled",
    "outside-modeled-range",
  ]);
  expect(r.state).toBe("observed-in-sample");
  expect(feasibility(bound({ timing: "before" }), c).to).toBe(1999);
  expect(feasibility(bound({ timing: "at" }), c).state).toBe("unverified");
  expect(feasibility(bound({ target: null }), c).state).toBe("unknown-target");
  expect(feasibility(bound({ mode: "credit" }), c).samples).toBeUndefined();
  expect(feasibility(bound({ cue: null, timing: "general" }), c).state).toBe(
    "cue-general",
  );
});
const review = (
  f = row,
  audit = (rows: RawFinding[]) => rows,
  quoteText = quote,
) =>
  reviewRevision(
    [f],
    audit,
    [checkPlan({ ...f, plan: { ...plan, quote: quoteText } }, c)],
    c,
    claimCards([event]),
    [{ event: event.id, spell: "Hex", line: 2, target: null }],
  );
it("keeps a quoted suggestion but rejects lost quotations, tokens and audit drift", () => {
  expect(review().retained[0].explanation).toBe(quote);
  expect(row.explanation).toContain(verdict);
  expect(review(row, undefined, verdict).held).toHaveLength(1);
  expect(
    review({
      ...row,
      explanation: "Moving away {{t}} won't keep you out of it. " + quote,
    }).held,
  ).toHaveLength(1);
  expect(
    review(row, (rows) => rows.filter((r) => r.explanation !== quote)).held,
  ).toHaveLength(1);
});
it("separates a role attributed to the original cast from future advice", () => {
  expect(
    review({ ...row, explanation: "You started Hex on their healer. " + quote })
      .held[0].flags,
  ).toEqual(["unknown-start-target"]);
  expect(
    review({
      ...row,
      explanation: "Next time, start Hex on their healer. " + quote,
    }).held,
  ).toEqual([]);
});
it("keeps dependent sentences together and does not assume metadata appears in advice", () => {
  expect(
    review({ ...row, explanation: verdict + " Therefore, wait. " + quote })
      .held,
  ).toHaveLength(1);
  expect(feasibility(bound({ action: "Cyclone" }), c).actionNamedInQuote).toBe(
    false,
  );
  expect(feasibility(bound(), { ...c, durationMs: 1999 }).state).toBe(
    "outside-round",
  );
});
