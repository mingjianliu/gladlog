/**
 * Pipeline T451 (GH #228 reopened): every script reads a combat log file
 * through `src/logFile.ts` — its lines, never the whole file as one string.
 * V8 caps a string at 536,870,888 chars; one wide-manifest log decompresses
 * to 569,766,147 bytes. The limit is stubbed here (`maxLineBytes`), so a
 * "log past the limit" is a few hundred bytes.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import {
  assertUsableLogLines,
  forEachLogFileLine,
  forEachLogLine,
  isUsableLogLine,
  readLogFile,
  readLogLines,
  sha256OfLogLines,
  withoutCr,
  writeLogLines,
} from "../src/logFile";

const linesOf = (buf: Buffer, crlf = false, maxLineBytes?: number) => {
  const out: string[] = [];
  forEachLogLine(buf, (l) => out.push(l), { crlf, maxLineBytes });
  return out;
};

/** a real log's first line (12.0.5): what makes a file a log (T452) */
const HEAD =
  "6/14/2026 01:52:29.708-4  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,12.0.5,PROJECT_ID,1";

const TEXTS: Array<[string, string]> = [
  ["empty", ""],
  ["one line, no newline", "abc"],
  ["closing newline", "a\nb\n"],
  ["closing CRLF", "a\r\nb\r\n"],
  ["only newlines", "\n\n"],
  ["a CR at the very end, no LF", "a\r\nb\r"],
  ["a lone CR mid-line", "a\rb\r\nc"],
  ["CRLF + multi-byte", "﻿ä\r\n中文\r\n😀"],
];

