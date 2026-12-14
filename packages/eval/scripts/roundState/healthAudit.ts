/**
 * Explain missing health readings from the raw lines of a fact capture.
 * Usage: healthAudit.ts CAPTURES MANIFEST OUTPUT [PART] [PARTS] [RAW_ROUNDS] [--legacy-caps]
 * A text manifest lists source log paths. A JSON round manifest uses the
 * same path and opening-time columns as factCapture. In RAW_ROUNDS, N.gz
 * contains the Nth JSON manifest round as {start, lines}.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { INTERP_MAX_GAP_MS } from "@gladlog/analysis/src/utils/positionSampling";
import { makeHealthDeathReader, replayHpPercent } from "@gladlog/analysis/src/utils/roundState";
import {
  GladLogParser,
  parseLine,
  swingLandedTwins,
} from "@gladlog/parser";
import { laggingMaxHpCorrected } from "@gladlog/parser-compat";

import { readLogLines } from "../../src/corpus/logLines";
import { isMainScan } from "../verify/scan";
import type { FactCapture } from "./factCapture";

type HealthRow = {
  timestamp: number;
  lineIndex: number;
  hp: number;
  maxHp: number;
  correctedMax?: number;
};
type Delta = { timestamp: number; lineIndex: number; amount: number };
type RoundManifestRow = [unknown, unknown, string, unknown, unknown, number];
type RawRound = { start: number; lines: string[] };

const count = (counts: Record<string, number>, key: string) =>
  (counts[key] = (counts[key] ?? 0) + 1);
const byTimeAndLine = (a: Delta | HealthRow, b: Delta | HealthRow) =>
  a.timestamp - b.timestamp || a.lineIndex - b.lineIndex;

function readGzip<T>(file: string): T {
  return JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) as T;
}

export function auditHealthCapture(
  capture: FactCapture,
  lines: string[],
  legacyCaps = false,
) {
  const { start, end } = capture;
  if (capture.hash !== createHash("sha256").update(lines.join("\n")).digest("hex"))
    throw new Error("Different raw-line digest at " + start);

  const facts = capture.facts.filter(([lane]) => lane === "health");
  const hp = new Map<string, HealthRow[]>();
  const delta = new Map<string, Delta[]>();
  const life = new Map<string, {
    deaths: { timestamp: number; lineIndex: number }[];
    resurrected: { timestamp: number; lineIndex: number }[];
  }>();
  for (const [, key] of facts) {
    const id = key.split("@")[0];
    if (hp.has(id)) continue;
    hp.set(id, []);
    delta.set(id, []);
  }

  const rows = lines.flatMap((text, lineIndex) => {
    const row = parseLine(text);
    if (!row || row.timestamp < start || row.timestamp > end) return [];
    if (!row.advanced && !row.damage && !row.heal && row.eventName !== "UNIT_DIED" &&
        row.eventName !== "SPELL_RESURRECT")
      return [];
    return [{ ...row, lineIndex }];
  });
  const twins = new Set(swingLandedTwins(rows).values());
  for (const row of rows) {
    const { advanced, base, damage, heal, timestamp, lineIndex } = row;
    if (advanced)
      hp.get(advanced.actorGuid)?.push({
        timestamp,
        lineIndex,
        hp: advanced.hp,
        maxHp: advanced.maxHp,
      });
    if (!base || !hp.has(base.destGuid)) continue;
    const id = base.destGuid;
    const countedDamage = damage && !twins.has(row) &&
      (row.eventName !== "SWING_DAMAGE_LANDED" || damage.amount > 0);
    if (heal || countedDamage)
      delta.get(id)!.push({
        timestamp,
        lineIndex,
        amount: heal ? Math.abs(heal.effectiveAmount) : -Math.abs(damage!.effectiveAmount),
      });
    if ((row.eventName === "UNIT_DIED" && !row.unitDied?.unconscious) ||
        row.eventName === "SPELL_RESURRECT") {
      const events = life.get(id) ?? { deaths: [], resurrected: [] };
      const timeline = row.eventName === "UNIT_DIED" ? events.deaths : events.resurrected;
      timeline.push({ timestamp, lineIndex });
      life.set(id, events);
    }
  }
  for (const [id, samples] of hp) {
    samples.sort(byTimeAndLine);
    if (legacyCaps) {
      const corrected = laggingMaxHpCorrected(samples, delta.get(id)!.sort(byTimeAndLine));
      samples.forEach((sample, i) => { sample.correctedMax = corrected[i]; });
    }
  }

  const readDeath = new Map([...life].map(([id, { deaths, resurrected }]) => [
    id,
    makeHealthDeathReader(deaths, [
      ...resurrected,
      ...(hp.get(id) ?? []).filter((row) => Number.isFinite(row.hp) && row.hp > 0),
    ]),
  ]));
  const cursor = new Map<string, number>();
  const missing: Record<string, number> = {};
  const context: Record<string, number> = {};
  const examples: Record<string, {
    atMs: number;
    line: number | null;
    nextLine: number | null;
    ageMs: number | null;
    hp: number | null;
    maxHp: number | null;
  }> = {};
  let matched = 0;
  let deathObservations = 0;
  let disagreements = 0;
  let missedReadable = 0;

  for (const [, key, expected, actual] of facts) {
    const [id, rel] = key.split("@");
    const t = start + Number(rel);
    const samples = hp.get(id)!;
    let i = cursor.get(id) ?? 0;
    while (i < samples.length && samples[i].timestamp <= t) i++;
    cursor.set(id, i);
    const sample = samples[i - 1] as HealthRow | undefined;
    const next = samples[i] as HealthRow | undefined;
    const ageMs = sample ? t - sample.timestamp : null;
    const max = sample?.correctedMax ?? sample?.maxHp ?? NaN;
    const hpNow = sample?.hp ?? NaN;
    let cause: string | undefined;
    if (!sample) cause = next ? "before-first-sample" : "no-sample-entire-round";
    else if (ageMs! > INTERP_MAX_GAP_MS) cause = "stale";
    else if (!(max > 0)) cause = "nonpositive-cap";
    else if (!(hpNow >= 0)) cause = "negative-or-invalid-health";
    else if (hpNow > max) cause = "above-cap";

    const death = readDeath.get(id)?.(t);
    const value = cause
      ? death && !legacyCaps ? ["death", death.line, death.ms].join("|") : null
      : [sample!.lineIndex, sample!.timestamp, replayHpPercent(hpNow / max), max].join("|");
    if (actual !== null) {
      if (value === actual) {
        if (actual.startsWith("death|")) deathObservations++;
        else matched++;
      } else disagreements++;
      continue;
    }
    const reason = cause ?? "readable";
    count(missing, reason);
    if (expected !== "unknown" || value !== null) missedReadable++;
    if (cause === "stale") {
      count(context, death !== null && death !== undefined
        ? "stale-after-recorded-death" : "stale-before-recorded-death");
      count(context, next ? "stale-with-later-sample" : "stale-without-later-sample");
    }
    examples[reason] ??= {
      atMs: Number(rel),
      line: sample?.lineIndex ?? null,
      nextLine: next?.lineIndex ?? null,
      ageMs,
      hp: sample?.hp ?? null,
      maxHp: sample?.correctedMax ?? sample?.maxHp ?? null,
    };
  }
  return { start, matched, deathObservations, disagreements, missedReadable, missing, context, examples };
}

if (isMainScan(import.meta.url)) {
  const args = process.argv.slice(2);
  const legacyCaps = args.includes("--legacy-caps");
  const [captures, manifest, output, part = "0", parts = "1", rawDir] =
    args.filter((arg) => arg !== "--legacy-caps");
  const total = Number(parts);
  const index = Number(part);
  if (!captures || !manifest || !output || !Number.isSafeInteger(total) || total < 1 ||
      !Number.isSafeInteger(index) || index < 0 || index >= total)
    throw new Error("Expected CAPTURES MANIFEST OUTPUT [PART] [PARTS] [RAW_ROUNDS] [--legacy-caps]");

  const available = new Set(readdirSync(captures).filter((name) => /^\d+\.gz$/.test(name)));
  const results = new Map<number, ReturnType<typeof auditHealthCapture>>();
  const check = (start: number, lines: string[]) => {
    const name = start + ".gz";
    if (!available.has(name)) return;
    if (results.has(start)) throw new Error("Duplicate round " + start);
    results.set(start, auditHealthCapture(readGzip<FactCapture>(join(captures, name)), lines, legacyCaps));
  };

  const source = readFileSync(manifest, "utf8");
  const files = new Map<string, Set<number>>();
  if (manifest.endsWith(".json")) {
    const rounds = JSON.parse(source) as RoundManifestRow[];
    if (rawDir) {
      rounds.forEach((row, i) => {
        if (i % total !== index) return;
        const raw = readGzip<RawRound>(join(rawDir, i + 1 + ".gz"));
        if (raw.start !== row[5]) throw new Error("Manifest mismatch at row " + (i + 1));
        check(raw.start, raw.lines);
      });
    } else {
      for (const row of rounds) {
        if (!files.has(row[2])) files.set(row[2], new Set());
        files.get(row[2])!.add(row[5]);
      }
    }
  } else {
    if (rawDir) throw new Error("RAW_ROUNDS expects a JSON round manifest");
    for (const file of source.trim().split(/\r?\n/)) files.set(file, new Set());
  }

  for (const [i, [file, selected]] of Array.from(files).entries()) {
    if (i % total !== index) continue;
    const parser = new GladLogParser();
    const round = (match: { startTime: number; rawLines: string[] }) => {
      if (!selected.size || selected.has(match.startTime))
        check(match.startTime, match.rawLines);
    };
    parser.on("match", round);
    parser.on("shuffle", (shuffle) => shuffle.rounds.forEach(round));
    for (const line of readLogLines(file, { crlf: true })) parser.push(line);
    parser.end();
  }
  if (!results.size) throw new Error("No matching rounds");
  writeFileSync(output, JSON.stringify([...results.values()]));
}
