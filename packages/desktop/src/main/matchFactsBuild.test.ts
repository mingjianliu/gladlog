import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { recordProductionFailure } from "@gladlog/analysis/src/utils/productionDiagnostics";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { expect, it, vi } from "vitest";

import { buildMatchFacts } from "./matchFactsBuild";

// The report's entry point answers null for "nobody to report on" and for
// "it threw" alike; here there is somebody.
vi.mock("../renderer/src/report/derive/analysisInput", () => ({
  prepareAnalysisRound: () => {
    // what the analysis does where it recovers from a throw by itself
    recordProductionFailure("some.reader");
    return null;
  },
  resolveOwner: () => ({ id: "x" }),
  resolveRecorder: () => undefined,
}));

it("战报部分算不出来时记进 errors,不当成正常的空", async () => {
  const lines = [
    "6/30/2026 12:00:00.000-4  ARENA_MATCH_START,1825,41,3v3,1",
    "6/30/2026 12:00:30.000-4  ARENA_MATCH_END,1,30,1500,1501",
  ];
  let doc: GladMatch | undefined;
  const parser = new GladLogParser().on("match", (m) => (doc = m));
  for (const l of lines) parser.push(l);
  parser.end();
  const dir = mkdtempSync(join(tmpdir(), "facts-build-"));
  try {
    writeFileSync(join(dir, "raw.txt"), lines.join("\n") + "\n");
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ id: doc!.id }));
    const f = await buildMatchFacts(dir, { schema: 1, prompt: 1, app: "1" });
    expect(f.rounds[0]!.report).toBeNull();
    expect(f.rounds[0]!.errors).toEqual([
      "some.reader=1",
      "report: could not be built",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
