import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const SCRIPT = join(__dirname, "../scripts/cdRecastFloorScan.ts");

function runScan(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    cwd: join(__dirname, ".."),
    encoding: "utf8",
  });
}

function frostLog(middlePressLogged: boolean): string {
  const mage = "Player-1-0001";
  const self = `${mage},"Mage-Realm",0x511,0x0`;
  const barrier = `${self},${self},11426,"Ice Barrier",0x10`;
  const rows: string[] = [];
  const push = (seconds: number, row: string) => {
    const minute = String(Math.floor(seconds / 60)).padStart(2, "0");
    const second = String(seconds % 60).padStart(2, "0");
    rows.push(`10/17/2026 12:${minute}:${second}.000  ${row}`);
  };
  push(0, "ARENA_MATCH_START,1505,41,2v2,1");
  // Improved Ice Barrier gives the mage a second charge.
  push(
    0,
    `COMBATANT_INFO,${mage},0,${"0,".repeat(22)}64,[(62117,80176,1),(108655,134185,1)],(),[],[],0,0`,
  );
  for (const seconds of [10, 24, 45, 76, 108]) {
    if (seconds !== 24 || middlePressLogged)
      push(seconds, `SPELL_CAST_SUCCESS,${barrier}`);
    push(seconds, `SPELL_AURA_APPLIED,${barrier},BUFF`);
    if (seconds === 24) {
      // Re-stating the mage's auras puts an upper bound on the missing press.
      for (let id = 900_001; id <= 900_005; id++)
        push(
          seconds,
          `SPELL_AURA_APPLIED,${self},${self},${id},"Other buff",0x10,BUFF`,
        );
    }
    push(seconds + 2, `SPELL_AURA_REMOVED,${barrier},BUFF`);
  }
  push(115, "ARENA_MATCH_END,0,115,1500,1501");
  return rows.join("\n") + "\n";
}

describe("T450 — 充能冷却下界忽略无法确切定时的施法", () => {
  it("两层充能的中间一按只有光环：丢弃跨过它的窗口，保留后续窗口", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-recast-floor-"));
    try {
      const known = join(dir, "known.txt");
      const undated = join(dir, "undated.txt");
      const manifest = join(dir, "manifest.txt");
      const dump = join(dir, "dump.json");
      writeFileSync(known, frostLog(true));
      writeFileSync(undated, frostLog(false));
      writeFileSync(manifest, `${known}\n${undated}\n`);

      const result = runScan(
        "--manifest",
        manifest,
        "--every",
        "1",
        "--dump",
        dump,
      );
      expect(result.status, result.stderr).toBe(0);
      const report = JSON.parse(readFileSync(dump, "utf8"));
      expect(report.filesRead).toBe(2);
      expect(new Map(report.cells).get("11426|64")).toEqual({
        name: "Ice Barrier",
        // The 24 s press is inside the first two windows only. Filtering
        // the press itself would incorrectly pair 10 s with 76 s.
        ratios: [[35 / 30, 52 / 30, 63 / 30], [63 / 30]],
      });
      expect(runScan("--from-dump", dump).status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("旧转储没有比值规则，重新计算时拒绝写表", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-recast-floor-"));
    try {
      const dump = join(dir, "legacy.json");
      const out = join(dir, "floor.json");
      writeFileSync(
        dump,
        JSON.stringify({
          manifest: "historical.txt",
          every: 1,
          offset: 0,
          filesRead: 2,
          cells: [
            [
              "11426|64",
              {
                name: "Ice Barrier",
                ratios: [Array(50).fill(0.8), Array(50).fill(0.8)],
              },
            ],
          ],
        }),
      );
      const result = runScan("--from-dump", dump, "--out", out);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("run the corpus pass again");
      expect(existsSync(out)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
