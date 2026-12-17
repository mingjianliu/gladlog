/**
 * profilePipeline.ts — where does a corpus scan's wall clock go? Runs the
 * product pipeline the way `acceptanceCapture.ts` runs it (same helpers: one
 * parse per file, one `toLegacyMatch` per round, `roundRawStreams`, the
 * candidate menu as the app builds it, `buildMatchContext` per friendly
 * owner) and times each phase. Nothing is written; the output is a table.
 *
 * Why it exists (2026-10-17): the reference-table regenerations take 1–7 h
 * each, and the guess "it is the analysis" was wrong once already — on the
 * real-match fixture a whole owner costs ~0.2 s (`698fc58`). This measures
 * instead of guessing. Run it on a slice before optimising anything, and
 * with `--cpu-prof` underneath when a phase needs a function-level answer:
 *
 *   npx tsx packages/eval/scripts/profilePipeline.ts \
 *     --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-2026-08-28-newseason.txt \
 *     --every 300 [--archive-dir <dir>] [--no-raw-streams]
 *   npx tsx packages/eval/scripts/profilePipeline.ts <raw.txt | dir>...
 *
 *   node --cpu-prof --cpu-prof-dir=/tmp/prof --import tsx \
 *     packages/eval/scripts/profilePipeline.ts --manifest … --every 300
 *
 * Phases: read (readFile + gunzip), parse (GladLogParser push + end),
 * legacy (toLegacyMatch per round), rawStreams (roundRawStreams per round —
 * it re-reads the whole file's text for every round of a Solo Shuffle),
 * candidates and context (per owner). The per-phase sums are the numbers to
 * compare; `other` is the wall clock none of them account for.
 *
 * The timing core (`profileText`) is exported for
 * test/profilePipeline.test.ts; only the `process.argv` guard at the bottom
 * runs the CLI.
 */
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

import { ensureAnalysisData } from "@gladlog/analysis";
import { buildMatchContext } from "@gladlog/analysis/src/context/buildMatchContext";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";

import {
  candidatesAsTheAppRuns,
  roundRawStreams,
} from "../src/corpus/appCandidates";
import { rawStreamsOfLines, readLogLines, readManifest, unreadableLog } from "../src/corpus/logLines";
import { splitTeams } from "../src/explore/storeAccess";

export const PHASES = [
  "read",
  "parse",
  "legacy",
  "rawStreams",
  "candidates",
  "context",
] as const;
export type Phase = (typeof PHASES)[number];

export interface ProfileTally {
  files: number;
  rounds: number;
  owners: number;
  /** Raw text characters read. */
  chars: number;
  candidates: number;
  contextChars: number;
  ms: Record<Phase, number>;
  cpuMs: Record<Phase, number>;
  peakRssBytes: number;
  wallMs: number;
}

export const newProfileTally = (): ProfileTally => ({
  files: 0,
  rounds: 0,
  owners: 0,
  chars: 0,
  candidates: 0,
  contextChars: 0,
  ms: Object.fromEntries(PHASES.map((p) => [p, 0])) as Record<Phase, number>,
  cpuMs: Object.fromEntries(PHASES.map((p) => [p, 0])) as Record<Phase, number>,
  peakRssBytes: 0,
  wallMs: 0,
});

export function addProfileTally(into: ProfileTally, t: ProfileTally): void {
  into.files += t.files;
  into.rounds += t.rounds;
  into.owners += t.owners;
  into.chars += t.chars;
  into.candidates += t.candidates;
  into.contextChars += t.contextChars;
  for (const p of PHASES) into.ms[p] += t.ms[p];
  for (const p of PHASES) into.cpuMs[p] += t.cpuMs[p];
  into.peakRssBytes = Math.max(into.peakRssBytes, t.peakRssBytes);
  into.wallMs += t.wallMs;
}

// Process CPU includes GC and worker threads. RSS is a sampled process
// high-water mark, not memory attributable to an individual phase.
function stopWatch(t: ProfileTally, now: () => number) {
  const cpu = process.cpuUsage();
  const start = now();
  return (phase: Phase) => {
    const elapsed = process.cpuUsage(cpu);
    t.ms[phase] += now() - start;
    t.cpuMs[phase] += (elapsed.user + elapsed.system) / 1000;
    t.peakRssBytes = Math.max(t.peakRssBytes, process.memoryUsage.rss());
  };
}

/** One file's text through the pipeline, as acceptanceCapture runs it.
 * `rawStreams: false` = the `--no-raw-streams` arm. */
