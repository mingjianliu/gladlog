import {
  type CandidateEvent,
  type DefensiveState,
  extractCandidateFindings,
  type RawStreams,
} from "@gladlog/analysis";

import { toLegacySafe } from "./legacySource";
import { sourceMemoWith, sourceMemoWithPut } from "./sourceMemo";
import type { ReportSource } from "./types";

/** The shared extractor already clips raw records and combat to the same round. */
function candidateRaw(
  raw: RawStreams | null | undefined,
): RawStreams | undefined {
  return raw?.available ? raw : undefined;
}

function candidateKey(ownerId: string, raw: RawStreams | undefined) {
  return raw ? `reportCandidatesRaw:${ownerId}` : `reportCandidates:${ownerId}`;
}

/** Candidate facts depend on the parsed round, actor and evidence. Keeping
 * cold results separate lets the report continue showing its cold list while
 * the evidenced list is still being prepared. */
export function reportCandidates(
  source: ReportSource,
  ownerId: string,
  raw: RawStreams | null | undefined,
  defensiveState?: DefensiveState,
): CandidateEvent[] {
  const evidence = candidateRaw(raw);
  return sourceMemoWith(source, candidateKey(ownerId, evidence), [evidence], () =>
    extractCandidateFindings(
      toLegacySafe(source),
      ownerId,
      evidence,
      defensiveState,
    ),
  );
}

/** The off-thread prompt already carried these unfiltered facts back. */
export function rememberReportCandidates(
  source: ReportSource,
  ownerId: string,
  raw: RawStreams | undefined,
  candidates: CandidateEvent[],
): void {
  const evidence = candidateRaw(raw);
  sourceMemoWithPut(
    source,
    candidateKey(ownerId, evidence),
    [evidence],
    candidates,
  );
}
