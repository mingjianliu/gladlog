import type { FactTable } from "@gladlog/analysis/src/matchFacts/types";

import type {
  CoachLedger,
  CoachMoment,
  CoachMomentDetail,
} from "../shared/globalCoach";
import type { StoredRoundFacts } from "../shared/matchFacts";
import { unitNames } from "./globalCoachDb";
import { readMatchFacts } from "./matchFactsFile";

const AROUND_MS = 5_000;
const MAX_ROWS = 40;

type Cell = string | number | null;
const objects = (t: FactTable | undefined, from: number, to: number) =>
  (t?.rows ?? [])
    .map(
      (row) =>
        Object.fromEntries(t!.columns.map((c, i) => [c, row[i]!])) as Record<
          string,
          Cell
        >,
    )
    .filter((x) => (x.ms as number) >= from && (x.ms as number) <= to);

function around(
  round: StoredRoundFacts,
  ledger: CoachLedger,
  atMs: number,
): CoachMomentDetail {
  const no = new Map(ledger.players.map((p, i) => [p.name, i + 1]));
  const names = unitNames(round.units, (n) => no.get(n));
  const who = (u: Cell | undefined) =>
    typeof u === "number" ? (names[u] ?? null) : null;
  const spell = (s: Cell | undefined) =>
    s == null ? null : (round.spells[String(s)]?.[0] ?? String(s));
  const from = atMs - AROUND_MS;
  const to = atMs + AROUND_MS;
  const { computed, log } = round;

  const rows: CoachMomentDetail["rows"] = [];
  const add = (
    ms: Cell | undefined,
    by: string | null,
    what: CoachMomentDetail["rows"][number]["what"],
    s: string | null,
    target: string | null,
  ) => by && rows.push({ tS: (ms as number) / 1000, who: by, what, spell: s, target });
  // everything the player did, of the others only what decides a fight
  for (const e of objects(log.events, from, to))
    if (e.kind === "cast_success" && e.srcUnit === round.me)
      add(e.ms, who(e.srcUnit), "cast", spell(e.spell), who(e.dstUnit));
  for (const c of objects(computed.cooldownCasts, from, to))
    if (c.unit !== round.me)
      add(c.ms, who(c.unit), "cast", spell(c.spell), who(c.targetUnit));
  for (const c of objects(computed.ccReceived, from, to))
    add(c.ms, who(c.casterUnit), "control", spell(c.spell), who(c.holderUnit));
  for (const b of objects(computed.ccBreaks, from, to))
    if (!b.isRoot)
      add(b.ms, who(b.breakerUnit), "broken", spell(b.spell), who(b.holderUnit));
  for (const d of objects(computed.deaths, from, to))
    add(d.ms, who(d.unit), "death", null, null);
  rows.sort((a, b) => a.tS - b.tS);

  const samples = objects(log.samples, from, to);
  const hp = round.units.flatMap((u, i) => {
    if (!u.player || (u.side !== "me" && u.side !== "ally")) return [];
    const own = samples.filter((s) => s.unit === i && (s.maxHp as number) > 0);
    if (own.length === 0) return [];
    const pct = (s: Record<string, Cell>) =>
      Math.round((100 * (s.hp as number)) / (s.maxHp as number));
    return [{ who: names[i]!, from: pct(own[0]!), to: pct(own.at(-1)!) }];
  });
  return { rows: rows.slice(0, MAX_ROWS), hp };
}

/** One per moment, in their order; null where the match has no facts. */
export function momentDetails(o: {
  /** Match id to its folder. */
  dirs: Record<string, string>;
  ledger: CoachLedger;
  moments: readonly CoachMoment[];
}): (CoachMomentDetail | null)[] {
  const read = new Map<string, ReturnType<typeof readMatchFacts>>();
  return o.moments.map((m) => {
    const at = o.ledger.rounds[m.r - 1];
    const dir = at && o.dirs[at.matchId];
    if (!dir) return null;
    if (!read.has(dir)) read.set(dir, readMatchFacts(dir));
    const round = read
      .get(dir)
      ?.rounds.find((r) => r.roundId === at.roundId);
    return round ? around(round, o.ledger, m.tS * 1000) : null;
  });
}
