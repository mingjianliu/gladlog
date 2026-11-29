/**
 * Which dispel types a press removes from its own caster (official data):
 * DB2 SpellEffect Effect 38 (SPELL_EFFECT_DISPEL) whose ImplicitTarget_0 is
 * 1 (the caster), EffectMiscValue_0 = the dispel type (1 Magic, 2 Curse,
 * 3 Disease, 4 Poison, 11 Bleed — `genSpellEffects.ts`'s map). Restricted to
 * the observed universe.
 *
 * Pipeline T370 (GH #143 item 2): Stoneform 20594 and Fireblood 265221 end a
 * control by dispel type, not through a mechanic-immunity aura, so
 * `breakRemovesCc` could never name what they broke. 605 | 1215 files: of
 * the presses with a control on, every Magic / Poison silence came off within
 * 2 ms (6 | 1 presses) and every control with no dispel type stayed (Garrote's
 * silence, disarms: 7 | 6).
 */
import fs from "fs-extra";

import { writeArtifact } from "./lib/emit";
import {
  assertColumns,
  fetchTable,
  parseCsv,
  resolveBuild,
} from "./lib/wagoCsv";

const DISPEL_TYPE_NAMES: Readonly<Record<string, string>> = {
  "1": "Magic",
  "2": "Curse",
  "3": "Disease",
  "4": "Poison",
  "11": "Bleed",
};

async function main() {
  const build = await resolveBuild(process.argv[2]);
  const cacheDir = process.env.DATAGEN_CACHE ?? undefined;
  const observed = new Set(
    (
      JSON.parse(
        fs.readFileSync(
          new URL(
            "../../src/data/observedSpellIdsGenerated.json",
            import.meta.url,
          ).pathname,
          "utf8",
        ),
      ) as number[]
    ).map(String),
  );
  const eff = parseCsv(await fetchTable("SpellEffect", build, cacheDir));
  assertColumns(
    eff.header,
    [
      "SpellID",
      "DifficultyID",
      "Effect",
      "EffectMiscValue_0",
      "ImplicitTarget_0",
    ],
    "SpellEffect",
  );
  const out: Record<string, Set<string>> = {};
  for (const r of eff.rows) {
    if (r.Effect !== "38" || r.ImplicitTarget_0 !== "1") continue;
    if (r.DifficultyID !== "0" || !r.SpellID || !observed.has(r.SpellID))
      continue;
    const type = DISPEL_TYPE_NAMES[r.EffectMiscValue_0 ?? ""];
    if (!type) continue;
    (out[r.SpellID] ??= new Set()).add(type);
  }
  const order = Object.values(DISPEL_TYPE_NAMES);
  const table = Object.fromEntries(
    Object.keys(out)
      .sort((a, b) => Number(a) - Number(b))
      .map((id) => [
        id,
        [...out[id]!].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
      ]),
  );
  const outPath = new URL(
    "../../src/data/selfDispelTypesGenerated.ts",
    import.meta.url,
  ).pathname;
  const header = `/**\n * Generated at: ${new Date().toISOString()}\n * Build: ${build}\n * Source: SpellEffect Effect 38 (DISPEL), ImplicitTarget_0 = 1 (caster), EffectMiscValue_0 = dispel type; observed spells only\n * Generator: packages/analysis/scripts/datagen/genSelfDispelTypes.ts\n */\n`;
  writeArtifact(
    outPath,
    header +
      `/** spell id → dispel types its press removes from its own caster */\nexport const SELF_DISPEL_TYPES: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(table, null, 2)};\n`,
  );
  console.log(
    `selfDispelTypesGenerated.ts: ${Object.keys(table).length} spells (build ${build})`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
