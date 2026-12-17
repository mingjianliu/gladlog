import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { describe, expect, it } from "vitest";

import {
  acceptTactics,
  selectedEvidence,
  withSelectedEvidence,
} from "../scripts/roundState/tacticalAcceptance";
import { renderDraft } from "../src/quality/tacticalPlan";
import { draftFixture } from "./tacticalFixture";

const event = "kick-eaten:owner:45";
const ally = {
  ally: "2",
  skill: "Pummel",
  state: "unknown",
  blocking: [],
  schoolLocked: false,
  cooldown: "unknown",
  distanceYd: 10,
  nominalYd: 5,
  floorOnly: false,
  sight: "unknown",
};
const sample = {
  enemy: "3",
  sample: 43000,
  allies: [ally, { ...ally, ally: "4", cooldown: "modeled-cooldown" }],
};
const k = {
  event,
  interrupted: "Fear",
  ownReachYd: "30",
  enemyInterrupt: "Counterspell",
  enemyNominalYd: "40",
  separationAtStartYd: "25.8",
  landedAt: 45000,
  landedFromYd: null,
  outrangeAssessment: null,
  setup: sample,
};
const data = {
  casts: [
    {
      events: [event],
      start: 43001,
      spell: "Cyclone",
      reportedAtStart: null,
      ...sample,
    },
  ],
  kicks: [k],
};
const sentence =
  "At {{t}}s, {{source}} interrupted your {{interrupted}} with {{kick}} from about {{sourceDistYd}} yd.";
const row: RawFinding = {
  title: "Control",
  category: "kick",
  eventIds: [event],
  severity: "med",
  explanation: sentence + " Ask for Pummel.",
};
const audit = (rows: RawFinding[]) =>
  rows.map((r) => ({
    ...r,
    explanation: r.explanation
      .replaceAll("{{kick}}", "Counterspell")
      .replaceAll("{{interrupted}}", "Fear")
      .replaceAll("{{sourceDistYd}}", "25.8")
      .replaceAll("{{t}}", "45"),
  }));
describe("filtered replay acceptance", () => {
  it("keeps only linked restrictions and separates the two distances", () => {
    const saved = JSON.stringify(data);
    expect(selectedEvidence(data)[0].beforeOwnerStart).toEqual([
      { ally: "4", skill: "Pummel", limits: ["cooldown"] },
    ]);
    const base =
      draftFixture("timing");
    const prompt = withSelectedEvidence(base, data);
    expect(renderDraft(prompt)).not.toContain("Cyclone");
    expect(renderDraft(prompt)).not.toContain("distanceYd");
    expect(renderDraft(prompt)).toContain("startOnly");
    expect(renderDraft(prompt)).not.toContain('"impact"');
    expect(JSON.stringify(data)).toBe(saved);
    expect(() => withSelectedEvidence(prompt, data)).toThrow();
    expect(withSelectedEvidence(base, { casts: [], kicks: [] })).toBe(base);
  });
  it("repairs only the bound distance and keeps the unrelated review", () => {
    const out = acceptTactics(data, [row], audit);
    expect(out.reports[0].edit).toBe("corrected");
    expect(out.findings[0].explanation).toContain(
      "separation at cast start was about 25.8 yd",
    );
    expect(out.findings[0].explanation.endsWith("Ask for Pummel.")).toBe(true);
    expect(out.remaining).toEqual([["ally-interrupt"]]);
    expect(row.explanation).toContain("from about");
    expect(acceptTactics(data, out.findings, audit).findings).toEqual(
      out.findings,
    );
  });
  it("holds literals, ambiguous joins, negation and correctly timed sentences", () => {
    for (const r of [
      { ...row, eventIds: [event, "other"] },
      { ...row, explanation: sentence.replace("{{sourceDistYd}}", "25.8") },
      {
        ...row,
        explanation: sentence.replace("interrupted", "never interrupted"),
      },
      { ...row, explanation: sentence.replace(" yd.", " yd at cast start.") },
    ]) {
      expect(acceptTactics(data, [r], audit).findings).toEqual(audit([r]));
    }
    expect(
      acceptTactics(data, [row, row], audit).reports.map((r) => r.edit),
    ).toEqual(["review", "review"]);
    expect(
      acceptTactics({ ...data, kicks: [k, k] }, [row], audit).reports[0].edit,
    ).toBe("review");
  });
  it("rejects a dropped neighbor and an edit that leaves the conflict", () => {
    const other = { ...row, title: "Other", explanation: "Position earlier." };
    const drop = (rows: RawFinding[]) =>
      audit(
        rows[0].explanation.includes("separation") ? rows.slice(0, 1) : rows,
      );
    expect(acceptTactics(data, [row, other], drop).reports[0].edit).toBe(
      "audit-rejected",
    );
    const persist = (rows: RawFinding[]) =>
      audit(rows).map((r) => ({
        ...r,
        explanation:
          r.explanation + " Counterspell interrupted Fear from 25.8 yd.",
      }));
    expect(acceptTactics(data, [row], persist).reports[0].edit).toBe(
      "recheck-rejected",
    );
  });
});

