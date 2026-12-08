import { spawnSync } from "node:child_process";
import {
  linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, expect, it } from "vitest";

const script = fileURLToPath(new URL("../scripts/replay-log.mjs", import.meta.url));
let dir: string;
let source: string;
let dest: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gladlog-replay-"));
  source = join(dir, "source");
  dest = join(dir, "dest");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function replay(chunk: string, interval = "0") {
  return spawnSync(process.execPath, [
    script, "--source", source, "--dest", dest, "--chunk", chunk, "--interval", interval,
  ], { timeout: 5000, encoding: "utf8" });
}

it.each(["0", "-1", "oops", "0.5"])("无效批大小 %s 保留已有目标文件", (chunk) => {
  writeFileSync(source, "a\nb\n");
  writeFileSync(dest, "existing");
  expect(replay(chunk).status).toBe(1);
  expect(readFileSync(dest, "utf8")).toBe("existing");
});

it.each(["", "   "])("空白间隔保留已有目标文件 %#", (interval) => {
  writeFileSync(source, "a");
  writeFileSync(dest, "existing");
  expect(replay("1", interval).status).toBe(1);
  expect(readFileSync(dest, "utf8")).toBe("existing");
});

it.each(["", "a\r\nb\n", "x".repeat(65535) + "中\n\nend"])(
  "分块回放保留原始行和末尾换行 %#", (input) => {
    writeFileSync(source, input);
    expect(replay("2").status).toBe(0);
    expect(readFileSync(dest, "utf8")).toBe(input + "\n");
  },
);

it("输入和输出指向同一文件时保留源日志", () => {
  writeFileSync(source, "original");
  linkSync(source, dest);
  expect(replay("1").status).toBe(1);
  expect(readFileSync(source, "utf8")).toBe("original");
});
