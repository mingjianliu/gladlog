/**
 * GH #228: acceptanceCapture reads archived logs line by line off the Buffer
 * instead of one whole-file string (V8's string limit is 536,870,888 chars;
 * one wide 12.1.x log decompresses to 569,766,147 bytes). These pin that the
 * new walk is the old `text.split("\n")` exactly, and that the raw-streams
 * file pass built line by line is the one built from the text.
 */
import {
  parseRawStreamsAbsolute,
  rawStreamsAbsoluteCollector,
} from "@gladlog/analysis/src/utils/rawStreams";
import { mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it, vi } from "vitest";
import { gzipSync } from "zlib";

import { roundRawStreams } from "../src/corpus/appCandidates";
import {
  forEachLogLine,
  forEachLogLineOf,
  logTag,
  rawLogFiles,
  readLogBytes,
  readLogForScan,
  scanReadProblem,
  unusableLogProblem,
} from "../src/corpus/logLines";

const GUID = "Player-57-0E0CB0B6";
const castSuccess = (ts: string, mana: number) =>
  `7/19/2026 ${ts}-4  SPELL_CAST_SUCCESS,${GUID},"Minilay-Illidan-US",0x511,0x80000000,0000000000000000,nil,0x80000000,0x80000000,20473,"神圣震击",0x2,${GUID},0000000000000000,612340,612340,3012,2896,2605,2385,0,0,0,${mana},20000,0,1278.80,1721.48,0,4.8195,298`;
const castFailed = (ts: string, reason: string) =>
  `7/19/2026 ${ts}-4  SPELL_CAST_FAILED,${GUID},"Minilay-Illidan-US",0x10511,0x80000000,0000000000000000,nil,0x80000000,0x80000000,20473,"神圣震击",0x2,"${reason}"`;
const BASE_MS = Date.UTC(2026, 6, 19, 8, 10, 46, 833);

function linesOf(buf: Buffer): string[] {
  const out: string[] = [];
  forEachLogLine(buf, (l) => out.push(l));
  return out;
}

const LOG = [
  castFailed("04:10:47.150", "尚未恢复"),
  castSuccess("04:10:47.267", 10000),
  "not a combat log line — 中文 and ü",
  castFailed("04:10:47.612", "法力值不足") + "\r",
  castSuccess("04:10:47.900", 8000) + "\r",
].join("\n");

describe("forEachLogLine (GH #228)", () => {
  it.each([
    ["empty", ""],
    ["one line, no newline", "abc"],
    ["closing newline", "a\nb\n"],
    ["only newlines", "\n\n"],
    ["CRLF + multi-byte", "﻿ä\r\n中文\r\n😀"],
    ["a log", LOG],
  ])("%s: same lines as toString().split", (_name, text) => {
    const buf = Buffer.from(text, "utf8");
    expect(linesOf(buf)).toEqual(buf.toString("utf8").split("\n"));
  });

  it("invalid UTF-8 cut by a newline decodes the same way", () => {
    const buf = Buffer.from([0x61, 0xe4, 0xb8, 0x0a, 0xad, 0x62, 0xff]);
    expect(linesOf(buf)).toEqual(buf.toString("utf8").split("\n"));
  });
});

describe("readLogBytes (GH #228)", () => {
  it("gunzips .gz, reads anything else as is", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-loglines-"));
    writeFileSync(join(dir, "a.txt.gz"), gzipSync(Buffer.from(LOG)));
    writeFileSync(join(dir, "b.txt"), LOG);
    expect(readLogBytes(join(dir, "a.txt.gz")).toString("utf8")).toBe(LOG);
    expect(readLogBytes(join(dir, "b.txt")).toString("utf8")).toBe(LOG);
    expect(() => readLogBytes(join(dir, "missing.gz"))).toThrow();
  });
});

describe("rawStreamsAbsoluteCollector (GH #228)", () => {
  it.each([
    ["empty", ""],
    ["one newline", "\n"],
    ["a log", LOG],
    ["a log with closing newline", LOG + "\n"],
  ])("%s: same pass as parseRawStreamsAbsolute(text)", (_name, text) => {
    const c = rawStreamsAbsoluteCollector();
    forEachLogLine(Buffer.from(text, "utf8"), (l) => c.push(l));
    expect(c.result()).toEqual(parseRawStreamsAbsolute(text));
  });

  it("the log's pass carries its samples (not vacuous)", () => {
    const c = rawStreamsAbsoluteCollector();
    forEachLogLine(Buffer.from(LOG), (l) => c.push(l));
    const r = c.result();
    expect(r.available).toBe(true);
    expect(r.mana).toHaveLength(2);
    expect(r.failed.map((f) => f.reason)).toEqual(["尚未恢复", "法力值不足"]);
  });

  it("roundRawStreams: the pre-made pass gives the round the text gives", () => {
    const combat = { startTime: BASE_MS, endTime: BASE_MS + 30_000 } as never;
    const fromText = roundRawStreams(combat, LOG);
    const c = rawStreamsAbsoluteCollector();
    forEachLogLine(Buffer.from(LOG), (l) => c.push(l));
    const fromPass = roundRawStreams(combat, c.result());
    expect(fromPass).toEqual(fromText);
    expect(fromPass!.castFailed).toHaveLength(2);
  });
});

