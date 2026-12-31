/**
 * roundLines.ts — the source lines of one round, as the readers of the opening
 * need them: every line's instant, and the text of the few lines a proof
 * quotes (the arena gate, the roster rows, the opening clean-up and the few
 * later rows of `quotedLater`), and what the parser worked out across the rows
 * with the line each piece rests on (`RoundFacts`): a reader of the round as it
 * stood at a line (`actionWindows/roundPrefix.ts`) cannot see it in the parsed
 * round, which holds only where it ended up.
 *
 * The parser keeps a round's `rawLines`, but a stored match does not
 * (`matchStore` drops them), so a reader of a stored round could never show
 * that a button nobody pressed was ready: that proof is the witnessed arena
 * reset plus an unbroken record since. `RoundLineEvidence` is the part of the
 * lines that proof takes, cut from the raw.txt pass that already runs
 * (`rawStreamsAbsoluteCollector`), and small enough to hand to a renderer.
 *
 * Index `i` is the line's index in the round's `rawLines` (the parser's
 * `lineIndex`), whichever of the two a round has.
 */
import type { AtomicArenaCombat, RoundFacts } from "@gladlog/parser-compat";
import {
  parseLine,
  parseTimestamp,
  roundFactsReader,
} from "@gladlog/parser-compat";

import { GCD_FLOOR_TRIGGERS } from "../actionWindows/gcdFloorCosts";

/** Rows stamped this far past the gate still belong to its batch (the
 * measured millisecond jitter of the opening roster exchange). */
export const OPENING_BATCH_SKEW_MS = 2;

/** Rows a later proof quotes by index, beside the opening's own:
 *  - the recorder's own foreground instants with their direct delivery and
 *    resource receipt (`localFloorReceipt`);
 *  - the pet's heal that names a Smoke Screen (`smokePetRefs`). */
const FLOOR_EVENTS = new Set([
  "SPELL_CAST_SUCCESS",
  "SPELL_DAMAGE",
  "SPELL_DISPEL",
  "SPELL_ENERGIZE",
]);
export const SMOKE_PET_HEAL = "128594";
/** Frost Splinter: only hits that share an instant are quoted
 * (`indexSplinterRecharge`). */
export const SPLINTER_HIT = "443763";
const SPLINTER_EVENTS = new Set(["SPELL_DAMAGE", "SPELL_MISSED"]);

/** Rows the parser may read again with a later one (`UnsettledRow`). */
const UNSETTLED_EVENTS = new Set(["SWING_DAMAGE", "SPELL_ABSORBED"]);

function quotedLater(eventName: string, params: readonly string[]): boolean {
  const id = params[8] ?? "";
  return (
    (FLOOR_EVENTS.has(eventName) &&
      GCD_FLOOR_TRIGGERS.has(id) &&
      (Number(params[2]) & 7) === 1) ||
    (eventName === "SPELL_HEAL" && id === SMOKE_PET_HEAL)
  );
}

export interface RoundLineEvidence {
  /** each line's parsed instant (epoch ms), in log order */
  stamps: number[];
  /** `[index, line]` of the lines kept as text, ascending */
  rows: Array<[number, string]>;
  /** what the parser made of the rows, and from which line on; the text of an
   * `unsettled` row that stood by itself for a while is in `rows` */
  facts?: RoundFacts;
}

export interface RoundLineSource {
  readonly length: number;
  /** the line's parsed instant, or null when it states none */
  stampAt(index: number): number | null;
  /** the line, or undefined when the source does not keep its text */
  textAt(index: number): string | undefined;
  /** absent: nobody read the lines one by one (a cut has none of its own) */
  facts?(): RoundFacts | undefined;
  /** the source this one is the first `length` lines of, as they stand there */
  readonly firstOf?: RoundLineSource;
}

/** What follows the date prefix (`EVENT,params…`), or "" for a line whose
 * text is not kept: no reader below mistakes it for a gate or a roster row,
 * because the evidence keeps the text of every one of those. */
export function eventTextAt(source: RoundLineSource, index: number): string {
  const text = source.textAt(index);
  const cut = text === undefined ? -1 : text.indexOf("  ");
  return cut < 0 ? "" : text!.slice(cut + 2);
}

export function linesAsSource(lines: readonly string[]): RoundLineSource {
  let facts: RoundFacts | undefined;
  return {
    length: lines.length,
    stampAt(index) {
      const line = lines[index];
      const cut = line === undefined ? -1 : line.indexOf("  ");
      return cut < 0 ? null : parseTimestamp(line!.slice(0, cut));
    },
    textAt: (index) => lines[index],
    facts() {
      if (facts) return facts;
      const reader = roundFactsReader();
      for (const [lineIndex, line] of lines.entries()) {
        const record = parseLine(line);
        if (record) reader.step({ ...record, lineIndex });
      }
      return (facts = reader.facts());
    },
  };
}

