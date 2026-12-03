/**
 * Pipeline T477 part D (foreman 12-02, user's T451 ruling "Keep exit 1"): the
 * regen scans read every log through the shared reader, and a log they
 * cannot read is named (`unreadableLog`: `[unreadable log] <path>: <error>`,
 * outputs still written, exit 1), never skipped in silence. T451 moved the 8
 * scripts below onto it; this pins the shape so none of them (or a script
 * added to the list) goes back to a `catch { continue }` around its own
 * readFileSync + gunzipSync. The reader itself is tested in
 * `packages/parser/test/logFile.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/** every script `regen-115` runs over the archive manifests */
const REGEN_SCRIPTS = [
  "cdRecastFloorScan",
  "cdTriggerPriorScan",
  "behaviorPriorScan",
  "burstWindowScan",
  "syncWindowScan",
  "signalOutcomeProbe",
  "kickPriorityOutcomeProbe",
  "backlashDispelOutcomeProbe",
];

/** shared-reader calls that throw on an unreadable log: the caller reports */
const THROWING_READERS = new Set(["readLogLines", "forEachLogFileLine"]);
/** shared-reader calls that report the log themselves */
const REPORTING_READERS = new Set(["readLogLinesOrReport"]);
const RAW_READS = new Set([
  "readFileSync",
  "createReadStream",
  "openSync",
  "readLogBytes",
  "readLogFile",
]);
const DECOMPRESS = /^(gunzip|gunzipSync|createGunzip|inflate\w*|unzip\w*)$/;

const calleeName = (c: ts.CallExpression): string | undefined =>
  ts.isIdentifier(c.expression)
    ? c.expression.text
    : ts.isPropertyAccessExpression(c.expression)
      ? c.expression.name.text
      : undefined;

/** true when `n` lies in the block of a try whose catch calls
 * `unreadableLog(<arg>, …)` (the nearest such try) */
function reportedByCatch(
  n: ts.Node,
  arg: string | undefined,
  sf: ts.SourceFile,
): boolean {
  let p: ts.Node = n;
  while (p.parent) {
    const t = p.parent;
    if (ts.isTryStatement(t) && t.tryBlock === p && t.catchClause) {
      let found = false;
      const walk = (c: ts.Node): void => {
        if (
          ts.isCallExpression(c) &&
          calleeName(c) === "unreadableLog" &&
          c.arguments[0]?.getText(sf) === arg
        )
          found = true;
        ts.forEachChild(c, walk);
      };
      walk(t.catchClause.block);
      return found;
    }
    p = t;
  }
  return false;
}

/** the function `n` is in (its start), so a name is compared in its scope */
function scopeOf(n: ts.Node): number {
  for (let p = n.parent; p; p = p.parent)
    if (ts.isFunctionLike(p)) return p.getStart();
  return -1;
}

/** what is wrong with how `source` reads its logs; empty when nothing */
function logReaderViolations(source: string, name: string): string[] {
  const sf = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const where = (n: ts.Node) =>
    `${name}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const logArgs = new Set<string>();
  const rawReads: Array<{ arg: string; node: ts.Node }> = [];
  let readerCalls = 0;

  const visit = (n: ts.Node): void => {
    if (
      ts.isImportDeclaration(n) &&
      ts.isStringLiteral(n.moduleSpecifier) &&
      /^(node:)?zlib$/.test(n.moduleSpecifier.text)
    )
      out.push(
        `${where(n)}: imports zlib (a log is gunzipped by the shared reader)`,
      );
    if (ts.isCallExpression(n)) {
      const fn = calleeName(n);
      const arg0 = n.arguments[0]?.getText(sf);
      if (fn && DECOMPRESS.test(fn))
        out.push(
          `${where(n)}: ${fn}() (a log is gunzipped by the shared reader)`,
        );
      if (fn && REPORTING_READERS.has(fn)) readerCalls++;
      if (fn && THROWING_READERS.has(fn)) {
        readerCalls++;
        if (arg0) logArgs.add(`${scopeOf(n)} ${arg0}`);
        if (!reportedByCatch(n, arg0, sf))
          out.push(
            `${where(n)}: ${fn}(${arg0}) not in a try whose catch calls unreadableLog(${arg0}, …)`,
          );
      }
      if (fn && RAW_READS.has(fn) && arg0)
        rawReads.push({ arg: arg0, node: n });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (readerCalls === 0)
    out.push(`${name}: reads no log through the shared reader`);
  for (const r of rawReads)
    if (logArgs.has(`${scopeOf(r.node)} ${r.arg}`))
      out.push(`${where(r.node)}: reads the log ${r.arg} directly`);
  return out;
}

describe("regen 扫描读日志一律走共享读法(T477 D)", () => {
  it.each(REGEN_SCRIPTS)("%s:读不了的日志点名并退出 1,不静默跳过", (s) => {
    const path = join(__dirname, "../scripts", `${s}.ts`);
    expect(logReaderViolations(readFileSync(path, "utf8"), `${s}.ts`)).toEqual(
      [],
    );
  });

  it("检查本身:T451 之前的写法(catch { continue } + 自己 gunzip)被拦下", () => {
    const before = `
      import { readFileSync } from "fs";
      import { gunzipSync } from "zlib";
      for (const path of files) {
        let text: string;
        try {
          text = gunzipSync(readFileSync(path)).toString("utf8");
        } catch {
          continue;
        }
      }`;
    const v = logReaderViolations(before, "old.ts").join("\n");
    expect(v).toMatch(/imports zlib/);
    expect(v).toMatch(/gunzipSync\(\)/);
    expect(v).toMatch(/reads no log through the shared reader/);
  });

  it("检查本身:共享读法但 catch 不报、或另读一遍原文件,都拦下", () => {
    const silent = `
      for (const path of files) {
        try { lines = readLogLines(path); } catch { continue; }
        const raw = readFileSync(path);
      }`;
    expect(logReaderViolations(silent, "silent.ts")).toEqual([
      "silent.ts:3: readLogLines(path) not in a try whose catch calls unreadableLog(path, …)",
      "silent.ts:4: reads the log path directly",
    ]);
    const ok = `
      for (const path of files) {
        try { lines = readLogLines(path); } catch (e) { unreadableLog(path, e); continue; }
      }`;
    expect(logReaderViolations(ok, "ok.ts")).toEqual([]);
  });
});
