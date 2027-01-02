import { createReadStream } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { type ActionReview, inspectActions } from "@gladlog/analysis/src/actionWindows/inspect";
import { GladLogParser, type GladMatch, type GladShuffle, type GladShuffleRound } from "@gladlog/parser";

import type { StoredMatchMeta } from "./matchStore";

export interface ActionReviewRequest {
  storageId: string;
  roundId: string;
  startMs: number;
}

type Archive = GladMatch | GladShuffle;
type ArchiveMeta = Pick<StoredMatchMeta, "id" | "kind" | "startTime" | "endTime" | "roundLinesTotal">;

/** The one match a stored raw.txt holds, and how many lines or segments the
 * parser gave up on. null when it holds none, or more than one. */
export async function parseStoredLog(path: string): Promise<{ archive: Archive; dropped: number } | null> {
  const input = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let archive: Archive | null = null;
  let ambiguous = false;
  const remember = (item: Archive) => {
    ambiguous ||= archive !== null;
    archive = item;
  };
  const parser = new GladLogParser().on("match", remember).on("shuffle", remember);
  try {
    for await (const line of lines) {
      parser.push(line);
      if (ambiguous) return null;
    }
    parser.end();
    const { linesDropped, segmentsDropped } = parser.stats();
    return ambiguous || !archive ? null : { archive, dropped: linesDropped + segmentsDropped };
  } finally {
    lines.close();
    input.destroy();
  }
}

function selectRound(
  archive: Archive,
  meta: ArchiveMeta,
  { storageId, roundId, startMs }: ActionReviewRequest,
): GladMatch | GladShuffleRound | undefined {
  if (archive.kind !== meta.kind || archive.startTime !== meta.startTime ||
      archive.endTime !== meta.endTime) return;
  if (archive.kind === "match") {
    return archive.id === storageId && archive.id === roundId && archive.startTime === startMs
      ? archive : undefined;
  }
  // MatchStore keys a shuffle by its first round, even when the page opens a later round.
  if (archive.rounds[0]?.id !== storageId) return;
  const roster = meta.roundLinesTotal;
  if (roster && (roster.length !== archive.rounds.length ||
      archive.rounds.some((round, i) => round.sequenceNumber !== roster[i]?.seq ||
        round.linesTotal !== roster[i]?.lines))) return;
  const [round, duplicate] = archive.rounds.filter(item => item.id === roundId && item.startTime === startMs);
  if (!duplicate) return round;
}

/** Rebuild with the capture parser so a round has its own raw lines, combatants and lobby context.
 * The desktop calls this only from its action-review worker. */
export async function inspectStoredActions(archiveDir: string, request: ActionReviewRequest): Promise<ActionReview | null> {
  let item: GladMatch | GladShuffleRound | undefined;
  const path = join(archiveDir, "raw.txt");
  try {
    const meta = JSON.parse(await readFile(join(archiveDir, "meta.json"), "utf8")) as ArchiveMeta;
    if (meta?.id !== request.storageId || !Number.isSafeInteger(request.startMs)) return null;
    const before = await lstat(path);
    if (!before.isFile() || !before.size) return null;
    const parsed = await parseStoredLog(path);
    const archive = parsed && !parsed.dropped ? parsed.archive : null;
    const after = await lstat(path);
    if (!archive || after.dev !== before.dev || after.ino !== before.ino ||
        after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs) return null;
    item = selectRound(archive, meta, request);
    if (!item?.playerId || !item.units[item.playerId] || item.rawLines.length < 2 ||
        item.rawLines.length !== item.linesTotal) return null;
  } catch {
    return null;
  }
  const { startMs, endMs, windows } = await inspectActions(item);
  return startMs === item.startTime && Number.isSafeInteger(endMs) && endMs >= startMs &&
    endMs <= item.endTime && Array.isArray(windows) ? { startMs, endMs, windows } : null;
}
