// The retirement checklist inventories callers and operational fallbacks.
// Reuse the existing boundary and typed-read checks. Nothing here rewrites it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { check, scan } from "./check-state-boundaries.mjs";
import { contracts } from "./state-contracts.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const load = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));

function sameKeys(actual, expected, context) {
  const extra = Object.keys(actual).filter((k) => !Object.hasOwn(expected, k));
  const missing = Object.keys(expected).filter((k) => !Object.hasOwn(actual, k));
  if (extra.length || missing.length) {
    throw Error(`${context}: new [${extra.join(", ")}], missing [${missing.join(", ")}]`);
  }
}

function digest(entries) {
  return createHash("sha256").update(entries.sort().join("\n")).digest("hex");
}

function groupByFile(sites) {
  const groups = Object.create(null);
  for (const site of sites) (groups[site.file] ??= []).push(site);
  return groups;
}

export function checkReaderCoverage(plan, boundaries, typed) {
  sameKeys(boundaries, plan.boundaryReaders, "Boundary reader coverage changed");
  sameKeys(typed, plan.stateReaders, "Typed RoundState reader coverage changed");
  for (const [file, sites] of Object.entries(boundaries)) {
    const expected = plan.boundaryReaders[file];
    if (!Object.hasOwn(plan.components, expected.component))
      throw Error(`Missing boundary owner for ${file}`);
    const signatures = sites.map(({ rule, symbol, signature }) => `${rule} ${symbol} ${signature}`);
    if (expected.count !== sites.length || expected.sha256 !== digest(signatures))
      throw Error(`Boundary references changed in ${file}`);
  }
  for (const [file, sites] of Object.entries(typed)) {
    const expected = plan.stateReaders[file];
    if (!Object.hasOwn(plan.components, expected.component))
      throw Error(`Missing state owner for ${file}`);
    const counts = Object.create(null);
    for (const { key } of sites) counts[key] = (counts[key] ?? 0) + 1;
    sameKeys(counts, expected.accesses, `State member coverage changed in ${file}`);
    for (const [key, count] of Object.entries(counts))
      if (expected.accesses[key] !== count)
        throw Error(`State read count changed in ${file}: ${key}`);
    if (expected.sha256 !== digest(sites.map(({ key, snippet }) => key + " " + snippet)))
      throw Error(`Typed state references changed in ${file}`);
  }
}

function typedSites() {
  const output = execFileSync(process.execPath, ["scripts/state-coverage.mjs"], {
    cwd: root,
    encoding: "utf8",
  }).trimEnd().split(/\r?\n/);
  const total = /^(\d+) unified reads, (\d+) snapshot reads$/.exec(output.pop() ?? "");
  if (!total || Number(total[1]) + Number(total[2]) !== output.length)
    throw Error("Unexpected output from the typed state coverage check");
  const sources = new Map();
  return output.map((line) => {
    const m = /^([^:]+):(\d+) (facts|unit|units|cooldownAt|canPress)$/.exec(line);
    if (!m) throw Error(`Unexpected state coverage row: ${line}`);
    const [, file, position, key] = m;
    if (!sources.has(file))
      sources.set(file, readFileSync(join(root, file), "utf8").split(/\r?\n/));
    const lineNumber = Number(position);
    const snippet = sources.get(file)[lineNumber - 1]?.trim();
    if (!snippet) throw Error(`State coverage did not locate source text: ${line}`);
    return { file, line: lineNumber, key, snippet };
  });
}

export function symbolLines(file, text, symbol) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) throw Error(`Cannot parse ${file}`);
  const found = new Set();
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isIdentifier(node) && node.text === symbol)
      found.add(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...found];
}

const status = new Set([
  "shared-with-history", "partial-replacement", "independent-reference", "runtime-fallback",
]);
const requiredText = ["replacement", "retained", "retireWhen", "verify", "rollback"];
const safeFile = /^packages\/[a-z]+\/(?:[\w.-]+\/)*[\w.-]+\.tsx?$/;

export function checkComponentReferences(plan, graph, read, isFile) {
  sameKeys(plan.components, graph, "State component coverage changed");
  return Object.entries(plan.components).flatMap(([component, item]) => {
    if (!status.has(item.status) ||
        requiredText.some((field) => typeof item[field] !== "string" || !item[field].trim()) ||
        !Array.isArray(item.references) || item.references.length < 2)
      throw Error(`Incomplete retirement plan for ${component}`);
    const { tests, depends = [] } = graph[component];
    if (!tests?.length || tests.some((test) => !safeFile.test(test) ||
        test.split("/").includes("..") || !/\.test\.tsx?$/.test(test) || !isFile(test)))
      throw Error(`Missing behavior tests for ${component}`);
    if (item.testPathsSha256 !== digest([...tests]))
      throw Error(`Behavior test set changed for ${component}`);
    if (depends.some((id) => !Object.hasOwn(plan.components, id)) ||
        JSON.stringify([...depends].sort()) !== JSON.stringify(item.depends))
      throw Error(`Dependencies changed for ${component}`);
    const seen = new Set();
    return item.references.map(({ file, symbol }) => {
      const id = `${file}:${symbol}`;
      if (!safeFile.test(file) || file.split("/").includes("..") ||
          !/^[A-Za-z_$][\w$]*$/.test(symbol) || seen.has(id))
        throw Error(`Invalid source reference for ${component}: ${id}`);
      seen.add(id);
      const lines = symbolLines(file, read(file), symbol);
      if (!lines.length) throw Error(`Stale source reference for ${component}: ${id}`);
      return { component, file, symbol, lines };
    });
  });
}

export function verifyRetirementPlan(show = false) {
  const plan = load("scripts/coach-state-retirement.json");
  if (plan.version !== 1) throw Error("Unsupported coach retirement manifest version");
  const references = checkComponentReferences(plan, contracts,
    (file) => readFileSync(join(root, file), "utf8"),
    (file) => statSync(join(root, file), { throwIfNoEntry: false })?.isFile());
  const boundarySites = scan(root);
  const violations = check(boundarySites, load("scripts/state-boundaries.json"));
  if (violations.length) throw Error(violations.join("\n"));
  const stateSites = typedSites();
  checkReaderCoverage(plan, groupByFile(boundarySites), groupByFile(stateSites));
  if (show)
    console.log(JSON.stringify({
      components: Object.fromEntries(Object.entries(contracts).map(
        ([id, { depends = [], tests }]) => [id, { depends, tests }],
      )),
      references,
      boundarySites,
      stateSites,
    }, null, 2));
  return {
    components: Object.keys(plan.components).length,
    references: references.length,
    boundarySites: boundarySites.length,
    stateSites: stateSites.length,
    snapshots: stateSites.filter(({ key }) => key === "unit" || key === "units").length,
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--show"))
    throw Error("Usage: node scripts/coach-state-retirement.mjs [--show]");
  const summary = verifyRetirementPlan(args[0] === "--show");
  if (!args.length) console.log(JSON.stringify(summary));
}
