import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { replaceFileSync } from "../shared/atomicWrite";
import {
  type FactsMeta,
  type FactsProducer,
  type MatchFacts,
  sameProducer,
} from "../shared/matchFacts";

export const FACTS_FILE = "facts.json.gz";
export const FACTS_META_FILE = "facts.meta.json";

/** Tries per producer before a match whose facts cannot be built is left
 * alone until the next version. */
export const FACTS_MAX_ATTEMPTS = 3;

/** The facts first, then the note that vouches for them: a crash in between
 * leaves a note that does not match, and the match is built again. */
export function writeMatchFacts(dir: string, facts: MatchFacts): void {
  replaceFileSync(
    join(dir, FACTS_FILE),
    gzipSync(JSON.stringify(facts)),
  );
  writeMeta(dir, { producer: facts.producer, status: "ok", at: Date.now() });
}

function writeMeta(dir: string, meta: FactsMeta): void {
  replaceFileSync(join(dir, FACTS_META_FILE), JSON.stringify(meta));
}

export function readFactsMeta(dir: string): FactsMeta | null {
  try {
    const m = JSON.parse(
      readFileSync(join(dir, FACTS_META_FILE), "utf-8"),
    ) as FactsMeta | null;
    return m?.producer && (m.status === "ok" || m.status === "failed")
      ? m
      : null;
  } catch {
    return null;
  }
}

/** Count a failed build. Facts an earlier version wrote stay in place. */
export function noteFactsFailure(
  dir: string,
  producer: FactsProducer,
  reason: string,
): void {
  const last = readFactsMeta(dir);
  const before =
    last?.status === "failed" && sameProducer(last.producer, producer)
      ? (last.attempts ?? 1)
      : 0;
  writeMeta(dir, {
    producer,
    status: "failed",
    at: Date.now(),
    attempts: before + 1,
    reason,
  });
}

/** Does this match need its facts built by `producer`? */
export function factsNeeded(dir: string, producer: FactsProducer): boolean {
  if (!existsSync(join(dir, "raw.txt"))) return false;
  const meta = readFactsMeta(dir);
  if (!meta || !sameProducer(meta.producer, producer)) return true;
  return meta.status === "ok"
    ? !existsSync(join(dir, FACTS_FILE))
    : (meta.attempts ?? 1) < FACTS_MAX_ATTEMPTS;
}

/** A match's stored facts, or null when it has none that can be read. They
 * may come from an older version: `producer` says which. */
export function readMatchFacts(dir: string): MatchFacts | null {
  try {
    const f = JSON.parse(
      gunzipSync(readFileSync(join(dir, FACTS_FILE))).toString("utf-8"),
    ) as MatchFacts | null;
    return f?.producer && Array.isArray(f.rounds) ? f : null;
  } catch {
    return null;
  }
}
