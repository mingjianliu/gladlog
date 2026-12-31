/**
 * cutFields.ts — the round a cut hands the stack, held field by field against
 * the round the parser makes of the lines written by then (`rawPrefix.ts`,
 * parsed anew each time: nothing is kept between two places).
 *
 * `prefix.ts` compares answers; this compares what they are read from, so a
 * field nobody's sampled question turned on is seen too. What may differ is
 * named here and nowhere else (`MEANT`), and what the cut leaves out
 * (`closed`, `roundPrefix.ts`) must throw when read.
 */
import {
  cutFallbacks,
  cutStackRound,
  type Place,
  ROUND_FIELDS,
  ROW_FIELDS,
  SWING_LEFTOVERS,
} from "@gladlog/analysis/src/actionWindows/roundPrefix";
import { questionBounds } from "@gladlog/analysis/src/actionWindows/stackProvider";
import { roundLinesOf } from "@gladlog/analysis/src/utils/roundLines";
import type { StackRound } from "@gladlog/analysis/src/utils/stackReadiness";
import { stackRoundOf } from "@gladlog/analysis/src/utils/stackReadiness";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";

export interface FieldDifference {
  path: string;
  cut: unknown;
  raw: unknown;
}

type Obj = Record<string, unknown>;
const closed = (rules: object) =>
  new Set(Object.entries(rules).flatMap(([k, r]) => (r === "closed" ? [k] : [])));
const CLOSED_ROUND = closed(ROUND_FIELDS);
const CLOSED_ROW = closed(ROW_FIELDS.hp);
const HP_LISTS = new Set(["damageIn", "damageOut", "healIn", "healOut"]);

/** The fields, of the round and of its units, where a cut is meant to differ from the lines written by
 * then: what it is about is asked of the whole round, never what happened. */
export const MEANT: Readonly<Record<string, string>> = {
  endTime: "the asked instant; the reparsed round is closed by a line of its own",
  durationInSeconds: "as endTime",
  playerId:
    "whose log it is: the first line flagged as the recorder's may be yet to come",
  logLobbyStatedMs:
    "a shuffle round's lobby opened rounds ago, in lines the reparsed round is not given",
  rawLines: "the cut's lines are read through its line source, compared apart",
};
/** …and what follows from another recorder, only where that is what differs:
 * whose side is ours. */
export const MEANT_WITH_RECORDER: ReadonlySet<string> = new Set([
  "round.playerTeamId",
  "player.reaction",
]);

/** …and the leftovers of a swing's advanced block, blank in a cut. */
const swingOpen = (rows: unknown): unknown =>
  Array.isArray(rows)
    ? (rows as Array<{ logLine: { event: string; parameters: unknown[] } }>).map(
        (row) =>
          row.logLine.event.startsWith("SWING_")
            ? {
                ...row,
                logLine: {
                  ...row.logLine,
                  parameters: row.logLine.parameters.map((p, i) =>
                    SWING_LEFTOVERS.has(i) ? "" : p,
                  ),
                },
              }
            : row,
      )
    : rows;

const throwsOn = (o: object, key: string) => {
  try {
    void (o as Obj)[key];
    return false;
  } catch {
    return true;
  }
};

export function cutDifferences(
  round: StackRound,
  raw: AtomicArenaCombat,
  place: Place,
): FieldDifference[] {
  const out: FieldDifference[] = [];
  let otherRecorder = false;
  const note = (path: string, cut: unknown, from: unknown): void => {
    if (otherRecorder && MEANT_WITH_RECORDER.has(path)) return;
    out.push({ path, cut, raw: from });
  };
  const compare = (
    a: unknown,
    b: unknown,
    path: string,
    /** a field the cut leaves out, reading it throws */
    isClosed?: ReadonlySet<string>,
  ): void => {
    if (Object.is(a, b) || (a === 0 && b === 0)) return;
    if (typeof a !== "object" || typeof b !== "object" || !a || !b)
      return note(path, a, b);
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return note(`${path}.length`, a.length, b.length);
      for (let i = 0; i < a.length; i++) compare(a[i], b[i], `${path}[]`, isClosed);
      return;
    }
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (isClosed?.has(key)) {
        if (!Object.hasOwn(a, key) && !throwsOn(a, key))
          note(`${path}.${key} (closed, readable)`, undefined, (b as Obj)[key]);
        // open on the hits and heals a player took: then it is compared, and
        // left out there it is a difference like any other
        if (!Object.hasOwn(a, key)) {
          const { destUnitId } = b as { destUnitId?: string };
          if (destUnitId?.startsWith("Player-"))
            note(`${path}.${key} (closed on a player)`, undefined, (b as Obj)[key]);
          continue;
        }
      }
      compare((a as Obj)[key], (b as Obj)[key], `${path}.${key}`);
    }
  };

  const made = cutStackRound(round, place);
  const { units: cutUnits, ...cut } = made.combat as unknown as Obj & {
    units: Record<string, Obj>;
  };
  const { units: rawUnits, ...rest } = raw as unknown as Obj & {
    units: Record<string, Obj>;
  };
  otherRecorder = cut.playerId !== rest.playerId;
  // the spread left the getters behind: ask the cut itself
  for (const key of CLOSED_ROUND)
    if (!throwsOn(made.combat, key)) note(`round.${key} (closed, readable)`, 0, 0);
  for (const key of new Set([...Object.keys(cut), ...Object.keys(rest)]))
    if (!CLOSED_ROUND.has(key) && !(key in MEANT))
      compare(cut[key], rest[key], `round.${key}`);
  compare(Object.keys(cutUnits), Object.keys(rawUnits), "round.units(order)");
  for (const id of new Set([...Object.keys(cutUnits), ...Object.keys(rawUnits)])) {
    const [a, b] = [cutUnits[id], rawUnits[id]];
    const who = (a ?? b)!.info ? "player" : "other";
    if (!a || !b) {
      note(`${who} only in the ${a ? "cut" : "reparsed"}`, a?.name, b?.name);
      continue;
    }
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
      if (!(key in MEANT))
        compare(
          a[key],
          key.startsWith("action") ? swingOpen(b[key]) : b[key],
          `${who}.${key}`,
          HP_LISTS.has(key) ? CLOSED_ROW : undefined,
        );
  }

  const streams = stackRoundOf(raw).streams;
  const own = ({ rawLineNumber: _file, ...row }: { rawLineNumber?: number }) => row;
  compare(
    made.streams?.castFailed.map(own),
    streams?.castFailed.map(own),
    "streams.castFailed",
  );
  compare(made.streams?.manaSamples, streams?.manaSamples, "streams.manaSamples");
  const [mine, theirs] = [roundLinesOf(made.combat), streams?.roundLines];
  for (let i = 0; i < mine.length; i++) {
    const text = mine.textAt(i);
    const then = theirs?.rows.find(([line]) => line === i)?.[1];
    // a line taken out of the reparsed round leaves its place and its time
    if (mine.stampAt(i) !== null && mine.stampAt(i) !== theirs?.stamps[i])
      note("lines.stamp", mine.stampAt(i), theirs?.stamps[i]);
    // (the whole round keeps the text of a row a later one quotes)
    if (then !== undefined && text !== then) note("lines.text", text, then);
  }
  return out;
}

