/**
 * The creature type a shapeshift aura gives its bearer (official data): DB2
 * SpellEffect EffectAura 36 (MOD_SHAPESHIFT) → `EffectMiscValue_0`, a
 * SpellShapeshiftForm id → that form's `CreatureType` (1 Beast, 3 Demon,
 * 6 Undead, 7 Humanoid …). Forms with CreatureType 0 change nothing and are
 * left out. Restricted to the observed universe (observedSpellIdsGenerated),
 * like excludeCasterGenerated.
 *
 * Pipeline T312: a control whose effect lands only on some creature types
 * (Wake of Ashes' stun: Demon / Undead — `CONTROL_TARGET_CREATURE_TYPES`) is
 * no threat to a player of another type, and a player is a Humanoid unless a
 * form says otherwise: Lichborne 49039 → form 25 "Undead" → 6, the one
 * observed landing of that stun.
 */
import fs from "fs-extra";

import { writeArtifact } from "./lib/emit";
import {
  assertColumns,
  fetchTable,
  parseCsv,
  resolveBuild,
} from "./lib/wagoCsv";

export const MOD_SHAPESHIFT_AURA = "36";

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
  const forms = parseCsv(
    await fetchTable("SpellShapeshiftForm", build, cacheDir),
  );
  assertColumns(
    forms.header,
    ["ID", "Name_lang", "CreatureType"],
    "SpellShapeshiftForm",
  );
  const formById = new Map(forms.rows.map((r) => [r.ID, r]));
  const effects = parseCsv(await fetchTable("SpellEffect", build, cacheDir));
  assertColumns(
    effects.header,
    ["SpellID", "DifficultyID", "EffectAura", "EffectMiscValue_0"],
    "SpellEffect",
  );
  const rows = new Map<number, { type: number; form: string }>();
  for (const e of effects.rows) {
    if (e.DifficultyID !== "0" || e.EffectAura !== MOD_SHAPESHIFT_AURA)
      continue;
    if (!e.SpellID || !observed.has(e.SpellID)) continue;
    const form = formById.get(e.EffectMiscValue_0 ?? "");
    const type = Number(form?.CreatureType ?? "0");
    if (!form || !(type > 0)) continue;
    const had = rows.get(Number(e.SpellID));
    if (had && had.type !== type)
      throw new Error(
        `spell ${e.SpellID}: two shapeshift forms with creature types ${had.type} and ${type}`,
      );
    rows.set(Number(e.SpellID), {
      type,
      form: `${form.ID} ${form.Name_lang}`,
    });
  }
  const sorted = [...rows].sort((a, b) => a[0] - b[0]);
  const outPath = new URL(
    "../../src/data/shapeshiftCreatureTypeGenerated.ts",
    import.meta.url,
  ).pathname;
  const header = `/**\n * Generated at: ${new Date().toISOString()}\n * Build: ${build}\n * Source: SpellEffect EffectAura ${MOD_SHAPESHIFT_AURA} (MOD_SHAPESHIFT) → SpellShapeshiftForm.CreatureType\n *   (non-zero), restricted to the observed universe\n * ids: ${sorted.length}\n */\n\n`;
  writeArtifact(
    outPath,
    header +
      `export const SHAPESHIFT_CREATURE_TYPE_BY_AURA: ReadonlyMap<string, number> =\n  new Map([\n${sorted
        .map(([id, r]) => `    ["${id}", ${r.type}], // form ${r.form}`)
        .join("\n")}\n  ]);\n`,
  );
  console.log(
    `shapeshiftCreatureTypeGenerated.ts: ${sorted.length} shapeshift auras with a creature type (build ${build})`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
