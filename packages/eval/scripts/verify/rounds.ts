/* eslint-disable @typescript-eslint/no-explicit-any -- the scans walk the untyped legacy parse objects (match.units, damageIn, absorbsIn) by the hundred */
/**
 * verify/rounds.ts — one walk of a capture for every scan: each archive is
 * parsed once, each round rebuilt once, and each owner's context handed to
 * every scan. Before this every scan parsed the corpus for itself (nine
 * times over) and rebuilt the legacy match per owner, which was about half
 * of all the machine time a verification round spent.
 *
 * The rows are shared between owners and between scans: a check reads them
 * and never writes them (`--freeze` proves it on a sample).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { combatUpToRoundOver } from "@gladlog/analysis/src/utils/arenaLeave";
import {
  landedWholeHit,
  refusedHitKey,
} from "@gladlog/analysis/src/utils/killAttempts";
import {
  parseRawStreams,
  type RawStreamsAbsolute,
} from "@gladlog/analysis/src/utils/rawStreams";
import { playableEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";

import {
  rawStreamsOfLines,
  readLogLines,
  unreadableLog,
} from "../../src/corpus/logLines";
import { timed } from "./timing";

export interface IContextFile {
  shard: string;
  name: string;
  fileNo: number;
  round: number;
  /** the capture's running owner number */
  ownerNo: number;
}

/** what every scan gets per captured owner context (one round as one owner
 * saw it) */
export interface IContext {
  f: IContextFile;
  /** `<shard>/<file>` of the capture */
  where: string;
  /** the round's raw archive path (line 1 of the context file) */
  archive: string;
  /** line 2 of the context file */
  ownerName: string;
  /** 1-based round in the archive (Solo Shuffle) */
  round: number;
  /** `${archive}#${round}` — owner-independent round identity */
  roundKey: string;
  text: string;
  /** the context's timeline lines (prompt text the gates read) */
  lines: string[];
  /** the findings menu text (`- id=… type=… facts={…}` rows + legend) */
  menu: string;
  /** the round's raw combat-log lines */
  rawLines: string[];
  /** the round as the product reads it: cut where a player left the arena
   * (T490); `logged` is the round as the log has it */
  legacy: any;
  logged: any;
  units: any[];
  /** units with `info` (players) */
  players: any[];
  byName: Map<string, any>;
  /** the context's `<unit id="N" name="…">` pid → unit */
  unitOfPid: (pid: string | undefined) => any;
  pidOf: (unitName: string) => string | undefined;
  /** undefined when the owner is not in the log's roster: most scans skip */
  owner: any;
  start: number;
  end: number;
  /** the product's end of play (playableEndMs), ≤ end */
  roundEndAt: number;
  /** lazily parsed raw streams of the round (castFailed, …) */
  rawStreams: () => ReturnType<typeof parseRawStreams>;
  /** lazily parsed absolute-time raw streams of the whole archive */
  rawAbsolute: () => RawStreamsAbsolute;
  /** the archive's lines (`text.split("\n")` of the whole file — never the
   * text itself: a log past V8's string limit has none, GH #228 / T451) */
  fileLines: () => readonly string[];
  /** every round of the archive as logged (`toLegacyMatch`, uncut), in
   * order, as its landed whole hits (`archiveRoundHits`) — a Solo Shuffle's
   * other rounds (pipeline T623's measured-only would-fill count); built on
   * first ask, once per archive, from a parse of its own: the walk drops a
   * round's rows after its last owner (codex 85-tk-L2-T623-1 #4) */
  archiveRoundHits: () => readonly IArchiveRoundHits[];
}

interface IRound {
  item: GladMatch;
  rawLines: string[];
  legacy: any;
  logged: any;
  units: any[];
  players: any[];
  byName: Map<string, any>;
  start: number;
  end: number;
  roundEndAt: number;
  streams?: ReturnType<typeof parseRawStreams>;
}

/** every context of a capture: by shard, archive, round and owner. One round
 * sits together, so it can be dropped after its last owner, and the order does
 * not hang on what `readdir` returns (on APFS, not name order). */
export function listContextFiles(dir: string): IContextFile[] {
  const files: IContextFile[] = [];
  for (const shard of readdirSync(dir).filter((d) => /^s\d+$/.test(d))) {
    const cdir = join(dir, shard, "context");
    for (const name of readdirSync(cdir)) {
      const m = /^(\d+)-(\d+)-(\d+)\.txt$/.exec(name);
      if (m)
        files.push({
          shard,
          name,
          fileNo: +m[1]!,
          round: +m[2]!,
          ownerNo: +m[3]!,
        });
    }
  }
  return files.sort(
    (a, b) =>
      (a.shard === b.shard ? 0 : a.shard < b.shard ? -1 : 1) ||
      a.fileNo - b.fileNo ||
      a.round - b.round ||
      a.ownerNo - b.ownerNo,
  );
}

