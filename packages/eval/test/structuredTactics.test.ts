import { buildFindingsPrompt } from "@gladlog/analysis";
import { findingsPromptParts } from "@gladlog/analysis/src/analysis/buildFindingsPrompt";
import { describe, expect, it, vi } from "vitest";

import {
  checkPlan,
  checkRetainedPlan,
  type PlanEvidence,
} from "../src/quality/structuredTactics";
import { appendEvidence, renderDraft } from "../src/quality/tacticalPlan";
import {
  type TacticalPlan,
  withTacticalPlans,
} from "../src/quality/tacticalPlan";

const plan: TacticalPlan = {
  eventId: "E1",
  actor: 1,
  target: 2,
  kind: "cast",
  action: "Shield",
  mode: "conditional",
  timing: "before",
  cue: { source: 3, spell: "Bolt", second: 1 },
  requires: ["in range"],
  quote: "Shield {2}.",
};
const finding = {
  eventIds: ["E1"],
  severity: "high" as const,
  category: "defense",
  title: "Shield",
  explanation: "If in range, Shield {2}.",
};
const row = {
  at: 1999,
  line: 1,
  kind: "SPELL_CAST_SUCCESS",
  src: "enemy",
  dst: "friend",
  id: "10",
  name: "Bolt",
};
function scenario(actions = [row]) {
  const inspect = vi.fn(() => ({ state: "unknown" }));
  const c: PlanEvidence = {
    actors: new Set(["me", "friend"]),
    roster: new Map([
      [1, "me"],
      [2, "friend"],
      [3, "enemy"],
    ]),
    actions,
    durationMs: 2000,
    inspect,
  };
  return {
    inspect,
    check: (value: unknown) => checkPlan({ ...finding, plan: value }, c),
  };
}
describe("optional tactical plan", () => {
  it("extends only the expected output contract", () => {
    const prompt = buildFindingsPrompt([], "CTX", "Priest");
    const draft = withTacticalPlans(findingsPromptParts([], "CTX", "Priest"));
    const b = renderDraft(draft);
    expect(b.startsWith(prompt.split("Output ONLY a JSON array:")[0])).toBe(
      true,
    );
    expect(b).toContain('"plan": null');
    const timing = appendEvidence(draft, "timing", ["任意语言"]);
    expect(() => appendEvidence(timing, "timing", [])).toThrow();
    expect(() => appendEvidence(draft, "claims", [])).toThrow();
    for (const empty of [[], [""], ["  "], ["\n"]]) {
      expect(() => appendEvidence(timing, "observations", empty)).toThrow();
      expect(() => appendEvidence(timing, "selection", empty)).toThrow();
      expect(() => appendEvidence(draft, "timing", empty)).toThrow();
      expect(() => appendEvidence(draft, "timing", empty, "cc")).toThrow();
    }
    const full = appendEvidence(timing, "observations", ["观测"]);
    expect(() => appendEvidence(full, "selection", ["选择"])).toThrow();
    expect(() => appendEvidence(full, "selection", [])).toThrow();
    expect(renderDraft(timing)).toContain("任意语言");
  });
  it("distinguishes omitted and descriptive", () => {
    const { check } = scenario();
    expect(check(undefined).status).toBe("missing");
    expect(check(null).status).toBe("descriptive");
  });
  it.each([
    [{ extra: 0 }, "shape"],
    [{ eventId: "E2" }, "citation"],
    [{ actor: 3 }, "enemy-actor"],
    [{ actor: 0 }, "roster"],
    [{ target: 4 }, "roster"],
    [{ target: "2" }, "roster"],
    [{ quote: "Shield friend." }, "quote"],
    [{ requires: [1] }, "action"],
    [{ mode: "certain" }, "action"],
    [{ cue: { ...plan.cue, source: 4 } }, "cue"],
    [{ cue: { ...plan.cue, second: 1.1 } }, "cue"],
    [{ timing: "general" }, "timing"],
    [{ cue: null }, "timing"],
  ] as const)("rejects %j", (patch, reason) => {
    const { check, inspect } = scenario();
    expect(check({ ...plan, ...patch })).toEqual({ status: "invalid", reason });
    expect(inspect).not.toHaveBeenCalled();
  });
  it.each([
    ["before", 1998],
    ["at", 1999],
    ["after", 2000],
  ] as const)("probes only the requested boundary %s", (timing, ms) => {
    const { check, inspect } = scenario([
      row,
      { ...row, line: 2, kind: "SPELL_AURA_APPLIED" },
    ]);
    expect(check({ ...plan, timing })).toMatchObject({
      cue: { state: "located", lines: [1, 2] },
      boundary: { ms, reading: { state: "unknown" } },
    });
    expect(inspect).toHaveBeenCalledWith("me", "friend", "Shield", ms);
  });
  it("does not guess from other sources, ticks or nearby seconds", () => {
    const { check, inspect } = scenario([
      { ...row, src: "friend" },
      { ...row, at: 2000 },
      { ...row, kind: "SPELL_PERIODIC_DAMAGE" },
      { ...row, name: "bolt" },
    ]);
    expect(check(plan)).toMatchObject({ cue: { state: "unmatched" } });
    expect(inspect).not.toHaveBeenCalled();
  });
  it("retains distinct times as ambiguous", () => {
    const { check, inspect } = scenario([row, { ...row, line: 2, at: 1998 }]);
    expect(check(plan)).toMatchObject({
      cue: { state: "ambiguous", lines: [1, 2] },
    });
    expect(inspect).not.toHaveBeenCalled();
  });
  it("skips general advice, hold, unknown targets and out-of-round probes", () => {
    const { check, inspect } = scenario();
    expect(check({ ...plan, timing: "general", cue: null })).toMatchObject({
      cue: { state: "general" },
    });
    for (const patch of [{ target: null }, { kind: "hold" }])
      expect(check({ ...plan, ...patch })).not.toHaveProperty("boundary");
    expect(inspect).not.toHaveBeenCalled();
    const start = scenario([{ ...row, at: 0 }]);
    expect(
      start.check({ ...plan, cue: { ...plan.cue, second: 0 } }),
    ).toMatchObject({ boundary: { state: "outside-round" } });
    expect(start.inspect).not.toHaveBeenCalled();
  });
});

it("binds rendered prose to its raw quote and separates repairs from missing or duplicate sources", () => {
  const c: PlanEvidence = {
    roster: new Map([
      [1, "me"],
      [2, "friend"],
      [3, "enemy"],
    ]),
    actors: new Set(["me"]),
    durationMs: 2000,
    actions: [],
    inspect: vi.fn(),
  };
  const rendered = { ...finding, explanation: "If in range, Shield friend." };
  const src = { raw: { ...finding, plan }, rendered };
  const other = { ...src, rendered: { ...rendered, title: "different" } };
  expect(checkRetainedPlan(rendered, [rendered], [src, other], c).status).toBe(
    "bound",
  );
  expect(
    checkRetainedPlan({ ...rendered, eventIds: ["E2"] }, [rendered], [src], c)
      .status,
  ).toBe("repaired-unbound");
  expect(checkRetainedPlan(rendered, [rendered], [other], c)).toMatchObject({
    reason: "unmatched-finding",
  });
  expect(checkRetainedPlan(rendered, [rendered], [src, src], c)).toMatchObject({
    reason: "ambiguous-finding",
  });
});
