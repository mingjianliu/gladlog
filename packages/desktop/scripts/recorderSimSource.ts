// recorderSim's log extraction (pipeline T477): the source log's complete
// arena matches, read through the shared log reader — a gzipped source is
// gunzipped (by `.gz` or by its magic) instead of read as text, and a file
// with no combat-log line, or one that cannot be read, is named
// (`unreadableLog`) and fails the run instead of reading as "no match".
import { forEachLogFileLine, unreadableLog } from "@gladlog/parser/src/logFile";

export const TS_SEP = "  ";

/** Parse the leading "M/D/YYYY HH:MM:SS.ffff[+-tz]" of a combat-log line into
 * a wall-clock-free ms count (only differences are ever used, so the
 * timezone suffix is irrelevant here). */
export function lineMs(line: string): number | null {
  const sep = line.indexOf(TS_SEP);
  if (sep < 0) return null;
  const m = /^(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+)\.(\d+)/.exec(
    line.slice(0, sep),
  );
  if (!m) return null;
  const frac = m[7]!.padEnd(3, "0").slice(0, 3);
  return Date.UTC(+m[3]!, +m[1]! - 1, +m[2]!, +m[4]!, +m[5]!, +m[6]!, +frac);
}

export function eventName(line: string): string {
  const sep = line.indexOf(TS_SEP);
  if (sep < 0) return "";
  const rest = line.slice(sep + TS_SEP.length);
  const c = rest.indexOf(",");
  return c < 0 ? rest : rest.slice(0, c);
}

export interface SrcMatch {
  file: string;
  bracket: string;
  lines: string[];
  /** source ms of each line, relative to the ARENA_MATCH_START line */
  rel: number[];
  durationMs: number;
}

/** ARENA_MATCH_START,instanceId,unk,bracket,isRated */
export function bracketOf(startLine: string): string {
  const parts = startLine.slice(startLine.indexOf(TS_SEP) + 2).split(",");
  return parts[3] ?? "?";
}

/** stops the walk once enough matches are in */
const ENOUGH = Symbol("enough");

export function extractMatches(
  files: string[],
  want: number,
  maxMatchMs: number,
  allowShuffle: boolean,
): { header: string | null; matches: SrcMatch[] } {
  let header: string | null = null;
  const matches: SrcMatch[] = [];
  for (const file of files) {
    if (matches.length >= want) break;
    let cur: { lines: string[]; t0: number; bracket: string } | null = null;
    const before = matches.length;
    const onLine = (raw: string): void => {
      const line = raw.replace(/\r$/, "");
      const ev = eventName(line);
      if (ev === "COMBAT_LOG_VERSION" && header === null) header = line;
      if (ev === "ARENA_MATCH_START") {
        const t0 = lineMs(line);
        cur =
          t0 === null ? null : { lines: [line], t0, bracket: bracketOf(line) };
        return;
      }
      if (!cur) return;
      cur.lines.push(line);
      const t = lineMs(line);
      if (t !== null && t - cur.t0 > maxMatchMs) {
        cur = null; // too long (or never closed) -- skip it
        return;
      }
      if (ev === "ARENA_MATCH_END") {
        const isShuffle = /shuffle/i.test(cur.bracket);
        if (!isShuffle || allowShuffle) {
          const t0 = cur.t0;
          const rel = cur.lines.map((l) => {
            const ms = lineMs(l);
            return ms === null ? NaN : ms - t0;
          });
          // a line without a parseable stamp inherits its predecessor's
          for (let i = 0; i < rel.length; i++)
            if (Number.isNaN(rel[i])) rel[i] = i === 0 ? 0 : rel[i - 1]!;
          matches.push({
            file,
            bracket: cur.bracket,
            lines: cur.lines,
            rel,
            durationMs: rel[rel.length - 1]!,
          });
        }
        cur = null;
        if (matches.length >= want) throw ENOUGH;
      }
    };
    try {
      forEachLogFileLine(file, onLine);
    } catch (e) {
      if (e === ENOUGH) break;
      // a file that fails part-way gives none of its matches
      matches.length = before;
      unreadableLog(file, e);
    }
  }
  return { header, matches };
}
