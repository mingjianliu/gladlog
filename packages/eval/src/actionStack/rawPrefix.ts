/**
 * rawPrefix.ts — a round as it stood at one place of its log, made from the
 * log's own lines: the ones written by then, read by the parser anew.
 *
 * The ruler's other side (`prefix.ts`) needs a cut that shares nothing with the
 * code it judges. A cut of the parsed round would keep what the parser worked
 * out from the whole of it — whose a pet is, whose list its casts are in — on
 * both sides alike, and call a leak agreement (stage-2 review, P1-1).
 *
 * The line numbers stay: a line taken out from between two that stay (a clock
 * that ran back) leaves a line that says nothing.
 *
 * What this side cannot show, being the same on both by construction:
 *  - the parser's reading of a single line;
 *  - what the opening rows say of a unit (spec, talents, side);
 *  - which instants are asked about (the whole round's bounds).
 */
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";
import {
  type RawStreams,
  rawStreamsAbsoluteCollector,
} from "@gladlog/analysis/src/utils/rawStreams";
import { attachStackRound } from "@gladlog/analysis/src/utils/stackReadiness";
import { GladLogParser, type GladMatch, parseTimestamp } from "@gladlog/parser";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";

import { roundRawStreams } from "../corpus/appCandidates";
import { legacyOf } from "./logRounds";
import { type Cut, inPrefix } from "./prefix";

const datePartOf = (line: string) => line.slice(0, line.indexOf("  "));

/** The line's own date prefix `ms` later. */
function laterStamp(datePart: string, ms: number): string {
  const m = /^(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+)\.(\d{3})(.*)$/.exec(datePart);
  if (!m) throw new Error(`no date prefix: ${datePart}`);
  const [, mo, d, y, h, mi, s, frac] = m.map(Number);
  const t = new Date(Date.UTC(y!, mo! - 1, d!, h!, mi!, s!, frac!) + ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${t.getUTCMonth() + 1}/${t.getUTCDate()}/${t.getUTCFullYear()} ${two(t.getUTCHours())}:${two(t.getUTCMinutes())}:${two(t.getUTCSeconds())}.${String(t.getUTCMilliseconds()).padStart(3, "0")}${m[8]}`;
}

/** How long after the asked place the reparsed round is closed: nothing but
 * its end stands there. */
const CLOSES_AFTER_MS = 5000;

/** Reads the lines of one round once, then cuts it as often as asked.
 *
 * `endMs`: where the analysed whole round ends. Fewer lines can look like an
 * end that never was — a leave, or the last death, before the row that says the
 * other side traded — and the analysis would drop the rows after it. Which
 * questions are asked is the whole round's to say, so an end only the prefix
 * has is not taken. */
export function rawPrefixes(
  rawLines: readonly string[],
  endMs: number,
): (ms: number, cut: Cut) => AtomicArenaCombat {
  const stamps = rawLines.map((l) => parseTimestamp(datePartOf(l)) ?? NaN);
  const start = stamps[0]!;
  return (ms, cut) => {
    const kept: string[] = [];
    let last = -1;
    const isIn = (i: number) => inPrefix(stamps[i]!, i, ms, cut);
    for (let i = 0; i < rawLines.length; i++) if (isIn(i)) last = i;
    for (let i = 0; i <= last; i++) {
      const line = rawLines[i]!;
      kept.push(
        isIn(i) && !/ {2}ARENA_MATCH_END,/.test(line)
          ? line
          : `${datePartOf(kept[i - 1] ?? line)}  NOT_YET_WRITTEN,0`,
      );
    }
    const end = laterStamp(datePartOf(rawLines[0]!), ms - start + CLOSES_AFTER_MS);
    kept.push(`${end}  NOT_YET_WRITTEN,0`);
    const parser = new GladLogParser();
    const collector = rawStreamsAbsoluteCollector({ roundLines: true });
    let match: GladMatch | undefined;
    parser.on("match", (m) => (match = m));
    parser.on("shuffle", (s) => (match = s.rounds[0] as never));
    for (const line of [...kept, `${end}  ARENA_MATCH_END,0,0,0,0`]) {
      parser.push(line);
      collector.push(line);
    }
    parser.end();
    if (!match) throw new Error("the prefix did not parse into a round");
    const logged = legacyOf(match);
    const all = roundRawStreams(logged, collector.result())!;
    const { combat, rawStreams } = prepareAnalysedRound(logged as never, all);
    const analysed = combat as unknown as AtomicArenaCombat;
    const itsOwnEnd =
      combat !== (logged as unknown) && analysed.endTime !== endMs;
    const round = itsOwnEnd
      ? (logged as unknown as AtomicArenaCombat)
      : analysed;
    attachStackRound(round, (itsOwnEnd ? all : rawStreams) as RawStreams);
    return round;
  };
}
