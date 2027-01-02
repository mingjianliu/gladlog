import type { CandidateEvent, RoundFacts } from "@gladlog/analysis";

/**
 * The facts file of a stored match (`facts.json.gz`): everything the app
 * computed for its rounds, kept so a question across matches reads it instead
 * of parsing every log again. It can always be rebuilt from raw.txt, so it is
 * only ever replaced whole — never merged, never edited. What cannot be
 * rebuilt (reports, conversations) lives in `matchRecord.json`.
 */

/** What decided the numbers. Any difference makes a file stale. */
export interface FactsProducer {
  /** `MATCH_FACTS_SCHEMA_VERSION` */
  schema: number;
  /** `PROMPT_VERSION`: raised when the fact text or the candidates change. */
  prompt: number;
  /** The app version: everything else the analysis reads ships with it. */
  app: string;
}

export interface StoredRoundFacts extends RoundFacts {
  /** The round's own number in its lobby; null for a 2v2 / 3v3 match. */
  sequence: number | null;
  /** What the report's analysis was given for this round: the recorder's
   * spec, the events worth coaching, and the full fact text. null when the
   * report itself cannot be built (no recorder and no friendly healer). */
  report: {
    spec: string;
    candidates: CandidateEvent[];
    context: string;
  } | null;
}

export interface MatchFacts {
  producer: FactsProducer;
  matchId: string;
  kind: "match" | "shuffle";
  /** Log lines or segments the parser could not read. */
  dropped: number;
  rounds: StoredRoundFacts[];
}

/** `facts.meta.json`, written after the facts file: what the startup pass
 * reads instead of unpacking every match. */
export interface FactsMeta {
  producer: FactsProducer;
  status: "ok" | "failed";
  at: number;
  /** status "failed": how often this producer has tried. */
  attempts?: number;
  reason?: string;
}

export const sameProducer = (a: FactsProducer, b: FactsProducer): boolean =>
  a.schema === b.schema && a.prompt === b.prompt && a.app === b.app;
