/**
 * DR (diminishing returns) category table, from official data: DB2
 * SpellCategories.DiminishType.
 * Empirically anchored (2026-07-25): 1=root 4=stun 16=incapacitate
 * 32=disorient 64=silence. DR hangs off the aura id (Fear's cast spell 5782
 * has no value; its aura 118699=32), which matches the id the combat log
 * records in SPELL_AURA_APPLIED (across 10 of the user's matches: 118699
 * ×189, 5782 ×0). 128=disarm (pipeline T68, 2026-11-11: the five disarm
 * auras the corpus sees — Disarm 236077, Dismantle 207777, Grapple Weapon
 * 233759, Faerie Swarm 209749, Sticky Tar Bomb 407032 — all carry it, with
 * SpellMechanic 3; until then a hand list of the first three stood in for
 * "no official DiminishType"). 8=knockback (pipeline T503, 2026-12-03: the
 * values are bits of the client's own Enum.SpellDiminishCategory — 0 Root,
 * 1 Taunt, 2 Stun, 3 AoEKnockback, 4 Incapacitate, 5 Disorient, 6 Silence,
 * 7 Disarm — and the six values above sit on its bits; until then a hand
 * list of Thunderstorm 51490, Typhoon 132469 and Gorefiend's Grasp 108199
 * stood in for "no official DiminishType", without Typhoon's 61391, Wing
 * Buffet 357214 or Rising Dragon Sweep 460280). 2=taunt is not filed, on
 * purpose (T478). A value with two bits set (12, 20, 48, 80, 192) is still
 * dropped: no application on a player in the 605 | 1215 sets, and which
 * category such an id goes under is unruled (T478).
 */
import { writeArtifact } from "./lib/emit";
import {
  assertColumns,
  fetchTable,
  parseCsv,
  resolveBuild,
} from "./lib/wagoCsv";

const DIM_TO_CATEGORY: Record<number, string> = {
  1: "root",
  4: "stun",
  8: "knockback",
  16: "incapacitate",
  32: "disorient",
  64: "silence",
  128: "disarm",
};

async function main() {
  const build = await resolveBuild(process.argv[2]);
  const cacheDir = process.env.DATAGEN_CACHE ?? undefined;
  const parsed = parseCsv(await fetchTable("SpellCategories", build, cacheDir));
  assertColumns(
    parsed.header,
    ["SpellID", "DifficultyID", "DiminishType"],
    "SpellCategories",
  );
  const byCat: Record<string, number[]> = {};
  const seen = new Set<string>();
  for (const row of parsed.rows) {
    if (row.DifficultyID !== "0" || !row.SpellID || seen.has(row.SpellID))
      continue;
    seen.add(row.SpellID);
    const cat = DIM_TO_CATEGORY[Number(row.DiminishType)];
    if (!cat) continue;
    (byCat[cat] ??= []).push(Number(row.SpellID));
  }
  for (const c of Object.keys(byCat)) byCat[c]!.sort((a, b) => a - b);

  const outPath = new URL(
    "../../src/data/drCategoriesGenerated.ts",
    import.meta.url,
  ).pathname;
  const counts = Object.entries(byCat)
    .map(([c, ids]) => `${c}:${ids.length}`)
    .join(" ");
  const header = `/**\n * Generated at: ${new Date().toISOString()}\n * Build: ${build}\n * Source: DB2 SpellCategories.DiminishType(1=root 4=stun 8=knockback 16=incap 32=disorient 64=silence 128=disarm)\n * ${counts}\n */\n\n`;
  writeArtifact(
    outPath,
    header +
      `export const DR_CATEGORIES_GENERATED: Record<string, string[]> = ${JSON.stringify(
        Object.fromEntries(
          Object.entries(byCat).map(([c, ids]) => [c, ids.map(String)]),
        ),
        Object.keys(byCat).sort(),
        2,
      )};\n`,
  );
  console.log(`drCategoriesGenerated.ts: ${counts} (build ${build})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
