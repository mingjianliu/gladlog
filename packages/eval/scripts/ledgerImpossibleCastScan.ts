/**
 * ledgerImpossibleCastScan.ts — every cooldown ledger entry, every press:
 * did the product believe the spell was unavailable at the moment the player
 * pressed it? (2026-09-26 talent impact audit, forward check.)
 *
 * The generalisation of ledgerImpossibleCastProbe.ts (one spell) to the whole
 * ledger. For each unit, each `extractMajorCooldowns` entry, each cast c:
 * `cdAvailableAt` (the product's own availability predicate, charges and
 * shared pools included) evaluated at c on the presses strictly before c.
 * `false` = an impossible cast: the modelled cooldown is too long or the
 * modelled charge count too low for this player — an unmodelled talent,
 * reset, proc or dynamic reduction. It NOMINATES; attribution is offline
 * (the per-unit talent sets are dumped with every record, so the reading
 * pass's claims can be split holders vs non-holders).
 *
 * A cast the static model calls impossible but the dynamic floor
 * (`earliestCooldownSeconds`, GH #106 step 3) allows is counted separately
 * as `floorExplained`.
 *
 * Every record carries the `era` of its round (`logEraOf`: pre-12.1 /
 * 12.1.0 / 12.1.5) and every spell's summary an `eras` split of its counts
 * (GH #160 item 3): a cooldown a patch changed is one number per era, and a
 * pooled count cannot say which side its impossible casts are on.
 * Finer: every record carries `hotfixSides` and every spell's summary (and
 * the head) a `hotfixEras` split — one bucket per side of each
 * `DATED_COOLDOWN_VALUES` cutover whose number priced the entry's cooldown
 * (`unitDatedCooldownRowsOf`; pipeline T584), so a hotfix's two values are
 * counted apart.
 *
 * Usage:
 *   npx tsx packages/eval/scripts/ledgerImpossibleCastScan.ts --manifest <m> [--every 30] --out <file.jsonl>
 * Output: one JSON line per (round, unit, ledger entry) with ≥ 1 cast, and a
 * per-spell summary on stdout.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  cdAvailableAt,
  cdMaybeAvailableAt,
  cooldownViewBefore,
  extractMajorCooldowns,
  playerTalentIdSets,
  unitDatedCooldownRowsOf,
} from "@gladlog/analysis/src/utils/cooldowns";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";
import { appendFileSync, writeFileSync } from "fs";
import { resolve } from "path";

import {
  readLogLines,
  readManifest,
  unreadableLog,
} from "../src/corpus/logLines";
import { arg } from "./lib/cli";
import {
  bumpEra,
  bumpHotfixSides,
  hotfixSideKeys,
  type LogEra,
  logEraOf,
} from "./lib/logEra";

const manifest = arg("--manifest", "");
const every = Number(arg("--every", "30"));
const out = arg("--out", "");
if (!manifest || !out) {
  console.error("usage: --manifest <m> --out <file.jsonl> [--every 30]");
  process.exit(1);
}

await ensureAnalysisData();
const files = readManifest(manifest).filter((_, i) => i % every === 0);
writeFileSync(out, "");

interface Agg {
  name: string;
  entries: number;
  casts: number;
  impossible: number;
  floorExplained: number;
  unitsWithImpossible: number;
  specs: Record<string, number>;
  cooldowns: Record<string, number>;
  eras: Partial<Record<LogEra, IEraCounts>>;
  hotfixEras: IHotfixCounts;
}
type IHotfixCounts = Record<
  string,
  Partial<Record<"before" | "since", IEraCounts>>
>;
type IEraCounts = Record<
  "entries" | "casts" | "impossible" | "floorExplained",
  number
>;
const eraTotals: Partial<Record<LogEra, IEraCounts>> = {};
const hotfixTotals: IHotfixCounts = {};
const agg = new Map<string, Agg>();
let rounds = 0;
let fileNo = 0;

for (const f of files) {
  fileNo++;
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
  const lines: string[] = [];
  for (const m of items) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let legacy: any;
    try {
      legacy = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
    } catch {
      continue;
    }
    rounds++;
    const era = logEraOf(legacy, legacy.startTime);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const u of Object.values(legacy.units ?? {}) as any[]) {
      if (!u.info) continue;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let ledger: any[];
      try {
        ledger = extractMajorCooldowns(u, legacy);
      } catch {
        continue;
      }
      if (!ledger.length) continue;
      const sets = playerTalentIdSets(u);
      const talents = [
        ...(sets.talentedSpellIds ?? []),
        ...sets.pvpTalentIds,
      ].sort();
      for (const cd of ledger) {
        if (cd.isProcOnly || !cd.casts?.length) continue;
        // a press the ledger itself reads as free (`freeRecast`) is not
        // judged: it spends nothing and waits for nothing (pipeline T77)
        const times = cd.casts
          .filter((c: { freeRecast?: boolean }) => !c.freeRecast)
          .map((c: { timeSeconds: number }) => c.timeSeconds)
          .sort((a: number, b: number) => a - b);
        const impossibleAt: number[] = [];
        let floorExplained = 0;
        for (const c of times) {
          // the model's "presses before t" view (T418, codex
          // 85-tk-L6-T418-1 #3)
          const before = cooldownViewBefore(cd, c);
          if (!before.casts.length && !before.sharedCasts?.length) continue;
          if (cdAvailableAt(before, c)) continue;
          // the product's own "may be ready" predicate (dynamic floor)
          if (cdMaybeAvailableAt(before, c)) {
            floorExplained++;
            continue;
          }
          impossibleAt.push(Math.round(c * 10) / 10);
        }
        const key = String(cd.spellId);
        const a: Agg = agg.get(key) ?? {
          name: cd.spellName,
          entries: 0,
          casts: 0,
          impossible: 0,
          floorExplained: 0,
          unitsWithImpossible: 0,
          specs: {},
          cooldowns: {},
          eras: {},
          hotfixEras: {},
        };
        const eraCounts: IEraCounts = {
          entries: 1,
          casts: times.length,
          impossible: impossibleAt.length,
          floorExplained,
        };
        bumpEra(a.eras, era, eraCounts);
        bumpEra(eraTotals, era, eraCounts);
        // the entry's cooldown is `unitCooldownOf(u, cd.spellId)`'s
        // (buildCooldownEntry): its dated numbers are that call's
        const hotfixSides = hotfixSideKeys(
          unitDatedCooldownRowsOf(u, String(cd.spellId)),
        );
        bumpHotfixSides(a.hotfixEras, hotfixSides, eraCounts);
        bumpHotfixSides(hotfixTotals, hotfixSides, eraCounts);
        a.entries++;
        a.casts += times.length;
        a.impossible += impossibleAt.length;
        a.floorExplained += floorExplained;
        if (impossibleAt.length) a.unitsWithImpossible++;
        a.specs[u.spec] = (a.specs[u.spec] ?? 0) + 1;
        const ck = `${cd.cooldownSeconds}s×${cd.charges ?? 1}`;
        a.cooldowns[ck] = (a.cooldowns[ck] ?? 0) + 1;
        agg.set(key, a);
        lines.push(
          JSON.stringify({
            file: f,
            round: rounds,
            era,
            hotfixSides,
            unit: u.id,
            spec: u.spec,
            spellId: key,
            cooldownSeconds: cd.cooldownSeconds,
            charges: cd.charges ?? 1,
            earliest: cd.earliestCooldownSeconds,
            casts: times.map((t: number) => Math.round(t * 10) / 10),
            impossibleAt,
            floorExplained,
            talentsKnown: sets.talentedSpellIds !== null,
            // purchased rank ≥ 2 only (multi-rank per-rank vs total split,
            // Game-Behaviour Rule 4 — ranks read from COMBATANT_INFO)
            ranks2: Object.fromEntries(
              [...(sets.talentRanks ?? new Map<string, number>())].filter(
                ([, r]) => r >= 2,
              ),
            ),
            talents,
          }),
        );
      }
    }
  }
  if (lines.length) appendFileSync(out, lines.join("\n") + "\n");
  if (fileNo % 50 === 0)
    console.error(`[${fileNo}/${files.length}] rounds=${rounds}`);
}

const rows = [...agg.entries()]
  .map(([id, a]) => ({ id, ...a }))
  .sort((x, y) => y.impossible - x.impossible);
console.log(
  JSON.stringify(
    {
      files: files.length,
      rounds,
      totalCasts: rows.reduce((s, r) => s + r.casts, 0),
      totalImpossible: rows.reduce((s, r) => s + r.impossible, 0),
      eras: eraTotals,
      hotfixEras: hotfixTotals,
      spells: rows,
    },
    null,
    1,
  ),
);
