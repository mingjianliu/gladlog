import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkContracts, contracts, impact } from "./state-contracts.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const rules = Object.values(contracts).flatMap(n => n.rules ?? []).map(kind => ({ kind }));

test("a press change reaches shield and frame consumers transitively", () => {
  const plan = impact(["packages/analysis/src/utils/castPress.ts"]);
  assert.deepEqual(plan.components, ["action", "answers", "candidates", "casting", "charges", "control", "frame", "presses", "prompt", "report", "rescue", "shield"]);
  assert.ok(plan.tests.includes("packages/desktop/test/roundInspector.test.tsx"));
  assert.ok(plan.tests.includes("packages/analysis/test/mechanismRegistry.test.ts"));
  assert.deepEqual(impact(["packages/analysis/src/data/sharedChargeGenerated.ts"]).components,
    ["action", "answers", "candidates", "charges", "frame", "prompt", "report", "rescue"]);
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
  assert.deepEqual(shared.components, ["action", "answers", "candidates", "casting", "control", "frame", "prompt", "report", "rescue"]);
});

test("each downstream edit selects its own regression and the consumer chain", () => {
  for (const [path, expected] of [
    ["analysis/src/analysis/defensiveAttempts.ts", "analysis/test/defensiveAttempts.test.ts"],
    ["analysis/src/analysis/kickPressure.ts", "analysis/test/kickPressure.test.ts"],
    ["analysis/src/analysis/candidates/saveReachEvidence.ts", "analysis/test/saveReachEvidence.test.ts"],
    ["eval/src/quality/actionFeasibility.ts", "eval/test/actionFeasibility.test.ts"],
    ["eval/scripts/roundState/externalWindow.ts", "eval/test/coachingBatch.test.ts"],
    ["eval/scripts/coachingBatch.ts", "eval/test/coachingBatch.test.ts"],
    ["analysis/src/analysis/causalLint.ts", "analysis/src/analysis/causalLint.test.ts"],
    ["eval/scripts/coachReplay.ts", "eval/test/coachReplay.test.ts"],
    ["eval/src/quality/coachFactConsistency.ts", "eval/test/coachFactConsistency.test.ts"],
    ["analysis/src/analysis/auditFindings.ts", "desktop/test/report.offlineCoachFlow.test.tsx"],
    ["eval/scripts/interpolateResponses.ts", "eval/test/traceFindings.test.ts"],
    ["desktop/src/renderer/src/matchDocLoader.ts", "desktop/test/rawStreamsCache.test.ts"],
  ]) {
    const result = impact(["packages/" + path]);
    assert.deepEqual(result.unknown, [], path);
    assert.ok(result.tests.includes("packages/" + expected), path);
    assert.ok(result.tests.includes("packages/desktop/test/report.mistakes.test.tsx"), path);
  }
});

test("editing a registered test cannot silently select only unrelated tests", () => {
  for (const file of impact([]).tests) {
    const plan = impact([file]);
    assert.deepEqual(plan.unknown, [], file);
    assert.ok(plan.tests.includes(file), file);
  }
});

test("PV746 selects changed Vitest files even when a doc triggers the fallback", () => {
  const files = [
    "packages/analysis/src/analysis/buildFindingsPrompt.test.ts",
    "packages/analysis/src/analysis/candidateFindings.test.ts",
    "packages/analysis/test/ccTrinketAnalysis.test.ts",
    "packages/analysis/test/t381KickRangeFloor.test.ts",
    "packages/eval/test/tacticalClaims.test.ts",
    "packages/desktop/test/report.mistakes.test.tsx",
    "packages/eval/scripts/roundState/spatial.test.ts",
  ];
  const plan = impact([...files, "docs/prompt-version-history.md"]);
  for (const file of files) assert.ok(plan.tests.includes(file), file);
  assert.equal(new Set(plan.tests).size, plan.tests.length);
  assert.deepEqual(plan.components, Object.keys(contracts).sort());
  for (const file of ["packages/analysis/../other.test.ts", "packages/eval/noSuch.test.ts", "packages/desktop/qa/e2e/legacyShuffle.spec.ts"])
    assert.ok(!impact([file]).tests.includes(file));
});

test("targeted changes include the decision and tactical readers", () => {
  for (const [path, expected] of [
    ["analysis/src/analysis/decisionClaims.ts", "analysis/src/analysis/auditFindings.test.ts"],
    ["eval/scripts/roundState/tacticalClaims.ts", "eval/test/tacticalClaims.test.ts"],
    ["analysis/src/utils/ccTrinketAnalysis.ts", "analysis/test/ccTrinketAnalysis.test.ts"],
  ]) {
    const plan = impact(["packages/" + path]);
    assert.deepEqual(plan.unknown, []);
    assert.ok(plan.tests.includes("packages/" + expected));
  }
});

test("mechanism receipts and generated grants select their regression suites", () => {
  for (const [path, owner, testPath] of [
    ["analysis/src/utils/bloodShieldReceipt.ts", "shield", "analysis/test/defensiveLifecycle.test.ts"],
    ["analysis/src/data/observedProcRechargeRules.ts", "charges", "analysis/test/observedProcRecharge.test.ts"],
    ["analysis/src/utils/waivedRecharge.ts", "charges", "analysis/test/waivedRecharge.test.ts"],
    ["analysis/src/utils/resyncBatch.ts", "presses", "eval/test/instantModifiers.test.ts"],
    ["analysis/src/actionWindows/instantProcs.json", "action", "eval/test/instantModifiers.test.ts"],
    ["analysis/scripts/datagen/actionWindows/generateStepCosts.mts", "action", "eval/test/stepPower.test.ts"],
    ["analysis/src/actionWindows/stepCosts.json", "action", "eval/test/feralClearcasting.test.ts"],
  ]) {
    const plan = impact(["packages/" + path]);
    assert.deepEqual(plan.unknown, []);
    assert.ok(plan.components.includes(owner));
    assert.ok(plan.tests.includes("packages/" + testPath));
  }
});