export function evidenceAsSource(evidence: RoundLineEvidence): RoundLineSource {
  const text = new Map(evidence.rows);
  return {
    length: evidence.stamps.length,
    stampAt: (index) => evidence.stamps[index] ?? null,
    textAt: (index) => text.get(index),
    facts: () => evidence.facts,
  };
}

const EMPTY = linesAsSource([]);
const sources = new WeakMap<object, RoundLineSource>();

/** `combat` with the line evidence its readers fall back on when it carries no
 * `rawLines`. A new object: the readers cache per combat. */
export function withRoundLines<C extends AtomicArenaCombat>(
  combat: C,
  evidence: RoundLineEvidence | undefined,
): C {
  const copy = { ...combat };
  if (!copy.rawLines?.length && evidence)
    sources.set(copy, evidenceAsSource(evidence));
  return copy;
}

/** `combat` itself, read on these lines (a cut of a round's:
 * `actionWindows/roundPrefix.ts`). */
export function withLineSource<C extends AtomicArenaCombat>(
  combat: C,
  lines: RoundLineSource,
): C {
  sources.set(combat, lines);
  return combat;
}

/** The round's lines: its own `rawLines` first, else the evidence attached by
 * `withRoundLines`, else none. */
export function roundLinesOf(combat: AtomicArenaCombat): RoundLineSource {
  const known = sources.get(combat);
  if (known) return known;
  if (!combat.rawLines?.length) return EMPTY;
  const own = linesAsSource(combat.rawLines);
  sources.set(combat, own);
  return own;
}

export function roundLineText(
  combat: AtomicArenaCombat,
  index: number,
): string | undefined {
  return roundLinesOf(combat).textAt(index);
}

/** One arena segment of a log file, as the parser's segmenter cuts it: from an
 * ARENA_MATCH_START to the next one (or through the ARENA_MATCH_END). */
export interface RoundLineSegment extends RoundLineEvidence {
  startMs: number;
}

/** Cuts a file's lines into segments, fed the lines the parser would keep
 * (`stamp` parsed, event name non-empty), in order. */
export function roundLineCollector(): {
  push(
    line: string,
    eventName: string,
    params: readonly string[],
    stampMs: number,
    /** the line's index in the open segment; undefined outside one */
  ): number | undefined;
  segments(): RoundLineSegment[];
} {
  const out: RoundLineSegment[] = [];
  let open: RoundLineSegment | undefined;
  // the first splinter hit of each instant, until a second one joins it
  let lone = new Map<number, [number, string] | null>();
  let facts = roundFactsReader();
  // a row a later one may have the parser read differently
  let unsettled = new Map<number, string>();
  const close = () => {
    if (open) {
      open.facts = facts.facts();
      const kept = new Set(open.rows.map(([i]) => i));
      for (const { line, as } of open.facts.unsettled)
        if (as === "alone" && !kept.has(line)) {
          kept.add(line);
          open.rows.push([line, unsettled.get(line)!]);
        }
      open.rows.sort((a, b) => a[0] - b[0]);
    }
    open = undefined;
    lone = new Map();
    unsettled = new Map();
  };
  return {
    push(line, eventName, params, stampMs) {
      if (eventName === "ARENA_MATCH_START") {
        close();
        facts = roundFactsReader();
        open = { startMs: stampMs, stamps: [], rows: [] };
        out.push(open);
      }
      if (!open) return undefined;
      const record = parseLine(line);
      if (record) facts.step({ ...record, lineIndex: open.stamps.length });
      if (UNSETTLED_EVENTS.has(eventName))
        unsettled.set(open.stamps.length, line);
      if (
        eventName === "ARENA_MATCH_START" ||
        eventName === "ARENA_MATCH_END" ||
        eventName === "COMBATANT_INFO" ||
        stampMs <= open.startMs + OPENING_BATCH_SKEW_MS ||
        quotedLater(eventName, params)
      )
        open.rows.push([open.stamps.length, line]);
      else if (params[8] === SPLINTER_HIT && SPLINTER_EVENTS.has(eventName)) {
        const row: [number, string] = [open.stamps.length, line];
        const first = lone.get(stampMs);
        if (first === undefined) lone.set(stampMs, row);
        else {
          open.rows.push(...(first ? [first] : []), row);
          lone.set(stampMs, null);
        }
      }
      const index = open.stamps.push(stampMs) - 1;
      if (eventName === "ARENA_MATCH_END") close();
      return index;
    },
    segments() {
      close();
      return out;
    },
  };
}

/** The segment a round starts, or undefined when the file has none — or more
 * than one — starting at that instant. */
export function roundLinesFrom(
  segments: readonly RoundLineSegment[],
  startMs: number,
): RoundLineEvidence | undefined {
  const [hit, second] = segments.filter((s) => s.startMs === startMs);
  if (!hit || second) return undefined;
  const { stamps, rows, facts } = hit;
  return { stamps, rows, facts };
}
