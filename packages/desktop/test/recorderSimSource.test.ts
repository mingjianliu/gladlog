/**
 * Pipeline T477 part B: recorderSim's source log goes through the shared
 * reader. A gzipped `--source` was read as text (61dd4d587: "no complete
 * arena match"); an unreadable one is named (`[unreadable log]`) and gives
 * no match.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { extractMatches } from "../scripts/recorderSimSource";

const LOG =
  [
    "10/13/2026 21:55:06.999-4  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,12.1.5,PROJECT_ID,1",
    "10/13/2026 21:56:05.856-4  ARENA_MATCH_START,2547,42,Skirmish,0",
    "10/13/2026 21:56:42.784-4  ARENA_MATCH_END,0,36,0,0",
  ].join("\r\n") + "\r\n";

describe("recorderSim 的源日志读法(T477)", () => {
  const dir = mkdtempSync(join(tmpdir(), "gl-recsim-"));
  writeFileSync(join(dir, "a.txt"), LOG);
  writeFileSync(join(dir, "a.txt.gz"), gzipSync(LOG));
  writeFileSync(join(dir, "nosuffix"), gzipSync(LOG));

  it("gzip(按后缀或魔数)与文本取出同一场", () => {
    for (const f of ["a.txt", "a.txt.gz", "nosuffix"]) {
      const r = extractMatches([join(dir, f)], 2, 420_000, false);
      expect(r.header).toMatch(/COMBAT_LOG_VERSION/);
      expect(
        r.matches.map((m) => [m.bracket, m.lines.length, m.durationMs]),
      ).toEqual([["Skirmish", 2, 36_928]]);
    }
  });

  it("读不了的源:点名,没有场次,退出码 1", () => {
    // in a child: `unreadableLog` sets the exit code of the process it runs in
    const r = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "-e",
        `import { extractMatches } from ${JSON.stringify(join(__dirname, "../scripts/recorderSimSource.ts"))};\nconsole.log("matches", extractMatches([${JSON.stringify(join(dir, "missing.txt.gz"))}], 2, 420000, false).matches.length);`,
      ],
      { encoding: "utf8", cwd: __dirname },
    );
    expect(r.stdout).toContain("matches 0");
    expect(r.stderr).toMatch(/\[unreadable log\] .*missing\.txt\.gz: ENOENT/);
    expect(r.status).toBe(1);
  });
});
