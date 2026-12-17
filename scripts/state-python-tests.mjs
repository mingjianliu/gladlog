import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../packages/eval/scripts/roundState/", import.meta.url));
const files = new Set(readdirSync(cwd));
// Keep the previous mandatory CI gates while discovering new suites automatically.
for (const gate of [
  "inheritance_gate", "action_gate", "fact_gate", "state_acceptance", "history_prevention",
  "history_reverse", "generate_action_effects", "foundation_inventory", "refusal_delta",
]) {
  if (!files.has("test_" + gate + ".py")) throw Error("Missing mandatory Python gate: " + gate);
}

// Discovery keeps CI and local presubmit on the same set of standard-library tests.
execFileSync(process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
  ["-B", "-m", "unittest", "discover", "-p", "test_*.py"], {
    cwd,
    stdio: "inherit",
  });
