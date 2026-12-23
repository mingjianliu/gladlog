/**
 * durationTalentScan.ts — GH #96 M5: do the 35 DB2 talent duration modifiers
 * (aura 107 / 108, SpellModOp 1) that no code reads show up in how long the
 * target aura actually lasts on casters who hold the talent?
 *
 * Why: the talent catalog × gap audit (reports/talent-catalog-2026-09-13/
 * gapAudit.json `duration`) lists 35 (talent → aura) duration modifiers
 * outside BUFF_DURATION_TALENT_MODIFIERS / CC_DURATION_TALENT_MODIFIERS
 * (Ironbark +4 s, Rallying Cry +3 s, Darkness +3 s, …). buffDurationScan's GAP
 * half nominates by aura; it never splits by a specific talent. Game-Behaviour
 * Rule legs: DB2 row + mask are the audit; this is the corpus split.
 *
 * Cells (same as buffDurationScan, so the two scans agree on what a lifetime
 * is): one (aura, caster) per round; clean lifetimes APPLIED → REMOVED with no
 * REFRESH in between, rounded to 0.5 s; cell value = mode when ≥ 3 segments
 * and ≥ 60 % share one value. Ownership: `talentModifierOwnershipOf` (the
 * shared talent-modifier predicate — plain `talentOwnershipOf` reads another
 * spec's talent as baseline, M3b run 1).
 *
 * PREDECLARED RULE (written 2026-09-13 before the first run, committed with
 * this file):
 *  - base = the modal value among NON-holder cells if ≥ 10 of them, else
 *    `buffFullDurationForCaster(aura, undefined)` (the typical caster value);
 *  - expected for holders = base + value/1000 s for aura 107 (flat ms), or
 *    base × (1 + value/100) for aura 108 (percent);
 *  - PROMOTE when ≥ 20 holder cells and ≥ 50 % of holder cells sit within
 *    ±0.5 s of expected, and expected is LONGER than base (Game-Behaviour Rule
 *    7: a shorter observation can be early removal, so reductions are never
 *    promoted from lifetimes — they need a mechanism, and CC keeps its
 *    official number regardless);
 *  - otherwise: NOT PROMOTED, with the reason (few holders / holders at base /
 *    holders elsewhere / reduction / value 0 = scripted amount).
 * Cast → aura alias (added after run 1, before run 2; the rule above is
 * unchanged): 13 targets are CAST ids whose aura carries a different id
 * (Rallying Cry 97462 → 97463, Darkness 196718 → 209426), so run 1 saw no
 * cells for them. When the target id itself yields no cells, the scan measures
 * the aura the caster applies within 300 ms after casting the target, if one
 * aura holds ≥ 80 % of those co-applications. The alias is printed.
 *
 * A promotion is a candidate for the hand table; it still needs the rank
 * semantics read from COMBATANT_INFO (rule 4) before an entry is written.
 *
 * Usage:
 *   npx tsx packages/eval/scripts/durationTalentScan.ts \
 *     --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-2026-08-28-newseason.txt [--every 30]
 * With --ancestor-summons, write a separate JSONL audit to stdout: one row
 * per 12.1.7 Ancestor GUID, with raw references relative to its 1-based round.
 * This mode reads the manifest directly and does not nominate aura durations.
 * Output: stdout + $GLADLOG_EVAL_HOME/reports/talent-integration-2026-09-13/durationTalent.json
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CC_DURATION_TALENT_MODIFIERS,
  getEnglishSpellName,
} from "@gladlog/analysis/src/data/spellEffectData";
// The raw DB2 mining, untouched by CORPUS_DURATION_PATCHES (imported as the
// JSON: the extensionless specifier resolves to the .json, not the .ts wrapper).
import SPELL_EFFECTS_GENERATED from "@gladlog/analysis/src/data/spellEffectGenerated.json";
import {
  landedHitsOn,
  withReapplicationRefreshes,
} from "@gladlog/analysis/src/utils/auraRebroadcast";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { recordedPassiveRank, talentModifierOwnershipOf } from "@gladlog/analysis/src/utils/talentOwnership";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { parseOptionsOf } from "@gladlog/parser/src/l3/timezone";
import { LogEvent, toLegacyMatch } from "@gladlog/parser-compat";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join, resolve } from "path";

import {
  readLogLines,
  readManifest,
  unreadableLog,
} from "../src/corpus/logLines";
import { ancestorSummonDurations } from "./lib/ancestorSummonDuration";
import { casterUnitOfAuraRow } from "./lib/auraRuns";
import { arg } from "./lib/cli";

const manifest = arg("--manifest", "");
const every = Number(arg("--every", "30"));
// Sharding (added 2026-09-14 to cover the full 63k-file archive overnight):
// `--shard i --shards n` scans every n-th file of the slice, `--dump <file>`
// writes the raw per-shard state instead of reporting, and `--from-dumps a,b,c`
// merges shard dumps and runs the unchanged reporting below. `--tag` names the
// output file so a sharded run does not overwrite the recorded run.
const shard = Number(arg("--shard", "0"));
const shards = Number(arg("--shards", "1"));
const dumpTo = arg("--dump", "");
const fromDumps = arg("--from-dumps", "").split(",").filter(Boolean);
const tag = arg("--tag", "");
const scanAncestors = process.argv.includes("--ancestor-summons");
if (scanAncestors && (!manifest || dumpTo || fromDumps.length)) {
  throw new Error("--ancestor-summons requires --manifest and reads raw logs directly");
}

const home =
  process.env.GLADLOG_EVAL_HOME ??
  join(process.env.HOME ?? "", "code/gladlog-eval-private");

interface Candidate {
  talent: string;
  talentZh: string;
  target: string;
  targetZh: string;
  aura: "107" | "108";
  value: number;
  /** "mask" (aura 107/108) or "label" (aura 218/219 → SpellLabel); informational */
  via?: string;
}
// `--candidates <file.json>` (2026-09-15): an explicit candidate list in the
// same shape — for modifiers found outside the gap audit (M6 scripted queue:
// Tar-Coated Bindings, Focused Ire). The promotion rule is unchanged.
const candidatesPath = arg("--candidates", "");
const CANDIDATES: Candidate[] = scanAncestors ? [] : (
  JSON.parse(
    readFileSync(
      candidatesPath ||
        join(home, "reports/talent-catalog-2026-09-13/gapAudit.json"),
      "utf8",
    ),
  )[candidatesPath ? "candidates" : "duration"] as Candidate[]
).map((c) => ({ ...c, aura: String(c.aura) as "107" | "108" }));
const TARGETS = new Set(CANDIDATES.map((c) => c.target));

