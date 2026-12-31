import type { ParsedLine } from "../l1/types";
import { nilAttackerReader } from "./nilAttackerAbsorbs";
import { rosterReader, type SettledUnit } from "./roster";
import { isSwingLine, swingLandedTwins, swingTwinKey } from "./swingTwins";

/** What a round's rows made of a unit from this line on. */
export interface RosterFact extends SettledUnit {
  line: number;
  id: string;
}

/**
 * A row a later one had the parser read differently: from line `from` up to,
 * not including, line `until` it stood as it reads by itself (`alone`), or was
 * dropped (`absent`), where the whole round has it the other way.
 */
export interface UnsettledRow {
  line: number;
  from: number;
  until: number;
  as: "alone" | "absent";
}

/**
 * What the parser works out across rows, with the line each piece rests on.
 * A parsed round holds only where that ends up; a reader that asks how the
 * round stood at a line needs these beside it.
 *  - `roster`: a unit's name, kind, side by flags and owner (`rosterReader`);
 *  - `unsettled`: a SWING_DAMAGE row before the LANDED row of its swing
 *    (`swingLandedTwins`), and an absorb row before the hit that names its
 *    attacker (`nilAttackerReader`).
 */
export interface RoundFacts {
  roster: RosterFact[];
  unsettled: UnsettledRow[];
}

const same = (a: SettledUnit | undefined, b: SettledUnit) =>
  a !== undefined &&
  a.name === b.name &&
  a.kind === b.kind &&
  a.reaction === b.reaction &&
  a.ownerId === b.ownerId;

/** Fed a segment's records in order, each with its `lineIndex`. */
export function roundFactsReader(): {
  step(record: ParsedLine): void;
  facts(): RoundFacts;
} {
  const roster = rosterReader();
  const nil = nilAttackerReader();
  const said = new Map<string, SettledUnit>();
  const out: RoundFacts = { roster: [], unsettled: [] };
  const swings = new Map<string, ParsedLine[]>();
  /** a swing row's readings so far: from which line, dropped or not */
  const readings = new Map<
    number,
    Array<{ from: number; dropped: boolean }>
  >();
  return {
    step(record) {
      const line = record.lineIndex!;
      for (const id of roster.step(record)) {
        const now = roster.settled(id);
        if (!now || same(said.get(id), now)) continue;
        said.set(id, now);
        out.roster.push({ line, id, ...now });
      }
      for (const { absorb } of nil(record))
        out.unsettled.push({
          line: absorb.lineIndex!,
          from: absorb.lineIndex!,
          until: line,
          as: "alone",
        });
      if (!isSwingLine(record)) return;
      const key = swingTwinKey(record);
      const group = swings.get(key) ?? [];
      swings.set(key, group);
      group.push(record);
      const dropped = new Set(swingLandedTwins(group).values());
      for (const r of group) {
        if (r.eventName !== "SWING_DAMAGE") continue;
        const at = readings.get(r.lineIndex!) ?? [];
        readings.set(r.lineIndex!, at);
        const is = dropped.has(r);
        if (at.at(-1)?.dropped !== is) at.push({ from: line, dropped: is });
      }
    },
    facts() {
      const unsettled = [...out.unsettled];
      for (const [line, at] of readings) {
        const last = at.at(-1)!.dropped;
        for (const [i, { from, dropped }] of at.entries())
          if (dropped !== last)
            unsettled.push({
              line,
              from,
              until: at[i + 1]!.from,
              as: dropped ? "absent" : "alone",
            });
      }
      unsettled.sort((a, b) => a.line - b.line || a.from - b.from);
      return { roster: out.roster, unsettled };
    },
  };
}
