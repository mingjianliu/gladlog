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
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";

import { ensureAnalysisData } from "@gladlog/analysis";
import { GladLogParser, type GladMatch } from "@gladlog/parser";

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
import { zhLatinRuns } from "../src/shared/i18n/zhLatinRuns";
import { zhReportStrings, zhRunNames } from "../test/support/zhReportStrings";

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
const files = readFileSync(manifest, "utf8")
  .split("\n")
  .map((s) => s.trim().split(/\s+/)[0] ?? "")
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
  let text: string;
  try {
    const raw = readFileSync(resolve(f));
    text = (f.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8");
  } catch (e) {
    failed.push(`${f}: ${(e as Error).message}`);
    continue;
  }
  for (const line of text.split("\n")) parser.push(line);
  parser.end();
  for (const m of items) {
    const src = { ...m, rawLines: undefined } as unknown as ReportSource;
    rounds++;
    const names = zhRunNames(src, DERIVES);
    const read = zhReportStrings(src, DERIVES);
    for (const x of read.failed)
      derivesFailed.push(`${f} round ${rounds} ${x.derive}: ${x.error}`);
    for (const [where, s] of read.strings)
      for (const run of zhLatinRuns(s, names)) {
        total++;
        const key = `${where} | ${run.replace(/\d+(\.\d+)?/g, "#")}`;
        const e = shapes.get(key) ?? { n: 0, sample: s.slice(0, 220) };
        e.n++;
        shapes.set(key, e);
      }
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
