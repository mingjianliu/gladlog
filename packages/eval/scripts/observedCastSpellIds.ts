/**
 * The corpus-observed CAST id set (companion to observedSpellIds.ts, pipeline
 * T483): every spellId some unit logged a SPELL_CAST_SUCCESS row of (`casts`
 * / `petCasts`) across the manifests given. Ids only, safe to publish.
 *
 * Why it exists: DB2 cannot say whether a button is ever pressed. Call of the
 * Elder Druid 319454, Tyr's Deliverance 200652 and Dark Archangel 197871 all
 * carry a SpellCooldowns row (`ON_GCD_SPELL_IDS`) and a cooldown of 60 s or
 * more, and none has a single cast row on 605 + 1215 archives — their auras
 * go up through another spell. A reader that takes an aura first seen in a
 * re-listing batch for a press made while unseen (`hiddenPressMs`) asks this
 * set first (`utils/hiddenPress.ts` `canBeHiddenPress`).
 *
 * Usage: tsx observedCastSpellIds.ts --manifest <file> [--manifest <file> …]
 *   > packages/analysis/src/data/observedCastSpellIdsGenerated.json
 * A file that fails to read or parse is counted and skipped (stderr).
 */
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { readFileSync } from "fs";
import { basename } from "path";
import { gunzipSync } from "zlib";

const argv = process.argv.slice(2);
const manifests = argv.flatMap((a, i) =>
  a === "--manifest" && argv[i + 1] ? [argv[i + 1]!] : [],
);
if (manifests.length === 0) {
  console.error("Usage: observedCastSpellIds --manifest <file> [--manifest …]");
  process.exit(1);
}
const files = [
  ...new Set(
    manifests.flatMap((m) =>
      readFileSync(m, "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
    ),
  ),
];
const ids = new Set<number>();
let nFiles = 0;
let nFailed = 0;
let nRounds = 0;
for (const f of files) {
  const parser = new GladLogParser();
  const items: GladMatch[] = [];
  parser.on("match", (m) => items.push(m));
  parser.on("shuffle", (s) => items.push(...(s.rounds as never[])));
  try {
    const raw = readFileSync(f);
    const text = (f.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8");
    for (const line of text.split("\n")) parser.push(line);
    parser.end();
  } catch (e) {
    nFailed++;
    console.error(`skip ${f}: ${e instanceof Error ? e.message : String(e)}`);
    continue;
  }
  nFiles++;
  nRounds += items.length;
  if (nFiles % 200 === 0)
    console.error(`… ${nFiles}/${files.length} files, ${ids.size} ids`);
  for (const m of items)
    for (const u of Object.values(m.units))
      for (const arr of [u.casts, u.petCasts] as const)
        for (const e of arr ?? []) if (e.spellId) ids.add(Number(e.spellId));
}
process.stdout.write(
  JSON.stringify({
    meta: {
      source: "SPELL_CAST_SUCCESS rows (unit casts and pet casts)",
      manifests: manifests.map((m) => basename(m)),
      files: nFiles,
      rounds: nRounds,
      skipped: nFailed,
    },
    ids: [...ids].sort((a, b) => a - b),
  }),
);
console.error(
  `observed cast ids: ${ids.size} (${nFiles} files / ${nRounds} rounds parsed, ${nFailed} skipped)`,
);
