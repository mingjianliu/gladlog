import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as controls from "@gladlog/analysis/src/analysis/controlDecisions";
import { ReviewDecisions } from "@gladlog/analysis/src/analysis/reviewDecisions";
import { ProductionDiagnostics, recordProductionFailure } from "@gladlog/analysis/src/utils/productionDiagnostics";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import { buildCorpus } from "../src/corpus/buildCorpus";

const fixture = vi.hoisted(() => ({ fail: false }));
vi.mock("@gladlog/parser", async (original) => ({
  ...(await original<typeof import("@gladlog/parser")>()),
  GladLogParser: class extends (await import("node:events")).EventEmitter {
    end() {
      this.emit("match", { id: "synthetic" });
    }
  },
}));
vi.mock("@gladlog/parser-compat", async (original) => ({
  ...(await original<typeof import("@gladlog/parser-compat")>()),
  toLegacyMatch: () => ({
    startTime: 0,
    endTime: 1000,
    units: { owner: { id: "owner", info: {}, spec: "257" } },
  }),
}));
vi.mock("../src/corpus/logLines", () => ({
  readLogLines: () => [],
  rawStreamsOfLines: () => null,
}));
vi.mock("../src/corpus/promptCoverage", () => ({
  buildPromptCoverage: () => ({ manifest: {}, logged: [] }),
}));
vi.mock("@gladlog/analysis", async (original) => {
  const { auraRowsUpAt } = await import("@gladlog/analysis/src/utils/auraRowsUpAt");
  return {
    ...(await original<typeof import("@gladlog/analysis")>()),
    buildFindingsPrompt: () => "prompt",
    ensureAnalysisData: async () => {},
    buildMatchContext: () => {
      for (let i = 0; i < 2; i++) {
        auraRowsUpAt({
          auraEvents: [],
          info: { interestingAurasJSON: fixture.fail ? "{" : "[]" },
        } as unknown as Parameters<typeof auraRowsUpAt>[0], "1", 0);
      }
      return "context";
    },
  };
});

describe("corpus production diagnostics", () => {
  it.each([true, false])("fails even on a locally recovered throw (strict=%s)", async (strict) => {
    const run = () => buildCorpus({
      strict,
      prompt: "context",
      logPaths: ["synthetic"],
      outDir: mkdtempSync(join(tmpdir(), "gl-diagnostics-")),
    });
    fixture.fail = true;
    await expect(run()).rejects.toThrow(/auraRowsUpAt.startList=2/);
    fixture.fail = false;
    expect((await run()).entries).toHaveLength(1);
  });
});

it("attributes a failed collector without discarding the candidate", () => {
  const diagnostics = new ProductionDiagnostics();
  const review = new ReviewDecisions();
  const fault = vi.spyOn(controls, "controlDecisions").mockImplementationOnce(() => { throw new Error("sensitive input"); });
  const events = [{ id: "E1", t: 1, type: "death", unitNames: [], facts: {} }];
  diagnostics.run(() => review.attach(
    { startTime: 0, units: {} } as unknown as Parameters<typeof review.attach>[0],
    {} as Parameters<typeof review.attach>[1],
    events,
    1000,
  ));
  fault.mockRestore();
  expect(events.map((event) => event.id)).toEqual(["E1"]);
  expect(diagnostics.counts.get("reviewDecisions.controlDecisions")).toBe(1);
  expect(() => diagnostics.assertComplete()).toThrow(/reviewDecisions.controlDecisions=1/);
  expect(() => diagnostics.assertComplete()).not.toThrow(/sensitive input/);
});

it("restores the parent scope on throw and keeps counts separate", () => {
  const outer = new ProductionDiagnostics();
  const inner = new ProductionDiagnostics();
  outer.run(() => {
    expect(() => inner.run(() => {
      recordProductionFailure("inner");
      throw new Error("propagate");
    })).toThrow("propagate");
    recordProductionFailure("outer");
  });
  expect([...inner.counts]).toEqual([["inner", 1]]);
  expect([...outer.counts]).toEqual([["outer", 1]]);
});

vi.mock("../src/ab/decisionArchive", () => ({ archiveDecisions: () => [] }));
vi.mock("../src/corpus/appCandidates", () => ({
  candidatesAsTheAppRuns: () => [],
  roundRawStreams: () => undefined,
}));
vi.mock("../scripts/roundState/externalWindow", () => ({
  externalWindows: () => {
    recordProductionFailure("candidateFindings.externalBlocks");
    return [];
  },
}));

it("includes optional external windows in the corpus failure gate", async () => {
  vi.stubEnv("GLADLOG_EXTERNAL_WINDOWS", "1");
  try {
    await expect(buildCorpus({
      prompt: "findings",
      logPaths: ["synthetic"],
      outDir: mkdtempSync(join(tmpdir(), "gl-diagnostics-")),
    })).rejects.toThrow(/candidateFindings.externalBlocks=1/);
  } finally {
    vi.unstubAllEnvs();
  }
});

function uncounted(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const missing: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCatchClause(node)) {
      const counted = node.block.statements.some((statement) =>
        ts.isExpressionStatement(statement) &&
        ts.isCallExpression(statement.expression) &&
        ts.isIdentifier(statement.expression.expression) &&
        statement.expression.expression.text === "recordProductionFailure",
      );
      if (!counted) missing.push(file + " " + node.block.getText(tree).replace(/\s+/g, " "));
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return missing;
}

it("requires analysis recoveries to record a failure", () => {
  const root = join(import.meta.dirname, "../../analysis/src");
  const missing = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.(test|spec|d)\.tsx?$/.test(file))
    .flatMap((file) => {
      const source = readFileSync(join(root, file), "utf8");
      return source.includes("catch")
        ? uncounted(file.replaceAll("\\", "/"), source)
        : [];
    });
  // Trying the next JSON fragment is expected. The memo rethrows after caching.
  expect(missing.sort()).toEqual([
    "analysis/parseModelJson.ts { /* try the next candidate */ }",
    "analysis/parseModelJson.ts { /* try the next candidate */ }",
    "utils/combatMemo.ts { error = e; state = 2; }",
  ]);
});
