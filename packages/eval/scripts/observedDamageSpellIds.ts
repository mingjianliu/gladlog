/**
 * The corpus-observed DAMAGE id set (companion to observedSpellIds.ts and
 * observedCastSpellIds.ts; FIX-CLOAK-SHARE review, 2026-12-30): every spell id
 * a direct hit was logged under in an arena round — landed (`SPELL_DAMAGE`,
 * `RANGE_DAMAGE`), missed (`SPELL_MISSED`, `RANGE_MISSED`) or eaten by a shield
 * (the attack's id on `SPELL_ABSORBED`). The rounds and their hits are the
 * parser's own (`directHits`): a player's whole-evening log holds dungeons,
 * whose monsters no reader ever asks about. The output is the ids and nothing
 * else: the file is published, and a manifest can be named after a player.
 * Which manifests and how many files went in is printed to stderr, for the
 * private run record.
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
 *   tsx observedDamageSpellIds.ts --check --manifest <file> [--manifest …]
 * A standing gate (docs/commands/update-wow-data.md 6f1-2 and §7b): the ids
 * that hit inside a round and that the class table was never asked about
 * (`damageClassAsked`) must be 0; exit 1 when any, or when a log could not be
 * read, holds no round that ends in it, or has a match the parser cannot build
 * or an arena boundary it cannot read (each is named). `verify/cycle.ts` runs
 * it first on every pass that captures.
 * `--archive-dir <dir>`: where a manifest's relative paths start.
 */
import { damageClassAsked } from "@gladlog/analysis/src/data/spellDamageClass";
import { readFileSync } from "fs";
import { resolve } from "path";

import { readManifest, unreadableLog } from "../src/corpus/logLines";
import { directHitsOfFile } from "../src/corpus/roundDirectHits";

const argv = process.argv.slice(2);
const valuesOf = (flag: string): string[] =>
  argv.flatMap((a, i) => (a === flag && argv[i + 1] ? [argv[i + 1]!] : []));
const manifests = valuesOf("--manifest");
const from = valuesOf("--from").map(
  (f) => JSON.parse(readFileSync(f, "utf8")) as number[],
);
const check = argv.includes("--check");
if (manifests.length === 0 && (check || from.length === 0)) {
  console.error(
    "Usage: observedDamageSpellIds [--check] --manifest <file> [--manifest …] [--from <json> …]",
  );
  process.exit(1);
}

const archiveDir = valuesOf("--archive-dir")[0] ?? "";
const files = [
  ...new Set(
    manifests.flatMap((m) =>
      readManifest(m).map((f) => resolve(archiveDir, f)),
    ),
  ),
];
const rows = new Map<string, number>();
let nFiles = 0;
let nFailed = 0;
let nRounds = 0;
for (const f of files) {
  try {
    const got = directHitsOfFile(f);
    nRounds += got.rounds;
    for (const [id, n] of got.hits) rows.set(id, (rows.get(id) ?? 0) + n);
    if (++nFiles % 200 === 0)
      console.error(`… ${nFiles}/${files.length} files, ${rows.size} ids`);
  } catch (e) {
    nFailed++;
    unreadableLog(f, e);
  }
}

const sum = (xs: Iterable<number>) => [...xs].reduce((a, b) => a + b, 0);
if (check) {
  const missed = [...rows]
    .filter(([id]) => !damageClassAsked(id))
    .sort((a, b) => b[1] - a[1]);
  console.log(`${nFiles} files, ${nRounds} rounds, ${nFailed} files refused`);
  console.log(
    nRounds === 0
      ? "no round was read: nothing measured"
      : `never asked for their damage class: ${missed.length} of ${rows.size} ids (rows ${sum(missed.map((x) => x[1]))} of ${sum(rows.values())})`,
  );
  for (const [id, n] of missed) console.log(`  ${id}\t${n}`);
  process.exitCode = missed.length > 0 || nFailed > 0 ? 1 : 0;
} else {
  const ids = [...new Set([...from.flat(), ...[...rows.keys()].map(Number)])];
  process.stdout.write(`${JSON.stringify(ids.sort((a, b) => a - b))}\n`);
  console.error(
    `observed damage ids: ${ids.length} (${nFiles} files, ${nRounds} rounds, ${nFailed} files refused, ${sum(rows.values())} rows; manifests ${manifests.join(", ") || "none"})`,
  );
}
