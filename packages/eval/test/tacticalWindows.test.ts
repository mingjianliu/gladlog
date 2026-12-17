import { describe, expect, it } from "vitest";

import {
  assessWindow,
  controlGaps,
  reviewWindows,
  type WindowEvidence,
  type WindowItem,
  windowMenu,
} from "../src/quality/tacticalWindows";

const item: WindowItem = {
  index: 0,
  finding: {
    eventIds: ["death"],
    title: "Defense",
    severity: "high",
    category: "defense",
    explanation: "At {{t}}, replace Kick when Bolt starts. Watch Stun.",
  },
  plan: {
    actor: 1,
    target: 1,
    kind: "cast",
    action: "Wall",
    timing: "at",
    mode: "conditional",
    requires: [],
    eventId: "death",
    cue: { source: 2, spell: "Bolt", second: 25 },
    quote: "At {{t}}, replace Kick when Bolt starts.",
  },
};
const action = (
  line: number,
  at: number,
  kind: string,
  name: string,
  src = "enemy",
) => ({ line, at, kind: "SPELL_" + kind, name, src, dst: "me", id: name });
const e: WindowEvidence = {
  roster: { 1: "me", 2: "enemy" },
  owner: "me",
  end: 31000,
  actions: [
    action(1, 24002, "CAST_SUCCESS", "Kick", "me"),
    action(2, 24051, "AURA_APPLIED", "Sheep"),
    action(3, 25545, "CAST_START", "Bolt"),
    action(4, 25549, "CAST_SUCCESS", "Bolt"),
    action(5, 26238, "AURA_APPLIED", "Stun"),
    action(6, 26779, "AURA_REMOVED", "Sheep"),
    action(7, 29398, "AURA_REMOVED", "Stun"),
    action(8, 25900, "CAST_SUCCESS", "Bolt", "other"),
    action(9, 26000, "CAST_START", "Bolt"),
  ],
  ids: { 0: ["Wall"] },
  controls: [
    { from: 24051, to: 26779, id: "Sheep", blocked: ["Wall"] },
    { from: 26238, to: 29398, id: "Stun", blocked: ["Wall"] },
  ],
};
const row = {
  index: 0,
  cue: 3,
  deadline: 5,
  replace: null,
  release: null,
  rewrite: null,
};
const test = (patch: object = {}, ctx = e) =>
  assessWindow(item, ctx, { ...row, ...patch });
describe("window review", () => {
  it("separates phases within one second, never changes source or second", () => {
    expect(
      windowMenu(item, e)
        .filter((a) => a.cue)
        .map((a) => a.line),
    ).toEqual([3, 4]);
    expect(test({ cue: 4 })).toMatchObject({ cue: { at: 25549 } });
    for (const cue of [1, 8, 9, 100])
      expect(test({ cue }).state).toBe("invalid-cue");
  });
  it("detects hindsight and a fully covered interval independently", () => {
    expect(test({ replace: 1 })).toMatchObject({
      state: "future-cue",
      replace: { at: 24002 },
      cue: { at: 25545 },
    });
    expect(test()).toMatchObject({ state: "covered", longest: 0 });
    expect(test({ replace: 3 }).state).toBe("invalid-replacement");
  });
  it("never infers the end of a window from the menu", () => {
    expect(test({ deadline: null, release: 6 })).toMatchObject({
      state: "no-deadline",
      from: 26779,
    });
    expect(test({ release: 6 }).state).toBe("unordered");
    expect(test({ release: 5 }).state).toBe("invalid-release");
    expect(test({ deadline: 7 }).state).toBe("invalid-deadline");
  });
  it("keeps unmodeled removals out of the eligibility decision", () => {
    expect(
      test({ release: 7, deadline: null }, { ...e, controls: [] }),
    ).toMatchObject({ state: "unmodeled-release" });
  });
  it("does not grant a missing spell or turn anticipation into hindsight", () => {
    expect(test({}, { ...e, ids: { 0: ["a", "b"] } }).state).toBe(
      "unknown-spell",
    );
    expect(
      assessWindow({ ...item, plan: { ...item.plan, timing: "before" } }, e, {
        ...row,
        replace: 1,
      }).state,
    ).toBe("reference-only");
    expect(
      test(
        {},
        {
          ...e,
          controls: e.controls.map((b) =>
            b.id === "Sheep" ? { ...b, blocked: [] } : b,
          ),
        },
      ),
    ).toMatchObject({ state: "short", longest: 693 });
  });
  it("unions overlapping controls, clipping at both ends", () => {
    expect(
      controlGaps(10, 30, [
        { from: 20, to: 35 },
        { from: 0, to: 13 },
        { from: 13, to: 17 },
        { from: 11, to: 15 },
      ]),
    ).toEqual([{ from: 17, to: 20 }]);
  });
  it("rejects missing, duplicate and malformed selections", () => {
    expect(test({ cue: "3" }).state).toBe("invalid-row");
    for (const answer of [[], [row, row], null])
      expect(
        reviewWindows([item], e, answer, [item.finding], (r) => r).reports[0]
          .check.state,
      ).toBe("invalid-row");
  });
  it("keeps only a local draft passing the product audit with all original placeholders", () => {
    const rewrite = "Plan earlier at {{t}}.";
    const run = (text: string, drop = false) =>
      reviewWindows(
        [item],
        e,
        [{ ...row, rewrite: text }],
        [item.finding],
        (r) => (drop && r[0].explanation === text ? [] : r),
      );
    expect(run(rewrite).findings).toEqual([
      { ...item.finding, explanation: rewrite },
    ]);
    expect(run(rewrite, true).reports[0].edit).toBe("audit-rejected");
    for (const text of ["", "Plan.", "Plan at {{t}} 3.", "<x>{{t}}"])
      expect(run(text).reports[0].edit).toBe("invalid-text");
    expect(
      reviewWindows(
        [item],
        e,
        [{ ...row, rewrite, deadline: null }],
        [item.finding],
        (r) => r,
      ).reports[0].edit,
    ).toBe("unsupported");
  });
});