const PARSE_MS_PER_MB = 66;
const CHECKS_MS_PER_CONTEXT = 255;

/** cut the contexts into `n` contiguous runs of about the same cost, never
 * across an archive: whatever a scan keeps per round stays in one process,
 * and the runs joined back in order are the serial order. The costs are the
 * measured ones (2026-11-01: 66 ms/MB parse and rebuild, 255 ms per owner in
 * the checks). */
export function splitContexts(
  dir: string,
  files: IContextFile[],
  n: number,
  archiveDir = "",
): IContextFile[][] {
  const groups: Array<{ files: IContextFile[]; cost: number }> = [];
  for (const f of files) {
    const last = groups.at(-1);
    if (
      last &&
      last.files[0]!.shard === f.shard &&
      last.files[0]!.fileNo === f.fileNo
    ) {
      last.files.push(f);
      last.cost += CHECKS_MS_PER_CONTEXT;
      continue;
    }
    const head = readFileSync(join(dir, f.shard, "context", f.name), "utf8");
    const archive = head.slice(0, head.indexOf("\n"));
    const path = archive.startsWith("/")
      ? archive
      : resolve(archiveDir, archive);
    const mb = existsSync(path)
      ? (statSync(path).size / 1e6) * (path.endsWith(".gz") ? 10 : 1)
      : 0;
    groups.push({
      files: [f],
      cost: mb * PARSE_MS_PER_MB + CHECKS_MS_PER_CONTEXT,
    });
  }
  const total = groups.reduce((s, g) => s + g.cost, 0);
  const out: IContextFile[][] = Array.from({ length: n }, () => []);
  let sum = 0;
  for (const g of groups) {
    const i = Math.min(n - 1, Math.floor((sum / total) * n));
    out[i]!.push(...g.files);
    sum += g.cost;
  }
  return out;
}

export function parseLines(lines: readonly string[]): GladMatch[] {
  const parser = new GladLogParser();
  const items: GladMatch[] = [];
  parser.on("match", (m) => items.push(m));
  parser.on("shuffle", (s) => items.push(...(s.rounds as never[])));
  for (const line of lines) parser.push(line);
  parser.end();
  return items;
}

/** One logged round's landed whole hits (`landedWholeHit`) by attack
 * (`archiveHitKey`), and the match it belongs to: a shuffle's rounds share
 * `group`, a lone match has its own (codex 85-tk-L2-T623-1 #6). */
export interface IArchiveRoundHits {
  group: number;
  hits: ReadonlyMap<string, readonly number[]>;
}

/** `refusedHitKey` as one string */
export function archiveHitKey(k: {
  srcUnitId: string;
  kind: string;
  spellKey: string;
}): string {
  return `${k.srcUnitId}|${k.kind}|${k.spellKey}`;
}

/** The landed whole hits of one logged round by attack, over every unit's
 * `damageOut` (a pet's rows sit under its own id) */
export function roundHitsOf(legacy: any): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const u of Object.values(legacy?.units ?? {}) as any[])
    for (const d of u.damageOut ?? []) {
      const whole = landedWholeHit(d);
      if (whole === undefined) continue;
      const key = archiveHitKey(refusedHitKey(d));
      const xs = out.get(key);
      if (xs) xs.push(whole);
      else out.set(key, [whole]);
    }
  return out;
}

export function archiveRoundHitsOf(lines: readonly string[]): IArchiveRoundHits[] {
  const parser = new GladLogParser();
  const out: IArchiveRoundHits[] = [];
  let group = 0;
  const add = (m: GladMatch, g: number) => {
    let hits: Map<string, number[]> = new Map();
    try {
      hits = roundHitsOf(toLegacyMatch({ ...m, rawLines: [] } as GladMatch));
    } catch {
      // a round that does not convert has no hits to lend
    }
    out.push({ group: g, hits });
  };
  parser.on("match", (m) => add(m, group++));
  parser.on("shuffle", (s) => {
    const g = group++;
    for (const r of s.rounds as never[]) add(r, g);
  });
  for (const line of lines) parser.push(line);
  parser.end();
  return out;
}

