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
  const timed = { ...proof, code: "elapsed" };
  expect(selectedFollowUp("actor", "17", 50, [timed])).toBe(false);
  const unbound = { ...timed, refs: [...refs, "selection:opening-roster"] };
  expect(selectedFollowUp("actor", "17", 50, [unbound], "ally")).toBe(false);
  const selected = { ...timed, refs: [...unbound.refs, "ally-relative-line:3:ally"] };
  expect(selectedFollowUp("actor", "17", 50, [selected], "other")).toBe(false);
  expect(selectedFollowUp("actor", "17", 50, [selected])).toBe(false);
  expect(selectedFollowUp("actor", "17", 50, [selected], "ally")).toBe(true);
  expect(selectedFollowUp("actor", "17", 51, [selected], "ally")).toBe(false);
  expect(selectedFollowUp("other", "17", 50, [selected], "ally")).toBe(false);
  expect(selectedFollowUp("actor", "18", 50, [selected], "ally")).toBe(false);
  for (const bad of ["ally-relative-line:0:ally", "ally-relative-line:3:ally:x"]) {
    const malformed = { ...timed, refs: [...unbound.refs, bad] };
    expect(selectedFollowUp("actor", "17", 50, [malformed], "ally")).toBe(false);
  }
  for (const ref of selected.refs) {
    const missing = { ...selected, refs: selected.refs.filter((r) => r !== ref) };
    expect(selectedFollowUp("actor", "17", 50, [missing], "ally")).toBe(false);
  }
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

it("binds talent and form instant follow-ups to this Medallion snapshot", () => {
  const input = { actorId: "actor", atMs: 100 };
  for (const [spell, code, evidence, source] of [
    ["48438", "opening-selected-instant", ["roster-relative-line:2", "talent:203624", "DB2:SpellEffect/300375"], "talent"],
    ["399491", "opening-selected-instant", ["roster-relative-line:3", "talent:471761", "DB2:SpellEffect/1189515"], "talent"],
    ["8936", "witnessed-tree-form-instant", ["actor@60/33891", "L8", "actor@61/117679", "L9", "DB2:Spell/8936"], "form"],
  ] as const) {
    const refs = ["actor@100/" + spell, ...evidence];
    const run = (edit: Partial<Gate> = {}, breaker = "336126", removed = true) =>
      exposeStep(breaker, spell, "target", gates.map(g => g.key === "castTime"
        ? { ...g, code, refs, earliestFinishMs: 100, latestFinishMs: 100, ...edit } : g),
        removed, 500, input);
    expect(run()?.refs).toContain(source + "-instant:actor@100/" + spell);
    for (const ref of refs)
      expect(run({ refs: refs.filter(v => v !== ref) })).toBeUndefined();
    expect(run({ refs: refs.map(v => v.replace("actor@", "other@")) })).toBeUndefined();
    expect(run({ latestFinishMs: 101 })).toBeUndefined();
    expect(run({ state: "unknown" })).toBeUndefined();
    expect(run({}, "7744")).toBeUndefined();
    expect(run({}, "336126", false)).toBeUndefined();
  }
});

it("rechecks a blocked second GCD without exposing the step or dropping other gates", () => {
  const checks: number[] = [];
  const read = (g: Gate[], allowed = true) =>
    exposeStep("336126", "17", "target", g, allowed, 500,
      { actorId: "actor", atMs: 400, recheck: ms => checks.push(ms) });
  const blocked = gates.map((g): Gate => g.key !== "gcd" ? g : {
    ...g, state: "restricted", floor: { trigger: "589", fromMs: 50, line: 1, untilMs: 700 },
  });
  expect(read(blocked, false)).toBeUndefined();
  expect(read([...blocked, { ...blocked[0]!, key: "resource" }])).toBeUndefined();
  expect(checks).toEqual([]);
  expect(read(blocked)).toBeUndefined();
  expect(read(gates.map(g => g.key === "gcd" ?
    { ...g, state: "unknown", code: "gcd-control-release" } : g))).toBeUndefined();
  expect(checks).toEqual([700, 401]);
});