export function profileText(
  text: string | readonly string[],
  opts: { rawStreams?: boolean; now?: () => number } = {},
): ProfileTally {
  const now = opts.now ?? (() => performance.now());
  const useRaw = opts.rawStreams ?? true;
  const t = newProfileTally();
  const wall0 = now();
  t.files = 1;
  // lines (`readLogLines`, pipeline T451): the text's length is theirs plus
  // the newlines between them
  t.chars =
    typeof text === "string"
      ? text.length
      : text.reduce((n, l) => n + l.length, 0) + Math.max(0, text.length - 1);
  const raw = () =>
    typeof text === "string" ? text : rawStreamsOfLines(text);

  let stop = stopWatch(t, now);
  const parser = new GladLogParser();
  const items: GladMatch[] = [];
  parser.on("match", (m) => items.push(m));
  parser.on("shuffle", (s) => items.push(...(s.rounds as never[])));
  for (const line of typeof text === "string" ? text.split("\n") : text)
    parser.push(line);
  parser.end();
  stop("parse");

  for (const m of items) {
    stop = stopWatch(t, now);
    let legacy: ReturnType<typeof toLegacyMatch>;
    try {
      legacy = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
    } catch {
      stop("legacy");
      continue;
    }
    stop("legacy");
    t.rounds++;

    stop = stopWatch(t, now);
    const streams = roundRawStreams(legacy, useRaw ? raw() : null);
    stop("rawStreams");

    const { friends, enemies } = splitTeams(legacy);
    for (const owner of friends) {
      t.owners++;
      stop = stopWatch(t, now);
      // the cached streams again — same call the capture makes, no re-parse
      const cands = candidatesAsTheAppRuns(legacy, owner.id, useRaw ? raw() : null);
      stop("candidates");
      t.candidates += cands.length;
      stop = stopWatch(t, now);
      const ctx = buildMatchContext(legacy, friends, enemies, {
        owner,
        rawStreams: streams,
      });
      stop("context");
      t.contextChars += ctx.length;
    }
  }
  t.wallMs = now() - wall0;
  return t;
}

/** The report: per-phase totals, their share of the wall clock, and the
 * per-round / per-owner means. */
export function formatProfile(t: ProfileTally): string[] {
  const wall = t.wallMs + t.ms.read;
  const accounted = PHASES.reduce((n, p) => n + t.ms[p], 0);
  const pct = (ms: number) => (wall > 0 ? (100 * ms) / wall : 0);
  const lines = [
    `files=${t.files} rounds=${t.rounds} owners=${t.owners} raw=${(t.chars / 1e6).toFixed(1)} MB chars candidates=${t.candidates} context=${(t.contextChars / 1e6).toFixed(2)} M chars`,
    `wall ${(wall / 1000).toFixed(1)} s`,
  ];
  for (const p of PHASES)
    lines.push(
      `  ${p.padEnd(11)} ${(t.ms[p] / 1000).toFixed(2).padStart(9)} s  ${pct(t.ms[p]).toFixed(1).padStart(5)} %`,
    );
  lines.push(
    `  ${"other".padEnd(11)} ${((wall - accounted) / 1000).toFixed(2).padStart(9)} s  ${pct(wall - accounted).toFixed(1).padStart(5)} %`,
  );
  if (t.rounds > 0)
    lines.push(
      `per round: parse+legacy ${((t.ms.parse + t.ms.legacy) / t.rounds).toFixed(0)} ms, rawStreams ${(t.ms.rawStreams / t.rounds).toFixed(0)} ms`,
    );
  if (t.owners > 0)
    lines.push(
      `per owner: candidates ${(t.ms.candidates / t.owners).toFixed(0)} ms, context ${(t.ms.context / t.owners).toFixed(0)} ms`,
    );
  return lines;
}

function rawFiles(arg: string): string[] {
  if (!statSync(arg).isDirectory()) return [arg];
  const out: string[] = [];
  for (const entry of readdirSync(arg).sort()) {
    const p = path.join(arg, entry);
    if (statSync(p).isDirectory()) out.push(...rawFiles(p));
    else if (entry === "raw.txt" || entry.endsWith(".txt.gz")) out.push(p);
  }
  return out;
}

function parseArgs() {
  const a = process.argv.slice(2);
  const out = {
    manifest: "",
    every: 1,
    archiveDir: "",
    rawStreams: true,
    json: false,
    paths: [] as string[],
  };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--manifest") out.manifest = a[++i] ?? "";
    else if (a[i] === "--every") out.every = Number(a[++i]);
    else if (a[i] === "--archive-dir") out.archiveDir = a[++i] ?? "";
    else if (a[i] === "--no-raw-streams") out.rawStreams = false;
    else if (a[i] === "--json") out.json = true;
    else out.paths.push(a[i]!);
  }
  if (
    (!out.manifest && out.paths.length === 0) ||
    !Number.isFinite(out.every) ||
    out.every < 1
  ) {
    console.error(
      "usage: profilePipeline.ts (--manifest <path> [--every N] [--archive-dir <dir>] | <raw.txt | dir>...) [--no-raw-streams] [--json]",
    );
    process.exit(2);
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs();
  await ensureAnalysisData();
  const files = args.manifest
    ? readManifest(args.manifest)
        .filter((_, i) => i % args.every === 0)
        .map((f) =>
          f.startsWith("/") || !args.archiveDir
            ? f
            : path.resolve(args.archiveDir, f),
        )
    : args.paths.flatMap(rawFiles);

  const total = newProfileTally();
  let unread = 0;
  for (const f of files) {
    const stop = stopWatch(total, () => performance.now());
    let textLines: string[];
    try {
      textLines = readLogLines(f);
    } catch (e) {
      unread++;
      unreadableLog(f, e);
      continue;
    }
    stop("read");
    addProfileTally(
      total,
      profileText(textLines, { rawStreams: args.rawStreams }),
    );
  }
  if (args.json) {
    console.log(JSON.stringify({ ...total, unread, rawStreams: args.rawStreams }));
    process.exitCode = unread || total.files === 0 || !total.rounds ? 1 : 0;
    return;
  }
  for (const line of formatProfile(total)) console.log(line);
  // a scan that read nothing is not a measurement (verification.md)
  if (unread > 0) console.log(`UNREAD ${unread} of ${files.length} files`);
  process.exit(total.files === 0 ? 1 : 0);
}

if (process.argv[1]?.includes("profilePipeline")) void main();
