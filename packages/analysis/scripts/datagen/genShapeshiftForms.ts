/**
 * Shapeshift-form auras (official data): every spell with a SpellEffect row
 * whose EffectAura is 36 (MOD_SHAPESHIFT; EffectMiscValue_0 = the form),
 * restricted to the observed universe (the id is logged).
 *
 * Pipeline T417 (2026-11-30): a form is re-sent while it runs. Ancient of
 * Lore 473909 (aura 36 form 63, the Restoration Druid's Tree of Life
 * replacement) is REMOVED and APPLIED again around the druid's own presses of
 * the form's spells (Blossom Burst, Mass Blooming): mostly 0–1 ms apart, which
 * `AURA_REBROADCAST_GAP_MS` already reads as one aura, but 2–3 ms apart in
 * 352b7bd2 r5 / r6 — an end and a new application, so a false
 * `[BUFF FADED] … ended after 11.1 of 12s` and a `(no press)` line. Of the
 * 683 (605) | 550 (1215) REMOVED → APPLIED pairs 2–5 ms apart, only form
 * auras are that shape (Ancient of Lore 3, Cat Form 1); the poisons and proc
 * stacks there re-apply for real (`auraRebroadcast.ts`). Generator:
 * scripts/datagen/genShapeshiftForms.ts
 */
import fs from "fs-extra";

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
    ["SpellID", "EffectAura", "EffectMiscValue_0"],
    "SpellEffect",
  );
  const nameRows = parseCsv(await fetchTable("SpellName", build, cacheDir));
  assertColumns(nameRows.header, ["ID", "Name_lang"], "SpellName");
  const nameOf = new Map(nameRows.rows.map((r) => [r.ID!, r.Name_lang ?? ""]));

  const formOf = new Map<string, string>();
  for (const r of eff.rows) {
    if (r.EffectAura !== "36" || !r.SpellID) continue;
    if (!observed.has(r.SpellID) || formOf.has(r.SpellID)) continue;
    formOf.set(r.SpellID, r.EffectMiscValue_0 ?? "0");
  }
  const ids = [...formOf.keys()].sort((p, q) => Number(p) - Number(q));
  const notes = ids.map(
    (id) => `  ${id} ${nameOf.get(id) ?? "?"} (form ${formOf.get(id)})`,
  );
  const outPath = new URL(
    "../../src/data/shapeshiftFormsGenerated.ts",
    import.meta.url,
  ).pathname;
  const header = `/**\n * Generated at: ${new Date().toISOString()}\n * Build: ${build}\n * Source: SpellEffect.EffectAura 36 (MOD_SHAPESHIFT) — the spell's own aura\n *   is a shapeshift form; observed ids only. Generator:\n *   scripts/datagen/genShapeshiftForms.ts\n * entries: ${ids.length}\n${notes.map((n) => ` *${n}`).join("\n")}\n */\n\n`;
  writeArtifact(
    outPath,
    header +
      `/** spell ids whose own aura is a shapeshift form (EffectAura 36) */\nexport const SHAPESHIFT_FORM_AURA_IDS: ReadonlySet<string> = new Set(${JSON.stringify(ids, null, 2)});\n`,
  );
  console.log(
    `shapeshiftFormsGenerated.ts: ${ids.length} entries (build ${build})`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
