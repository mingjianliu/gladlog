import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, expect, it } from "vitest";

import {
  exposeStep,
  observedPair,
  replaceAtPress,
  selectedFollowUp,
} from "../scripts/roundState/actionSequence";
import type { AlternativeConstraint as Gate } from "../scripts/roundState/alternatives";

beforeAll(() => ensureAnalysisData(), 60000);
const gates: Gate[] = [
  "control",
  "life",
  "cooldown",
  "school",
  "commitment",
  "castTime",
  "gcd",
  "resource",
  "range",
  "sight",
].map((key) => ({
  key,
  reason: key,
  state: key === "control" ? "restricted" : "supported",
  required: true,
  refs: ["L4"],
}));
const step = (g: Gate[], all = true) =>
  exposeStep("336126", "17", "target", g, all, 500);
it("only removes the control prerequisite and respects the open deadline", () => {
  expect(step(gates)?.delaysMs).toEqual([0, 250]);
  expect(step(gates, false)).toBeUndefined();
  expect(step(gates.slice(1))).toBeUndefined();
  for (const gate of gates.slice(1)) {
    expect(
      step(gates.map((g) => (g === gate ? { ...g, state: "unknown" } : g))),
    ).toBeUndefined();
    expect(
      step(gates.map((g) => (g === gate ? { ...g, state: "restricted" } : g))),
    ).toBeUndefined();
  }
  expect(
    step([...gates, { ...gates[0]!, key: "cast-refusal" }]),
  ).toBeUndefined();
});
it("explicitly preserves optional limitations", () => {
  expect(
    step(
      gates.map((g) =>
        g.key === "resource" ? { ...g, state: "unknown", required: false } : g,
      ),
    )?.openInputs,
  ).toEqual(["resource"]);
});
it("requires a distinct spell, same actor and selected recipient in an exchange", () => {
  const cast = {
    actorId: "actor",
    spellId: "774",
    selectedTargetId: "target",
    atMs: 5000,
    line: 7,
  };
  const next = {
    actorId: "actor",
    targetId: "target",
    spellId: "17",
    kind: "heal",
  };
  const free = gates.map((g) => ({ ...g, state: "supported" as const }));
  expect(replaceAtPress(cast, next, free)?.original).toBe("774");
  for (const patch of [
    { spellId: "774" },
    { actorId: "other" },
    { targetId: "other" },
  ])
    expect(replaceAtPress(cast, { ...next, ...patch }, free)).toBeUndefined();
  expect(replaceAtPress(cast, next, gates)).toBeUndefined();
  expect(
    replaceAtPress({ ...cast, spellId: "363916" }, next, free),
  ).toBeUndefined();
  expect(
    replaceAtPress(cast, next, [
      ...free.filter((g) => !["reach", "sight"].includes(g.key)),
      { ...free[0]!, key: "range" },
    ]),
  ).toBeUndefined();
});
it("checks actual row order and does not skip an intervening button", () => {
  const plan = {
    actorId: "actor",
    atMs: 2000,
    breakId: "336126",
    removed: ["853"],
    step: step(gates)!,
  };
  const one = {
    actorId: "actor",
    spellId: "336126",
    atMs: 2500,
    line: 4,
    selectedTargetId: null,
  };
  const two = { ...one, spellId: "17", selectedTargetId: "target", line: 5 };
  expect(observedPair(plan, [one, two])).toBe(0);
  expect(observedPair(plan, [one, { ...two, line: 3 }])).toBeNull();
  expect(observedPair(plan, [one, { ...one, spellId: "774" }, two])).toBeNull();
  expect(
    observedPair(plan, [one, { ...two, selectedTargetId: "other" }]),
  ).toBeNull();
});

it("requires the same selected opening button even when the rescue inventory is observed-only", () => {
  const refs = ["actor@50/17", "active-talent:17", "loadout:actor"];
  const proof: Gate = { ...gates[2]!, refs, code: "opening-roster" };
  expect(selectedFollowUp("actor", "17", 50, [proof])).toBe(true);
  expect(selectedFollowUp("actor", "17", 50, [{ ...proof, code: "arena-gate" }])).toBe(true);
  expect(selectedFollowUp("actor", "17", 50, [{ ...proof, code: "gcd-only" }])).toBe(false);
  for (const ref of refs) {
    expect(selectedFollowUp("actor", "17", 50,
      [{ ...proof, refs: refs.filter((r) => r !== ref) }])).toBe(false);
  }
  expect(selectedFollowUp("actor", "17", 51, [proof])).toBe(false);
  expect(selectedFollowUp("actor", "17", 50, [{ ...proof, state: "unknown" }])).toBe(false);
  expect(selectedFollowUp("actor", "17", 50, [{ ...proof, code: "replay" }])).toBe(false);
});

it("requires a witnessed zero-length bar at this exact follow-up input", () => {
  const proof: Gate = {
    key: "castTime", required: true, state: "supported", reason: "proc",
    code: "witnessed-instant-proc", earliestFinishMs: 100, latestFinishMs: 100,
    refs: ["actor@100/19750", "L1"],
  };
  const test = (change: Partial<Gate>) =>
    exposeStep("336126", "19750", "target",
      gates.map((g) => g.key === "castTime" ? { ...proof, ...change } : g),
      true, 500, { actorId: "actor", atMs: 100 });
  expect(test({})?.refs).toContain("proc-instant:actor@100/19750");
  for (const change of [
    { refs: ["other@100/19750", "L1"] }, { refs: ["actor@100/19750"] },
    { refs: ["actor@100/8004", "L1"] }, { refs: ["actor@99/19750", "L1"] },
    { code: "modeled-completion-in-time" }, { latestFinishMs: 101 },
    { earliestFinishMs: null }, { required: false },
  ]) expect(test(change)).toBeUndefined();
});

it("does not let a Medallion that removes another control bypass friendly stasis", () => {
  expect(step(gates)).toBeDefined();
  expect(step([{ ...gates[0]!, code: "actor-time-stop" }, ...gates.slice(1)])).toBeUndefined();
});
