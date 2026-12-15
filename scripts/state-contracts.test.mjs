import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkContracts, contracts, impact } from "./state-contracts.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const rules = Object.values(contracts).flatMap(n => n.rules ?? []).map(kind => ({ kind }));

test("a press change reaches shield and frame consumers transitively", () => {
  const plan = impact(["packages/analysis/src/utils/castPress.ts"]);
  assert.deepEqual(plan.components, ["frame", "presses", "shield"]);
  assert.ok(plan.tests.includes("packages/desktop/test/roundInspector.test.tsx"));
  assert.ok(plan.tests.includes("packages/analysis/test/mechanismRegistry.test.ts"));
  assert.deepEqual(impact(["packages/analysis/src/data/sharedChargeGenerated.ts"]).components,
    ["charges", "frame"]);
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
