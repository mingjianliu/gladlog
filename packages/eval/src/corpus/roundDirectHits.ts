import {
  GladLogParser,
  type GladMatchBase,
  type Segment,
} from "@gladlog/parser";

import { forEachLogFileLine } from "./logLines";

/** The rows of a direct hit; `SPELL_ABSORBED` names the attack a shield ate. */
const DIRECT_HIT_EVENTS: ReadonlySet<string> = new Set([
  "SPELL_DAMAGE",
  "RANGE_DAMAGE",
  "SPELL_MISSED",
  "RANGE_MISSED",
  "SPELL_ABSORBED",
]);

export interface IDirectHits {
  /** rounds the parser gave: the ones the app shows */
  rounds: number;
  /** spell id → its direct-hit rows inside those rounds */
  hits: Map<string, number>;
}

/** The hits among the rows the parser read for a round, up to the round's end
 * (a Solo Shuffle round's rows run on to the next one's start). The rows, not
 * the events on the round's units: an attack a shield ate whole, by a pet
 * nothing else names, is on no unit (codex d83 r3 P1). */
function addRound(
  { records }: Segment,
  { endTime }: GladMatchBase,
  hits: Map<string, number>,
): void {
  for (const r of records) {
    if (!DIRECT_HIT_EVENTS.has(r.eventName) || r.timestamp > endTime) continue;
    const id = r.absorbed ? r.absorbed.attackSpellId : r.spell?.spellId;
    if (!id) continue; // a swing
    hits.set(String(id), (hits.get(String(id)) ?? 0) + 1);
  }
}

/** Does this line name an arena boundary where an event's name stands (before
 * the first comma)? However broken: the text of another event does not. */
const isBoundary = (line: string): boolean => /^[^,"]*ARENA_MATCH_/.test(line);

/**
 * The spell ids of the direct hits — landed, missed, or eaten by a shield — in
 * the rounds of a log, read by the parser itself (`GladLogParser`): its rounds,
 * its rows, its `endTime`. Nothing here follows the parser's rules a second
 * time; the two versions that did were wrong on real logs (codex d83 r1, r2).
 *
 * Throws when the log is no measurement: the parser built no round, failed to
 * build one, or did not take a line that names an arena boundary for one (it
 * would run two matches into one, or lose one). That last is a count over the
 * parser's own outputs: each boundary it takes comes back once — a START as a
 * round, or as a segment dropped; an END as a close, or as an orphan.
 */
export function directHits(
  forEachLine: (cb: (line: string) => void) => void,
): IDirectHits {
  const hits = new Map<string, number>();
  let rounds = 0;
  let failed = 0;
  let ends = 0;
  let noBracket = 0;
  let unpaired = 0;
  // The rows of the match about to be built, one segment a round, in order.
  // The parser does so (`buildShuffle` maps the rounds) but promises it
  // nowhere, so a match whose two sides differ is refused. Counted, not thrown:
  // the parser would report a listener's error as its own BUILD_FAILED.
  let segments: Segment[] = [];
  const keep = (built: GladMatchBase[]) => {
    const own = segments;
    segments = []; // never the next match's
    if (own.length !== built.length) unpaired++;
    else built.forEach((round, i) => addRound(own[i]!, round, hits));
    rounds += built.length;
    noBracket += built.filter((round) => !round.bracket).length;
  };
  const parser = new GladLogParser();
  parser.on("matchSegment", (seg) => void (segments = [seg]));
  parser.on("shuffleSegments", (s) => void (segments = s.rounds));
  parser.on("match", (m) => keep([m]));
  parser.on("shuffle", (s) => keep(s.rounds));
  parser.on("segmentOpen", (o) => void (!o.bracket && noBracket++));
  parser.on("segmentClose", (c) => void (!c.aborted && ends++));
  parser.on("diagnostic", (d) => {
    if (d.code === "BUILD_FAILED") failed++;
    if (d.code === "ORPHAN_END") ends++;
  });
  let boundaries = 0;
  forEachLine((line) => {
    if (isBoundary(line)) boundaries++;
    parser.push(line);
  });
  parser.end();
  if (failed > 0) throw new Error(`${failed} matches the parser cannot build`);
  if (unpaired > 0)
    throw new Error(
      `${unpaired} matches with another number of rounds than the parser cut them into`,
    );
  const taken = rounds + parser.stats().segmentsDropped + ends;
  if (taken !== boundaries || noBracket > 0)
    throw new Error(
      `an arena boundary the parser cannot read (${boundaries} in the log, ${taken} taken, ${noBracket} with no bracket)`,
    );
  if (rounds === 0) throw new Error("no round that ends in the log");
  return { rounds, hits };
}

export const directHitsOfFile = (file: string): IDirectHits =>
  directHits((cb) => forEachLogFileLine(file, cb));
