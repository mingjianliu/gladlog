// The test matrix is generated from the current data. This independent, reviewed
// snapshot prevents removal of a rule from also deleting its only test case.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { mechanismRules } from "../packages/analysis/src/utils/mechanismRegistry.ts";
import { checkContracts } from "./state-contracts.mjs";

export function lines(rules) {
  return rules.map(({kind, spellId, relatedIds, source, ...attrs}) =>
    [kind, spellId ?? "*", [...relatedIds].sort().join(",") || "-", source,
      Object.keys(attrs).sort().map((k) => k + "=" + attrs[k]).join(",") || "-"].join("\t"),
  ).sort();
}

export function changes(expected, actual) {
  const counts = new Map();
  for (const row of expected) counts.set(row, (counts.get(row) ?? 0) - 1);
  for (const row of actual) counts.set(row, (counts.get(row) ?? 0) + 1);
  return [...counts].flatMap(([row, n]) => n === 0 ? [] : [(n > 0 ? "+" : "") + n + " " + row]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rules = mechanismRules();
  const observed = lines(rules);
  if (process.argv[2] === "--print") {
    console.log(observed.join("\n"));
  } else {
    const { build, owners } = checkContracts(fileURLToPath(new URL("../", import.meta.url)), rules);
    console.log(build, owners.size, "mechanism kinds with verified contracts");
    const snapshot = new URL("./state-inventory.tsv", import.meta.url);
    const expected = readFileSync(snapshot, "utf8").trimEnd().split(/\r?\n/);
    const diff = changes(expected, observed);
    if (!observed.length || diff.length) {
      console.error("Mechanism inventory changed. Review the source rules and their behavior tests.");
      console.error(diff.join("\n"));
      process.exitCode = 1;
    } else console.log(observed.length, "registered mechanism relationships verified");
  }
}