// 第 0 波(2026-12-02 轮,tk-L3 复盘):auraSplitScan 把 gzip 输入当文本读,一轮都没解析出来,却印了「SPLIT 0」
describe("原始日志扫描的输入:gzip 按魔数认,读不到东西就报错", () => {
  const dir = mkdtempSync(join(tmpdir(), "rawlog-"));
  const plain = join(dir, "lib", "m1", "raw.txt");
  const gz = join(dir, "arch", "a.txt.gz");
  const gzNoSuffix = join(dir, "arch", "renamed.log");
  const manifest = join(dir, "m.txt");
  mkdirSync(join(dir, "lib", "m1"), { recursive: true });
  mkdirSync(join(dir, "arch"));
  writeFileSync(plain, LOG);
  writeFileSync(gz, gzipSync(Buffer.from(LOG)));
  writeFileSync(gzNoSuffix, gzipSync(Buffer.from(LOG)));
  writeFileSync(manifest, `${gz}\n${plain}\n`);

  it("readLogBytes 认 gzip 魔数,不看后缀", () => {
    expect(readLogBytes(gzNoSuffix).toString("utf8")).toBe(LOG);
    expect(readLogBytes(plain).toString("utf8")).toBe(LOG);
  });

  it("rawLogFiles:目录找 raw.txt 和 .gz,manifest 逐行展开,其余文件原样", () => {
    expect(rawLogFiles(join(dir, "lib"))).toEqual([plain]);
    expect(rawLogFiles(join(dir, "arch"))).toEqual([gz]);
    expect(rawLogFiles(manifest)).toEqual([gz, plain]);
    expect(rawLogFiles(gzNoSuffix)).toEqual([gzNoSuffix]);
    expect(rawLogFiles(plain)).toEqual([plain]);
  });

  it("首行路径带逗号的 manifest 照样展开(codex 85-gladlog-99-T422-1 #2)", () => {
    const comma = join(dir, "arch", "west,1.txt.gz");
    writeFileSync(comma, gzipSync(Buffer.from(LOG)));
    const m2 = join(dir, "m2.txt");
    writeFileSync(m2, `${comma}\n${plain}\n`);
    expect(rawLogFiles(m2)).toEqual([comma, plain]);
  });

  it("forEachLogLineOf:文本和字节逐行一致", () => {
    const a: string[] = [];
    const b: string[] = [];
    forEachLogLineOf(LOG, (l) => a.push(l));
    forEachLogLineOf(Buffer.from(LOG), (l) => b.push(l));
    expect(b).toEqual(a);
    expect(a).toHaveLength(5);
  });

  it("logTag:库里的 raw.txt 取对局 id,档案取文件名", () => {
    expect(logTag(plain)).toBe("m1");
    expect(logTag(gz)).toBe("a.txt.gz");
  });

  it("scanReadProblem:没文件、解析出 0 轮都不算测量", () => {
    expect(scanReadProblem(0, 0)).toMatch(/no input files/);
    expect(scanReadProblem(3, 0)).toMatch(/0 rounds parsed/);
    expect(scanReadProblem(3, 1)).toBeUndefined();
  });

  it("没有一行可用的文件不算日志:空文件、manifest 文字都点名(codex 85-tk-L2-T451-rb #1)", () => {
    expect(unusableLogProblem("x", Buffer.from(LOG))).toBeUndefined();
    expect(unusableLogProblem("e.txt", Buffer.alloc(0))).toMatch(
      /no combat-log line in 1 line\(s\) of e\.txt/,
    );
    expect(
      unusableLogProblem("m.txt", Buffer.from(`${gz}\n${plain}\n`)),
    ).toMatch(/no combat-log line in 3 line\(s\) of m\.txt/);
  });

  it("变异:好文件旁边混一个空文件,扫描照样以 2 退出,不靠别的文件的轮次过关", () => {
    const empty = join(dir, "empty.txt");
    writeFileSync(empty, "");
    const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(readLogForScan("t", plain).length).toBeGreaterThan(0);
      expect(() => readLogForScan("t", empty)).toThrow("exit 2");
      expect(err).toHaveBeenCalledWith(
        expect.stringMatching(
          /^t: cannot read .*empty\.txt: no combat-log line/,
        ),
      );
    } finally {
      exit.mockRestore();
      err.mockRestore();
    }
  });
});
