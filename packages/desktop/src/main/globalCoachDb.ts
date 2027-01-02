import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";

import {
  COMPUTED_COLUMNS,
  type FactCell,
  type FactTable,
  type FactUnit,
  LOG_COLUMNS,
  type LogTable,
  MATCH_FACTS_SCHEMA_VERSION,
} from "@gladlog/analysis/src/matchFacts/types";

import {
  type CoachCoverage,
  type CoachLedger,
  type CoachMoment,
  LOG_MATCH_CAP,
  nameHider,
} from "../shared/globalCoach";
import type { MatchFacts, StoredRoundFacts } from "../shared/matchFacts";
import { readMatchFacts } from "./matchFactsFile";
import { readMatchRecord } from "./matchRecord";

/** One stored match a question is about. */
export interface FactsSource {
  matchId: string;
  dir: string;
  startMs: number;
  /** Only this round of it. */
  roundIndex?: number;
}

export interface CoachDb {
  ledger: CoachLedger;
  coverage: CoachCoverage;
  /** The CREATE TABLE lines, as the model reads them. */
  schema: string;
  /** One SELECT. Throws what is wrong with it, in words for the model. */
  query(sql: string): { columns: string[]; rows: unknown[][]; total: number };
  /** The rows of a SELECT r, t_s, label that are moments of a round. */
  moments(sql: string): { moments: CoachMoment[]; dropped: number };
  close(): void;
}

const MAX_ROWS = 200;
const MAX_MOMENTS = 500;
const MAX_LABEL = 120;
/** A join without its condition runs for ever: counting stops here. */
const MAX_SCANNED = 2_000_000;

// vitest 2 resolves an import of "node:sqlite" to a package named "sqlite"
const sqlite = () => process.getBuiltinModule("node:sqlite");

const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const pad = (n: number) => String(n).padStart(2, "0");
/** "2027-01-01 20:03", in the player's own time zone. */
const localTime = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** How a stored column becomes table columns: a unit is its tag and its side,
 * a time is in seconds, a spell is its English name. */
type Column = { kind: "unit" | "seconds" | "spell" | "plain"; names: string[] };
function columnOf(name: string): Column {
  if (name === "unit") return { kind: "unit", names: ["unit", "unit_side"] };
  if (name.endsWith("Unit")) {
    const base = snake(name.slice(0, -4));
    return { kind: "unit", names: [base, `${base}_side`] };
  }
  if (name === "ms") return { kind: "seconds", names: ["t_s"] };
  if (name.endsWith("Ms"))
    return { kind: "seconds", names: [`${snake(name.slice(0, -2))}_s`] };
  if (name === "spell" || name.endsWith("Spell"))
    return { kind: "spell", names: [snake(name)] };
  return { kind: "plain", names: [snake(name)] };
}
const factTable = (columns: readonly string[]) =>
  ["r", ...columns.flatMap((c) => columnOf(c).names)].join(", ");

const LOG_TABLES = Object.keys(LOG_COLUMNS) as LogTable[];
/** Read only when a query names them: they are 50 times the rest. */
const LAZY = [...LOG_TABLES.map(snake), "report_text"];

const TABLES: [name: string, columns: string][] = [
  [
    "rounds",
    "r INTEGER PRIMARY KEY, match_id, round, rounds_in_match, bracket, match_start, start_local, day, duration_s, my_spec, result, allies, enemies, problems",
  ],
  // without the app's id of an event: it is made of names and GUIDs
  ["candidates", "r, type, t_s, units, spell, facts"],
  ["reports", "r, title, explanation, category"],
  ["talks", "r, asked_at, question, answer"],
  ...Object.entries(COMPUTED_COLUMNS).map(
    ([t, c]) => [snake(t), factTable(c)] as [string, string],
  ),
  ...LOG_TABLES.map(
    (t) => [snake(t), factTable(LOG_COLUMNS[t])] as [string, string],
  ),
  ["report_text", "r, n, line"],
];

/** The statement without strings and comments: what is left shows its first
 * word, the tables it names, and whether a second statement follows. */
