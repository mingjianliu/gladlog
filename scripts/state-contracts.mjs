// File-level contracts for targeted regression runs. Keep this outside the
// renderer: the runtime registry owns rules, not checkout paths or test names.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const utils = "packages/analysis/src/utils/";
const data = "packages/analysis/src/data/";
const audit = "packages/eval/scripts/roundState/";
const report = "packages/desktop/src/renderer/src/report/";
const analysisTest = "packages/analysis/test/";
const registryTest = analysisTest + "mechanismRegistry.test.ts";
const evalTest = "packages/eval/test/";

export const contracts = {
  presses: {
    rules: ["companion", "queue", "borne-aura"],
    sources: ["castPress", "castBarOutcomes", "hiddenPress"].map(n => utils + n + ".ts"),
    consumers: [utils + "roundEvidence.ts", audit + "actionIdentity.ts"],
    tests: [analysisTest + "roundEvidence.test.ts", evalTest + "actionIdentity.test.ts"],
  },
  charges: {
    depends: ["presses"],
    rules: ["shared-charge", "conditional", "refund", "free-recast", "temporary"],
    sources: [data + "sharedChargeGenerated.ts", data + "conditionalCooldownsGenerated.json",
      data + "talentScriptedCooldowns.ts", utils + "swiftRecall.ts", utils + "lockLateOverride.ts", utils + "cooldowns.ts"],
    consumers: [utils + "replayReductions.ts", utils + "replayCooldown.ts", utils + "replayCooldownGap.ts", audit + "actionCooldown.ts", audit + "rechargeAudit.ts"],
    tests: [analysisTest + "swiftRecall.test.ts", evalTest + "rechargeAudit.test.ts", analysisTest + "cooldownLifecycle.test.ts", analysisTest + "sharedCharge.test.ts", evalTest + "actionCooldown.test.ts"],
  },
  shield: {
    rules: ["copied-aura"],
    depends: ["presses"],
    sources: [data + "mitigationData.ts", utils + "allyCopyWall.ts",
      utils + "defensiveLifecycle.ts", utils + "enemyDefensives.ts", utils + "ownShieldAbsorb.ts"],
    consumers: [utils + "mitigationTiming.ts", utils + "offensiveWindows.ts"],
    tests: [analysisTest + "defensiveLifecycle.test.ts", analysisTest + "replayDefenseEffects.test.ts"],
  },
  health: {
    sources: [utils + "roundState.ts", utils + "advancedActions.ts", utils + "roundSamples.ts",
      utils + "replayHealthEstimate.ts", utils + "positionSampling.ts"],
    consumers: [utils + "roundRisk.ts", audit + "healthAudit.ts", audit + "healthWitness.ts"],
    tests: [analysisTest + "neitherScaleHpRows.test.ts", evalTest + "healthWitness.test.ts"],
  },
  casting: {
    depends: ["presses"],
    sources: [utils + "castCommitSpans.ts", utils + "replayControl.ts"],
    consumers: [audit + "actionChannel.ts"],
    tests: [analysisTest + "castBarOutcomes.test.ts", analysisTest + "castHistoryInheritance.test.ts",
      evalTest + "actionChannel.test.ts"],
  },
  control: {
    depends: ["casting"],
    sources: [utils + "replayControl.ts", utils + "controlLifecycle.ts",
      utils + "drAnalysis.ts", utils + "kickLockout.ts"],
    consumers: [audit + "actionBreak.ts", audit + "controlAudit.ts"],
    tests: [analysisTest + "controlLifecycle.test.ts", analysisTest + "controlRejectedPresses.test.ts",
      analysisTest + "kickLockout.test.ts", analysisTest + "ported/drAnalysis.test.ts"],
  },
  position: {
    sources: [utils + "positionSampling.ts", utils + "replayPosition.ts", utils + "roundSamples.ts",
      utils + "losAnalysis.ts", utils + "spellRange.ts"],
    consumers: [audit + "actionReach.ts"],
    tests: [analysisTest + "positionPairEvidence.test.ts"],
  },
  frame: {
    depends: ["shield", "charges", "health", "control", "position"],
    sources: [utils + "stateFacts.ts", utils + "roundState.ts"],
    consumers: [audit + "factCapture.ts", audit + "scan.ts",
      report + "components/RoundOverview.tsx", report + "derive/roundHealth.ts",
      report + "derive/roundInspector.ts", report + "components/RoundInspector.tsx"],
    tests: [analysisTest + "roundState.test.ts", analysisTest + "controlLifecycle.test.ts",
      evalTest + "actionCooldown.test.ts",
      evalTest + "roundStateScenario.test.ts", "packages/desktop/test/roundInspector.test.tsx",
      "packages/desktop/test/roundHealthPresentation.test.tsx"],
  },
  rescue: {
    depends: ["frame"],
    sources: [utils + "rescueState.ts"],
    consumers: [utils + "roundEvidence.ts", audit + "alternatives.ts"],
    tests: [analysisTest + "rescueState.test.ts", analysisTest + "roundEvidence.test.ts",
      evalTest + "alternatives.test.ts"],
  },
};

