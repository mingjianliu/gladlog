import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  openRunRoot,
  RUN_ROOT_ENV,
  RUN_ROOT_MARKER,
  RUN_ROOT_PREFIX,
  runRootPid,
  sweepStaleRunRoots,
} from "./support/tmpSandbox";

// GH #253: the check that a test run leaves nothing in the OS temp dir. Every
// test's scratch dir goes through os.tmpdir(); as long as that resolves to the
// run's private root (removed by the globalSetup teardown), nothing survives
// the run. If the globalSetup is dropped from vitest.config.ts, this goes red.
describe("测试临时目录沙箱(GH #253)", () => {
  it("worker 里的 os.tmpdir() 就是本次运行的私有根目录", () => {
    const root = process.env[RUN_ROOT_ENV];
    expect(root, "vitest.config.ts 缺 globalSetup tmpSandbox").toBeTruthy();
    expect(tmpdir()).toBe(root);
    expect(basename(tmpdir()).startsWith(RUN_ROOT_PREFIX)).toBe(true);
  });

  it("mkdtemp 建在私有根目录之下", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-sandbox-probe-"));
    expect(dirname(dir)).toBe(process.env[RUN_ROOT_ENV]);
  });

  it("runRootPid 只认 mkdtemp 生成的完整名字", () => {
    expect(runRootPid(`${RUN_ROOT_PREFIX}1234-abcDE9`)).toBe(1234);
    expect(runRootPid(`${RUN_ROOT_PREFIX}xyz-abcDEF`)).toBeNull();
    expect(runRootPid(`${RUN_ROOT_PREFIX}1234-backup.tar.gz`)).toBeNull();
    expect(runRootPid(`${RUN_ROOT_PREFIX}1234-abcDEFG`)).toBeNull();
    expect(runRootPid("gl-store-abcDEF")).toBeNull();
  });

  // Owner pids relative to this worker's own, so the fixture never collides
  // with the "skip my own root" rule (codex T462-1 #4).
  const deadPid = process.pid + 1;
  const livePid = process.pid + 2;

  /** A run root as openRunRoot makes it: directory + ownership marker. */
  const plantRoot = (
    base: string,
    name: string,
    marker: { pid: number; host: string } | null,
  ) => {
    mkdirSync(join(base, name, "inner"), { recursive: true });
    if (marker)
      writeFileSync(join(base, name, RUN_ROOT_MARKER), JSON.stringify(marker));
  };

  it("清扫只删本机这套 setup 建的、进程已死的运行根目录;活的、自己的、无标记的、别的主机的都留着", () => {
    const base = mkdtempSync(join(tmpdir(), "gl-sweep-"));
    const host = hostname();
    const dead = `${RUN_ROOT_PREFIX}${deadPid}-aaaaaa`;
    plantRoot(base, dead, { pid: deadPid, host });
    plantRoot(base, `${RUN_ROOT_PREFIX}${livePid}-bbbbbb`, {
      pid: livePid,
      host,
    });
    plantRoot(base, `${RUN_ROOT_PREFIX}${process.pid}-cccccc`, {
      pid: process.pid,
      host,
    });
    // fits the name, no marker: a hand-made folder (codex T462-1b #2)
    plantRoot(base, `${RUN_ROOT_PREFIX}${deadPid}-backup`, null);
    // a live run in another container sharing this temp dir (codex #1)
    plantRoot(base, `${RUN_ROOT_PREFIX}${deadPid}-other1`, {
      pid: deadPid,
      host: `${host}-elsewhere`,
    });
    // marker of a different pid than the name says
    plantRoot(base, `${RUN_ROOT_PREFIX}${deadPid}-mixed1`, {
      pid: livePid,
      host,
    });
    mkdirSync(join(base, "gl-store-dddddd"));
    writeFileSync(join(base, `${RUN_ROOT_PREFIX}${deadPid}-backup.tar.gz`), "x");
    writeFileSync(join(base, `${RUN_ROOT_PREFIX}${deadPid}-eeeeee`), "file");
    const before = readdirSync(base).sort();
    const removed = sweepStaleRunRoots(base, (pid) => pid === livePid);
    expect(removed).toEqual([dead]);
    expect(readdirSync(base).sort()).toEqual(before.filter((n) => n !== dead));
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "删不掉的旧根目录不挡启动，其余照删(codex T462-1 #3)",
    () => {
      const base = mkdtempSync(join(tmpdir(), "gl-sweep-locked-"));
      const marker = { pid: deadPid, host: hostname() };
      const locked = join(base, `${RUN_ROOT_PREFIX}${deadPid}-lockdd`);
      plantRoot(base, `${RUN_ROOT_PREFIX}${deadPid}-lockdd`, marker);
      mkdirSync(join(locked, "ro"));
      writeFileSync(join(locked, "ro", "f"), "x");
      chmodSync(join(locked, "ro"), 0o500); // its file cannot be unlinked
      plantRoot(base, `${RUN_ROOT_PREFIX}${deadPid}-okokok`, marker);
      try {
        expect(sweepStaleRunRoots(base, () => false)).toEqual([
          `${RUN_ROOT_PREFIX}${deadPid}-okokok`,
        ]);
        expect(existsSync(locked)).toBe(true);
      } finally {
        chmodSync(join(locked, "ro"), 0o700);
      }
    },
  );

  it("openRunRoot 改写临时目录环境变量，teardown 复原并删根", () => {
    const base = mkdtempSync(join(tmpdir(), "gl-open-"));
    const before = {
      TMPDIR: process.env.TMPDIR,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      [RUN_ROOT_ENV]: process.env[RUN_ROOT_ENV],
    };
    const { root, teardown } = openRunRoot(base);
    try {
      expect(process.env.TMPDIR).toBe(root);
      expect(process.env.TEMP).toBe(root);
      expect(process.env.TMP).toBe(root);
      expect(tmpdir()).toBe(root);
      expect(
        JSON.parse(readFileSync(join(root, RUN_ROOT_MARKER), "utf-8")),
      ).toEqual({ pid: process.pid, host: hostname() });
      mkdirSync(join(root, "gl-store-x", "deep"), { recursive: true });
    } finally {
      teardown();
    }
    expect(existsSync(root)).toBe(false);
    expect({
      TMPDIR: process.env.TMPDIR,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      [RUN_ROOT_ENV]: process.env[RUN_ROOT_ENV],
    }).toEqual(before);
  });
});