it("measures a release inside a hostile cast without inferring an available press", () => {
  const before = { ...item, plan: { ...item.plan, timing: "before" as const } };
  const events = [
    action(11, 25100, "AURA_APPLIED", "Stun"),
    action(12, 25200, "CAST_START", "Bolt"),
    action(13, 25400, "AURA_REMOVED", "Stun"),
    action(14, 25466, "CAST_SUCCESS", "Bolt"),
  ];
  const c = {
    ...e,
    actions: events,
    controls: [{ from: 25100, to: 25400, id: "Stun", blocked: [] }],
  };
  const answer = { ...row, cue: 14, release: 13, deadline: null };
  const applied = {
    ...c,
    actions: [...events, action(16, 25479, "AURA_APPLIED", "Bolt")],
    controls: [
      ...c.controls,
      { from: 25479, to: 26000, id: "Bolt", blocked: [] },
    ],
  };
  expect(
    assessWindow(before, applied, { ...answer, deadline: 16 }),
  ).toMatchObject({
    state: "cast-after-release",
    remainingMs: 66,
    deadline: { at: 25479 },
  });
  expect(assessWindow(before, applied, { ...answer, deadline: 11 }).state).toBe(
    "reference-only",
  );
  expect(assessWindow(before, c, answer)).toMatchObject({
    state: "cast-after-release",
    remainingMs: 66,
  });
  expect(
    assessWindow(
      before,
      { ...c, actions: events.filter((a) => a.line !== 12) },
      answer,
    ).state,
  ).toBe("reference-only");
  expect(
    assessWindow(
      before,
      { ...c, actions: [...events, action(15, 25212, "CAST_START", "Bolt")] },
      answer,
    ).state,
  ).toBe("reference-only");
});

it("rejects a nonblocking deadline even when the preceding interval is entirely blocked", () => {
  const ctx = {
    ...e,
    controls: e.controls.map((b) =>
      b.id === "Stun" ? { ...b, blocked: [] } : b,
    ),
  };
  expect(test({}, ctx).state).toBe("nonblocking-deadline");
  const report = reviewWindows(
    [item],
    ctx,
    [{ ...row, rewrite: "Plan earlier at {{t}}." }],
    [item.finding],
    (r) => r,
  );
  expect(report.reports[0].edit).toBe("unsupported");
  expect(report.findings).toEqual([item.finding]);
});
it("never joins a cancelled cast to a later recast", () => {
  const interrupt = { ...item, plan: { ...item.plan, target: 2 } };
  const r = { ...row, deadline: 4 };
  expect(assessWindow(interrupt, e, r).state).toBe("covered");
  expect(
    assessWindow(
      interrupt,
      {
        ...e,
        actions: [...e.actions, action(99, 25547, "CAST_START", "Bolt")],
      },
      r,
    ).state,
  ).toBe("invalid-deadline");
});
