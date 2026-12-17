import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkComponentReferences, checkReaderCoverage, symbolLines, verifyRetirementPlan,
} from "./coach-state-retirement.mjs";

const hash = (s) => createHash("sha256").update(s).digest("hex");

test("the inventory still covers the checkout's real readers and component references", () => {
  const summary = verifyRetirementPlan();
  assert.ok(summary.components > 0 && summary.references > 0);
  assert.ok(summary.boundarySites > 0 && summary.stateSites > 0 && summary.snapshots > 0);
});

test("a line move preserves a reference but an import, comment or string is not a use", () => {
  const file = "packages/analysis/src/reader.ts";
  assert.deepEqual(symbolLines(file, 'import { frame } from "./x";\n// frame\n"frame";', "frame"), []);
  assert.deepEqual(symbolLines(file, '\n\nconst read = frame.facts;', "frame"), [3]);
});

test("changed or missing component references and test registrations are rejected", () => {
  const file = "packages/analysis/src/reader.ts";
  const testFile = "packages/analysis/test/reader.test.ts";
  const item = {
    status: "partial-replacement",
    replacement: "facts",
    retained: "history",
    retireWhen: "parity",
    verify: "replay",
    rollback: "restore reader",
    depends: [],
    testPathsSha256: hash(testFile),
    references: [{ file, symbol: "frame" }, { file, symbol: "read" }],
  };
  const graph = { frame: { tests: [testFile] } };
  const plan = { components: { frame: item } };
  assert.equal(checkComponentReferences(plan, graph, () => "const read = frame.facts;", () => true).length, 2);
  assert.throws(
    () => checkComponentReferences(plan, graph, () => "const read = legacy;", () => true),
    /Stale source reference/,
  );
  assert.throws(
    () => checkComponentReferences(plan, graph, () => "const read = frame.facts;", () => false),
    /Missing behavior tests/,
  );
  assert.throws(
    () => checkComponentReferences(plan, { frame: { tests: ["packages/analysis/test/replacement.test.ts"] } }, () => "", () => true),
    /Behavior test set changed/,
  );
  assert.throws(
    () => checkComponentReferences(plan, { frame: { tests: [testFile], depends: ["new"] } }, () => "", () => true),
    /Dependencies changed/,
  );
  assert.throws(
    () => checkComponentReferences(plan, { ...graph, extra: {} }, () => "", () => true),
    /State component coverage changed/,
  );
});

test("boundary inventory catches new readers and changed statements at an unchanged count", () => {
  const plan = {
    components: { frame: {} },
    boundaryReaders: {
      "reader.ts": { component: "frame", count: 1, sha256: hash("raw-history auraEvents abc") },
    },
    stateReaders: {},
  };
  const site = { rule: "raw-history", symbol: "auraEvents", signature: "abc", line: 4 };
  assert.doesNotThrow(() => checkReaderCoverage(plan, { "reader.ts": [site] }, {}));
  assert.throws(
    () => checkReaderCoverage(plan, { "reader.ts": [{ ...site, signature: "def" }] }, {}),
    /Boundary references changed/,
  );
  assert.throws(() => checkReaderCoverage(plan, {}, {}), /Boundary reader coverage changed/);
});

test("typed access inventory catches additional snapshots, missing reads and same-count replacements", () => {
  const site = { key: "facts", snippet: "const health = frame.facts.hp;" };
  const plan = {
    components: { frame: {} },
    boundaryReaders: {},
    stateReaders: {
      "reader.ts": { component: "frame", accesses: { facts: 1 }, sha256: hash("facts " + site.snippet) },
    },
  };
  assert.doesNotThrow(() => checkReaderCoverage(plan, {}, { "reader.ts": [site] }));
  assert.throws(
    () => checkReaderCoverage(plan, {}, { "reader.ts": [site, { key: "unit", snippet: "frame.unit(0)" }] }),
    /State member coverage changed/,
  );
  assert.throws(
    () => checkReaderCoverage(plan, {}, { "reader.ts": [site, site] }),
    /State read count changed/,
  );
  assert.throws(
    () => checkReaderCoverage(plan, {}, { "reader.ts": [{ ...site, snippet: "const cc = frame.facts.cc;" }] }),
    /Typed state references changed/,
  );
  assert.throws(() => checkReaderCoverage(plan, {}, {}), /Typed RoundState reader coverage changed/);
});

test("a symlink to the CLI cannot silently skip argument validation", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "retirement-"));
  try {
    const link = join(dir, "check.mjs");
    symlinkSync(fileURLToPath(new URL("./coach-state-retirement.mjs", import.meta.url)), link);
    const child = spawnSync(process.execPath, [link, "--bad"], { encoding: "utf8" });
    assert.equal(child.status, 1);
    assert.match(child.stderr, /Usage: node scripts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
