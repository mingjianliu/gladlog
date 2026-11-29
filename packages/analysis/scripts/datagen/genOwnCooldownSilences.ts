/**
 * Which spec has a silence with a cooldown of its own as a BASELINE button
 * (pipeline T254, user ruling R107; codex 85-tk-L6-T254-1 #1): DB2
 * SpecializationSpells for the ids of `OWN_COOLDOWN_SILENCE_IDS` (itself
 * DB2-derived, `src/data/ownCooldownSilences.ts`). Shadow owns Silence 15487
 * by spec, so a Shadow Priest who never pressed it still has it in the kit
 * (`[UNUSED]`, "Silence not cast"); Strangulate 47476 is a PvP talent and
 * has no row here — the cooldown ledger reads that pick from COMBATANT_INFO.
 * An id no spec owns is left out of the file.
 *
 *   DATAGEN_BUILD=<build> DATAGEN_CACHE=~/.cache/gladlog-datagen \
 *     npx tsx packages/analysis/scripts/datagen/genOwnCooldownSilences.ts
 */
import { OWN_COOLDOWN_SILENCE_IDS } from "../../src/data/ownCooldownSilences";
import { getEnglishSpellName } from "../../src/data/spellEffectData";
import { writeArtifact } from "./lib/emit";
import {
  assertColumns,
  fetchTable,
  parseCsv,
  resolveBuild,
} from "./lib/wagoCsv";

async function main() {
  const build = await resolveBuild(process.argv[2]);
  const cacheDir = process.env.DATAGEN_CACHE ?? undefined;
  const ss = parseCsv(
    await fetchTable("SpecializationSpells", build, cacheDir),
  );
  assertColumns(ss.header, ["SpecID", "SpellID"], "SpecializationSpells");
  const out: Record<string, { name: string; specBaseline: number[] }> = {};
  for (const r of ss.rows as unknown as Array<Record<string, string>>) {
    const id = String(r["SpellID"]);
    if (!OWN_COOLDOWN_SILENCE_IDS.has(id)) continue;
    const spec = Number(r["SpecID"]);
    const row = (out[id] ??= {
      name: getEnglishSpellName(id, id),
      specBaseline: [],
    });
    if (!row.specBaseline.includes(spec)) row.specBaseline.push(spec);
  }
  for (const row of Object.values(out)) row.specBaseline.sort((a, b) => a - b);
  const outPath = new URL(
    "../../src/data/ownCooldownSilencesGenerated.json",
    import.meta.url,
  ).pathname;
  writeArtifact(
    outPath,
    JSON.stringify({ build, specBaseline: out }, null, 2) + "\n",
  );
  for (const [id, v] of Object.entries(out))
    console.log(`${id} ${v.name} spec ${JSON.stringify(v.specBaseline)}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
