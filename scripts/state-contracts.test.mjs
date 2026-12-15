import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkContracts, contracts, impact } from "./state-contracts.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const rules = Object.values(contracts).flatMap(n => n.rules ?? []).map(kind => ({ kind }));

test("a press change reaches shield and frame consumers transitively", () => {
  const plan = impact(["packages/analysis/src/utils/castPress.ts"]);
  assert.deepEqual(plan.components, ["casting", "charges", "control", "frame", "presses", "rescue", "shield"]);
  assert.ok(plan.tests.includes("packages/desktop/test/roundInspector.test.tsx"));
  assert.ok(plan.tests.includes("packages/analysis/test/mechanismRegistry.test.ts"));
  assert.deepEqual(impact(["packages/analysis/src/data/sharedChargeGenerated.ts"]).components,
    ["charges", "frame", "rescue"]);
});
test("unmapped changes keep all registered suites", () => {
  const plan = impact(["unknown.ts", "packages/analysis/src/utils/roundState.ts"]);
  assert.deepEqual(plan.unknown, ["unknown.ts"]);
  assert.deepEqual(plan.tests, impact([]).tests);
  assert.deepEqual(plan.components, Object.keys(contracts).sort());
});
test("rejects cycles, orphan rules, ambiguous owners and stale paths", () => {
  assert.throws(() => checkContracts(root, [...rules, { kind: "new" }]), /Unpaired/);
  assert.throws(() => checkContracts(root, rules.slice(1)), /Unpaired/);
  const withFrame = fields => ({ ...contracts, frame: { ...contracts.frame, ...fields } });
  assert.throws(() => checkContracts(root, rules, withFrame({ depends: ["frame"] })), /Cyclic/);
  assert.throws(() => checkContracts(root, rules, withFrame({ rules: ["queue"] })), /Duplicate/);
  assert.throws(() => checkContracts(root, rules, withFrame({ tests: ["missing"] })), /ENOENT/);
});

test("a frame reader edit also checks health normalization", () => {
  assert.ok(impact(["packages/analysis/src/utils/roundState.ts"]).tests
    .includes("packages/analysis/test/neitherScaleHpRows.test.ts"));
});

test("control, cast, cooldown and spatial changes reach their consumers", () => {
  for (const source of ["replayControl", "castCommitSpans", "replayCooldown", "replayPosition"]) {
    const plan = impact(["packages/analysis/src/utils/" + source + ".ts"]);
    assert.deepEqual(plan.unknown, []);
    for (const file of ["analysis/test/rescueState.test.ts", "desktop/test/roundInspector.test.tsx",
      "eval/test/alternatives.test.ts"]) assert.ok(plan.tests.includes("packages/" + file));
  }
  const frame = impact(["packages/analysis/src/utils/roundState.ts"]);
  assert.ok(frame.tests.includes("packages/analysis/test/controlLifecycle.test.ts"));
  assert.ok(frame.tests.includes("packages/eval/test/actionCooldown.test.ts"));
  const shared = impact(["packages/analysis/src/utils/replayControl.ts"]);
  assert.deepEqual(shared.components, ["casting", "control", "frame", "rescue"]);
});
