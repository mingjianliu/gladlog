/**
 * Pipeline T623 (GH #268 A4, user ruling R175 = (c), 2026-12-09): writes
 * `packages/analysis/src/data/spellHitMedianGenerated.json` — by damage
 * spell id and kind (`spellHitMedianKey`: direct, periodic, shield), the
 * corpus median whole hit landed on a player (`landedWholeHit` keyed by
 * `refusedHitKey`, the same reading `refusedHitEstimate` takes of a round's
 * hits). What a refused hit is estimated at when its source landed none of
 * that spell in the round.
 *
 * The median is read off log-spaced bins (`BIN_RATIO`: each bin's centre
 * within 0.5 % of its hits) so the whole corpus fits in memory — for an even
 * count, the mean of the two middle hits' bins (codex 85-tk-L2-T623-1 #3:
 * Blood Plague's 42 hits read 890, the lower middle, for 1,038.5); an id
 * needs `MIN_N` hits.
 *
 * Usage (a corpus job — run it on the slot):
 *   npx tsx packages/eval/scripts/genSpellHitMedian.ts --manifest <m1>[,<m2>…] [--every 1]
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { spellHitMedianKey } from "@gladlog/analysis/src/data/refusedHitCorpusMedian";
import {
  landedWholeHit,
  refusedHitKey,
} from "@gladlog/analysis/src/utils/killAttempts";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";
import { writeFileSync } from "fs";
import { resolve } from "path";

import {
  readLogLines,
  readManifest,
  unreadableLog,
} from "../src/corpus/logLines";
import { binnedMedian } from "./lib/binnedMedian";
import { arg } from "./lib/cli";

const BIN_RATIO = 1.01;
const MIN_N = 20;
const OUT = resolve(
  import.meta.dirname,
  "../../analysis/src/data/spellHitMedianGenerated.json",
);

const manifests = arg("--manifest", "").split(",").filter(Boolean);
const every = Number(arg("--every", "1"));
if (manifests.length === 0) {
  console.error("usage: --manifest <m1>[,<m2>…] [--every 1]");
  process.exit(1);
}

await ensureAnalysisData();
const files = [
  ...new Set(manifests.flatMap((m) => readManifest(m).map((f) => resolve(f)))),
].filter((_, i) => i % every === 0);

const bins = new Map<string, Map<number, number>>();
let read = 0;
let hits = 0;
for (const f of files) {
  const parser = new GladLogParser();
  const items: GladMatch[] = [];
  parser.on("match", (m) => items.push(m));
  parser.on("shuffle", (s) => items.push(...(s.rounds as never[])));
  let textLines: string[];
  try {
    textLines = readLogLines(f);
  } catch (e) {
    unreadableLog(f, e);
    continue;
  }
  read++;
  for (const line of textLines) parser.push(line);
  parser.end();
  for (const m of items) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let legacy: any;
    try {
      legacy = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
    } catch {
      continue;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const u of Object.values(legacy.units ?? {}) as any[]) {
      if (!u.info) continue; // players only
      for (const d of u.damageIn ?? []) {
        if (d.srcUnitId === u.id) continue;
        const whole = landedWholeHit(d);
        if (whole === undefined) continue;
        const k = refusedHitKey({ ...d, spellId: String(d.spellId ?? "") });
        if (k.spellKey === "") continue; // a swing has no corpus median
        const id = spellHitMedianKey(k.spellKey, k.kind);
        const b = Math.floor(Math.log(whole) / Math.log(BIN_RATIO));
        let m2 = bins.get(id);
        if (!m2) bins.set(id, (m2 = new Map()));
        m2.set(b, (m2.get(b) ?? 0) + 1);
        hits++;
      }
    }
  }
}

const out: Record<string, number> = {};
const ids = [...bins.keys()].sort((a, b) =>
  a.localeCompare(b, "en", { numeric: true }),
);
for (const id of ids) {
  const m = bins.get(id)!;
  const n = [...m.values()].reduce((a, b) => a + b, 0);
  if (n < MIN_N) continue;
  const median = binnedMedian(m, n, BIN_RATIO);
  if (median !== undefined) out[id] = Math.round(median);
}
writeFileSync(OUT, JSON.stringify(out, null, 0) + "\n");
console.log(
  `files read ${read}/${files.length}, hits ${hits}, spells ${bins.size}, written ${Object.keys(out).length} (n ≥ ${MIN_N}) → ${OUT}`,
);