/** Places worth comparing: evenly over the round's start, middle and end, and
 * on both sides of every line at which the parser's reading of another one
 * changes (`RoundFacts`), at most `most` of each kind. */
export function cutPlaces(
  round: StackRound,
  { even, most }: { even: number; most: number },
): Place[] {
  const { combat } = round;
  const lines = roundLinesOf(combat);
  const source = lines.length ? lines : undefined;
  const { roundLines } = round.streams ?? {};
  const stampAt = (i: number) =>
    source ? source.stampAt(i) : (roundLines?.stamps[i] ?? null);
  const length = source?.length ?? roundLines?.stamps.length ?? 0;
  const facts = source ? source.facts?.() : roundLines?.facts;
  const { startMs, endMs } = questionBounds(combat);
  const some = <T>(all: readonly T[], n: number) => {
    const step = Math.max(1, all.length / n);
    return Array.from({ length: Math.min(n, all.length) }, (_, i) => all[Math.floor(i * step)]!);
  };
  const at = (line: number): Place[] => {
    const ms = stampAt(line);
    // (before the gate's own line there is no round)
    return line < 1 || ms === null || ms < startMs || ms > endMs ? [] : [{ ms, cut: { line } }];
  };
  const inRound = Array.from({ length }, (_, i) => i).filter((i) => at(i).length);
  const third = Math.ceil(inRound.length / 3);
  const evenly = [0, 1, 2].flatMap((k) =>
    some(inRound.slice(k * third, (k + 1) * third), even).flatMap((line, i) => {
      const [place] = at(line);
      return [i % 3 === 0 ? place! : { ms: place!.ms, cut: i % 3 === 1 ? ("before" as const) : ("after" as const) }];
    }),
  );
  const around = (those: readonly number[]) =>
    some([...new Set(those)], most).flatMap((line) => [...at(line), ...at(line + 1)]);
  const roster = facts?.roster ?? [];
  const known = new Map<string, (typeof roster)[number]>();
  const changed = { kind: [], reaction: [], ownerId: [], name: [], first: [] } as Record<string, number[]>;
  for (const f of roster) {
    const before = known.get(f.id);
    if (!before) changed.first!.push(f.line);
    else
      for (const key of ["kind", "reaction", "ownerId", "name"] as const)
        if (before[key] !== f[key]) changed[key]!.push(f.line);
    known.set(f.id, f);
  }
  const lagging = Object.values(combat.units).flatMap((u) =>
    (u?.advancedActions ?? []).flatMap((s) =>
      s.advancedActorLoggedMaxHp !== undefined && s.logLine.lineIndex !== undefined
        ? [s.logLine.lineIndex]
        : [],
    ),
  );
  const listed = Object.values(combat.units).flatMap((u) => (u?.info ? 1 : []));
  const targeted = [
    // the roster rows, one by one
    ...Array.from({ length: listed.length + 2 }, (_, i) => i).flatMap(at),
    ...Object.values(changed).flatMap(around),
    ...around((facts?.unsettled ?? []).map((u) => u.from)),
    ...some((facts?.unsettled ?? []).map((u) => u.until), most).flatMap(at),
    ...around(lagging),
    { ms: endMs, cut: "after" as const },
  ];
  const key = (p: Place) => `${p.ms}|${typeof p.cut === "string" ? p.cut : p.cut.line}`;
  return [...new Map([...evenly, ...targeted].map((p) => [key(p), p])).values()];
}

export { cutFallbacks };
