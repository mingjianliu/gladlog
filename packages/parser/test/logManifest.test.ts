/**
 * Pipeline T452 (retro #1): a manifest is read through `src/logManifest.ts`,
 * which returns the old `.split("\n").map((s) => s.trim()).filter(Boolean)`
 * entries and refuses, naming the file, what that chain turned into a list:
 * a gzip, a log handed over as its manifest, a file with no entry.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { readManifest } from "../src/logManifest";

const dir = mkdtempSync(join(tmpdir(), "gl-manifest-"));
const put = (name: string, bytes: string | Buffer): string => {
  const p = join(dir, name);
  writeFileSync(p, bytes);
  return p;
};
const codeOf = (f: () => unknown): string | undefined => {
  try {
    f();
  } catch (e) {
    expect((e as Error).message).toContain(dir);
    return (e as { code?: string }).code;
  }
  return undefined;
};

describe("清单的读法(T452)", () => {
  it.each([
    ["普通", "/a/x.txt.gz\n/a/y.txt\n"],
    ["CRLF、首尾空白、空行", " /a/x.txt.gz\r\n\r\n\t/a/y.txt  \n\n"],
    ["相对路径、没有结尾换行", "x.txt.gz\nsub/y.txt"],
  ])("%s:条目与旧的 split/trim/filter 链一致", (_n, text) => {
    expect(readManifest(put(`m-${_n}.txt`, text))).toEqual(
      text
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
    );
  });

  it("gzip 的清单:ERR_GZIP_MANIFEST,不当文本切", () => {
    expect(
      codeOf(() =>
        readManifest(put("m.txt.gz", gzipSync(Buffer.from("/a/x.txt.gz\n")))),
      ),
    ).toBe("ERR_GZIP_MANIFEST");
  });

  it("空清单 / 只有空白:ERR_EMPTY_MANIFEST", () => {
    expect(codeOf(() => readManifest(put("e.txt", "")))).toBe(
      "ERR_EMPTY_MANIFEST",
    );
    expect(codeOf(() => readManifest(put("w.txt", "\n \r\n\t\n")))).toBe(
      "ERR_EMPTY_MANIFEST",
    );
  });

  it("把日志当清单传进来:ERR_LOG_AS_MANIFEST", () => {
    expect(
      codeOf(() =>
        readManifest(
          put(
            "log.txt",
            "10/20/2026 19:59:13.400-4  ARENA_MATCH_START,1552,42,3v3,1\n10/20/2026 19:59:13.401-4  ARENA_MATCH_END,0,30,1500,1500\n",
          ),
        ),
      ),
    ).toBe("ERR_LOG_AS_MANIFEST");
  });

  it("不存在的清单:照 readFileSync 抛 ENOENT", () => {
    expect(() => readManifest(join(dir, "missing.txt"))).toThrow(/ENOENT/);
  });
});
