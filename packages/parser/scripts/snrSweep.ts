import * as fs from "node:fs";
import * as path from "node:path";

import { parseLine } from "../src/l1/parseLine";
import { forEachLogFileLine, unreadableLog } from "../src/logFile";

interface FailureSample {
  file: string;
  line: number;
  content: string;
}

function collectFiles(paths: string[]): string[] {
  const files: string[] = [];
  for (const p of paths) {
    if (!fs.existsSync(p)) {
      continue;
    }
    const stat = fs.statSync(p);
    if (stat.isFile()) {
      files.push(path.resolve(p));
    } else if (stat.isDirectory()) {
      const recurse = (dir: string) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            recurse(fullPath);
          } else if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase();
            if (ext === ".log" || ext === ".txt") {
              files.push(path.resolve(fullPath));
            }
          }
        }
      };
      recurse(p);
    }
  }
  return files;
}

async function main() {
  const args = process.argv.slice(2);
  let outPath: string | null = null;
  const inputPaths: string[] = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out") {
      if (i + 1 < args.length) {
        outPath = args[i + 1]!;
        i++;
      }
    } else {
      inputPaths.push(args[i]!);
    }
  }

  if (inputPaths.length === 0) {
    console.error("Usage: tsx scripts/snrSweep.ts <日志目录或文件...> [--out <json路径>]");
    process.exit(1);
  }

  const files = collectFiles(inputPaths);

  let linesTotal = 0;
  let nonEmpty = 0;
  let typedOk = 0;
  let genericOk = 0;
  let failed = 0;
  const knownEventCounts: Record<string, number> = {};
  const unknownEventCounts: Record<string, number> = {};
  const failures: FailureSample[] = [];

  for (const filePath of files) {
    // a file's counts join the totals only when it reads to the end
    // (pipeline T477: the shared reader gunzips a .gz by name or magic, and
    // names a file it cannot read, or one with no combat-log line, instead of
    // counting a gzip's bytes as failed lines)
    const one = {
      lines: 0,
      nonEmpty: 0,
      typedOk: 0,
      genericOk: 0,
      failed: 0,
      known: {} as Record<string, number>,
      unknown: {} as Record<string, number>,
      failures: [] as FailureSample[],
    };
    let lastEmpty = false;
    try {
      forEachLogFileLine(
        filePath,
        (line) => {
          one.lines++;
          lastEmpty = line === "";
          if (line.trim() === "") return;
          one.nonEmpty++;

          const parsed = parseLine(line);
          if (parsed === null) {
            one.failed++;
            if (one.failures.length < 20)
              one.failures.push({
                file: filePath,
                line: one.lines,
                content: line.slice(0, 120),
              });
          } else {
            const eventName = parsed.eventName || "UNKNOWN";
            if (parsed.known === false) {
              one.genericOk++;
              one.unknown[eventName] = (one.unknown[eventName] || 0) + 1;
            } else {
              one.typedOk++;
              one.known[eventName] = (one.known[eventName] || 0) + 1;
            }
          }
        },
        { crlf: true },
      );
    } catch (e) {
      unreadableLog(filePath, e);
      continue;
    }
    // readline gave no line after a closing newline; the split does
    if (lastEmpty) one.lines--;
    linesTotal += one.lines;
    nonEmpty += one.nonEmpty;
    typedOk += one.typedOk;
    genericOk += one.genericOk;
    failed += one.failed;
    for (const [k, v] of Object.entries(one.known))
      knownEventCounts[k] = (knownEventCounts[k] || 0) + v;
    for (const [k, v] of Object.entries(one.unknown))
      unknownEventCounts[k] = (unknownEventCounts[k] || 0) + v;
    failures.push(...one.failures);

    process.stderr.write(`Processed ${filePath}\n`);
  }

  const topKnownEvents = Object.fromEntries(
    Object.entries(knownEventCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 50)
  );

  const topUnknownEvents = Object.fromEntries(
    Object.entries(unknownEventCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 50)
  );

  const typedRate = nonEmpty > 0 ? (typedOk + genericOk) / nonEmpty : 0;
  const outputJson = {
    files: files.length,
    linesTotal,
    nonEmpty,
    typedOk,
    genericOk,
    failed,
    typedRate,
    topKnownEvents,
    topUnknownEvents,
    failureSamples: failures.slice(0, 100),
  };

  if (outPath) {
    const absoluteOutPath = path.resolve(outPath);
    fs.mkdirSync(path.dirname(absoluteOutPath), { recursive: true });
    fs.writeFileSync(absoluteOutPath, JSON.stringify(outputJson, null, 2), "utf-8");
  }

  const ratePercent = (typedRate * 100).toFixed(4);
  console.log(
    `SNR files=${files.length} nonEmpty=${nonEmpty} typedOk=${typedOk} genericOk=${genericOk} failed=${failed} rate=${ratePercent}%`
  );
}

main().catch((err) => {
  console.error("Unhandled error:", err);
  process.exit(1);
});
