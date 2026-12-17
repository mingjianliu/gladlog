import { renderDraft } from "../src/quality/tacticalPlan";
import { draftFixture } from "./tacticalFixture";
import { expect, it } from "vitest";

import { kickSpace, withKickSpace } from "../scripts/roundState/tacticalSpace";

const kick = {
  event: "kick-eaten:owner:3",
  interrupted: "Cyclone",
  enemyInterrupt: "Counterspell",
  ownReachYd: "28",
  enemyNominalYd: "40",
  separationAtStartYd: null,
  landedAt: 3000,
  landedFromYd: null,
  outrangeAssessment: null,
  setup: { enemy: "2", sample: 1999, allies: [] },
};
const cast = {
  src: "owner",
  dst: "0000000000000000",
  at: 2000,
  name: "Cyclone",
  line: 10,
  id: "1",
  kind: "SPELL_CAST_START",
};
const receipt = {
  src: "mage",
  dst: "owner",
  at: 3000,
  name: "Counterspell",
  line: 30,
  id: "2",
  kind: "SPELL_INTERRUPT",
};
const input: Parameters<typeof kickSpace>[1] = {
  owner: "owner",
  actors: new Set(["owner", "friend"]),
  actions: [cast, receipt],
  durationMs: 3100,
  roster: new Map([
    [1, "owner"],
    [2, "mage"],
    [3, "priest"],
    [4, "friend"],
  ]),
  castRange: () => 20,
  position: (id, ms) => ({
    state: "fresh",
    sampleLine: ms === 1999 ? 9 : 29,
    ageMs: 50,
    point: [id === "owner" ? 5 : id === "mage" ? 35 : 1, 10],
  }),
};
it("compares different hypothetical recipients without borrowing a later target or area radius", () => {
  const report = kickSpace(kick, {
    ...input,
    actions: [
      ...input.actions,
      { ...cast, at: 3100, dst: "mage", kind: "SPELL_CAST_SUCCESS" },
    ],
  });
  expect(report).toMatchObject({
    state: "roster-hypotheses",
    target: null,
    startLine: 10,
    interruptLine: 30,
    walkYd: 7,
    castRangeYd: 20,
    beforeStart: {
      ms: 1999,
      ownerKickerYd: 30,
      gapToKickEdgeYd: 10,
      targets: [
        {
          pid: 2,
          side: "enemy",
          ownerTargetYd: 30,
          kickerTargetYd: 0,
          farEdgeMarginYd: -20,
        },
        { pid: 3, ownerTargetYd: 4, kickerTargetYd: 34, farEdgeMarginYd: 14 },
        { pid: 4, side: "ally" },
      ],
    },
    beforeInterrupt: { ms: 2999 },
  });
});
it("uses only the actual recipient of a recorded channel and keeps samples separate", () => {
  const report = kickSpace(kick, {
    ...input,
    actions: [{ ...cast, kind: "SPELL_CAST_SUCCESS", dst: "priest" }, receipt],
    position: (id, ms) =>
      ms === 1999 && id === "priest"
        ? { state: "stale", point: null, sampleLine: 1, ageMs: 2000 }
        : input.position(id, ms),
  });
  expect(report).toMatchObject({
    state: "recorded",
    target: 3,
    beforeStart: {
      targets: [{ pid: 3, ownerTargetYd: null, farEdgeMarginYd: null }],
    },
    beforeInterrupt: { targets: [{ pid: 3, farEdgeMarginYd: 14 }] },
  });
});
it("does not substitute roster hypotheses for an explicit non-player target", () => {
  expect(
    kickSpace(kick, { ...input, actions: [{ ...cast, dst: "pet" }, receipt] }),
  ).toMatchObject({ state: "unresolved", beforeStart: { targets: [] } });
});
it("withholds geometry for ambiguous identities, missing range and invalid boundaries", () => {
  for (const actions of [
    [cast, cast, receipt],
    [cast, receipt, receipt],
    [cast, { ...receipt, src: "priest" }],
    [receipt],
  ])
    expect(kickSpace(kick, { ...input, actions }).state).toBe("unbound");
  expect(kickSpace(kick, { ...input, durationMs: 2999 }).state).toBe("unbound");
  for (const report of [
    kickSpace(kick, { ...input, castRange: () => null }),
    kickSpace({ ...kick, enemyNominalYd: null }, input),
  ])
    expect(
      report.beforeStart?.targets.every((t) => t.farEdgeMarginYd === null),
    ).toBe(true);
});

it("does not model the owner as a stationary independent recipient", () => {
  expect(
    kickSpace(kick, {
      ...input,
      actions: [{ ...cast, dst: "owner" }, receipt],
    }),
  ).toMatchObject({
    state: "recorded",
    target: 1,
    beforeStart: { targets: [{ side: "self", farEdgeMarginYd: null }] },
  });
});

const base =
  draftFixture("selection");
it("adds only private setup evidence, withholding targets, extra numbers and the later snapshot", () => {
  const row = { event: kick.event, ...kickSpace(kick, input) };
  const text = withKickSpace(base, [row]);
  expect(renderDraft(text)).toContain('"target":"unknown"');
  expect(renderDraft(text)).toContain("varies by reference point");
  expect(renderDraft(text)).toContain("within nominal kick radius");
  expect(renderDraft(text)).toContain(kick.event);
  expect(renderDraft(text)).not.toMatch(
    /mage|friend|2999|ownerTargetYd|startLine|pid|sampleLine|farEdgeMargin/,
  );
  expect(() => withKickSpace(text, [row])).toThrow();
  expect(() => withKickSpace(draftFixture("timing"), [row])).toThrow();
});
it("preserves the original prompt for absent geometry and distinguishes an actual recipient", () => {
  const row = {
    event: kick.event,
    ...kickSpace(kick, {
      ...input,
      actions: [{ ...cast, dst: "mage" }, receipt],
    }),
  };
  expect(renderDraft(withKickSpace(base, [row]))).toContain(
    "no nominal escape point for this target",
  );
  expect(withKickSpace(base, [])).toBe(base);
  expect(withKickSpace(base, [{ event: kick.event, state: "unbound" }])).toBe(
    base,
  );
  const missing = {
    event: kick.event,
    ...kickSpace(kick, {
      ...input,
      position: () => ({
        state: "missing",
        sampleLine: null,
        ageMs: null,
        point: null,
      }),
    }),
  };
  expect(withKickSpace(base, [missing])).toBe(base);
});
