import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = join(__dirname, "../scripts/observedDamageSpellIds.ts");
const dir = mkdtempSync(join(tmpdir(), "gl-damage-ids-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const row = (s: number, rest: string) => `12/15/2026 01:14:${s}.1738  ${rest}`;
const units = `Player-1-A,"A-R",0x548,0x0,Player-2-B,"B-R",0x511,0x0`;
const hit = (id: number) => row(20, `SPELL_DAMAGE,${units},${id},"x",0x2,1`);
const start = row(15, "ARENA_MATCH_START,1505,33,3v3,1");
const end = row(50, "ARENA_MATCH_END,1,35,1500,1500");
const KNOWN = 75;
const UNKNOWN = 999_999_999;

let n = 0;
/** The gate's exit and what it prints, over logs with these rows. */
function check(...logs: string[][]) {
  const files = logs.map((rows) => {
    const f = join(dir, `log${n++}.txt`);
    writeFileSync(f, `${rows.join("\n")}\n`);
    return f;
  });
  const manifest = join(dir, `manifest${n++}.txt`);
  writeFileSync(manifest, `${files.join("\n")}\n`);
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", SCRIPT, "--check", "--manifest", manifest],
    { cwd: join(__dirname, ".."), encoding: "utf8" },
  );
  return { exit: r.status, out: r.stdout, err: r.stderr };
}

describe("observedDamageSpellIds --check", () => {
  it("回合里的 id 都问过:过;有回合、没有伤害:也过", () => {
    const r = check([start, hit(KNOWN), end], [start, end]);
    expect(r.out).toContain("2 files, 2 rounds, 0 files refused");
    expect(r.exit).toBe(0);
  });

  it("一轮都没有的日志:不过,单独一份或夹在好的里面都一样", () => {
    const none = [start, hit(UNKNOWN)];
    for (const logs of [[none], [[start, hit(KNOWN), end], none]]) {
      const r = check(...logs);
      expect(r.exit).toBe(1);
      expect(r.out).toContain("1 files refused");
      expect(r.err).toContain("no round that ends in the log");
      // …and says so, not a clean "0 of 0"
      expect(r.out.includes("nothing measured")).toBe(logs.length === 1);
      expect(r.out).not.toContain("0 of 0");
    }
  });

  it("没问过的 id:回合里的列出来、不过;回合外的不算", () => {
    const inside = check([hit(UNKNOWN), start, hit(UNKNOWN), end]);
    expect(inside.exit).toBe(1);
    expect(inside.out).toContain(`1 of 1 ids (rows 1 of 1)\n  ${UNKNOWN}\t1\n`);
    const outside = check([hit(UNKNOWN), start, hit(KNOWN), end]);
    expect(outside.exit).toBe(0);
    expect(outside.out).not.toContain(`${UNKNOWN}`);
  });
});
