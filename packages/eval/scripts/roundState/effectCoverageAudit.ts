/** Raw witnessed replay checks beyond simple APPLIED/REMOVED pairs.
 * tsx effectCoverageAudit.ts MANIFEST OUTPUT SHARD */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureAnalysisData, roundState } from "@gladlog/analysis";
import { abilityProfile } from "@gladlog/analysis/src/data/abilityProfile";
import {
  RESYNC_BATCH_MIN_APPLIED,
  RESYNC_BATCH_SPAN_MS,
} from "@gladlog/analysis/src/utils/resyncBatch";
import {
  GladLogParser,
  type GladMatch,
  type GladShuffleRound,
  parseLine,
} from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";

import { readLogLines } from "../../src/corpus/logLines";
import { splitTeams } from "../../src/explore/storeAccess";
import { isMainScan } from "../verify/scan";
import { auditControlId } from "./controlAudit";

const APPLIED = "SPELL_AURA_APPLIED";
const REMOVED = "SPELL_AURA_REMOVED";
const REFRESH = "SPELL_AURA_REFRESH";
const DOSE_UP = "SPELL_AURA_APPLIED_DOSE";
const DOSE_DOWN = "SPELL_AURA_REMOVED_DOSE";
const DISPEL = "SPELL_DISPEL";
const BROKEN = new Set(["SPELL_AURA_BROKEN", "SPELL_AURA_BROKEN_SPELL"]);
const INTEREST =
  / {2}(?:SPELL_(?:AURA_(?:APPLIED|REMOVED|REFRESH|APPLIED_DOSE|REMOVED_DOSE|BROKEN|BROKEN_SPELL)|DISPEL)|UNIT_DIED),/;
type Lane = "defense" | "control";
type Kind =
  | "refresh"
  | "retained-dose"
  | "dispel"
  | "broken"
  | "relist"
  | "dose-without-count"
  | "paired-tail";
type Evidence = {
  lane: Lane;
  kind: Kind;
  line: number;
  ms: number;
  id: string;
  target: string;
  sources: string[];
  expected: boolean | null;
  why?: string;
};
type Row = {
  event: string;
  ms: number;
  line: number;
  actor: string;
  target: string;
  id: string;
  lane: Lane;
  amount?: number;
};

export function extraEffectWitnesses(
  lines: readonly string[],
  start: number,
  end: number,
  holders: ReadonlySet<string>,
): Evidence[] {
  const rows: Row[] = [];
  const applied = new Map<string, number[]>();
  const deaths = new Map<string, number[]>();
  for (const [line, text] of lines.entries()) {
    if (!INTEREST.test(text)) continue;
    const r = parseLine(text);
    if (!r?.base || r.timestamp < start || r.timestamp >= end) continue;
    const { destGuid: target, srcGuid: actor } = r.base;
    if (!holders.has(target)) continue;
    if (r.eventName === "UNIT_DIED" && !r.unitDied?.unconscious)
      deaths.set(target, [...(deaths.get(target) ?? []), r.timestamp]);
    if (!r.spell) continue;
    if (r.eventName === APPLIED) {
      const bucket = applied.get(target);
      if (bucket) bucket.push(r.timestamp);
      else applied.set(target, [r.timestamp]);
    }
    const dispel = r.eventName === DISPEL;
    const aura = dispel ? r.params[14] : r.aura?.auraType;
    const id = String(dispel ? r.extraSpell?.extraSpellId : r.spell.spellId);
    const profile = aura === "BUFF" ? abilityProfile(id) : undefined;
    const lane =
      aura === "DEBUFF" && auditControlId(id)
        ? "control"
        : profile &&
            (profile.immuneSchools || profile.absorbs || profile.mitigationPct)
          ? "defense"
          : null;
    if (lane)
      rows.push({
        lane,
        line,
        target,
        actor,
        id,
        ms: r.timestamp,
        event: r.eventName,
        amount: r.aura?.amount,
      });
  }
  const resync = (r: Row) =>
    (applied.get(r.target) ?? []).filter(
      (ms) => Math.abs(r.ms - ms) <= RESYNC_BATCH_SPAN_MS,
    ).length >= RESYNC_BATCH_MIN_APPLIED;
  const active = new Map<string, Set<string>>();
  const plainOpens = new Map<string, Row | null>();
  const previousRemoval = new Map<string, number>();
  const lastAt = new Map<string, number>();
  const witnesses: Evidence[] = [];
  const key = (r: Row) => r.target + "|" + r.id;
  const isVisible = (r: Row) =>
    r.event === APPLIED ||
    r.event === REFRESH ||
    ((r.event === DOSE_UP || r.event === DOSE_DOWN) && (r.amount ?? 0) > 0);
  for (const r of rows) lastAt.set(key(r) + "|" + r.ms, r.line);
  for (const r of rows) {
    const k = key(r);
    const open = active.get(k) ?? new Set<string>();
    active.set(k, open);
    const sameTickHasLaterRow = lastAt.get(k + "|" + r.ms) !== r.line;
    const life = k + "|" + r.actor;
    function emit(
      kind: Kind,
      sources: string[],
      expected: boolean | null,
      why?: string,
    ) {
      witnesses.push({
        lane: r.lane,
        line: r.line,
        ms: r.ms,
        id: r.id,
        target: r.target,
        kind,
        sources,
        expected,
        ...(why ? { why } : {}),
      });
    }
    if (r.event === DISPEL || BROKEN.has(r.event)) {
      const kind = r.event === DISPEL ? "dispel" : "broken";
      const sources = [...open];
      if (sources.length !== 1) emit(kind, sources, null, "caster-not-unique");
      else if (sameTickHasLaterRow)
        emit(kind, sources, null, "another-same-ms-transition");
      else emit(kind, sources, false);
      for (const source of sources) plainOpens.delete(k + "|" + source);
      if (sources.length === 1) open.clear();
    } else if (r.event === REMOVED) {
      const first = plainOpens.get(life);
      plainOpens.delete(life);
      open.delete(r.actor);
      previousRemoval.set(life, r.ms);
      if (first && r.ms - first.ms >= 2) {
        const why = sameTickHasLaterRow
          ? "another-same-ms-transition"
          : (deaths.get(r.target) ?? []).some(
                (ms) => first.ms <= ms && ms <= r.ms,
              )
            ? "crosses-death"
            : null;
        witnesses.push({
          lane: r.lane,
          line: r.line,
          ms: r.ms - 1,
          id: r.id,
          target: r.target,
          kind: "paired-tail",
          sources: [r.actor],
          expected: why ? null : true,
          ...(why ? { why } : {}),
        });
      }
    } else if (isVisible(r)) {
      const kind =
        r.event === REFRESH
          ? "refresh"
          : r.event === APPLIED
            ? resync(r)
              ? "relist"
              : null
            : "retained-dose";
      if (kind) {
        if (sameTickHasLaterRow)
          emit(kind, [r.actor], null, "another-same-ms-transition");
        else emit(kind, [r.actor], true);
      }
      plainOpens.set(
        life,
        r.event === APPLIED &&
          !kind &&
          !open.has(r.actor) &&
          previousRemoval.get(life) !== r.ms
          ? r
          : null,
      );
      // Keeps only the evidence to identify a later dispel's aura caster.
      // Re-listing proves simultaneous presence, never a new cast or DR step.
      open.add(r.actor);
    } else {
      plainOpens.delete(life);
      emit("dose-without-count", [r.actor], null, "zero-or-unstated-stack");
    }
  }
  return witnesses;
}