it("never edits an excluded source or an unrelated distance later in the same sentence", () => {
  expect(acceptTactics(data, [row], audit, [], new Set()).reports[0].edit).toBe(
    "review",
  );
  const other = {
    ...row,
    explanation: sentence.replace(" from", " and my ally ran from"),
  };
  expect(acceptTactics(data, [other], audit).findings).toEqual(audit([other]));
});
it("reports the original sampled blockers without changing an uncertain suggestion", () => {
  const r = { ...row, explanation: "Try to interrupt." };
  const plan = {
    eventId: event,
    actor: 1,
    target: 2,
    kind: "cast",
    action: "Kick",
    mode: "conditional",
    timing: "at",
    quote: r.explanation,
    requires: [],
    cue: { source: 2, second: 2, spell: "Fear" },
  } as const;
  const sample = {
    status: "bound" as const,
    plan: { ...plan, requires: [] },
    cue: { state: "located" as const, at: 2000, lines: [2] },
    boundary: {
      ms: 2000,
      reading: {
        state: "restricted",
        cooldown: "spent",
        forbidden: true,
        locked: true,
      },
    },
  };
  const result = acceptTactics(data, [r], audit, [sample]);
  expect(result.reports[0].planLimits).toEqual([
    "actor-restricted",
    "school-lock",
    "target-restriction",
    "cooldown-spent",
  ]);
  expect(result.findings).toEqual([r]);
});

it("preserves the menu's original impact field and outrange assessment while filtering snapshots", () => {
  const original =
    "  - id=" +
    event +
    " type=kick-eaten kickRangeYd=40, kickLandedFromYd=41.2, outRangeable=no (the spell does not reach farther than the kick)\n";
  const base =
    draftFixture("timing", original);
  const prompt = withSelectedEvidence(base, {
    ...data,
    kicks: [{ ...k, landedFromYd: "41.2" }],
  });
  expect(renderDraft(prompt).startsWith(original)).toBe(true);
  expect(renderDraft(prompt)).toContain('"impact":"41.2"');
});

it("checks the named range comparison, including an unambiguous shortened spell", () => {
  const bolt = { ...k, interrupted: "Chaos Bolt", ownReachYd: "40" };
  const review = (explanation: string, kicks = [bolt]) =>
    acceptTactics({ ...data, kicks }, [{ ...row, explanation }], audit)
      .remaining[0];
  const claim = "Your Chaos Bolt was kicked. Counterspell outranges the bolt.";
  expect(review(claim)).toEqual(["check-range-comparison"]);
  expect(review("Counterspell outranges Chaos Bolt.")).toEqual([
    "check-range-comparison",
  ]);
  expect(review(claim, [{ ...bolt, ownReachYd: "30" }])).toEqual([]);
  expect(review("Counterspell outranges the bolt.")).toEqual([]);
  expect(review("Counterspell reaches as far as Chaos Bolt.")).toEqual([]);
  expect(review(claim, [bolt, k])).toEqual([]);
});

it("separates target claims from own casts, later hits and unrelated range advice", () => {
  const review = (explanation: string) =>
    acceptTactics(data, [{ ...row, explanation }], audit).remaining[0];
  expect(
    review(
      "Start your Cyclone on their healer. Stay out of range of Counterspell.",
    ),
  ).toEqual([]);
  expect(review("Cyclone landed on your healer. Watch the cast bar.")).toEqual(
    [],
  );
  expect(
    review("Kick the first Cyclone cast bar you see go toward your healer."),
  ).toEqual(["start-target"]);
  expect(review("Counterspell has unlimited range.")).toEqual(["range-owner"]);
});

