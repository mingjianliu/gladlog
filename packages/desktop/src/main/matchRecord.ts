import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { join } from "path";

import {
  type AnalysisStep,
  emptyMatchRecord,
  type MatchRecord,
  type MatchRecordAudit,
  type MatchRecordTurn,
  normalizeAnalysisSteps,
  parseMatchRecord,
} from "../shared/matchRecord";

/**
 * Reads and writes the per-match review record (GH #262; the document is
 * described in shared/matchRecord.ts). Two writers, both in the main process
 * and both synchronous from read to rename, so they never interleave:
 * analysis.ts replaces `audit` when a report succeeds, coachChat.ts appends a
 * turn when a question has been answered. Neither touches the other's part.
 */

const MATCH_RECORD_FILE = "matchRecord.json";

/** Path of a match's record file. Single source: the writers and the reader
 * all go through it. */
export function matchRecordPath(matchesDir: string, matchId: string): string {
  return join(matchesDir, matchId, MATCH_RECORD_FILE);
}

/**
 * A stored match's directory is about to be replaced by a fresh copy of the
 * same match (its meta.json was broken, so the store repairs it from the
 * log): copy the record into the fresh copy first. The record is the only
 * thing in that directory the log cannot rebuild -- the turns exist nowhere
 * else (codex review 80-WSL-B288b-1 P2). A copy, not a move: until the
 * replacement's rename, the old directory still holds it, so a crash at any
 * point leaves the record in at least one of the two. Throws when the record
 * is there and cannot be copied, before anything is deleted.
 */
export function carryMatchRecord(
  fromMatchDir: string,
  toMatchDir: string,
): void {
  const from = join(fromMatchDir, MATCH_RECORD_FILE);
  if (!existsSync(from)) return;
  copyFileSync(from, join(toMatchDir, MATCH_RECORD_FILE));
}

type Loaded =
  | { status: "ok"; record: MatchRecord }
  | { status: "missing" }
  | { status: "newer" }
  | { status: "invalid" }
  // The file is there and could not be read: nothing is known about it.
  | { status: "unreadable" };

function load(matchesDir: string, matchId: string): Loaded {
  const p = matchRecordPath(matchesDir, matchId);
  if (!existsSync(p)) return { status: "missing" };
  let text: string;
  try {
    text = readFileSync(p, "utf-8");
  } catch {
    return { status: "unreadable" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { status: "invalid" };
  }
  const parsed = parseMatchRecord(raw, matchId);
  return parsed.status === "ok"
    ? parsed
    : { status: parsed.status === "newer" ? "newer" : "invalid" };
}

/** The match's current record, or null when there is none this app can read
 * (no file, a damaged one, or one written by a newer app). */
export function readMatchRecord(
  matchesDir: string,
  matchId: string,
): MatchRecord | null {
  const l = load(matchesDir, matchId);
  return l.status === "ok" ? l.record : null;
}

/**
 * Read-modify-write of one match's record. `change` gets the current record
 * (an empty one when the match has none yet) and returns the next, or null
 * to leave the file as it is. Returns whether a record was written.
 *
 * A record written by a newer app is never overwritten, and neither is a
 * file that could not be read (both return false). A file that was read and
 * is not a record is moved aside to `matchRecord.json.invalid`
 * before the fresh record replaces it, so nothing a person might want to
 * recover is destroyed. Throws on a failed write; both callers treat the
 * record as best-effort and catch.
 */
export function updateMatchRecord(
  matchesDir: string,
  matchId: string,
  change: (current: MatchRecord) => MatchRecord | null,
): boolean {
  const l = load(matchesDir, matchId);
  if (l.status === "newer" || l.status === "unreadable") return false;
  const next = change(l.status === "ok" ? l.record : emptyMatchRecord(matchId));
  if (!next) return false;
  mkdirSync(join(matchesDir, matchId), { recursive: true });
  const p = matchRecordPath(matchesDir, matchId);
  if (l.status === "invalid") renameSync(p, `${p}.invalid`);
  replaceFile(p, JSON.stringify(next));
  return true;
}

/**
 * tmp + rename, and the record on disk is never removed to make room: a
 * rename that fails (on Windows, while another process holds the target
 * open) is tried once more and then given up, leaving the previous record
 * where it was. Not shared/atomicWrite.ts: its retry deletes the target
 * first, which is right for a file that can be rebuilt (a checkpoint, an
 * index) and wrong for this one -- two failed renames in a row would leave
 * no record at all, and the turns in it exist nowhere else in this form.
 */
function replaceFile(path: string, data: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data, "utf-8");
  try {
    try {
      renameSync(tmp, path);
    } catch {
      renameSync(tmp, path);
    }
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** A successful report becomes the record's head, whatever backend or model
 * produced the one before. The turns stay as they are. */
export function writeMatchAudit(
  matchesDir: string,
  matchId: string,
  audit: MatchRecordAudit,
): boolean {
  return updateMatchRecord(matchesDir, matchId, (r) => ({ ...r, audit }));
}

/** Append one answered question. The question and the answer are stored as
 * given; the analysis steps go through the shared shape check (refs that
 * locate nothing are dropped, no steps = an empty array). */
export function appendMatchTurn(
  matchesDir: string,
  matchId: string,
  turn: Omit<MatchRecordTurn, "analysis"> & { analysis?: AnalysisStep[] },
): boolean {
  return updateMatchRecord(matchesDir, matchId, (r) => ({
    ...r,
    turns: [
      ...r.turns,
      { ...turn, analysis: normalizeAnalysisSteps(turn.analysis) },
    ],
  }));
}
