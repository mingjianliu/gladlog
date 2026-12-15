import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { mechanismRules } from "../packages/analysis/src/utils/mechanismRegistry.ts";
import { checkContracts, impact } from "./state-contracts.mjs";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
const [revision = "HEAD", run] = process.argv.slice(2);
if (revision.startsWith("-") || (run && run !== "--run") || process.argv.length > 4)
  throw Error("Expected a base revision and optionally --run");
const base = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").trim();
const files = [
  git("diff", "--no-renames", "--name-only", "-z", base, "--"),
  git("ls-files", "--others", "--exclude-standard", "-z"),
].flatMap(s => s.split("\0").filter(Boolean));
const rules = mechanismRules();
const { build, owners } = checkContracts(cwd, rules);
const plan = impact(files);
console.log(JSON.stringify({ base, build, files, ...plan,
  relationships: rules.filter(r => plan.components.includes(owners.get(r.kind))).length,
}, null, 2));
if (run) {
  const groups = new Map();
  for (const file of plan.tests) {
    const [, pkg, ...parts] = file.split("/");
    if (!groups.has(pkg)) groups.set(pkg, []);
    groups.get(pkg).push(parts.join("/"));
  }
  for (const [pkg, tests] of groups)
    execFileSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run",
      "--root", "packages/" + pkg, ...tests], { cwd, stdio: "inherit" });
}
