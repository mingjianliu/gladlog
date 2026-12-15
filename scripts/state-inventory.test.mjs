import assert from "node:assert/strict";
import { test } from "node:test";

import { changes, lines } from "./state-inventory.mjs";

test("disappearing dynamic tests and same-size replacements cannot hide behind a row count", () => {
  const sample = {kind: "companion", source: "T", spellId: "1", relatedIds: ["2", "3"], leadMs: 5};
  const [row] = lines([sample]);
  assert.deepEqual(changes([row, row], [row]), ["-1 " + row]);
  assert.deepEqual(changes([row], lines([{...sample, relatedIds: ["3", "2"]}])), []);
  assert.equal(changes([row], lines([{...sample, leadMs: 6}])).length, 2);
  assert.equal(changes([row], lines([{...sample, spellId: "4"}])).length, 2);
});
