import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkRoutes, toolNames } from "./agent-workflows.mjs";
import { checkCoverage } from "./check-paired-coverage.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gladlog-workflows-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("all local Claude routes have an equivalent Codex entry", () => {
  const catalog = checkRoutes(fileURLToPath(new URL("../", import.meta.url)));
  assert.deepEqual(catalog.errors, []);
  assert.ok(catalog.names.includes("agent-handoff"));
});

test("detect missing, wrong and orphaned routes independently", (t) => {
  const dir = fixture(t);
  for (const path of [
    ".claude/skills",
    ".claude/commands",
    "docs/commands",
    ".agents/skills/one",
  ]) {
    mkdirSync(join(dir, path), { recursive: true });
  }
  const doc = join(dir, "docs/commands/one.md");
  const entry = join(dir, ".claude/commands/one.md");
  const header = "---\nname: one\ndescription: Test command\n---\n";
  writeFileSync(entry, header + "Read docs/commands/one.md");
  writeFileSync(doc, "source");
  assert.match(checkRoutes(dir).errors.join(), /Missing Codex/);
  const skill = join(dir, ".agents/skills/one/SKILL.md");
  writeFileSync(skill, header + "[the shared workflow](../../../docs/commands/two.md)");
  assert.match(checkRoutes(dir).errors.join(), /Wrong shared/);
  writeFileSync(skill, header + "[the shared workflow](../../../docs/commands/one.md)");
  assert.deepEqual(checkRoutes(dir).errors, []);
  rmSync(doc);
  assert.match(checkRoutes(dir).errors.join(), /Missing or ambiguous/);
  rmSync(entry);
  assert.match(checkRoutes(dir).errors.join(), /Unpaired/);
});

const a = '["a","0","p"]';
const b = '["a","0","q"]';
const c = '["a","1","p"]';
const ref = [a, b, c].join("\n");
test("compare by identity across reordered views, including common omissions and extras", () => {
  assert.equal(checkCoverage(ref, [c, b, a].join("\r\n"), ref).sameCoverage, true);
  const r = checkCoverage(ref, a, a + '\n["z","1","p"]');
  assert.equal(r.sameCoverage, false);
  assert.deepEqual(r.gaps.missingBoth.examples, [2, 3]);
  assert.deepEqual(r.gaps.extraAfter.examples, [2]);
  assert.equal(checkCoverage(ref, ref, "").gaps.missingAfter.count, 3);
});
test("fail on blank, malformed and repeated keys, even if counts match", () => {
  assert.throws(() => checkCoverage("", "", ""), /Empty/);
  assert.throws(() => checkCoverage(ref, ref, a + "\n\n" + c), /invalid JSON/);
  assert.throws(() => checkCoverage(ref, a + "\n" + a + "\n" + c, ref), /duplicate/);
  assert.throws(() => checkCoverage(a, a, '["a",0,"p"]'), /three nonempty/);
});
test("CLI separates different coverage and invalid inputs without leaking IDs", (t) => {
  const dir = fixture(t);
  const paths = ["expected", "before", "after"].map((s) => join(dir, s));
  for (const p of paths) writeFileSync(p, ref);
  const cli = fileURLToPath(new URL("./check-paired-coverage.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  assert.equal(run(...paths).status, 0);
  assert.equal(run(paths[0], paths[1], paths[1]).status, 2);
  const alias = join(dir, "alias");
  linkSync(paths[1], alias);
  assert.equal(run(paths[0], paths[1], alias).status, 2);
  assert.equal(run(paths[0], paths[1], dir).status, 2);
  writeFileSync(paths[2], '["secret","1","a"]');
  const result = run(...paths);
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /secret/);
  writeFileSync(paths[2], "secret");
  const bad = run(...paths);
  assert.equal(bad.status, 2);
  assert.doesNotMatch(bad.stdout + bad.stderr, /secret/);
});

test("Windows command discovery includes npm and other cmd shims", () => {
  assert.deepEqual(toolNames("npm", "win32", ".EXE;.CMD"), ["npm.EXE", "npm.CMD"]);
  assert.ok(toolNames("npm", "win32", "").includes("npm.CMD"));
  assert.deepEqual(toolNames("npm", "linux", ".EXE;.CMD"), ["npm"]);
});

test("CLI checks still run through a linked checkout with spaces", (t) => {
  const dir = fixture(t);
  const alias = join(dir, "linked checkout");
  symlinkSync(fileURLToPath(new URL("../", import.meta.url)), alias, "junction");
  const run = (name, ...args) =>
    spawnSync(process.execPath, [join(alias, "scripts", name + ".mjs"), ...args], {
      encoding: "utf8",
    });
  const paths = ["expected", "before", "after"].map((s) => join(dir, s));
  for (const p of paths) writeFileSync(p, ref);
  writeFileSync(paths[2], a);
  assert.equal(run("check-paired-coverage", ...paths).status, 1);
  writeFileSync(paths[2], "bad");
  assert.equal(run("check-paired-coverage", ...paths).status, 2);
  const check = run("agent-workflows", "check");
  assert.equal(check.status, 0);
  assert.deepEqual(JSON.parse(check.stdout).errors, []);
  assert.equal(run("agent-workflows", "unknown").status, 2);
});

test("coverage rejects a symbolic link to a distinct valid input", (t) => {
  const dir = fixture(t);
  const paths = ["expected", "before", "after"].map((s) => join(dir, s));
  for (const p of paths) writeFileSync(p, ref);
  const alias = join(dir, "linked-after");
  try {
    symlinkSync(paths[2], alias, "file");
  } catch (error) {
    if (process.platform === "win32" && error.code === "EPERM") {
      return t.skip("Creating file symlinks requires Windows developer mode or privilege");
    }
    throw error;
  }
  const cli = fileURLToPath(new URL("./check-paired-coverage.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [cli, paths[0], paths[1], alias]);
  assert.equal(result.status, 2);
});
