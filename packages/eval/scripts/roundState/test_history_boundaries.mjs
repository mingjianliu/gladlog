import assert from "node:assert/strict";
import { test } from "node:test";

import { audit, compareFile } from "./history_boundaries.mjs";

const file = "packages/analysis/src/context/a.ts";
const raw = "const rows = unit.auraEvents;";
const shared = "const rows = readFacts(unit);";

test("distinguishes a reader returning from a signature-only change", () => {
  const rollback = compareFile(file, raw, shared);
  assert.equal(rollback.restored.length, 1);
  assert.equal(rollback.reverseViolations.length, 1);
  const edit = compareFile(file, raw, raw.replace("unit", "owner"));
  assert.equal(edit.restored.length, 0);
  assert.equal(edit.removed.length, 0);
  assert.equal(edit.priorStatements.length, 1);
  assert.equal(edit.fixedStatements.length, 1);
  assert.equal(edit.reverseViolations.length, 2);
});

test("repeated actual reads count separately, line moves alone do not", () => {
  const moved = compareFile(file, raw, "\n" + raw);
  assert.deepEqual(moved.reverseViolations, []);
  const two = compareFile(file, raw + "\n" + raw.replace("rows", "other"), raw);
  assert.equal(two.restored.length, 1);
  assert.equal(two.priorStatements.length, 1);
  assert.equal(two.reverseViolations.length, 1);
});

test("does not assign the same commit to two tickets", () => {
  const item = { state: "published", landed: ["a".repeat(40)] };
  assert.throws(() => audit({ T1: item, T2: item }), /shared commit/);
});
