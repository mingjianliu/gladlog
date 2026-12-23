import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

it("天赋时长报告保留逐级实测分布，旧分片和无等级证据的持有者不猜等级", () => {
  const home = mkdtempSync(join(tmpdir(), "duration-ranks-"));
  const file = (name: string, text: string) => {
    const path = join(home, name);
    writeFileSync(path, text);
    return path;
  };
  try {
    const log = [0, 1, 2].flatMap((rank) => {
      const id = "Player-1-000" + rank;
      const self = id + ',"Rogue",0x511,0x0';
      const aura = self + "," + self + ',392401,"Improved Garrote",0x1,BUFF';
      const talent = rank ? ",(90688,112576," + rank + ")" : "";
      const row = (s: number, body: string) =>
        "10/17/2026 12:0" + rank + ":" + String(s).padStart(2, "0") + ".000  " + body;
      return [
        row(0, "ARENA_MATCH_START,1505,41,2v2,1"),
        row(0, "COMBATANT_INFO," + id + ",0," + "0,".repeat(22) +
          "259,[(90625,112510,1)" + talent + "],(),[],[],0,0"),
        row(2, "SPELL_AURA_APPLIED," + aura),
        row(8 + 3 * rank, "SPELL_AURA_REMOVED," + aura),
        row(30, "ARENA_MATCH_END,0,30,1500,1501"),
      ];
    });
    const manifest = file("list.txt", file("raw.txt", log.join("\n") + "\n") + "\n");
    const candidates = file("candidates.json", JSON.stringify({
      candidates: [{ talent: "108208", target: "392401", aura: 107, value: 3000 }],
    }));
    const run = (...args: string[]) => execFileSync(process.execPath, [
      "--import", "tsx", join(__dirname, "../scripts/durationTalentScan.ts"),
      "--manifest", manifest, "--candidates", candidates, ...args,
    ], { env: { ...process.env, GLADLOG_EVAL_HOME: home }, cwd: join(__dirname, "..") });
    const live = join(home, "current.json");
    run("--dump", live);
    const old = file("old.json", JSON.stringify({
      files: 1, rounds: 1, cellsByAura: {}, coApplied: {},
      lifetimesByAura: { "392401": [{ vs: [12, 12], own: { "108208": "yes" } }] },
    }));
    run("--from-dumps", live + "," + old);
    const report = join(home, "reports/talent-integration-2026-09-13/durationTalent.json");
    const [row] = JSON.parse(readFileSync(report, "utf8")).rows;
    expect(row.holderLives.n).toBe(4);
    expect(row.nonHolderLives.n).toBe(1);
    expect(row.holders.cells).toBe(0);
    expect(row.verdict).toContain("not promoted");
    expect(row.recordedRanks).toEqual({
      unrankedLives: 2,
      groups: [
        { rank: 1, n: 1, top: [[9, 1]] },
        { rank: 2, n: 1, top: [[12, 1]] },
      ],
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60000);