it("keeps the cue cooldown and separately samples a uniquely logged redirect", () => {
  const plan = {
    eventId: event,
    actor: 1,
    target: 3,
    kind: "cast",
    action: "Burst",
    mode: "conditional",
    timing: "after",
    quote: "Redirect.",
    requires: [],
    cue: { source: 2, second: 2, spell: "Wall" },
  } as const;
  const sample = {
    status: "bound" as const,
    plan: { ...plan, requires: [] },
    cue: { state: "located" as const, at: 2000, lines: [2] },
    boundary: { ms: 2001, reading: { state: "unknown", cooldown: "spent" } },
  };
  const receipt = {
    src: "owner",
    dst: "walled",
    line: 3,
    kind: "SPELL_CAST_SUCCESS",
    name: "Burst",
    id: "9",
    at: 3505,
  };
  const run = (
    actions = [receipt],
    id = "9",
    bound = sample,
    friends = ["owner"],
    spell = "Burst",
  ) =>
    acceptTactics(
      data,
      [{ ...row, explanation: plan.quote }],
      audit,
      [bound],
      undefined,
      {
        owner: "owner",
        candidates: [
          {
            id: event,
            type: "burst-into-mitigation",
            t: 3.505,
            facts: { spell, mitSpell: "Wall" },
          },
        ],
        evidence: {
          actors: new Set(friends),
          roster: new Map([
            [1, "owner"],
            [2, "walled"],
            [3, "other"],
          ]),
          actions,
          durationMs: 5000,
          inspect: (actor, target, spell, ms) => ({
            id,
            actor,
            target,
            spell,
            ms,
          }),
        },
      },
    ).reports[0];
  expect(run()).toMatchObject({
    planLimits: ["cooldown-spent"],
    beforeRedirect: {
      ms: 3504,
      successLine: 3,
      cueToSuccessMs: 1505,
      reading: { actor: "owner", target: "other", spell: "Burst", ms: 3504 },
    },
  });
  for (const other of [
    [receipt, receipt],
    [receipt, { ...receipt, id: "8" }],
    [{ ...receipt, src: "other" }],
    [{ ...receipt, dst: "other" }],
    [{ ...receipt, at: 3506 }],
    [],
  ])
    expect(run(other)).not.toHaveProperty("beforeRedirect");
  for (const friend of ["other", "walled"])
    expect(run([receipt], "9", sample, ["owner", friend])).not.toHaveProperty(
      "beforeRedirect",
    );
  expect(run([receipt], "9", sample, ["owner"], "Other")).not.toHaveProperty(
    "beforeRedirect",
  );
  expect(run([receipt], "8")).not.toHaveProperty("beforeRedirect");
});

it("distinguishes a possible walk-in from certain movement advice", () => {
  const review = (explanation: string) =>
    acceptTactics(
      { ...data, kicks: [{ ...k, outrangeAssessment: "unknown" }] },
      [{ ...row, explanation }],
      audit,
    ).remaining[0];
  expect(
    review(
      "Counterspell could reach you. Moving out of range was not an option.",
    ),
  ).toEqual(["movement-claim"]);
  expect(
    review("The log can't show you could have stayed out of range."),
  ).toEqual([]);
  expect(
    review("You couldn't have avoided the kick by moving out of range."),
  ).toEqual(["uncertain-distance"]);
});

it("checks target wording and possessive range claims within the named clause", () => {
  const review = (explanation: string) =>
    acceptTactics(data, [{ ...row, explanation }], audit).remaining[0];
  for (const text of [
    "Kick Cyclone as it starts on your healer",
    "Kick Cyclone when it begins targeting your healer",
    "Kick the Cyclone bar on your healer",
    "Their Cyclone toward your healer",
  ])
    expect(review(text)).toContain("start-target");
  for (const text of [
    "Counterspell's range is unlimited",
    "Counterspell, which has no range",
  ])
    expect(review(text)).toContain("range-owner");
});