export function checkContracts(root, rules, graph = contracts) {
  if (!statSync(join(root, registryTest)).isFile()) throw Error("Invalid registry test");
  const owners = new Map();
  const visiting = new Set(), visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw Error("Cyclic state dependency: " + id);
    if (visited.has(id)) return;
    const node = graph[id];
    if (!node?.sources?.length || !node.consumers?.length || !node.tests?.length)
      throw Error("Incomplete state contract: " + id);
    visiting.add(id);
    for (const file of [...node.sources, ...node.consumers, ...node.tests])
      if (!statSync(join(root, file)).isFile()) throw Error("Invalid path: " + file);
    for (const test of node.tests)
      if (!/^packages\/[^/]+\/test\/.+\.test\.tsx?$/.test(test)) throw Error("Invalid test: " + test);
    for (const kind of node.rules ?? []) {
      if (owners.has(kind)) throw Error("Duplicate mechanism owner: " + kind);
      owners.set(kind, id);
    }
    for (const parent of node.depends ?? []) visit(parent);
    visiting.delete(id);
    visited.add(id);
  }
  Object.keys(graph).forEach(visit);
  const kinds = new Set(rules.map(r => r.kind));
  for (const k of new Set([...kinds, ...owners.keys()]))
    if (!kinds.has(k) || !owners.has(k)) throw Error("Unpaired mechanism kind: " + k);
  const build = JSON.parse(readFileSync(join(root, data + "datagen-manifest.json"), "utf8")).build;
  const charges = readFileSync(join(root, data + "sharedChargeGenerated.ts"), "utf8");
  const conditional = JSON.parse(readFileSync(join(root, data + "conditionalCooldownsGenerated.json"), "utf8"));
  if (!build || conditional._meta?.build !== build || charges.match(/Build: ([\d.]+)/)?.[1] !== build)
    throw Error("Mechanism build mismatch");
  return { build, owners };
}

export function impact(files, graph = contracts) {
  const selected = new Set(), unknown = [];
  for (const file of files) {
    const ids = Object.keys(graph).filter(id => {
      const n = graph[id];
      return [...n.sources, ...n.consumers, ...n.tests].includes(file);
    });
    if (!ids.length) unknown.push(file);
    for (const id of ids) selected.add(id);
  }
  // This suite only adds coverage. An unmapped path must never silently
  // narrow a run, and presubmit remains mandatory for the whole checkout.
  if (unknown.length || !files.length) Object.keys(graph).forEach(id => selected.add(id));
  for (const id of selected)
    for (const [key, node] of Object.entries(graph))
      if (node.depends?.includes(id)) selected.add(key);
  const tests = new Set([...selected].flatMap(id => graph[id].tests));
  if ([...selected].some(id => graph[id].rules?.length))
    tests.add(registryTest);
  return { components: [...selected].sort(), unknown, tests: [...tests].sort() };
}