function deepFreeze(o: any, seen = new Set<object>()): void {
  if (o === null || typeof o !== "object" || seen.has(o)) return;
  seen.add(o);
  if (ArrayBuffer.isView(o)) return;
  if (o instanceof Map || o instanceof Set) {
    for (const v of o.values()) deepFreeze(v, seen);
    if (o instanceof Map) for (const k of o.keys()) deepFreeze(k, seen);
    return;
  }
  for (const v of Object.values(o)) deepFreeze(v, seen);
  Object.freeze(o);
}

export function buildRound(item: GladMatch, freeze: boolean): IRound {
  const logged: any = toLegacyMatch({ ...item, rawLines: [] } as GladMatch);
  // the round the product reads: up to a player's leaving the arena (T490,
  // `combatUpToRoundOver` — the entry points' own cut)
  const legacy: any = combatUpToRoundOver(logged);
  const units = Object.values(legacy.units ?? {}) as any[];
  const start: number = legacy.startTime;
  const end: number = legacy.endTime;
  const round: IRound = {
    item,
    rawLines: ((item as any).rawLines ?? []) as string[],
    legacy,
    logged,
    units,
    players: units.filter((u) => u.info),
    byName: new Map(units.map((u) => [u.name, u])),
    start,
    end,
    roundEndAt: Math.min(
      end,
      playableEndMs(legacy as never, units as never) ?? Infinity,
    ),
  };
  if (freeze) deepFreeze([legacy, logged, item]);
  return round;
}

/** One unmapped context: `<shard>/<file> [<archive>] <reason>` — the context,
 * the archive its first line names, and why it could not be mapped back to a
 * parsed round (pipeline T452, retro #1: the wide run's 198 contexts read
 * "(archive)" and took 7.5 h to explain). `summarizeUnmapped` groups them. */
export function unmappedEntry(
  where: string,
  archive: string,
  reason: string,
): string {
  return `${where} [${archive}] ${reason.split("\n")[0]}`;
}

/** The unmapped contexts grouped by archive and reason, largest group first:
 * `N × [<archive>] <reason>  (e.g. <first context>)` — every group, so no
 * reason is cut off behind the first ten contexts. */
export function summarizeUnmapped(unmapped: readonly string[]): string[] {
  const groups = new Map<string, { n: number; first: string }>();
  for (const u of unmapped) {
    const m = /^(\S+) (\[[^\]]*\] .*)$/.exec(u);
    const key = m ? m[2]! : u;
    const g = groups.get(key);
    if (g) g.n++;
    else groups.set(key, { n: 1, first: m ? m[1]! : u });
  }
  return [...groups]
    .sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))
    .map(([key, g]) => `${g.n} × ${key}  (e.g. ${g.first})`);
}

/** hand every context of `files` to `visit`. A context that cannot be mapped
 * back to a parsed round goes to `unmapped`: any one fails the run. */
