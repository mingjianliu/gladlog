/**
 * Pipeline T623 (GH #268 A4, user ruling R175 = (c), 2026-12-09): writes
 * `packages/analysis/src/data/spellHitMedianGenerated.json` — by damage
 * spell id, the corpus median whole hit landed on a player (the row's
 * `amount` plus its own `absorbed`, the same reading `refusedHitEstimate`
 * takes of a round's hits). What a refused hit is estimated at when its
 * source landed none of that spell in the round.
 *
 * The median is read off log-spaced bins (`BIN_RATIO`: within 0.5 % of the
 * exact one) so the whole corpus fits in memory; an id needs `MIN_N` hits.
 *
 * Usage (a corpus job — run it on the slot):
 *   npx tsx packages/eval/scripts/genSpellHitMedian.ts --manifest <m1>[,<m2>…] [--every 1]
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";
import { writeFileSync } from "fs";
import { resolve } from "path";

import {
  readLogLines,
  readManifest,
  unreadableLog,
} from "../src/corpus/logLines";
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
        const id = String(d.spellId ?? "");
        if (!id || id === "0" || d.srcUnitId === u.id) continue;
        const whole = Math.abs(d.amount ?? 0) + (d.absorbed ?? 0);
        if (!(whole > 0)) continue;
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
for (const [id, m] of [...bins].sort((a, b) => Number(a[0]) - Number(b[0]))) {
  const n = [...m.values()].reduce((a, b) => a + b, 0);
  if (n < MIN_N) continue;
  const sorted = [...m].sort((a, b) => a[0] - b[0]);
  let acc = 0;
  for (const [b, c] of sorted) {
    acc += c;
    if (acc * 2 >= n) {
      out[id] = Math.round(BIN_RATIO ** (b + 0.5));
      break;
    }
  }
}
writeFileSync(OUT, JSON.stringify(out, null, 0) + "\n");
console.log(
  `files read ${read}/${files.length}, hits ${hits}, spells ${bins.size}, written ${Object.keys(out).length} (n ≥ ${MIN_N}) → ${OUT}`,
);