const bare = (sql: string) =>
  sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g,
    (m) =>
      m[0] === "'" ? "''" : m[0] === '"' ? m.replace(/[";]/g, " ") : " ",
  );

/** How units are written for the model: a player as a tag and a spec. */
export function unitNames(
  units: FactUnit[],
  numberOf: (name: string) => number | undefined,
): string[] {
  const player = (u: FactUnit) =>
    u.side === "me" ? "me" : `{p${numberOf(u.name) ?? 0}}`;
  return units.map((u) => {
    if (u.player) return `${player(u)}(${u.spec ?? "?"})`;
    const owner = u.owner === null ? undefined : units[u.owner];
    return owner?.player ? `${u.name}[of ${player(owner)}]` : u.name;
  });
}

/** The facts of the asked matches as tables one can query. Names of players
 * are replaced by tags everywhere. `sources` come newest first. */
export function openCoachDb(o: {
  matchesDir: string;
  sources: FactsSource[];
  ledger: CoachLedger;
}): CoachDb {
  const ledger = structuredClone(o.ledger);
  const db: DatabaseSync = new (sqlite().DatabaseSync)(":memory:");
  for (const [name, columns] of TABLES)
    db.exec(`CREATE TABLE ${name}(${columns})`);

  const inserts = new Map<string, StatementSync>();
  const insert = (table: string, row: SQLInputValue[]) => {
    let s = inserts.get(table);
    if (!s) {
      const marks = row.map(() => "?").join(",");
      inserts.set(
        table,
        (s = db.prepare(`INSERT INTO ${table} VALUES(${marks})`)),
      );
    }
    s.run(...row);
  };

  const roundNo = new Map(ledger.rounds.map((x, i) => [x.roundId, i + 1]));
  const playerNo = new Map(ledger.players.map((p, i) => [p.name, i + 1]));
  const durations = new Map<number, number>();

  /** Numbers for this round's players, and the round's own. */
  const enter = (facts: MatchFacts, round: StoredRoundFacts, at: number) => {
    for (const u of round.units) {
      if (!u.player) continue;
      if (u.side === "me") {
        if (!ledger.me.includes(u.name)) ledger.me.push(u.name);
      } else if (!playerNo.has(u.name)) {
        ledger.players.push({ name: u.name, spec: u.spec ?? "" });
        playerNo.set(u.name, ledger.players.length);
      }
    }
    let r = roundNo.get(round.roundId);
    if (r === undefined) {
      const me = round.me === null ? undefined : round.units[round.me];
      ledger.rounds.push({
        roundId: round.roundId,
        matchId: facts.matchId,
        roundIndex: at,
        roundsInMatch: facts.rounds.length,
        matchStartMs: facts.rounds[0]!.startMs,
        spec: me?.spec ?? null,
      });
      roundNo.set(round.roundId, (r = ledger.rounds.length));
    }
    return r;
  };

  const named = (units: FactUnit[]) =>
    unitNames(units, (name) => playerNo.get(name));

  const addFacts = (
    r: number,
    table: string,
    t: FactTable,
    round: StoredRoundFacts,
    names: string[],
  ) => {
    const kinds = t.columns.map((c) => columnOf(c).kind);
    for (const cells of t.rows) {
      const row: SQLInputValue[] = [r];
      cells.forEach((v: FactCell, i) => {
        if (kinds[i] === "unit") {
          const at = v as number | null;
          row.push(
            at === null ? null : names[at]!,
            at === null ? null : round.units[at]!.side,
          );
        } else if (v === null) row.push(null);
        else if (kinds[i] === "seconds") row.push((v as number) / 1000);
        else if (kinds[i] === "spell")
          row.push(round.spells[String(v)]?.[0] ?? String(v));
        else row.push(v);
      });
      insert(table, row);
    }
  };

  const inScope = (facts: MatchFacts, source: FactsSource) =>
    facts.rounds
      .map((round, at) => ({ round, at }))
      .filter(
        ({ at }) =>
          source.roundIndex === undefined || source.roundIndex === at,
      );
  const readable = (source: FactsSource) => {
    const facts = readMatchFacts(source.dir);
    return facts?.producer.schema === MATCH_FACTS_SCHEMA_VERSION &&
      inScope(facts, source).length > 0
      ? facts
      : null;
  };

  const found: FactsSource[] = [];
  let rounds = 0;
  db.exec("BEGIN");
  for (const source of o.sources) {
    const facts = readable(source);
    if (!facts) continue;
    found.push(source);
    for (const { round, at } of inScope(facts, source)) {
      rounds++;
      const r = enter(facts, round, at);
      const names = named(round.units);
      const team = (side: string) =>
        names
          .filter((_, i) => round.units[i]!.player && round.units[i]!.side === side)
          .join(", ");
      const duration = (round.endMs - round.startMs) / 1000;
      durations.set(r, duration);
      insert("rounds", [
        r,
        facts.matchId,
        at + 1,
        facts.rounds.length,
        round.bracket,
        localTime(facts.rounds[0]!.startMs),
        localTime(round.startMs),
        localTime(round.startMs).slice(0, 10),
        duration,
        ledger.rounds[r - 1]!.spec,
        round.won === null ? null : round.won ? "win" : "loss",
        team("ally"),
        team("enemy"),
        round.errors.join("; ") || null,
      ]);
      // only this round's players: the whole ledger would be slow, and a
      // stranger's name that is an everyday word would be replaced for nothing
      const hide = nameHider({ ...ledger, players: onlyOf(round, ledger) });
      for (const c of round.report?.candidates ?? [])
        insert("candidates", [
          r,
          c.type,
          c.t ?? null,
          hide((c.unitNames ?? []).join(", ")),
          c.spell ?? null,
          hide(JSON.stringify(c.facts ?? {})),
        ]);
      const record = readMatchRecord(o.matchesDir, round.roundId);
      for (const f of record?.audit?.findings ?? [])
        insert("reports", [
          r,
          hide(f.title ?? ""),
          hide(f.explanation ?? ""),
          f.category ?? null,
        ]);
      for (const t of record?.turns ?? [])
        insert("talks", [
          r,
          localTime(t.askedAt),
          hide(t.question),
          hide(t.answer),
        ]);
      for (const [name, t] of Object.entries(round.computed))
        addFacts(r, snake(name), t, round, names);
    }
  }
  db.exec("COMMIT");
  db.exec("PRAGMA query_only=ON");

  const loaded = new Set<string>();
  const load = (tables: string[]) => {
    db.exec("PRAGMA query_only=OFF");
    db.exec("BEGIN");
    try {
      for (const source of found.slice(0, LOG_MATCH_CAP)) {
        const facts = readable(source);
        if (!facts) continue;
        for (const { round } of inScope(facts, source)) {
          const r = roundNo.get(round.roundId)!;
          const names = named(round.units);
          for (const t of LOG_TABLES)
            if (tables.includes(snake(t)))
              addFacts(r, snake(t), round.log[t], round, names);
          if (tables.includes("report_text") && round.report) {
            const hide = nameHider({ ...ledger, players: onlyOf(round, ledger) });
            hide(round.report.context)
              .split("\n")
              .forEach((line, n) => insert("report_text", [r, n + 1, line]));
          }
        }
      }
      db.exec("COMMIT");
      for (const t of tables) {
        db.exec(`CREATE INDEX ix_${t} ON ${t}(r)`);
        loaded.add(t);
      }
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    } finally {
      db.exec("PRAGMA query_only=ON");
    }
  };

  const run = (sql: string, keep: number) => {
    const words = bare(sql).trim().replace(/[;\s]+$/, "");
    if (!/^(select|with)\b/i.test(words))
      throw new Error("only SELECT or WITH ... SELECT is allowed");
    if (words.includes(";")) throw new Error("one statement per query");
    // SQLite takes a table's name in single quotes too
    const need = LAZY.filter(
      (t) =>
        !loaded.has(t) &&
        (new RegExp(`\\b${t}\\b`, "i").test(words) ||
          new RegExp(`(?:\\bfrom|\\bjoin|,)\\s*'${t}'`, "i").test(sql)),
    );
    if (need.length > 0) load(need);
    const statement = db.prepare(sql);
    const columns = statement.columns().map((c) => c.name);
    // rows as arrays: as objects, two columns of one name would become one
    statement.setReturnArrays(true);
    const rows: unknown[][] = [];
    let total = 0;
    for (const row of statement.iterate() as Iterable<unknown>) {
      if (++total > MAX_SCANNED)
        throw new Error("too many rows: check the join, or aggregate");
      if (rows.length < keep) rows.push(row as unknown[]);
    }
    return { columns, rows, total };
  };

  return {
    ledger,
    coverage: {
      matches: found.length,
      rounds,
      logMatches: Math.min(found.length, LOG_MATCH_CAP),
      missing: o.sources.length - found.length,
    },
    schema: TABLES.map(([name, columns]) => `${name}(${columns})`).join("\n"),
    query: (sql) => run(sql, MAX_ROWS),
    moments(sql) {
      const { columns, rows, total } = run(sql, MAX_SCANNED);
      const at = ["r", "t_s", "label"].map((c) => columns.indexOf(c));
      if (at.includes(-1))
        throw new Error("moments need the columns r, t_s, label");
      const moments: CoachMoment[] = [];
      for (const row of rows) {
        const [r, tS, label] = at.map((i) => row[i]);
        const end = typeof r === "number" ? durations.get(r) : undefined;
        if (end === undefined || typeof tS !== "number") continue;
        if (tS < 0 || tS > end || moments.length >= MAX_MOMENTS) continue;
        moments.push({
          r: r as number,
          tS,
          label: String(label ?? "").slice(0, MAX_LABEL),
        });
      }
      return { moments, dropped: total - moments.length };
    },
    close: () => db.close(),
  };
}

/** The ledger's players with everyone who was not in this round blanked, so
 * that the tags keep their numbers. */
function onlyOf(round: StoredRoundFacts, ledger: CoachLedger) {
  const here = new Set(round.units.map((u) => u.name));
  return ledger.players.map((p) =>
    here.has(p.name) ? p : { name: "", spec: p.spec },
  );
}