type Own = "yes" | "no" | "unknown";
/** aura id → cells, each with the caster's ownership of every candidate talent */
const cellsByAura = new Map<
  string,
  Array<{ v: number; own: Record<string, Own> }>
>();
/**
 * aura id → every clean lifetime (seconds, unrounded), grouped per cell with
 * the caster's ownership, whether or not the cell reached a mode (T595,
 * 2026-12-08). A
 * control is cast once or twice a round, so its cells rarely reach the 3
 * segments the mode needs (Airborne Irritant's Blind: 10 holder cells from
 * 724 holder lifetimes); the per-lifetime columns are what such an entry is
 * read on. Columns only: the predeclared verdict below still reads the cells.
 */
type LifetimeGroup = {
  vs: number[];
  own: Record<string, Own>;
  /** Only explicit passive purchases. Absent in historical dumps. */
  ranks?: Record<string, number>;
};
const lifetimesByAura = new Map<string, LifetimeGroup[]>();
/** target cast id → aura id applied by the same caster within 300 ms → count */
const coApplied = new Map<string, Map<string, number>>();
const TALENTS = [...new Set(CANDIDATES.map((c) => c.talent))];

function modeOf(h: Map<number, number>): number | null {
  let best = -1;
  let bestN = 0;
  let total = 0;
  for (const [v, n] of h) {
    total += n;
    if (n > bestN) {
      bestN = n;
      best = v;
    }
  }
  if (total < 3 || bestN / total < 0.6) return null;
  return best;
}

await ensureAnalysisData();
const files = readManifest(manifest)
  .filter((_, i) => i % every === 0)
  .filter((_, i) => i % shards === shard)
  .filter(() => fromDumps.length === 0);

