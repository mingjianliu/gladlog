import {
  type CandidateEvent,
  type DefensiveState,
  extractCandidateFindings,
  type RawStreams,
} from "@gladlog/analysis";

import { idMemo, idMemoPut } from "./idMemo";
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
  const key = candidateKey(ownerId, evidence);
  const extract = () =>
    extractCandidateFindings(
      toLegacySafe(source),
      ownerId,
      evidence,
      defensiveState,
    );
  // Retain only the recorder across reopens. Rehydrating the same prompt
  // must not cause a second extraction in the manual focus or mistake path.
  return sourceMemoWith(source, key, [evidence], () =>
    ownerId === source.playerId
      ? idMemo(source, key, [evidence], extract)
      : extract(),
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
  if (ownerId === source.playerId)
    idMemoPut(source, candidateKey(ownerId, evidence), [evidence], candidates);
  sourceMemoWithPut(
    source,
    candidateKey(ownerId, evidence),
    [evidence],
    candidates,
  );
}