if (isMainScan(import.meta.url)) {
  const [manifest, out, part] = process.argv.slice(2);
  if (!/^[0-3]$/.test(part)) throw Error("Shard must be 0..3");
  await ensureAnalysisData();
  mkdirSync(out, { recursive: true });
  const files = readFileSync(manifest, "utf8").trim().split(/\r?\n/);
  for (const [i, file] of files.entries()) {
    if (i % 4 !== Number(part)) continue;
    const parser = new GladLogParser();
    const matches: (GladMatch | GladShuffleRound)[] = [];
    parser.on("match", (m) => matches.push(m));
    parser.on("shuffle", (s) => matches.push(...s.rounds));
    for (const line of readLogLines(file, { crlf: true })) parser.push(line);
    parser.end();
    if (!matches.length) throw Error("No rounds in file " + i);
    for (const m of matches) {
      const c = toLegacyMatch({ ...m, kind: "match", rawLines: [] });
      const { friends, enemies } = splitTeams(c);
      const state = roundState(c, friends, enemies);
      const rows = extraEffectWitnesses(
        m.rawLines,
        c.startTime,
        c.startTime + Math.round(1000 * state.duration),
        new Set(state.players.map((p) => p.id)),
      );
      const counts: Record<string, number> = {};
      const examples = [];
      const inc = (name: string) => (counts[name] = (counts[name] ?? 0) + 1);
      for (const row of rows) {
        const key = row.lane + "|" + row.kind;
        if (row.expected === null) {
          inc(key + "|unknown|" + row.why);
          continue;
        }
        for (const mode of ["live", "review"] as const) {
          if (row.kind === "paired-tail" && mode === "live") continue;
          const unit = state
            .at((row.ms - c.startTime) / 1000, mode)
            .unit(row.target);
          if (unit.dead) {
            inc(key + "|" + mode + "|unknown|death");
            continue;
          }
          const effects = row.lane === "control" ? unit.controls : unit.effects;
          const observed = effects.some(
            (effect) =>
              effect.id === row.id && row.sources.includes(effect.source),
          );
          inc(
            key +
              "|" +
              mode +
              "|" +
              (observed === row.expected ? "agree" : "conflict"),
          );
          if (observed !== row.expected)
            examples.push({ ...row, mode, observed });
        }
      }
      writeFileSync(
        join(out, c.startTime + ".json"),
        JSON.stringify({ file, start: c.startTime, counts, examples }),
        { flag: "wx" },
      );
    }
  }
}
