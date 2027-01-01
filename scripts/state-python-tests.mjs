import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Keep mandatory CI gates at their owning package while discovering additional suites.
function run(directory, mandatory) {
  const cwd = fileURLToPath(new URL("../packages/" + directory, import.meta.url));
  const files = new Set(readdirSync(cwd));
  for (const gate of mandatory) {
    if (!files.has("test_" + gate + ".py")) throw Error("Missing mandatory Python gate: " + gate);
  }
  execFileSync(process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
    ["-B", "-m", "unittest", "discover", "-p", "test_*.py"], { cwd, stdio: "inherit" });
}

run("eval/scripts/roundState/", [
  "inheritance_gate", "action_gate", "fact_gate", "state_acceptance", "history_prevention",
  "history_reverse", "foundation_inventory", "refusal_delta",
]);
run("analysis/scripts/datagen/actionWindows/", [
  "generate_action_effects", "generate_gcd_timers", "generate_gcd_spell_haste", "generate_base_timers",
]);
