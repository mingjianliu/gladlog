import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";

import {
  isStaleAnalysisFile,
  NEVER_REMOVED,
  planLibraryCleanup,
  runLibraryCleanup,
  TEMP_MIN_AGE_MS,
} from "./libraryCleanup";

const PV = 700;
const NOW = 1_800_000_000_000;
const old = (path: string) => {
  const t = (NOW - TEMP_MIN_AGE_MS - 60_000) / 1000;
  utimesSync(path, t, t);
};
const fresh = (path: string) => {
  const t = (NOW - 1_000) / 1000;
  utimesSync(path, t, t);
};
const v2 = (...versions: number[]) =>
  JSON.stringify({
    schemaVersion: 2,
    language: "zh",
    lastSlotKey: "a",
    slots: Object.fromEntries(
      versions.map((v, i) => [
        `k${i}`,
        { promptVersion: v, createdAt: 1, result: { findings: [] } },
      ]),
    ),
  });

/** A library: match m1 with every kind of file, m2 analysed at the current
 * version, a stale staging folder and a fresh one at the root. */
function library(): string {
  const dir = mkdtempSync(join(tmpdir(), "gl-cleanup-"));
  const m1 = join(dir, "m1");
  mkdirSync(m1);
  writeFileSync(join(m1, "raw.txt"), "x".repeat(1000));
  writeFileSync(join(m1, "match.json"), "{}");
  writeFileSync(join(m1, "meta.json"), "{}");
  writeFileSync(join(m1, "findingFlags.json"), "{}");
  writeFileSync(join(m1, "coachChat.zh.json"), "{}");
  writeFileSync(join(m1, "compare.json"), "{}");
  writeFileSync(join(m1, "rounds.idx.json"), "y".repeat(50));
  writeFileSync(join(m1, "analysis-v2.zh.json"), v2(PV - 1, PV - 5));
  writeFileSync(
    join(m1, "windowAnalysis.zh.json"),
    JSON.stringify({ w1: { promptVersion: PV - 1, at: 1 } }),
  );
  writeFileSync(join(m1, "analysis-v2.zh.json.tmp"), "partial");
  old(join(m1, "analysis-v2.zh.json.tmp"));
  writeFileSync(join(m1, "meta.json.tmp"), "partial");
  fresh(join(m1, "meta.json.tmp"));
  const m2 = join(dir, "m2");
  mkdirSync(m2);
  writeFileSync(join(m2, "raw.txt"), "z".repeat(500));
  writeFileSync(join(m2, "analysis-v2.en.json"), v2(PV - 1, PV));
  writeFileSync(
    join(m2, "windowAnalysis.en.json"),
    JSON.stringify({
      w1: { promptVersion: PV - 1 },
      w2: { promptVersion: PV },
    }),
  );
  mkdirSync(join(dir, ".stage-old"));
  writeFileSync(join(dir, ".stage-old", "f"), "s");
  old(join(dir, ".stage-old"));
  mkdirSync(join(dir, ".stage-now"));
  fresh(join(dir, ".stage-now"));
  writeFileSync(join(dir, "_index.ndjson"), "{}\n");
  return dir;
}

describe("library cleanup (T642, ruling R202)", () => {
  it("plans only regenerable data: the index sidecar, all-stale caches, old temp files", async () => {
    const dir = library();
    const plan = await planLibraryCleanup(dir, PV, NOW);
    const names = plan.items.map((i) => i.path.slice(dir.length + 1)).sort();
    expect(names).toEqual([
      ".stage-old",
      join("m1", "analysis-v2.zh.json"),
      join("m1", "analysis-v2.zh.json.tmp"),
      join("m1", "rounds.idx.json"),
      join("m1", "windowAnalysis.zh.json"),
    ]);
    expect(plan.rawBytes).toBe(1500);
    expect(plan.bytesByKind.roundsIdx).toBe(50);
    expect(plan.totalBytes).toBe(plan.items.reduce((s, i) => s + i.bytes, 0));
  });

  it("running it removes exactly those, and every raw.txt (and the rest) survives", async () => {
    const dir = library();
    const plan = await planLibraryCleanup(dir, PV, NOW);
    const r = await runLibraryCleanup(dir, plan, PV, () => NOW);
    expect([r.removed, r.skipped]).toEqual([5, 0]);
    expect(readdirSync(join(dir, "m1")).sort()).toEqual([
      "coachChat.zh.json",
      "compare.json",
      "findingFlags.json",
      "match.json",
      "meta.json",
      "meta.json.tmp",
      "raw.txt",
    ]);
    expect(readdirSync(join(dir, "m2")).sort()).toEqual([
      "analysis-v2.en.json",
      "raw.txt",
      "windowAnalysis.en.json",
    ]);
    expect(existsSync(join(dir, ".stage-now"))).toBe(true);
    expect(existsSync(join(dir, ".stage-old"))).toBe(false);
  });

  it("refuses a protected name, a path outside the library, and an item that changed since the plan", async () => {
    const dir = library();
    const outside = mkdtempSync(join(tmpdir(), "gl-outside-"));
    writeFileSync(join(outside, "rounds.idx.json"), "q");
    const forged = [
      ...[...NEVER_REMOVED].map((n) => ({
        path: join(dir, "m1", n),
        kind: "temp" as const,
        bytes: 1,
      })),
      {
        path: join(dir, "m1", "coachChat.zh.json"),
        kind: "temp" as const,
        bytes: 1,
      },
      {
        path: join(outside, "rounds.idx.json"),
        kind: "roundsIdx" as const,
        bytes: 1,
      },
      { path: dir, kind: "temp" as const, bytes: 1, dir: true },
    ];
    // m1's analysis was re-run at the current version after the plan
    const plan = await planLibraryCleanup(dir, PV, NOW);
    writeFileSync(join(dir, "m1", "analysis-v2.zh.json"), v2(PV - 1, PV));
    const r = await runLibraryCleanup(
      dir,
      { items: [...forged, ...plan.items] },
      PV,
      () => NOW,
    );
    expect(existsSync(join(dir, "m1", "raw.txt"))).toBe(true);
    expect(existsSync(join(dir, "m1", "match.json"))).toBe(true);
    expect(existsSync(join(dir, "m1", "coachChat.zh.json"))).toBe(true);
    expect(existsSync(join(outside, "rounds.idx.json"))).toBe(true);
    expect(existsSync(join(dir, "m1", "analysis-v2.zh.json"))).toBe(true);
    expect(r.skipped).toBe(forged.length + 1);
  });

  it("isStaleAnalysisFile: all slots / entries older, unreadable kept, other files never", () => {
    expect(isStaleAnalysisFile("analysis-v2.json", v2(PV - 1), PV)).toBe(true);
    expect(isStaleAnalysisFile("analysis-v2.zh.json", v2(PV), PV)).toBe(false);
    expect(
      isStaleAnalysisFile(
        "analysis-v2.zh.json",
        JSON.stringify({ promptVersion: PV - 3, result: { findings: [] } }),
        PV,
      ),
    ).toBe(true);
    expect(isStaleAnalysisFile("analysis-v2.zh.json", "{not json", PV)).toBe(
      false,
    );
    expect(isStaleAnalysisFile("windowAnalysis.en.json", "{}", PV)).toBe(false);
    expect(isStaleAnalysisFile("raw.txt", v2(PV - 1), PV)).toBe(false);
  });
});
