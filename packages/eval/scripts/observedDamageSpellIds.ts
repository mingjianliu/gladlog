/**
 * The corpus-observed DAMAGE id set (companion to observedSpellIds.ts and
 * observedCastSpellIds.ts; FIX-CLOAK-SHARE review, 2026-12-30): every spell id
 * a direct hit was logged under — landed (`SPELL_DAMAGE`, `RANGE_DAMAGE`),
 * missed (`SPELL_MISSED`, `RANGE_MISSED`) or eaten by a shield (the attack's
 * id on `SPELL_ABSORBED`). Ids only, safe to publish.
 *
 * Why it exists: `genSpellDamageClass.ts` asks DB2 about observed ids only,
 * and `observedSpellIdsGenerated.json` holds neither what a new build added
 * since its corpus nor the id of a hit (an aura, a cast and a hit of one
 * button often have three ids). Divine Arbiter 1306923 lands as Holy, DB2
 * classes it Melee, and the table said nothing about it: two rounds read a
 * Cloak of Shadows as a full immunity of damage that had landed through it.
 * Widening the shared list would move some thirty other generated tables;
 * this one has a single reader.
 *
 * Generate:
 *   tsx observedDamageSpellIds.ts --manifest <file> [--manifest …] [--from <earlier output>] \
 *     > /tmp/ids.json && cp /tmp/ids.json packages/analysis/src/data/observedDamageSpellIdsGenerated.json
 *   (not `>` onto the file itself: --check and genSpellDamageClass.ts read it)
 * `--from` keeps an earlier run's ids: a refresh adds, and shards merge.
 *
 * Forward check of the table's universe (Curated-List Completeness Rule):
 *   tsx observedDamageSpellIds.ts --check --manifest <file>
 * prints how many of the ids that hit in these logs the class table was never
 * asked about (`damageClassAsked`), with the row counts; exit 1 when any.
 */
import { damageClassAsked } from "@gladlog/analysis/src/data/spellDamageClass";
import { readFileSync } from "fs";
import { basename } from "path";

import {
  forEachLogFileLine,
  readManifest,
  unreadableLog,
} from "../src/corpus/logLines";
import { directHitSpellId } from "../src/corpus/directHitSpellId";

interface Output {
  meta: {
    source: string;
    inputs: Array<{ manifests: string[]; files: number }>;
  };
  ids: number[];
}

const argv = process.argv.slice(2);
const valuesOf = (flag: string): string[] =>
  argv.flatMap((a, i) => (a === flag && argv[i + 1] ? [argv[i + 1]!] : []));
const manifests = valuesOf("--manifest");
const from = valuesOf("--from").map(
  (f) => JSON.parse(readFileSync(f, "utf8")) as Output,
);
const check = argv.includes("--check");
if (manifests.length === 0 && (check || from.length === 0)) {
  console.error(
    "Usage: observedDamageSpellIds [--check] --manifest <file> [--manifest …] [--from <json> …]",
  );
  process.exit(1);
}

const files = [...new Set(manifests.flatMap((m) => readManifest(m)))];
const rows = new Map<string, number>();
let nFiles = 0;
let nFailed = 0;
for (const f of files) {
  try {
    forEachLogFileLine(f, (line) => {
      const id = directHitSpellId(line);
      if (id) rows.set(id, (rows.get(id) ?? 0) + 1);
    });
    nFiles++;
  } catch (e) {
    nFailed++;
    unreadableLog(f, e);
  }
  if (nFiles % 200 === 0)
    console.error(`… ${nFiles}/${files.length} files, ${rows.size} ids`);
}

const sum = (xs: Iterable<number>) => [...xs].reduce((a, b) => a + b, 0);
if (check) {
  const missed = [...rows].filter(([id]) => !damageClassAsked(id));
  console.log(
    `ids the damage class table was never asked about: ${missed.length} of ${rows.size} (rows ${sum(missed.map((m) => m[1]))} of ${sum(rows.values())}; ${nFiles} files, ${nFailed} skipped)`,
  );
  for (const [id, n] of missed.sort((a, b) => b[1] - a[1]))
    console.log(`  ${id}\t${n}`);
  process.exitCode = missed.length > 0 || nFailed > 0 ? 1 : 0;
} else {
  const ids = new Set([...rows.keys()].map(Number));
  for (const o of from) for (const id of o.ids) ids.add(id);
  const out: Output = {
    meta: {
      source:
        "direct hits: SPELL_DAMAGE, RANGE_DAMAGE, SPELL_MISSED, RANGE_MISSED, and the attack of SPELL_ABSORBED",
      inputs: [
        ...from.flatMap((o) => o.meta.inputs),
        ...(files.length > 0
          ? [{ manifests: manifests.map((m) => basename(m)), files: nFiles }]
          : []),
      ],
    },
    ids: [...ids].sort((a, b) => a - b),
  };
  process.stdout.write(`${JSON.stringify(out)}\n`);
  console.error(
    `observed damage ids: ${ids.size} (${nFiles} files, ${nFailed} skipped, ${sum(rows.values())} rows)`,
  );
}