let rounds = 0;
let auditedSummons = 0;
let effectsPastNominal = 0;
const lateDirectByKind = { copied: 0, "final-calling": 0, other: 0 };
let renewalCandidates = 0;
for (const f of files) {
  const parser = new GladLogParser();
  const items: GladMatch[] = [];
  parser.on("match", (m) => items.push(m));
  parser.on("shuffle", (s) => items.push(...(s.rounds as never[])));
  let textLines: string[];
  try {
    textLines = readLogLines(resolve(f));
  } catch (e) {
    unreadableLog(resolve(f), e);
    continue;
  }
  for (const line of textLines) parser.push(line);
  parser.end();
  for (const [roundIndex, m] of items.entries()) {
    if (scanAncestors) {
      rounds++;
      if (m.rawLines.some(line => line.includes("-221177-"))) {
        const logged = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
        for (const pet of ancestorSummonDurations(
          { ...logged, rawLines: m.rawLines }, m.endTime, undefined, parseOptionsOf(m)?.timezone,
        )) {
          auditedSummons++;
          const directEffectPastNominal = pet.lastDirectEffect && pet.nominalUntilMs !== null
            ? pet.lastDirectEffect.ms > pet.nominalUntilMs
            : null;
          if (directEffectPastNominal && pet.lastDirectEffectKind) {
            effectsPastNominal++;
            lateDirectByKind[pet.lastDirectEffectKind]++;
          }
          if (pet.possibleRenewal) renewalCandidates++;
          console.log(JSON.stringify({ file: f, round: roundIndex + 1, ...pet, directEffectPastNominal }));
        }
      }
      continue;
    }
    let legacy: any;
    try {
      legacy = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
    } catch {
      continue;
    }
    rounds++;
    const hist = new Map<string, Map<number, number>>();
    const lives = new Map<string, number[]>();
    // casts of a target id, per caster, for the alias pass
    const targetCasts = new Map<string, Array<{ t: number; id: string }>>();
    for (const unit of Object.values(legacy.units) as any[]) {
      for (const c of unit.spellCastEvents ?? []) {
        if (c.logLine?.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
        if (!TARGETS.has(String(c.spellId))) continue;
        const list = targetCasts.get(unit.id) ?? [];
        list.push({ t: c.timestamp, id: String(c.spellId) });
        targetCasts.set(unit.id, list);
      }
    }
    const aliasAuras = new Set<string>();
    for (const unit of Object.values(legacy.units) as any[]) {
      for (const e of unit.auraEvents ?? []) {
        if (e.logLine.event !== LogEvent.SPELL_AURA_APPLIED) continue;
        if (!e.spellId || e.destUnitId !== unit.id) continue;
        const t = e.logLine.timestamp as number;
        // the row's own source, or for a source-less row the player who
        // pressed it (codex 85-tk-L13-T594-1 #1: Anti-Magic Zone's 145629
        // never became 51052's alias and the scan measured another aura)
        const casts =
          targetCasts.get(e.srcUnitId ?? "") ??
          targetCasts.get(
            casterUnitOfAuraRow(
              legacy.units as Record<
                string,
                { id: string; info?: unknown; ownerId?: string }
              >,
              e.srcUnitId,
              e.spellId,
              t,
            )?.id ?? "",
          );
        if (!casts) continue;
        for (const c of casts) {
          if (t < c.t || t > c.t + 300) continue;
          const m = coApplied.get(c.id) ?? new Map<string, number>();
          m.set(e.spellId, (m.get(e.spellId) ?? 0) + 1);
          coApplied.set(c.id, m);
          aliasAuras.add(e.spellId);
        }
      }
    }
    for (const unit of Object.values(legacy.units) as any[]) {
      const open = new Map<string, { t: number; clean: boolean }>();
      // T331: a re-press logged as REMOVED + APPLIED is a REFRESH (the same
      // cells as buffDurationScan's default half)
      for (const e of withReapplicationRefreshes(
        unit.auraEvents ?? [],
        (src) => (src ? legacy.units[src] : undefined)?.spellCastEvents,
        landedHitsOn(unit),
      ) as any[]) {
        const spellId = e.spellId;
        if (
          !spellId ||
          !(TARGETS.has(spellId) || aliasAuras.has(spellId)) ||
          e.destUnitId !== unit.id
        )
          continue;
        const key = `${e.srcUnitId ?? ""}|${spellId}`;
        const ev = e.logLine.event as string;
        const t = e.logLine.timestamp as number;
        if (ev === LogEvent.SPELL_AURA_APPLIED)
          open.set(key, { t, clean: true });
        else if (ev === LogEvent.SPELL_AURA_REFRESH) {
          const o = open.get(key);
          if (o) o.clean = false;
        } else if (
          ev === LogEvent.SPELL_AURA_REMOVED ||
          ev === LogEvent.SPELL_AURA_BROKEN ||
          ev === LogEvent.SPELL_AURA_BROKEN_SPELL
        ) {
          const o = open.get(key);
          open.delete(key);
          if (!o || !o.clean) continue;
          const d = Math.round(((t - o.t) / 1000) * 2) / 2;
          if (d < 0 || d > 120) continue;
          // a summon's aura is its owner's cell (buffDurationScan's reading)
          // …and a source-less zone's the player who pressed it (T594)
          const cellKey = `${casterUnitOfAuraRow(legacy.units as Record<string, { id: string; info?: unknown; ownerId?: string }>, e.srcUnitId, spellId, o.t)?.id ?? e.srcUnitId ?? ""}|${spellId}`;
          const h = hist.get(cellKey) ?? new Map<number, number>();
          h.set(d, (h.get(d) ?? 0) + 1);
          hist.set(cellKey, h);
          const l = lives.get(cellKey) ?? [];
          l.push((t - o.t) / 1000);
          lives.set(cellKey, l);
        }
      }
    }
    for (const [key, h] of hist) {
      const v = modeOf(h);
      const [srcId, spellId] = key.split("|") as [string, string];
      const caster = legacy.units[srcId];
      if (!caster?.info) continue;
      const own: Record<string, Own> = {};
      const ranks: Record<string, number> = {};
      for (const t of TALENTS) {
        own[t] = talentModifierOwnershipOf(caster, t);
        if (own[t] !== "yes") continue;
        const pick = recordedPassiveRank(caster, t);
        if (pick) ranks[t] = pick.count;
      }
      const perLife = lifetimesByAura.get(spellId) ?? [];
      perLife.push({ vs: lives.get(key) ?? [], own, ranks });
      lifetimesByAura.set(spellId, perLife);
      if (v === null) continue;
      const list = cellsByAura.get(spellId) ?? [];
      list.push({ v, own });
      cellsByAura.set(spellId, list);
    }
  }
}

if (scanAncestors) {
  console.error(`${rounds} rounds, ${auditedSummons} Ancestor GUIDs, ${effectsPastNominal} direct receipts after the nominal deadline`);
  console.error(JSON.stringify({ lateDirectByKind, renewalCandidates }));
  await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
  process.exit(0);
}

const modal = (xs: number[]) => {
  const h = new Map<number, number>();
  for (const x of xs) h.set(x, (h.get(x) ?? 0) + 1);
  return [...h].sort((p, q) => q[1] - p[1] || p[0] - q[0]);
};
type Dump = {
  files: number;
  rounds: number;
  cellsByAura: Record<string, Array<{ v: number; own: Record<string, Own> }>>;
  /** absent in dumps written before T595 */
  lifetimesByAura?: Record<string, LifetimeGroup[]>;
  coApplied: Record<string, Record<string, number>>;
};
let scannedFiles = files.length;
if (dumpTo) {
  const d: Dump = {
    files: files.length,
    rounds,
    cellsByAura: Object.fromEntries(cellsByAura),
    lifetimesByAura: Object.fromEntries(lifetimesByAura),
    coApplied: Object.fromEntries(
      [...coApplied].map(([k, m]) => [k, Object.fromEntries(m)]),
    ),
  };
  writeFileSync(dumpTo, JSON.stringify(d));
  console.log(`dumped ${files.length} files / ${rounds} rounds to ${dumpTo}`);
  process.exit(0);
}
/** dumps merged that carry no lifetimes (written before T595): the
 * per-lifetime columns then cover only part of the files */
let dumpsWithoutLifetimes = 0;
for (const path of fromDumps) {
  const d = JSON.parse(readFileSync(path, "utf8")) as Dump;
  if (d.lifetimesByAura === undefined) dumpsWithoutLifetimes++;
  scannedFiles += d.files;
  rounds += d.rounds;
  for (const [aura, cells] of Object.entries(d.cellsByAura))
    cellsByAura.set(aura, [...(cellsByAura.get(aura) ?? []), ...cells]);
  for (const [aura, groups] of Object.entries(d.lifetimesByAura ?? {}))
    lifetimesByAura.set(aura, [
      ...(lifetimesByAura.get(aura) ?? []),
      ...groups,
    ]);
  for (const [t, m] of Object.entries(d.coApplied)) {
    const cur = coApplied.get(t) ?? new Map<string, number>();
    for (const [aura, n] of Object.entries(m))
      cur.set(aura, (cur.get(aura) ?? 0) + n);
    coApplied.set(t, cur);
  }
}

function auraFor(target: string): string | null {
  if (cellsByAura.get(target)?.length) return target;
  const m = coApplied.get(target);
  if (!m) return null;
  const total = [...m.values()].reduce((x, y) => x + y, 0);
  const [best, n] = [...m].sort(
    (p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1),
  )[0] ?? ["", 0];
  return best && n / total >= 0.8 ? best : null;
}
const out = CANDIDATES.map((c) => {
  const measuredAura = auraFor(c.target);
  const b = {
    yes: [] as number[],
    no: [] as number[],
    unknown: [] as number[],
  };
  for (const cell of measuredAura ? (cellsByAura.get(measuredAura) ?? []) : [])
    b[cell.own[c.talent]!].push(cell.v);
  const nonModal = modal(b.no)[0];
  // Base fallback = the RAW DB2 value, not `buffFullDurationForCaster` (2026-09-22,
  // Game-Behaviour Rule 5): that accessor already carries CORPUS_DURATION_PATCHES,
  // and a patch that is itself the talented value (Earthliving 9 = 6 + Imbuement
  // Mastery) made every holder look "at base" and the pair unpromotable.
  const rawId = measuredAura ?? c.target;
  const base =
    b.no.length >= 10 && nonModal
      ? nonModal[0]
      : ((
          SPELL_EFFECTS_GENERATED as Record<
            string,
            { durationSeconds?: number }
          >
        )[rawId]?.durationSeconds ??
        buffFullDurationForCaster(rawId, undefined));
  const expected =
    base === undefined
      ? undefined
      : c.aura === "107"
        ? base + c.value / 1000
        : base * (1 + c.value / 100);
  const near =
    expected === undefined
      ? 0
      : b.yes.filter((x) => Math.abs(x - expected) <= 0.5).length;
  // Per-lifetime columns (T595): every clean holder lifetime, not the cell
  // modes. `longer` counts holder lifetimes past expected + 0.5 s — for a
  // reduction, the number that refutes it (an aura cannot outlive its
  // duration; Game-Behaviour Rule 7). Columns only; the verdict is unchanged.
  const lives = { yes: [] as number[], no: [] as number[] };
  // the cell aura, else the target itself when it has lifetimes but no
  // cell reached a mode (and no alias was chosen); alias and verdict stay
  // the cells' (codex 85-tk-L11-T595-1 #1)
  // Descriptive only. A rank curve need not be linear. Never infer a
  // purchase from the observed duration or change the historical verdict.
  const buckets = new Map<number, number[]>();
  let unrankedLives = 0;
  const lifeAura = measuredAura ?? c.target;
  for (const g of lifetimesByAura.get(lifeAura) ?? []) {
    const o = g.own[c.talent];
    if (o === "yes" || o === "no") lives[o].push(...g.vs);
    if (o !== "yes") continue;
    const rank = g.ranks?.[c.talent];
    if (rank === undefined || !Number.isSafeInteger(rank) || rank < 1) {
      unrankedLives += g.vs.length;
      continue;
    }
    const samples = buckets.get(rank) ?? [];
    for (const seconds of g.vs) samples.push(Math.round(seconds * 2) / 2);
    buckets.set(rank, samples);
  }
  const lifeCols = (xs: number[]) => ({
    n: xs.length,
    near:
      expected === undefined
        ? 0
        : xs.filter((x) => Math.abs(x - expected) <= 0.25).length,
    longer:
      expected === undefined ? 0 : xs.filter((x) => x > expected + 0.5).length,
    // a loop, not Math.max(...xs): a merged season run can hold more
    // lifetimes than a call takes arguments (codex 85-tk-L11-T595-1 #2)
    max: xs.length
      ? Math.round(xs.reduce((m, x) => (x > m ? x : m), -Infinity) * 1000) /
        1000
      : null,
  });
  const holderLives = lifeCols(lives.yes);
  const nonHolderLives = lifeCols(lives.no);
  let verdict: string;
  if (c.value === 0) verdict = "not promoted: value 0 (scripted amount)";
  else if (expected === undefined || base === undefined)
    verdict = "not promoted: no base duration";
  else if (expected <= base) {
    // A reduction cannot be promoted from lifetimes ALONE (Rule 7) — but these
    // candidates all carry their mechanism (a DB2 row whose mask / label
    // reaches the target), so a holder split that lands on the arithmetic is
    // reported under its own label (2026-09-22; precedent: Divine Spurs −40 %,
    // Maneuverability −50 %). It is not "PROMOTE": the predeclared rule is
    // untouched and the reader sees which kind each row is.
    verdict =
      b.yes.length >= 20 && near / b.yes.length >= 0.5
        ? "REDUCTION-CONFIRMED (mechanism-backed)"
        : `not promoted: reduction (holders ${b.yes.length}, near ${near})`;
  } else if (b.yes.length < 20)
    verdict = `not promoted: ${b.yes.length} holder cells`;
  else if (near / b.yes.length >= 0.5) verdict = "PROMOTE";
  else if (
    b.yes.filter((x) => Math.abs(x - base) <= 0.5).length / b.yes.length >=
    0.5
  )
    verdict = "not promoted: holders at base";
  else verdict = "not promoted: holders elsewhere";
  return {
    ...c,
    targetEn: getEnglishSpellName(c.target, ""),
    measuredAura,
    base,
    expected,
    holders: { cells: b.yes.length, near, top: modal(b.yes).slice(0, 3) },
    nonHolders: { cells: b.no.length, top: modal(b.no).slice(0, 3) },
    unknown: b.unknown.length,
    lifeAura,
    holderLives,
    nonHolderLives,
    recordedRanks: {
      unrankedLives,
      groups: [...buckets].sort(([a], [b]) => a - b).map(([rank, xs]) => ({
        rank, n: xs.length, top: modal(xs).slice(0, 3),
      })),
    },
    verdict,
  };
});

// Hand-table entries written on DB2 + tooltip alone (`corpusPending`, user
// ruling 2026-11-06): each prints its verdict from this run, so the first
// holders to appear in a season's corpus are measured against the entry.
const pending = Object.entries(CC_DURATION_TALENT_MODIFIERS).flatMap(
  ([target, mods]) =>
    mods
      .filter((m) => m.corpusPending)
      .map((m) => {
        const row = out.find(
          (r) => r.talent === m.talentSpellId && r.target === target,
        );
        return {
          target,
          talent: m.talentSpellId,
          verdict: row
            ? `${row.verdict}; holder cells ${row.holders.cells}, near ${row.holders.near}, expected ${row.expected} s; ${livesText(row)}`
            : "not in this candidate set",
        };
      }),
);

function livesText(r: (typeof out)[number]): string {
  const h = r.holderLives;
  const n = r.nonHolderLives;
  const on =
    r.measuredAura === null && h.n + n.n > 0
      ? ` (on ${r.lifeAura}, no cell aura)`
      : "";
  const partial = dumpsWithoutLifetimes
    ? ` PARTIAL: ${dumpsWithoutLifetimes} of ${fromDumps.length} dumps carry no lifetimes`
    : "";
  return `holder lifetimes ${h.n} near ${h.near} longer ${h.longer} max ${h.max} | non-holder lifetimes ${n.n} near ${n.near} longer ${n.longer} max ${n.max}${on}${partial}`;
}

const outDir = join(home, "reports/talent-integration-2026-09-13");
mkdirSync(outDir, { recursive: true });
writeFileSync(
  join(outDir, `durationTalent${tag ? `.${tag}` : ""}.json`),
  JSON.stringify({ files: scannedFiles, rounds, rows: out, pending }, null, 1),
);
console.log(`files ${scannedFiles} rounds ${rounds}`);
for (const r of out)
  console.log(
    `${r.verdict.padEnd(48)} ${r.targetEn || r.targetZh} ${r.target}${r.measuredAura && r.measuredAura !== r.target ? `→aura ${r.measuredAura}` : ""} ← ${r.talentZh} ${r.talent} (${r.aura === "107" ? `${r.value / 1000}s` : `${r.value}%`}) base ${r.base} exp ${r.expected} | holders ${r.holders.cells} near ${r.holders.near} top ${JSON.stringify(r.holders.top)} | non ${r.nonHolders.cells} top ${JSON.stringify(r.nonHolders.top)} | unknown ${r.unknown} | ${livesText(r)}`,
  );
for (const p of pending)
  console.log(
    `PENDING ${getEnglishSpellName(p.target, "")} ${p.target} ← ${p.talent}: ${p.verdict}`,
  );
