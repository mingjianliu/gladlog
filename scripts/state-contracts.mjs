// File-level contracts for targeted regression runs. Keep this outside the
// renderer: the runtime registry owns rules, not checkout paths or test names.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const utils = "packages/analysis/src/utils/";
const data = "packages/analysis/src/data/";
const windows = "packages/analysis/src/actionWindows/";
const audit = "packages/eval/scripts/roundState/";
const report = "packages/desktop/src/renderer/src/report/";
const analysisTest = "packages/analysis/test/";
const registryTest = analysisTest + "mechanismRegistry.test.ts";
const analysis = "packages/analysis/src/analysis/";
const derive = report + "derive/";
const desktopTest = "packages/desktop/test/";
const generator = "packages/eval/scripts/";
const ab = "packages/eval/src/ab/";
const evalTest = "packages/eval/test/";

export const contracts = {
  presses: {
    rules: ["companion", "queue", "borne-aura"],
    sources: ["controlPressNote",
      "castPress", "castBarOutcomes", "hiddenPress", "resyncBatch"].map(n => utils + n + ".ts"),
    consumers: [utils + "roundEvidence.ts", windows + "actionIdentity.ts", audit + "actionIdentity.ts"],
    tests: [analysisTest + "roundEvidence.test.ts", evalTest + "actionIdentity.test.ts"],
  },
  charges: {
    depends: ["presses"],
    rules: ["shared-charge", "conditional", "refund", "free-recast", "recovery-estimate", "temporary"],
    sources: [data + "observedProcRechargeRules.ts", utils + "talentOwnership.ts", data + "spellEffectData.ts",
      ...["brewmasterRecharge", "demonHunterRecharge", "demonHunterReceiptRecharge", "hauntRecharge", "maelstromRecharge", "replayAuraSpend",
        "pyrocosmRecharge", "sentinelRecharge", "thunderlordRecharge", "waivedRecharge"].map(n => utils + n + ".ts"),
      utils + "cooldownLifecycle.ts", data + "replayRechargeRules.ts", utils + "automaticStrike.ts", utils + "replayRecharge.ts", utils + "rechargeHaste.ts", data + "rechargeSources.json",
      data + "sharedChargeGenerated.ts", data + "conditionalCooldownsGenerated.json",
      data + "talentScriptedCooldowns.ts", utils + "swiftRecall.ts", utils + "lockLateOverride.ts", utils + "cooldowns.ts"],
    consumers: [utils + "replayReductions.ts", utils + "replayCooldown.ts", utils + "replayCooldownGap.ts", windows + "actionCooldown.ts", audit + "actionCooldown.ts", audit + "rechargeAudit.ts"],
    tests: [analysisTest + "talentOwnership.test.ts", analysisTest + "buffDuration.test.ts",
      ...["brewmasterRecharge", "demonHunterRecharge", "hauntRecharge", "observedProcRecharge", "surgingShotsRecharge", "replaySpecRecovery",
        "pyrocosmRecharge", "sentinelRecharge", "thunderlordRecharge", "waivedRecharge"].map(n => analysisTest + n + ".test.ts"),
      analysisTest + "replayRecharge.test.ts", analysisTest + "swiftRecall.test.ts", evalTest + "rechargeAudit.test.ts", evalTest + "rechargeWork.test.ts", analysisTest + "cooldownLifecycle.test.ts", analysisTest + "sharedCharge.test.ts", evalTest + "actionCooldown.test.ts"],
  },
  shield: {
    rules: ["copied-aura", "effect-receipt"],
    depends: ["presses"],
    sources: [data + "mitigationData.ts", utils + "allyCopyWall.ts",
      utils + "bloodShieldReceipt.ts", utils + "defensiveLifecycle.ts", utils + "enemyDefensives.ts", utils + "ownShieldAbsorb.ts"],
    consumers: [utils + "mitigationTiming.ts", utils + "offensiveWindows.ts"],
    tests: [analysisTest + "defensiveLifecycle.test.ts", analysisTest + "replayDefenseEffects.test.ts"],
  },
  health: {
    sources: [audit + "verifyRisk.ts",
      utils + "roundState.ts", utils + "advancedActions.ts", utils + "roundSamples.ts",
      utils + "replayHealthEstimate.ts", utils + "positionSampling.ts"],
    consumers: [utils + "roundRisk.ts", audit + "healthAudit.ts", audit + "healthWitness.ts"],
    tests: [analysisTest + "neitherScaleHpRows.test.ts", evalTest + "healthWitness.test.ts"],
  },
  casting: {
    depends: ["presses"],
    sources: [audit + "castAudit.ts",
      utils + "castCommitSpans.ts", utils + "replayControl.ts"],
    consumers: [windows + "actionChannel.ts", audit + "actionChannel.ts"],
    tests: [analysisTest + "castBarOutcomes.test.ts", analysisTest + "castHistoryInheritance.test.ts",
      evalTest + "actionChannel.test.ts"],
  },
  control: {
    depends: ["casting"],
    sources: [analysis + "controlDecisions.ts", utils + "ccTrinketAnalysis.ts", utils + "peerMedallion.ts", audit + "controlReview.ts",
      utils + "replayControl.ts", utils + "controlLifecycle.ts",
      utils + "drAnalysis.ts", utils + "kickLockout.ts"],
    consumers: [windows + "actionBreak.ts", audit + "actionBreak.ts", audit + "controlAudit.ts"],
    tests: [analysisTest + "ccTrinketAnalysis.test.ts", analysisTest + "controlDecisions.test.ts", analysisTest + "peerMedallion.test.ts",
      analysisTest + "controlLifecycle.test.ts", analysisTest + "controlRejectedPresses.test.ts",
      analysisTest + "kickLockout.test.ts", analysisTest + "ported/drAnalysis.test.ts"],
  },
  position: {
    sources: [...["spaceCapture", "spaceRegression", "spatial"].map(n => audit + n + ".ts"),
      utils + "positionSampling.ts", utils + "replayPosition.ts", utils + "roundSamples.ts",
      utils + "losAnalysis.ts", utils + "spellRange.ts"],
    consumers: [windows + "actionReach.ts", audit + "actionReach.ts"],
    tests: [analysisTest + "t381KickRangeFloor.test.ts",
      analysisTest + "positionPairEvidence.test.ts"],
  },
  frame: {
    depends: ["shield", "charges", "health", "control", "position"],
    sources: [derive + "roundClock.ts",
      utils + "stateFacts.ts", utils + "roundState.ts"],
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
    consumers: [utils + "roundEvidence.ts", windows + "alternatives.ts", audit + "alternatives.ts"],
    tests: [analysisTest + "rescueState.test.ts", analysisTest + "roundEvidence.test.ts",
      evalTest + "alternatives.test.ts"],
  },
  action: {
    depends: ["rescue"],
    sources: [
      utils + "resyncBatch.ts", ...["actionAllyHeal.ts", "actionArea.ts", "actionAreaReceipt.ts", "actionAreaReceipts.json",
          "actionAreaRefresh.ts", "actionArmament.ts", "actionBreak.ts", "actionCauterizingCooldown.ts",
          "actionChannel.ts", "actionCocoon.ts", "actionCooldown.ts", "actionDevastationRecovery.ts", "actionDevotion.ts",
          "actionDirectCasts.ts", "actionEffects.json", "actionEvangelism.ts", "actionExecution.ts",
          "actionFeasibility.ts", "actionForestReceipt.ts", "actionGcd.ts", "actionGcdBudget.ts",
          "actionGcdCategories.json", "actionGcdFloor.ts", "actionGcdHaste.ts", "actionGcdReplacement.ts",
          "actionGcdSpellHaste.json", "actionGcdTimers.json", "actionGerminationReceipt.ts", "actionGrant.ts",
          "actionHostile.ts", "actionIdentity.ts", "actionIntent.ts", "actionLife.ts",
          "actionNextUse.ts", "actionOpening.ts", "actionOpeningHaste.ts", "actionOverrideFacts.ts",
          "actionOverrides.json", "actionPaidRadiance.ts", "actionPaidVoidShield.ts", "actionPayment.ts",
          "actionPower.json", "actionReach.ts", "actionRecipient.ts", "actionResource.ts",
          "actionRestatedFeint.ts", "actionSequence.ts", "actionSurge.ts", "actionSwiftmend.ts", "actionSwiftmendCharges.ts",
          "actionTimeStopCooldown.ts", "actionTiming.ts", "actionTriggered.ts", "actionUnitPrefix.ts",
          "actionVariable.ts", "alternatives.ts", "baseTimers.json", "confidence.ts",
          "instantProcs.json", "paymentReadings.ts", "stepCosts.json", "stepPower.ts",
          "stepRecovery.ts"].map(n => windows + n),
      ...["AllyHeal", "AreaReceipt", "Armament", "Controls", "Devotion", "Evangelism", "ForestReceipt", "GcdBudget", "GcdHaste", "GcdReplacement", "Hostile", "Intent", "Life", "Opening", "OpeningHaste", "PaidRadiance", "RestatedFeint", "Swiftmend", "SwiftmendCharges", "Timing", "UnitPrefix"].map(n => audit + "action" + n + ".ts"),
      "packages/eval/src/quality/actionFeasibility.ts", "packages/eval/src/quality/actionWindow.ts", analysis + "candidates/saveReachEvidence.ts",
      ...["actionPayment.ts", "stepPower.ts", "stepRecovery.ts"].map(n => audit + n),
      ...["generateStepCosts.mts", "generateSimcModifiers.mts", "refresh.py"].map(n => "packages/analysis/scripts/datagen/actionWindows/" + n),
      utils + "resourceAt.ts", audit + "actionGcd.ts", audit + "actionSequence.ts",
      audit + "actionRecipient.ts", audit + "actionArea.ts", audit + "actionVariable.ts"],
    consumers: [audit + "externalWindow.ts", audit + "alternatives.ts", windows + "inspect.ts",
      "packages/desktop/src/main/actionReviewArchive.ts", "packages/desktop/src/main/actionReviewHost.ts",
      "packages/desktop/src/main/actionReviewWorker.ts", report + "components/ActionReviewPanel.tsx"],
    tests: [...["instantModifiers", "actionTiming", "actionResource", "actionArmament", "actionVariableEvidence", "feralClearcasting", "stepPower", "actionPayment"]
        .map(n => evalTest + n + ".test.ts"),
      "packages/desktop/src/main/actionReviewArchive.test.ts", "packages/desktop/src/main/actionReviewHost.test.ts",
      "packages/desktop/test/actionReviewPanel.test.tsx", evalTest + "actionControls.test.ts",
      evalTest + "actionFeasibility.test.ts", analysisTest + "saveReachEvidence.test.ts", evalTest + "actionGcd.test.ts",
      evalTest + "actionSequence.test.ts", evalTest + "alternatives.test.ts", evalTest + "actionArea.test.ts"],
  },
  candidates: {
    depends: ["action"],
    sources: [analysis + "responseDecisions.ts", analysis + "reviewDecisions.ts", analysis + "candidates/deathWindow.ts",
      analysis + "candidateFindings.ts", analysis + "types.ts",
      analysis + "candidates/death.ts", analysis + "defensiveAttempts.ts",
      analysis + "kickPressure.ts", "packages/analysis/src/context/kitUnusedNote.ts"],
    consumers: [derive + "reportCandidates.ts", analysis + "buildFindingsPrompt.ts"],
    tests: [analysisTest + "reviewDecisions.test.ts", analysisTest + "responseDecisions.test.ts",
      analysisTest + "defensiveAttempts.test.ts", analysisTest + "kickPressure.test.ts",
      analysis + "candidateFindings.test.ts"],
  },
  prompt: {
    depends: ["candidates"],
    sources: [analysis + "decisionEvidence.ts", analysis + "decisionNotes.ts", ab + "evidenceNotes.ts",
      analysis + "buildFindingsPrompt.ts", analysis + "coachingBatches.ts",
      analysis + "findingsCount.ts", ab + "coachingBatch.ts", ab + "menuOf.ts"],
    consumers: [generator + "coachingBatch.ts", generator + "coachingBatch.md",
      "packages/eval/src/corpus/buildCorpus.ts", derive + "analysisInput.ts"],
    tests: [evalTest + "coachingBatch.test.ts", evalTest + "buildCorpusStrict.test.ts",
      analysis + "buildFindingsPrompt.test.ts", analysis + "findingsCount.test.ts"],
  },
  answers: {
    depends: ["prompt"],
    sources: [ab + "decisionArchive.ts", analysis + "decisionClaims.ts", "packages/eval/src/quality/tacticalPlan.ts", audit + "structuredReplay.ts", ...["Acceptance", "Claims", "Context", "Observations", "Preflight", "Recipients", "Replay", "Revision", "Sequences", "Space"].map(n => audit + "tactical" + n + ".ts"),
      analysis + "findingRepair.ts", analysis + "causalLint.ts", analysis + "auditFindings.ts", analysis + "selfReview.ts",
      "packages/analysis/src/compare/claimChecker.ts"],
    consumers: [ab + "coachReplay.ts", generator + "coachReplay.ts",
      "packages/eval/src/quality/coachFactConsistency.ts", ab + "traceFindings.ts", ab + "renderAudit.ts", generator + "traceFindings.ts",
      generator + "interpolateResponses.ts", "packages/desktop/src/main/analysis.ts"],
    tests: [evalTest + "decisionArchive.test.ts", analysis + "decisionClaims.test.ts", ...["structuredTactics", "tacticalAcceptance", "tacticalClaims", "tacticalContext", "tacticalObservations", "tacticalPreflight", "tacticalRevision", "tacticalSequences", "tacticalSpace"].map(n => evalTest + n + ".test.ts"),
      analysis + "findingRepair.test.ts", "packages/desktop/src/main/analysis.test.ts", evalTest + "coachReplay.test.ts", evalTest + "coachFactConsistency.test.ts",
      evalTest + "traceFindings.test.ts", analysis + "auditFindings.test.ts", analysis + "causalLint.test.ts", analysis + "selfReview.test.ts",
      evalTest + "coachingChecks.test.ts", desktopTest + "batchAnalysis.test.ts"],
  },
  report: {
    depends: ["answers"],
    sources: [report + "components/useRoundPanel.ts", ...["TimingPanel", "RescuePanel", "PeerPanel", "RoundRiskPanel"].map(n => report + "components/" + n + ".tsx"), ...["en", "zh"].map(n => "packages/desktop/src/shared/i18n/" + n + "/roundPanels.ts"),
      "packages/desktop/src/renderer/src/matchDocLoader.ts",
      derive + "idMemo.ts", derive + "rawStreamsCache.ts", derive + "analysisInput.ts",
      derive + "reportCandidates.ts", derive + "offThread/deriveWorkerCore.ts",
      derive + "offThread/derive.worker.ts", derive + "offThread/offThreadDerive.ts"],
    consumers: [derive + "offThread/useAnalysisInput.ts", derive + "mistakes.ts",
      report + "components/MistakesCard.tsx", report + "components/MatchReport.tsx",
      derive + "deathRecap.ts", derive + "roundInspector.ts", derive + "uncoveredHighlights.ts"],
    tests: ["analysisInput.test.ts", "idMemo.test.ts", "rawStreamsCache.test.ts",
      "offThreadDerive.test.tsx", "report.mistakes.test.tsx", "report.mistakeMoments.test.ts",
      "report.deathrecap.test.tsx", "uncoveredHighlights.test.ts", "roundInspector.test.tsx",
      "roundSession.test.tsx", "report.candidateReuse.test.ts", "report.offlineCoachFlow.test.tsx",
      "mistakes.candidateDetail.zhGolden.test.ts"].map(file => desktopTest + file),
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
      if (!/^packages\/(?:analysis|desktop|eval)\/(?:test|src)\/.+\.test\.tsx?$/.test(test) || test.split("/").includes("..")) throw Error("Invalid test: " + test);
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

// Changed tests supplement the graph even when fallback covers all contracts.
// Keep deleted paths, other runners and traversal out of the Vitest command.
const root = fileURLToPath(new URL("../", import.meta.url));
function changedTest(file) {
  return /^packages\/(?:analysis|desktop|eval|parser|parser-compat|corpus-tools|log-pipeline)\/(?:[\w.-]+\/)*[\w.-]+\.test\.tsx?$/.test(file)
    && !file.split("/").includes("..")
    && statSync(join(root, file), { throwIfNoEntry: false })?.isFile();
}

export function impact(files, graph = contracts) {
  const selected = new Set(), unknown = [];
  // The selector and the mechanism inventory affect every contract.
  const globalFiles = new Set([registryTest, "scripts/state-contracts.mjs",
    "scripts/state-contracts.test.mjs", "scripts/state-impact.mjs", utils + "mechanismRegistry.ts"]);
  for (const file of files) {
    if (globalFiles.has(file)) {
      Object.keys(graph).forEach(id => selected.add(id));
      continue;
    }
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
  for (const file of files) if (changedTest(file)) tests.add(file);
  return { components: [...selected].sort(), unknown, tests: [...tests].sort() };
}
