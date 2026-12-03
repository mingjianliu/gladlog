/**
 * Pipeline T477 part B: snrSweep reads its logs through the shared reader.
 * A gzipped log given as a file argument was read as text (61dd4d587: every
 * gzip "line" a parse failure, exit 0); an unreadable one is named, adds
 * nothing to the totals and fails the run.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const SCRIPT = join(__dirname, "../scripts/snrSweep.ts");

const LOG =
  [
    "10/13/2026 21:55:06.999-4  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,12.1.5,PROJECT_ID,1",
    "10/13/2026 21:56:05.856-4  ARENA_MATCH_START,2547,42,Skirmish,0",
    "",
    "10/13/2026 21:56:42.784-4  ARENA_MATCH_END,0,36,0,0",
  ].join("\r\n") + "\r\n";

function run(...files: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "gl-snr-out-"));
  const out = join(dir, "o.json");
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", SCRIPT, ...files, "--out", out],
    { encoding: "utf8", cwd: __dirname },
  );
  return {
    ...r,
    json: JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>,
  };
}

describe("snrSweep 的读法(T477)", () => {
  const dir = mkdtempSync(join(tmpdir(), "gl-snr-"));
  writeFileSync(join(dir, "a.txt"), LOG);
  writeFileSync(join(dir, "a.txt.gz"), gzipSync(LOG));
  writeFileSync(join(dir, "nosuffix"), gzipSync(LOG));
  // gzip's magic, then garbage: exists, cannot be gunzipped
  writeFileSync(join(dir, "bad.txt.gz"), Buffer.from([0x1f, 0x8b, 1, 2, 3, 4]));

  it("gzip(按后缀或魔数)与文本计数相同;行数同 readline(末尾换行不算一行)", () => {
    const want = { linesTotal: 4, nonEmpty: 3, failed: 0 };
    for (const f of ["a.txt", "a.txt.gz", "nosuffix"]) {
      const r = run(join(dir, f));
      expect(r.json).toMatchObject({ files: 1, ...want });
      expect(r.status).toBe(0);
    }
  });

  it("读不了的:点名,不计入,退出码 1", () => {
    const r = run(join(dir, "a.txt.gz"), join(dir, "bad.txt.gz"));
    expect(r.json).toMatchObject({ files: 2, linesTotal: 4, failed: 0 });
    expect(r.stderr).toMatch(/\[unreadable log\] .*bad\.txt\.gz: Z_DATA_ERROR/);
    expect(r.status).toBe(1);
  });
});
