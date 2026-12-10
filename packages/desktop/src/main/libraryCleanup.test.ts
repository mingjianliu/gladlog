import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";

import {
  NEVER_REMOVED,
  planLibraryCleanup,
  runLibraryCleanup,
} from "./libraryCleanup";

const PV = 700;
// the real clock: cleanup reads Date.now() itself (round 4 review — a fixed
// future NOW made "11 minutes old" look fresh to the parent's age check)
const NOW = Date.now();
/** fixture ages: "old" leftovers are past any write in progress */
const TEMP_MIN_AGE_MS = 10 * 60_000;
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
  // its target was written after it: a leftover
  fresh(join(m1, "analysis-v2.zh.json"));
  writeFileSync(join(m1, "analysis-v2.zh.json.tmp"), "partial");
  old(join(m1, "analysis-v2.zh.json.tmp"));
  // no target: possibly the only copy of a completed write (review #5)
  writeFileSync(join(m1, "orphan.json.tmp"), "complete");
  old(join(m1, "orphan.json.tmp"));
  // a .tmp newer than its target: a completed write whose rename failed
  writeFileSync(join(m1, "notes.json"), "older");
  const older = (NOW - 3 * TEMP_MIN_AGE_MS) / 1000;
  utimesSync(join(m1, "notes.json"), older, older);
  writeFileSync(join(m1, "notes.json.tmp"), "newer, complete");
  old(join(m1, "notes.json.tmp"));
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
  it("plans only regenerable data: the index sidecar", async () => {
    const dir = library();
    const plan = await planLibraryCleanup(dir);
    const names = plan.items.map((i) => i.path.slice(dir.length + 1)).sort();
    // not planned (review): analysis caches of any version (an all-stale
    // analysis-v2 is history learning reads; a window cache can gain a
    // fresh entry at any moment), staging folders (MatchStore.init's), an
    // orphan .tmp
    expect(names).toEqual([join("m1", "rounds.idx.json")]);
    expect(plan.rawBytes).toBe(1500);
    expect(plan.bytesByKind.roundsIdx).toBe(50);
    expect(plan.totalBytes).toBe(plan.items.reduce((s, i) => s + i.bytes, 0));
  });

  it("running it removes exactly those, and every raw.txt (and the rest) survives", async () => {
    const dir = library();
    const plan = await planLibraryCleanup(dir);
    const r = await runLibraryCleanup(dir, plan);
    expect([r.removed, r.skipped]).toEqual([1, 0]);
    expect(readdirSync(join(dir, "m1")).sort()).toEqual([
      "analysis-v2.zh.json",
      "analysis-v2.zh.json.tmp",
      "coachChat.zh.json",
      "compare.json",
      "findingFlags.json",
      "match.json",
      "meta.json",
      "meta.json.tmp",
      "notes.json",
      "notes.json.tmp",
      "orphan.json.tmp",
      "raw.txt",
      "windowAnalysis.zh.json",
    ]);
    expect(readdirSync(join(dir, "m2")).sort()).toEqual([
      "analysis-v2.en.json",
      "raw.txt",
      "windowAnalysis.en.json",
    ]);
    expect(existsSync(join(dir, ".stage-now"))).toBe(true);
    expect(existsSync(join(dir, ".stage-old"))).toBe(true);
  });

  it("refuses a protected name, a path outside the library, and an item that changed since the plan", async () => {
    const dir = library();
    const outside = mkdtempSync(join(tmpdir(), "gl-outside-"));
    writeFileSync(join(outside, "rounds.idx.json"), "q");
    const forged = [
      ...[...NEVER_REMOVED].map((n) => ({
        path: join(dir, "m1", n),
        kind: "roundsIdx" as const,
        bytes: 1,
      })),
      {
        path: join(dir, "m1", "coachChat.zh.json"),
        kind: "roundsIdx" as const,
        bytes: 1,
      },
      {
        path: join(outside, "rounds.idx.json"),
        kind: "roundsIdx" as const,
        bytes: 1,
      },
      { path: dir, kind: "roundsIdx" as const, bytes: 1, dir: true },
    ];
    // a writer rewrote m1's leftover temp file after the plan
    const plan = await planLibraryCleanup(dir);
    writeFileSync(join(dir, "m1", "analysis-v2.zh.json.tmp"), "writing");
    fresh(join(dir, "m1", "analysis-v2.zh.json.tmp"));
    const r = await runLibraryCleanup(dir, { items: [...forged, ...plan.items] });
    expect(existsSync(join(dir, "m1", "raw.txt"))).toBe(true);
    expect(existsSync(join(dir, "m1", "match.json"))).toBe(true);
    expect(existsSync(join(dir, "m1", "coachChat.zh.json"))).toBe(true);
    expect(existsSync(join(outside, "rounds.idx.json"))).toBe(true);
    expect(existsSync(join(dir, "m1", "analysis-v2.zh.json.tmp"))).toBe(true);
    expect(r.skipped).toBe(forged.length);
  });

  it("a linked match folder is neither planned nor removed through (review #2)", async () => {
    const dir = library();
    const backup = mkdtempSync(join(tmpdir(), "gl-backup-"));
    writeFileSync(join(backup, "rounds.idx.json"), "b");
    writeFileSync(join(backup, "x.json"), "b");
    writeFileSync(join(backup, "x.json.tmp"), "b");
    old(join(backup, "x.json.tmp"));
    symlinkSync(backup, join(dir, "linked"), "dir");
    const plan = await planLibraryCleanup(dir);
    expect(plan.items.some((i) => i.path.includes("linked"))).toBe(false);
    const r = await runLibraryCleanup(dir, {
        items: [
          { path: join(dir, "linked", "rounds.idx.json"), kind: "roundsIdx", bytes: 1 },
          { path: join(dir, "linked", "x.json.tmp"), kind: "roundsIdx", bytes: 1 },
        ],
      });
    expect(r).toMatchObject({ removed: 0, skipped: 2 });
    expect(existsSync(join(backup, "rounds.idx.json"))).toBe(true);
    expect(existsSync(join(backup, "x.json.tmp"))).toBe(true);
  });

  it("analysis caches of any version are never planned, nor removed when forged into a plan (review rounds 1-2: #3, #4)", async () => {
    const dir = library();
    const plan = await planLibraryCleanup(dir);
    const analysis = [
      join(dir, "m1", "analysis-v2.zh.json"), // every slot older
      join(dir, "m1", "windowAnalysis.zh.json"), // every entry older
      join(dir, "m2", "windowAnalysis.en.json"),
    ];
    for (const f of analysis)
      expect(plan.items.some((i) => i.path === f)).toBe(false);
    const r = await runLibraryCleanup(
      dir,
      {
        items: analysis.flatMap((path) => [
          { path, kind: "roundsIdx" as const, bytes: 1 },
          { path, kind: "roundsIdx" as const, bytes: 1 },
        ]),
      });
    expect(r).toMatchObject({ removed: 0, skipped: 6 });
    for (const f of analysis) expect(existsSync(f)).toBe(true);
  });
  it("no .tmp is ever cleared, even an old one whose target is newer (round 4: a writer reusing the name between the check and its rename would lose its write)", async () => {
    const dir = library();
    const tmp = join(dir, "m1", "analysis-v2.zh.json.tmp"); // 11 min old, target newer
    const plan = await planLibraryCleanup(dir);
    expect(plan.items.some((i) => i.path.endsWith(".tmp"))).toBe(false);
    const r = await runLibraryCleanup(
      dir,
      { items: [{ path: tmp, kind: "roundsIdx", bytes: 1 }] });
    expect(r).toMatchObject({ removed: 0, skipped: 1 });
    expect(existsSync(tmp)).toBe(true);
  });
});
