/**
 * Official cast times (pipeline T373, GH #225 comment D).
 *
 * `SpellMisc.CastingTimeIndex` → `SpellCastTimes.Base`: a spell's cast time
 * in milliseconds before haste. Haste only shortens a cast bar, so this is an
 * upper bound on how long a bar of the spell can run unslowed — what the cast
 * bar reader (`castBarOutcomes.ts`) needs to tell a refusal that ended a bar
 * from a refusal of a later, separate press of the same spell (2c47e3d5: a
 * Polymorph bar begun 112.48 s, a line-of-sight refusal 2.0 s later, the
 * round's two completed Polymorph bars 1.37 / 1.39 s, DB2 1.7 s).
 *
 * Universe = the observed set ∪ every ability the class catalog names — the
 * same shrunken universe as the other renderer-bundled tables (see
 * genSpellSchools.ts: the full table would weigh on first paint). Only ids
 * with a cast time above 0 are written; an absent id is "no cast time known",
 * never "instant" — a consumer must treat it as unknown.
 *
 * Ground truth runs before anything is written (`CONTROLS`).
 */
import fs from "fs-extra";

import { classMetadata } from "../../src/data/classSpells";
import { writeArtifact } from "./lib/emit";
import {
  assertColumns,
  assertMinRows,
  fetchTable,
  parseCsv,
  resolveBuild,
} from "./lib/wagoCsv";

/** Ground truth — base cast times (ms), build 12.1.5.70391. */
const CONTROLS: Array<[string, number, string]> = [
  ["118", 1700, "Polymorph"],
  ["51514", 1700, "Hex"],
  ["2061", 1500, "Flash Heal"],
  ["605", 1800, "Mind Control"],
  ["5782", 1700, "Fear"],
];

async function main(): Promise<void> {
  const build = await resolveBuild(process.argv[2]);
  const cacheDir = process.env.DATAGEN_CACHE ?? undefined;

  const observed = (
    JSON.parse(
      fs.readFileSync(
        new URL(
          "../../src/data/observedSpellIdsGenerated.json",
          import.meta.url,
        ).pathname,
        "utf8",
      ),
    ) as Array<string | number>
  ).map(String);
  const universe = new Set<string>([
    ...observed,
    ...classMetadata.flatMap((c) => c.abilities.map((a) => a.spellId)),
  ]);

  const times = parseCsv(await fetchTable("SpellCastTimes", build, cacheDir));
  assertColumns(times.header, ["ID", "Base"], "SpellCastTimes");
  assertMinRows(times.rows, 100, "SpellCastTimes");
  const baseOf = new Map(times.rows.map((r) => [r.ID, Number(r.Base)]));

  const misc = parseCsv(await fetchTable("SpellMisc", build, cacheDir));
  assertColumns(
    misc.header,
    ["SpellID", "DifficultyID", "CastingTimeIndex"],
    "SpellMisc",
  );
  assertMinRows(misc.rows, 300000, "SpellMisc");
  const out: Record<string, number> = {};
  const seen = new Set<string>();
  for (const r of misc.rows) {
    if (r.DifficultyID !== "0") continue;
    if (!universe.has(r.SpellID) || seen.has(r.SpellID)) continue;
    seen.add(r.SpellID);
    const ms = baseOf.get(r.CastingTimeIndex) ?? 0;
    if (ms > 0) out[r.SpellID] = ms;
  }

  const bad = CONTROLS.filter(([id, ms]) => out[id] !== ms);
  if (bad.length > 0)
    throw new Error(
      `cast-time controls failed: ${bad.map(([id, ms, name]) => `${name} ${id} want ${ms} got ${out[id]}`).join("; ")}`,
    );

  const sorted: Record<string, number> = {};
  for (const id of Object.keys(out).sort((a, b) => Number(a) - Number(b)))
    sorted[id] = out[id]!;
  writeArtifact(
    new URL("../../src/data/spellCastTimesGenerated.json", import.meta.url)
      .pathname,
    JSON.stringify(sorted) + "\n",
  );
  console.log(
    `spellCastTimesGenerated: ${Object.keys(sorted).length} ids with a cast time of the ${universe.size} in the universe (build ${build})`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