export function forEachContext(
  dir: string,
  files: IContextFile[],
  visit: (ctx: IContext) => void,
  unmapped: string[],
  opts: { archiveDir?: string; freeze?: boolean; textOnly?: boolean } = {},
): void {
  let cacheKey = "";
  let items: GladMatch[] = [];
  let fileLines: string[] = [];
  let archiveHits: IArchiveRoundHits[] | undefined;
  /** why the cached archive gave no rounds, when reading it failed */
  let archiveError: string | undefined;
  /** how many rounds the cached archive's parse gave */
  let parsedRounds = 0;
  const rounds = new Map<number, IRound | null>();
  /** why a round's rebuild threw, by round */
  const buildErrors = new Map<number, string>();
  // a long log holds a hundred rounds: each is dropped after its last owner,
  // or the rows of the whole archive stay alive with every cache keyed on them
  const lastOwner = new Map<string, number>();
  files.forEach((f, i) =>
    lastOwner.set(`${f.shard}:${f.fileNo}:${f.round}`, i),
  );
  for (const [i, f] of files.entries()) {
    const text = readFileSync(join(dir, f.shard, "context", f.name), "utf8");
    const findingsPath = join(dir, f.shard, "findings", f.name);
    const menu = existsSync(findingsPath)
      ? readFileSync(findingsPath, "utf8")
      : "";
    const [archive, ownerName] = text.split("\n", 2);
    if (!archive || !ownerName) {
      unmapped.push(
        unmappedEntry(
          `${f.shard}/${f.name}`,
          archive || "?",
          "the context file has no archive or owner line",
        ),
      );
      continue;
    }
    if (opts.textOnly) {
      visit({ f, text, menu, archive, ownerName } as IContext);
      continue;
    }
    // by manifest entry: a round of an entry is dropped after its last owner,
    // and an archive listed twice must not find the first entry's holes
    const key = `${f.shard}:${f.fileNo}:${archive}`;
    if (key !== cacheKey) {
      rounds.clear();
      buildErrors.clear();
      archiveError = undefined;
      const path = archive.startsWith("/")
        ? archive
        : resolve(opts.archiveDir ?? "", archive);
      try {
        // its lines, never one string (GH #228 / T451: a 570 MB archive threw
        // ERR_STRING_TOO_LONG here and every context of it went unmapped as
        // "(archive)", the same words as a missing round)
        const lines = timed("walk: read and gunzip", () => readLogLines(path));
        fileLines = lines;
        archiveHits = undefined;
        items = timed("walk: parse", () => parseLines(lines));
        parsedRounds = items.length;
      } catch (e) {
        parsedRounds = 0;
        items = [];
        fileLines = [];
        archiveHits = undefined;
        archiveError = e instanceof Error ? e.message : String(e);
        // stated as unmapped, which the parent aggregates and fails on: a
        // worker exiting 1 here read as a dead worker (codex
        // 85-tk-L2-T451-1 #6)
        unreadableLog(path, e, { statedByCaller: true });
      }
      cacheKey = key;
    }
    const item = items[f.round - 1];
    const where = `${f.shard}/${f.name}`;
    if (!item) {
      unmapped.push(
        unmappedEntry(
          where,
          archive,
          archiveError
            ? `archive unreadable — ${archiveError}`
            : `its round is not in this parse of the archive (${parsedRounds} round(s) parsed)`,
        ),
      );
      continue;
    }
    if (!rounds.has(f.round)) {
      try {
        const built = timed("walk: rebuild round", () =>
          buildRound(item, opts.freeze ?? false),
        );
        rounds.set(f.round, built);
      } catch (e) {
        rounds.set(f.round, null);
        buildErrors.set(f.round, e instanceof Error ? e.message : String(e));
      }
    }
    const r = rounds.get(f.round);
    if (!r) {
      unmapped.push(
        unmappedEntry(
          where,
          archive,
          `rebuilding the round threw — ${buildErrors.get(f.round) ?? "?"}`,
        ),
      );
      continue;
    }
    const lines = text.split("\n");
    const pidName = new Map<string, string>();
    for (const l of lines) {
      const u = /<unit id="(\d+)" name="([^"]+)"/.exec(l);
      if (u) pidName.set(u[1]!, u[2]!);
    }
    const pidByName = new Map<string, string>();
    for (const [pid, n] of pidName) pidByName.set(n, pid);
    // the rendered roster and this parse must name the round's units alike:
    // every check finds a unit's lines through its name (`pidOf`), so a
    // capture rendered by a parser that names a unit differently (T78: a
    // player logged bare first is named in its realm form) leaves that
    // unit's rows unchecked without a word — 605 one round, enemyDefForward
    // checked 10 -> 0. Unmapped fails the run instead.
    const unparsed = [...pidName].filter(([, n]) => !r.byName.has(n));
    if (unparsed.length > 0) {
      unmapped.push(
        unmappedEntry(
          where,
          archive,
          `roster unit ${unparsed.map(([pid]) => pid).join(", ")} is not a unit of this parse under that name — the capture was rendered by another parser; render it again with this code`,
        ),
      );
      continue;
    }
    visit({
      f,
      where,
      archive,
      ownerName,
      round: f.round,
      roundKey: `${archive}#${f.round}`,
      text,
      lines,
      menu,
      rawLines: r.rawLines,
      legacy: r.legacy,
      logged: r.logged,
      units: r.units,
      players: r.players,
      byName: r.byName,
      unitOfPid: (pid) =>
        pid ? r.byName.get(pidName.get(pid) ?? "") : undefined,
      pidOf: (n) => pidByName.get(n),
      owner: r.byName.get(ownerName),
      start: r.start,
      end: r.end,
      roundEndAt: r.roundEndAt,
      rawStreams: () => {
        if (!r.streams) {
          r.streams = parseRawStreams(
            r.rawLines.join("\n"),
            r.start,
            (r.end - r.start) / 1000,
          );
          if (opts.freeze) deepFreeze(r.streams);
        }
        return r.streams;
      },
      rawAbsolute: () => rawStreamsOfLines(fileLines),
      fileLines: () => fileLines,
      archiveRoundHits: () => (archiveHits ??= archiveRoundHitsOf(fileLines)),
    });
    if (lastOwner.get(`${f.shard}:${f.fileNo}:${f.round}`) === i) {
      rounds.delete(f.round);
      delete items[f.round - 1];
    }
  }
}
