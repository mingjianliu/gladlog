import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isTag(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
}

function readJson(text: string, location: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Invalid JSON in ${location}`);
  }
}

type Check = {
  id: string;
  before: number;
  after: number;
} & ({ text: string } | { candidate: JsonObject });

interface ReplayCase {
  tag: string;
  roundStartMs: number;
  owner: string;
  checks: Check[];
}

function parseManifest(source: unknown): ReplayCase[] {
  if (
    !isObject(source) ||
    source.version !== 1 ||
    !Array.isArray(source.cases) ||
    source.cases.length === 0
  ) {
    throw new Error("Manifest requires version 1 and a nonempty cases array");
  }
  const tags = new Set<string>();
  return source.cases.map((item: unknown, index: number) => {
    if (
      !isObject(item) ||
      !isTag(item.tag) ||
      !isCount(item.roundStartMs) ||
      item.roundStartMs === 0 ||
      !isName(item.owner) ||
      !Array.isArray(item.checks) ||
      item.checks.length === 0
    ) {
      throw new Error(`Invalid manifest case at index ${index}`);
    }
    const { tag, owner, roundStartMs } = item;
    if (tags.has(tag)) throw new Error(`Duplicate manifest tag ${tag}`);
    tags.add(tag);
    const ids = new Set<string>();
    const checks = item.checks.map((input: unknown, checkIndex: number) => {
      if (
        !isObject(input) ||
        !isName(input.id) ||
        !isCount(input.before) ||
        !isCount(input.after)
      ) {
        throw new Error(`Invalid check at index ${checkIndex} for ${tag}`);
      }
      const { id, before, after } = input;
      if (ids.has(id)) throw new Error(`Duplicate check id ${id} for ${tag}`);
      ids.add(id);
      if (
        isName(input.text) &&
        !/[\r\n]/.test(input.text) &&
        !Object.hasOwn(input, "candidate")
      ) {
        return { id, before, after, text: input.text };
      }
      if (
        !Object.hasOwn(input, "text") &&
        isObject(input.candidate)
      ) {
        return { id, before, after, candidate: input.candidate };
      }
      throw new Error(`Check ${tag}/${id} requires exactly one text or candidate selector`);
    });
    return { tag, owner, roundStartMs, checks };
  });
}

interface ReplayRecord {
  origin: number;
  current: number;
  owner: string;
  candidates: number;
}

function readIndex(directory: string, side: string): Map<string, ReplayRecord> {
  const rows = new Map<string, ReplayRecord>();
  const lines = readFileSync(join(directory, "run.log"), "utf8").split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const location = `${side} run.log:${index + 1}`;
    const value = readJson(line, location);
    if (
      !isObject(value) ||
      !isTag(value.tag) ||
      !isCount(value.origin) ||
      !isCount(value.current) ||
      !isName(value.owner) ||
      !isCount(value.candidates)
    ) {
      throw new Error(`Invalid replay identity or candidate count in ${location}`);
    }
    if (rows.has(value.tag)) throw new Error(`Duplicate ${side} tag ${value.tag}`);
    const { origin, current, owner, candidates } = value;
    rows.set(value.tag, { origin, current, owner, candidates });
  }
  return rows;
}

function readReplay(
  directory: string,
  side: string,
  rows: ReadonlyMap<string, ReplayRecord>,
  { tag, roundStartMs, owner }: ReplayCase,
) {
  const record = rows.get(tag);
  if (!record) throw new Error(`Missing ${side} replay for ${tag}`);
  if (
    record.origin !== roundStartMs ||
    record.current !== roundStartMs ||
    record.owner !== owner
  ) {
    throw new Error(`Identity drift in ${side} replay for ${tag}`);
  }
  const capture = join(directory, "historical-current", tag);
  const text = readFileSync(`${capture}.txt`, "utf8");
  if (!text.trim()) throw new Error(`Empty ${side} prompt for ${tag}`);
  const candidates = readJson(
    readFileSync(`${capture}.json`, "utf8"),
    `${side} candidates for ${tag}`,
  );
  if (!Array.isArray(candidates) || !candidates.every(isObject)) {
    throw new Error(`Invalid ${side} candidate array for ${tag}`);
  }
  if (candidates.length !== record.candidates) {
    throw new Error(
      `Candidate count drift in ${side} replay for ${tag}: log ${record.candidates}, file ${candidates.length}`,
    );
  }
  return { lines: text.split(/\r?\n/), candidates };
}

function matchesSubset(expected: unknown, actual: unknown): boolean {
  if (!isObject(expected)) return isDeepStrictEqual(expected, actual);
  return isObject(actual) && Object.entries(expected).every(
    ([key, value]) => Object.hasOwn(actual, key) && matchesSubset(value, actual[key]),
  );
}

function countMatches(check: Check, replay: ReturnType<typeof readReplay>) {
  if ("text" in check) {
    return replay.lines.filter((line) => line.includes(check.text)).length;
  }
  return replay.candidates.filter((item) => matchesSubset(check.candidate, item)).length;
}

export function checkPairedReplay(
  manifestPath: string,
  beforeDirectory: string,
  afterDirectory: string,
) {
  const cases = parseManifest(
    readJson(readFileSync(manifestPath, "utf8"), "manifest"),
  );
  const beforeRows = readIndex(beforeDirectory, "before");
  const afterRows = readIndex(afterDirectory, "after");
  return cases.flatMap((replayCase) => {
    const beforeReplay = readReplay(beforeDirectory, "before", beforeRows, replayCase);
    const afterReplay = readReplay(afterDirectory, "after", afterRows, replayCase);
    return replayCase.checks.map((check) => {
      const before = countMatches(check, beforeReplay);
      const after = countMatches(check, afterReplay);
      return {
        tag: replayCase.tag,
        id: check.id,
        before,
        after,
        expectedBefore: check.before,
        expectedAfter: check.after,
        pass: before === check.before && after === check.after,
      };
    });
  });
}

function main(): void {
  const { values } = parseArgs({
    options: {
      manifest: { type: "string" },
      before: { type: "string" },
      after: { type: "string" },
      help: { type: "boolean" },
    },
  });
  const usage = "Usage: pairedReplayRegression.ts --manifest FILE --before DIR --after DIR";
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values.manifest || !values.before || !values.after) throw new Error(usage);
  const results = checkPairedReplay(values.manifest, values.before, values.after);
  for (const result of results) console.log(JSON.stringify(result));
  const failed = results.filter((result) => !result.pass).length;
  console.log(JSON.stringify({ checks: results.length, failed }));
  if (failed > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