describe("一份日志的读法:逐行,不拼整串(T451)", () => {
  it.each(TEXTS)("%s:crlf 与 text.split(/\\r?\\n/) 一致", (_n, text) => {
    const buf = Buffer.from(text, "utf8");
    expect(linesOf(buf, true)).toEqual(buf.toString("utf8").split(/\r?\n/));
  });

  it.each(TEXTS)(
    "%s:withoutCr(按 \\n 切) 与 split(/\\r?\\n/) 一致",
    (_n, text) => {
      const buf = Buffer.from(text, "utf8");
      expect(withoutCr(linesOf(buf))).toEqual(
        buf.toString("utf8").split(/\r?\n/),
      );
    },
  );

  it.each([
    ...TEXTS,
    ["invalid UTF-8 cut by a newline", "\u0000"] as [string, string],
  ])("%s:sha256OfLogLines 与整串 createHash 一致", (_n, text) => {
    const buf =
      text === "\u0000"
        ? Buffer.from([0x61, 0xe4, 0xb8, 0x0a, 0xad, 0x62, 0xff])
        : Buffer.from(text, "utf8");
    expect(sha256OfLogLines(linesOf(buf))).toBe(
      createHash("sha256").update(buf.toString("utf8")).digest("hex"),
    );
  });

  it.each(TEXTS)(
    "%s:writeLogLines 写出的字节与 lines.join 一致",
    (_n, text) => {
      const dir = mkdtempSync(join(tmpdir(), "gl-logfile-"));
      const lines = text.split("\n");
      writeLogLines(join(dir, "out.txt"), lines);
      expect(readFileSync(join(dir, "out.txt"))).toEqual(
        Buffer.from(lines.join("\n"), "utf8"),
      );
    },
  );

  it("上限压到 64 字节:整份远超上限的日志照读,逐行与整串切分一致", () => {
    const lines = Array.from(
      { length: 40 },
      (_, i) => `7/19/2026 04:10:${String(i).padStart(2, "0")}.150-4  SPELL_X`,
    );
    const buf = Buffer.from(lines.join("\n") + "\n", "utf8");
    expect(buf.length).toBeGreaterThan(64 * 20);
    expect(linesOf(buf, false, 64)).toEqual(buf.toString("utf8").split("\n"));
  });

  it("单行超上限:抛 ERR_STRING_TOO_LONG(像整串解码那样),不当成空日志", () => {
    const buf = Buffer.from(`ok\n${"x".repeat(65)}\nok`, "utf8");
    let err: unknown;
    try {
      linesOf(buf, false, 64);
    } catch (e) {
      err = e;
    }
    expect((err as { code?: string }).code).toBe("ERR_STRING_TOO_LONG");
    // the last line, with no newline after it, is held to the same limit
    expect(() =>
      linesOf(Buffer.from(`ok\n${"y".repeat(65)}`), false, 64),
    ).toThrow(/past the longest string/);
    // a "\r" dropped by crlf is not counted against it
    expect(linesOf(Buffer.from(`${"z".repeat(64)}\r\nok`), true, 64)).toEqual([
      "z".repeat(64),
      "ok",
    ]);
  });

  it(".gz 解压后逐行;其他原样", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-logfile-"));
    const text = `${HEAD}\r\na\r\nb\n中文`;
    writeFileSync(join(dir, "a.txt.gz"), gzipSync(Buffer.from(text)));
    writeFileSync(join(dir, "b.txt"), text);
    expect(readLogLines(join(dir, "a.txt.gz"))).toEqual(text.split("\n"));
    expect(readLogLines(join(dir, "b.txt"), { crlf: true })).toEqual(
      text.split(/\r?\n/),
    );
  });

  it("gzip 按魔数识别:路径没有 .gz 也解压;fileBytes 是读到的(压缩)字节数", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-logfile-"));
    const text = `${HEAD}\na\nb\n中文`;
    const gz = gzipSync(Buffer.from(text));
    // a path with no suffix (`/proc/self/fd/N`): the scripts that always
    // gunzipped read it as the log (codex 85-tk-L2-T451-1 #4)
    writeFileSync(join(dir, "nosuffix"), gz);
    expect(readLogLines(join(dir, "nosuffix"))).toEqual(text.split("\n"));
    expect(readLogFile(join(dir, "nosuffix")).fileBytes).toBe(gz.length);
    // a text log never starts with gzip's 1f 8b
    writeFileSync(join(dir, "plain.txt"), text);
    expect(readLogFile(join(dir, "plain.txt"))).toEqual({
      fileBytes: Buffer.byteLength(text),
      log: Buffer.from(text),
    });
  });

  // the loud contract, end to end: an unreadable log is named on stderr,
  // counted at exit, and the process exits non-zero (an exit code already
  // set is kept); a readable one changes nothing
  it("读不了的日志:stderr 点名、退出时计数、退出码非零", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-logfile-"));
    const ok = join(dir, "ok.txt");
    writeFileSync(ok, `${HEAD}\na\nb`);
    const run = (body: string) =>
      spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "-e",
          `import { readLogLinesOrReport } from ${JSON.stringify(join(__dirname, "../src/logFile.ts"))};\n${body}`,
        ],
        { encoding: "utf8", cwd: __dirname },
      );
    const bad = run(
      `const n = readLogLinesOrReport(${JSON.stringify(join(dir, "missing.txt.gz"))}).length; console.log("lines", n);`,
    );
    expect(bad.stdout).toContain("lines 0");
    expect(bad.stderr).toMatch(/\[unreadable log\] .*missing\.txt\.gz: ENOENT/);
    expect(bad.stderr).toContain("1 log(s) could not be read");
    expect(bad.status).toBe(1);
    const kept = run(
      `readLogLinesOrReport(${JSON.stringify(join(dir, "nope.txt"))}); process.exitCode = 3;`,
    );
    expect(kept.status).toBe(3);
    const fine = run(
      `console.log(readLogLinesOrReport(${JSON.stringify(ok)}).join("|"));`,
    );
    expect(fine.stdout.trim()).toBe(`${HEAD}|a|b`);
    expect(fine.stderr).toBe("");
    expect(fine.status).toBe(0);
    // a caller that states the file in its own result (the verify walk's
    // unmapped contexts): named, the exit status left to the caller (codex
    // 85-tk-L2-T451-1 #6)
    const stated = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "-e",
        `import { unreadableLog } from ${JSON.stringify(join(__dirname, "../src/logFile.ts"))};\nunreadableLog("x.txt.gz", new Error("gone"), { statedByCaller: true });`,
      ],
      { encoding: "utf8", cwd: __dirname },
    );
    expect(stated.stderr).toContain("[unreadable log] x.txt.gz: gone");
    expect(stated.stderr).not.toContain("could not be read");
    expect(stated.status).toBe(0);
  });
});

