/**
 * Pipeline T477 (codex 85-tk-L9-T452-1c #1–#4): benchPipeline's streamed
 * log reader. A piped log reads as T451 read it, a file that fails part-way
 * adds nothing to the totals, and a file that fails leaves no descriptor
 * open and no unhandled error.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { streamLogLines } from "../scripts/streamLogLines";

/** a real log's first line (12.0.5): what makes a file a log (T452) */
const HEAD =
  "6/14/2026 01:52:29.708-4  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,12.0.5,PROJECT_ID,1";

const BENCH = join(__dirname, "../scripts/benchPipeline.ts");

/** `PIPELINE … lines=N … errors=E` of one run; with `pipeFrom`, the log is
 * piped in through `cat … |` (a real pipe: spawnSync's own stdin is a
 * socket, where opening /dev/stdin is ENXIO) */
function bench(args: string[], pipeFrom?: string) {
  const r = pipeFrom
    ? spawnSync(
        "sh",
        [
          "-c",
          'f="$1"; shift; cat "$f" | "$@"',
          "sh",
          pipeFrom,
          process.execPath,
          "--import",
          "tsx",
          BENCH,
          ...args,
        ],
        { encoding: "utf8", cwd: __dirname },
      )
    : spawnSync(process.execPath, ["--import", "tsx", BENCH, ...args], {
        encoding: "utf8",
        cwd: __dirname,
      });
  const m = r.stdout.match(/lines=(\d+) .* errors=(\d+)/);
  return {
    lines: m ? Number(m[1]) : NaN,
    errors: m ? Number(m[2]) : NaN,
    status: r.status,
    stderr: r.stderr,
  };
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "gl-bench-"));
  // incompressible filler, so a cut gzip still yields some whole lines
  const body = Array.from(
    { length: 4000 },
    () => `6/14/2026 01:52:30.000-4  X,${randomBytes(24).toString("hex")}`,
  );
  const text = [HEAD, ...body].join("\n") + "\n";
  const gz = gzipSync(text);
  const plain = join(dir, "log.txt");
  writeFileSync(plain, text);
  writeFileSync(join(dir, "log.txt.gz"), gz);
  writeFileSync(join(dir, "cut.txt.gz"), gz.subarray(0, gz.length >> 1));
  return { dir, plain, lines: body.length + 1 };
}

describe("benchPipeline 的流式读法(T477)", () => {
  it("管道输入(/dev/stdin)照读:与读文件同行数,不报 ESPIPE", () => {
    const f = fixture();
    const file = bench([f.plain]);
    expect(file).toMatchObject({ lines: f.lines, errors: 0, status: 0 });
    const pipedText = bench(["/dev/stdin"], f.plain);
    expect(pipedText).toMatchObject({ lines: f.lines, errors: 0, status: 0 });
    // gzip told from the stream's own first bytes, the path has no .gz
    const pipedGz = bench(["/dev/stdin"], join(f.dir, "log.txt.gz"));
    expect(pipedGz).toMatchObject({ lines: f.lines, errors: 0, status: 0 });
    expect(pipedGz.stderr).not.toContain("ESPIPE");
  });

  it("半截 gzip:记一个错,它读到的行不进总数;后面的文件照算", () => {
    const f = fixture();
    const r = bench([join(f.dir, "cut.txt.gz"), join(f.dir, "log.txt.gz")]);
    expect(r).toMatchObject({ lines: f.lines, errors: 1, status: 1 });
    expect(r.stderr).toMatch(/ERROR .*cut\.txt\.gz: unexpected end of file/);
  });
});

describe("streamLogLines:失败的文件不漏描述符、不抛未处理错误(T477)", () => {
  const fdCount = () => readdirSync("/proc/self/fd").length;

  it.runIf(existsSync("/proc/self/fd"))(
    "目录、半截 gzip、没有日志行的文件各读 40 次:都 reject,描述符数不涨",
    async () => {
      const f = fixture();
      const asGz = join(f.dir, "dir.txt.gz");
      mkdirSync(asGz);
      const empty = join(f.dir, "empty.txt");
      writeFileSync(empty, "");
      const before = fdCount();
      for (let i = 0; i < 40; i++)
        for (const p of [f.dir, asGz, join(f.dir, "cut.txt.gz"), empty])
          await expect(streamLogLines(p, () => {})).rejects.toThrow();
      // a descriptor is closed on the next tick after destroy()
      await new Promise((r) => setTimeout(r, 50));
      expect(fdCount()).toBeLessThanOrEqual(before);
    },
  );

  it("逐行与 split 一致(CRLF 去掉 \\r,末尾换行不出空行)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-bench-"));
    const p = join(dir, "crlf.txt");
    writeFileSync(p, `${HEAD}\r\na\r\n中文\r\nlast`);
    const out: string[] = [];
    await streamLogLines(p, (l) => out.push(l));
    expect(out).toEqual([HEAD, "a", "中文", "last"]);
  });
});
