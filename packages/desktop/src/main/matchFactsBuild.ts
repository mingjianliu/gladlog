import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  ensureAnalysisData,
  parseRawStreams,
  roundDurationSOf,
} from "@gladlog/analysis";
import { buildRoundFacts } from "@gladlog/analysis/src/matchFacts/buildRoundFacts";
import { ProductionDiagnostics } from "@gladlog/analysis/src/utils/productionDiagnostics";
import type { GladMatch, GladShuffleRound } from "@gladlog/parser";

// The report's own entry point, so the stored candidates and fact text are
// the ones the report sends. It has no DOM dependency: the renderer already
// runs it in a web worker.
import {
  prepareAnalysisRound,
  resolveOwner,
  resolveRecorder,
} from "../renderer/src/report/derive/analysisInput";
import { forgetSource, toLegacySafe } from "../renderer/src/report/derive/legacySource";
import type { ReportSource } from "../renderer/src/report/derive/types";
import type {
  FactsProducer,
  MatchFacts,
  StoredRoundFacts,
} from "../shared/matchFacts";
import { parseStoredLog } from "./actionReviewArchive";
import type { StoredMatchMeta } from "./matchStore";

function roundFacts(
  round: GladMatch | GladShuffleRound,
  sequence: number | null,
): StoredRoundFacts {
  const streams = parseRawStreams(
    round.rawLines.join("\n"),
    round.startTime,
    roundDurationSOf(round.startTime, round.endTime),
  );
  const source = { ...round, rawLines: [] } as unknown as ReportSource;
  try {
    const legacy = toLegacySafe(source);
    const failures = new ProductionDiagnostics();
    const { report, facts } = failures.run(() => ({
      report: prepareAnalysisRound(source, round.id, streams),
      facts: buildRoundFacts(
        round.id,
        legacy,
        streams,
        resolveRecorder(legacy)?.id ?? null,
      ),
    }));
    for (const [name, n] of failures.counts) facts.errors.push(`${name}=${n}`);
    // null is also how the report's entry point answers when it threw
    if (!report && resolveOwner(legacy))
      facts.errors.push("report: could not be built");
    return {
      ...facts,
      sequence,
      report: report && {
        spec: report.input.spec,
        candidates: report.input.candidates,
        context: report.input.richContext,
      },
    };
  } finally {
    forgetSource(source);
  }
}

/** Build a stored match's facts from its raw.txt. Throws when the log does
 * not give back the match stored beside it. */
export async function buildMatchFacts(
  dir: string,
  producer: FactsProducer,
): Promise<MatchFacts> {
  const meta = JSON.parse(
    await readFile(join(dir, "meta.json"), "utf8"),
  ) as StoredMatchMeta;
  const parsed = await parseStoredLog(join(dir, "raw.txt"));
  if (!parsed) throw new Error("raw.txt does not hold one match");
  const { archive, dropped } = parsed;
  const rounds = archive.kind === "shuffle" ? archive.rounds : [archive];
  // MatchStore keys a shuffle by its first round
  if (rounds[0]?.id !== meta.id)
    throw new Error("raw.txt holds another match");
  await ensureAnalysisData();
  return {
    producer,
    matchId: meta.id,
    kind: archive.kind,
    dropped,
    rounds: rounds.map((r) =>
      roundFacts(r, "sequenceNumber" in r ? r.sequenceNumber : null),
    ),
  };
}
