/**
 * The zh language gate over a corpus (GH #229 step 3, T383): every report
 * derive the UI calls, in zh, on each round of a manifest; each string holding
 * Chinese is read by `zhLatinRuns` (the predicate test/zhLatinGate.test.ts
 * holds the fixture rounds to). Prints the offending runs by place and shape.
 *
 *   npx tsx packages/desktop/scripts/zhLatinScan.ts <manifest> <out.json>
 *
 * Manifest entries resolve against the working directory; an entry that
 * cannot be read, or a manifest that yields no round, exits 1.
 * Probes serially; one node process.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { ensureAnalysisData } from "@gladlog/analysis";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { readLogLines, unreadableLog } from "@gladlog/parser/src/logFile";
import { readManifest } from "@gladlog/parser/src/logManifest";

import { deriveCcBreakDash } from "../src/renderer/src/report/derive/ccBreakDash";
import { deriveDeathRecaps } from "../src/renderer/src/report/derive/deathRecap";
import { deriveDispelDash } from "../src/renderer/src/report/derive/dispelDash";
import { deriveEventRows } from "../src/renderer/src/report/derive/eventsView";
import { deriveKeyMoments } from "../src/renderer/src/report/derive/keyMoments";
import { deriveMistakes } from "../src/renderer/src/report/derive/mistakes";
import { derivePressureLanes } from "../src/renderer/src/report/derive/pressureLanes";
import { deriveStatsTable } from "../src/renderer/src/report/derive/statsTable";
import type { ReportSource } from "../src/renderer/src/report/derive/types";
import { deriveVideoMoments } from "../src/renderer/src/report/derive/videoMoments";
import { zhScanFile } from "../test/support/zhReportStrings";

const DERIVES = {
  deriveMistakes,
  deriveDeathRecaps,
  deriveEventRows,
  deriveKeyMoments,
  deriveStatsTable,
  deriveVideoMoments,
  deriveCcBreakDash,
  deriveDispelDash,
  derivePressureLanes,
};

await ensureAnalysisData();
const [manifest, out] = process.argv.slice(2) as [string, string];
const files = readManifest(manifest)
  .map((s) => s.split(/\s+/)[0] ?? "")
  .filter((s) => s && !s.startsWith("#"));
const shapes = new Map<string, { n: number; sample: string }>();
let rounds = 0;
let total = 0;
/** Entries that could not be read: a scan over part of the manifest is no
 * scan of it (codex T383-1 #2). */
const failed: string[] = [];
/** Derives that threw on a round: a section never rendered is never read
 * (M8 review #10). */
const derivesFailed: string[] = [];
for (const f of files) {
  const parser = new GladLogParser();
  const items: GladMatch[] = [];
  parser.on("match", (m: GladMatch) => items.push(m));
  parser.on("shuffle", (s: { rounds: unknown[] }) =>
    items.push(...(s.rounds as GladMatch[])),
  );
  let textLines: string[];
  try {
    textLines = readLogLines(resolve(f));
  } catch (e) {
    failed.push(`${f}: ${(e as Error).message}`);
    unreadableLog(resolve(f), e);
    continue;
  }
  for (const line of textLines) parser.push(line);
  parser.end();
  const srcs = items.map(
    (m) => ({ ...m, rawLines: undefined }) as unknown as ReportSource,
  );
  rounds += srcs.length;
  const read = zhScanFile(f, srcs, DERIVES);
  derivesFailed.push(...read.threw);
  for (const { key, sample } of read.runs) {
    total++;
    const e = shapes.get(key) ?? { n: 0, sample };
    e.n++;
    shapes.set(key, e);
  }
}
const rows = [...shapes.entries()].sort((a, b) => b[1].n - a[1].n);
writeFileSync(
  out,
  JSON.stringify(
    { rounds, total, failed, derivesFailed, shapes: rows },
    null,
    1,
  ),
);
console.log(
  `rounds ${rounds}; offending runs ${total}; shapes ${rows.length}; unread entries ${failed.length}; derives that threw ${derivesFailed.length}`,
);
for (const f of failed.slice(0, 20)) console.error(`unread: ${f}`);
for (const f of derivesFailed.slice(0, 20)) console.error(`threw: ${f}`);
if (failed.length || derivesFailed.length || rounds === 0) process.exit(1);