describe("没有一行日志的文件不是日志(T452)", () => {
  const dir = mkdtempSync(join(tmpdir(), "gl-logfile-"));
  const manifest = "/corpus/a.txt.gz\n/corpus/b.txt.gz\n";
  const cases: Array<[string, string, Buffer]> = [
    ["空文件", "empty.txt", Buffer.alloc(0)],
    ["清单当日志", "manifest.txt", Buffer.from(manifest)],
    ["gzip 的清单当日志", "manifest.txt.gz", gzipSync(Buffer.from(manifest))],
    ["二进制垃圾", "junk.bin", Buffer.from([0, 1, 2, 0x0a, 0xff, 0xfe])],
    ["只有空行", "blank.txt", Buffer.from("\n\r\n\n")],
  ];

  it("真日志行可用;清单行、空行、半截时间戳不可用", () => {
    expect(isUsableLogLine(HEAD)).toBe(true);
    expect(
      isUsableLogLine(
        "10/20/2026 19:59:13.400-4  ARENA_MATCH_START,1552,42,3v3,1",
      ),
    ).toBe(true);
    expect(isUsableLogLine("/corpus/a.txt.gz")).toBe(false);
    expect(isUsableLogLine("")).toBe(false);
    expect(isUsableLogLine("6/14/2026 01:52  ARENA_MATCH_START,1")).toBe(false);
  });

  it.each(cases)(
    "%s:readLogLines / forEachLogFileLine 抛 ERR_NO_LOG_LINES 并点名文件",
    (_n, name, bytes) => {
      const p = join(dir, name);
      writeFileSync(p, bytes);
      for (const read of [
        () => readLogLines(p),
        () => forEachLogFileLine(p, () => {}),
      ]) {
        let err: (Error & { code?: string }) | undefined;
        try {
          read();
        } catch (e) {
          err = e as Error & { code?: string };
        }
        expect(err?.code).toBe("ERR_NO_LOG_LINES");
        expect(err?.message).toContain(p);
      }
    },
  );

  it("只要有一行日志就照读,逐行与 split 一致(不改切分)", () => {
    const p = join(dir, "one.txt");
    const text = `junk\n${HEAD}\n\nmore junk`;
    writeFileSync(p, text);
    expect(readLogLines(p)).toEqual(text.split("\n"));
    expect(() => assertUsableLogLines(p, text.split("\n"))).not.toThrow();
    expect(() => assertUsableLogLines(p, ["a", "b"])).toThrow(
      /ERR_NO_LOG_LINES|no combat-log line/,
    );
  });

  it("readLogLinesOrReport:走同一条「读不了的日志」路径,点名、退出码 1", () => {
    const p = join(dir, "manifest.txt");
    writeFileSync(p, manifest);
    const r = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "-e",
        `import { readLogLinesOrReport } from ${JSON.stringify(join(__dirname, "../src/logFile.ts"))};\nconsole.log("lines", readLogLinesOrReport(${JSON.stringify(p)}).length);`,
      ],
      { encoding: "utf8", cwd: __dirname },
    );
    expect(r.stdout).toContain("lines 0");
    expect(r.stderr).toMatch(
      /\[unreadable log\] .*manifest\.txt: ERR_NO_LOG_LINES: no combat-log line/,
    );
    expect(r.stderr).toContain("1 log(s) could not be read");
    expect(r.status).toBe(1);
  });
});
