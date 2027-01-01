/**
 * `spellDamageClassGenerated.ts` against DB2 itself (FIX-CLOAK-SHARE review,
 * 2026-12-31). Every reader of the table, scan5 t380 included, sees the same
 * sets, so a row lost from it is caught by none of them. This one asks DB2
 * again for every id of the observed universe and compares membership both
 * ways. It writes nothing.
 *
 * Usage: DATAGEN_CACHE=~/.cache/gladlog-datagen \
 *   npx tsx packages/analysis/scripts/datagen/verifySpellDamageClass.ts [build]
 * The build is the one the table's header names; another one given on the
 * command line is refused, as a difference would then say nothing about the
 * table. Exit 1 on any difference.
 */
import { readFileSync } from "fs";

import { OBSERVED_DAMAGE_SPELL_IDS } from "../../src/data/observedDamageSpellIds";
import { OBSERVED_SPELL_IDS } from "../../src/data/observedSpellIds";
import {
  MELEE_CLASS_SPELL_IDS,
  RANGED_CLASS_SPELL_IDS,
  SUPPRESS_TARGET_PROCS_SPELL_IDS,
} from "../../src/data/spellDamageClassGenerated";
import { damageClassDifferences } from "./lib/damageClassDifferences";
import {
  assertBuild,
  assertColumns,
  fetchTable,
  parseCsv,
} from "./lib/wagoCsv";

async function main() {
  const file = new URL(
    "../../src/data/spellDamageClassGenerated.ts",
    import.meta.url,
  ).pathname;
  const build = assertBuild(
    /^ \* Build: (\S+)$/m.exec(readFileSync(file, "utf8"))?.[1],
    "the header of spellDamageClassGenerated.ts",
  );
  const asked = process.argv[2];
  if (asked && asked !== build)
    throw new Error(`the table is of build ${build}, not ${asked}`);
  const table = async (name: string, column: string) => {
    const csv = parseCsv(
      await fetchTable(name, build, process.env.DATAGEN_CACHE),
    );
    assertColumns(csv.header, ["SpellID", "DifficultyID", column], name);
    return csv.rows;
  };
  const universe = new Set([
    ...OBSERVED_SPELL_IDS,
    ...OBSERVED_DAMAGE_SPELL_IDS,
  ]);
  const differences = damageClassDifferences(
    universe,
    await table("SpellCategories", "DefenseType"),
    await table("SpellMisc", "Attributes_3"),
    {
      melee: MELEE_CLASS_SPELL_IDS,
      ranged: RANGED_CLASS_SPELL_IDS,
      suppress: SUPPRESS_TARGET_PROCS_SPELL_IDS,
    },
  );
  for (const d of differences) console.log(d);
  console.log(
    `spell damage class vs DB2 ${build}: ${differences.length} differences over ${universe.size} ids (${MELEE_CLASS_SPELL_IDS.size} melee, ${RANGED_CLASS_SPELL_IDS.size} ranged, ${SUPPRESS_TARGET_PROCS_SPELL_IDS.size} suppress target procs)`,
  );
  if (differences.length > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
