/**
 * Pipeline T477 part B: hpReconciliation reads its logs through the shared
 * reader. A gzipped log given as a file argument was read as text (61dd4d587:
 * matches=0, exit 0); an unreadable one is named and fails the run.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const SCRIPT = join(__dirname, "../scripts/hpReconciliation.ts");

/** one arena match, header to end: lines of a real 12.1.5 log */
const LOG =
  [
    "10/13/2026 21:55:06.999-4  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,12.1.5,PROJECT_ID,1",
    "10/13/2026 21:56:05.856-4  ARENA_MATCH_START,2547,42,Skirmish,0",
    "10/13/2026 21:56:42.784-4  ARENA_MATCH_END,0,36,0,0",
  ].join("\r\n") + "\r\n";

const run = (...files: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...files], {
    encoding: "utf8",
    cwd: __dirname,
  });

describe("hpReconciliation 的读法(T477)", () => {
  const dir = mkdtempSync(join(tmpdir(), "gl-hprecon-"));
  writeFileSync(join(dir, "a.txt"), LOG);
  writeFileSync(join(dir, "a.txt.gz"), gzipSync(LOG));
  writeFileSync(join(dir, "nosuffix"), gzipSync(LOG));
  // gzip's magic, then garbage: exists, cannot be gunzipped
  writeFileSync(join(dir, "bad.txt.gz"), Buffer.from([0x1f, 0x8b, 1, 2, 3, 4]));
  writeFileSync(join(dir, "manifest.txt"), "/some/log.txt\n");

  it("gzip(按后缀或魔数)与文本读出同一场", () => {
    for (const f of ["a.txt", "a.txt.gz", "nosuffix"]) {
      const r = run(join(dir, f));
      expect(r.stdout).toContain("matches=1 intervals=0 files=1");
      expect(r.status).toBe(0);
    }
  });

  it("读不了的、没有日志行的:点名,不计入,退出码 1", () => {
    const r = run(
      join(dir, "a.txt.gz"),
      join(dir, "bad.txt.gz"),
      join(dir, "manifest.txt"),
    );
    expect(r.stdout).toContain("matches=1 intervals=0 files=3");
    expect(r.stderr).toMatch(/\[unreadable log\] .*bad\.txt\.gz: Z_DATA_ERROR/);
    expect(r.stderr).toMatch(
      /\[unreadable log\] .*manifest\.txt: ERR_NO_LOG_LINES/,
    );
    expect(r.status).toBe(1);
  });
});
