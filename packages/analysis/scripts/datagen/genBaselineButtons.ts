/**
 * Which buttons with a cooldown a spec owns WITHOUT a talent, from official
 * data: what the action stack's opening proof may take as "held for certain"
 * (`heldBasis`, actionWindows/foeOpening.ts). `talentOwnershipFromTables` says
 * yes to such a button by elimination alone — in no tree, in no PvP pool.
 *
 * A row (spec, spell) is written when ALL of these hold:
 *   cooldown  the spell has an effective cooldown (`effectiveCooldownSeconds`)
 *   no tree   it is in no node of the spec's talent trees (talentIdMap.json)
 *   DB2       SpecializationSpells lists it for the spec, OR SkillLineAbility
 *             has it on a skill line of the class alone with AcquireMethod ≠ 3
 *             (3 marks talent-granted rows). A class's lines are those
 *             SkillRaceClassInfo gives to that one class (ClassMask a single
 *             bit), pet lines left out by their name in no class's catalog.
 *   standing  no SpecializationSpells row of the spec overrides it
 * genBaselineDefensives.ts has the same two legs for the catalog's defensives
 * and finds the class line by a vote of catalog ids; `bySpec` here must hold
 * every row of its (asserted before writing).
 *
 *   DATAGEN_BUILD=<build> DATAGEN_CACHE=~/.cache/gladlog-datagen \
 *     npx tsx packages/analysis/scripts/datagen/genBaselineButtons.ts
 */
import baselineDefensives from "../../src/data/baselineDefensivesGenerated.json";
import { ensureAnalysisData } from "../../src/data/ensure";
import { effectiveCooldownSeconds } from "../../src/data/spellEffectData";
import talentTrees from "../../src/data/talentIdMap.json";
import { writeArtifact } from "./lib/emit";
import {
  assertColumns,
  fetchTable,
  parseCsv,
  resolveBuild,
} from "./lib/wagoCsv";

type Entry = { spellId?: number; visibleSpellId?: number };
type Node = { entries?: Entry[] };
type Tree = {
  classId: number;
  specId: number;
  classNodes?: Node[];
  specNodes?: Node[];
  heroNodes?: Node[];
  subTreeNodes?: Node[];
};
type Row = Record<string, string>;

async function main() {
  await ensureAnalysisData();
  const build = await resolveBuild(process.argv[2]);
  const cacheDir = process.env.DATAGEN_CACHE ?? undefined;
  const table = async (name: string, columns: string[]) => {
    const csv = parseCsv(await fetchTable(name, build, cacheDir));
    assertColumns(csv.header, columns, name);
    return csv.rows as unknown as Row[];
  };
  const abilities = await table("SkillLineAbility", [
    "Spell",
    "SkillLine",
    "AcquireMethod",
  ]);
  const specSpells = await table("SpecializationSpells", [
    "SpecID",
    "SpellID",
    "OverridesSpellID",
  ]);
  const lines = await table("SkillRaceClassInfo", ["SkillID", "ClassMask"]);

  const classesOfLine = new Map<string, Set<number>>();
  for (const r of lines) {
    const mask = Number(r.ClassMask);
    const of = classesOfLine.get(r.SkillID!) ?? new Set<number>();
    classesOfLine.set(r.SkillID!, of);
    // (-1 and a mask of several classes: a profession, a language, a race)
    const single = mask > 0 && (mask & (mask - 1)) === 0;
    of.add(single ? Math.log2(mask) + 1 : 0);
  }
  const bySpec: Record<string, string[]> = {};
  for (const tree of talentTrees as Tree[]) {
    const spec = String(tree.specId);
    const inTree = new Set(
      [tree.classNodes, tree.specNodes, tree.heroNodes, tree.subTreeNodes]
        .flatMap((nodes) => nodes ?? [])
        .flatMap((n) => n.entries ?? [])
        .flatMap((e) => [e.spellId, e.visibleSpellId])
        .map(String),
    );
    const own = specSpells.filter((r) => r.SpecID === spec);
    const overridden = new Set(own.map((r) => r.OverridesSpellID));
    const ids = new Set([
      ...own.map((r) => r.SpellID!),
      ...abilities
        .filter((r) => {
          const of = classesOfLine.get(r.SkillLine!);
          return (
            r.AcquireMethod !== "3" && of?.size === 1 && of.has(tree.classId)
          );
        })
        .map((r) => r.Spell!),
    ]);
    bySpec[spec] = [...ids]
      .filter(
        (id) =>
          (effectiveCooldownSeconds(id) ?? 0) > 0 &&
          !inTree.has(id) &&
          !overridden.has(id),
      )
      .sort((a, b) => Number(a) - Number(b));
  }

  const lost = Object.entries(baselineDefensives.bySpec).flatMap(([spec, v]) =>
    v
      .filter((r) => !bySpec[spec]?.includes(r.id))
      .map((r) => `${spec} ${r.id} ${r.name}`),
  );
  if (lost.length > 0)
    throw new Error(
      `genBaselineButtons: baseline defensives not found: ${lost.join(", ")}`,
    );
  writeArtifact(
    new URL("../../src/data/baselineButtonsGenerated.json", import.meta.url)
      .pathname,
    JSON.stringify({ generatedAt: new Date().toISOString(), build, bySpec }, null, 1) +
      "\n",
  );
  console.log(
    `${Object.keys(bySpec).length} specs, ${Object.values(bySpec).flat().length} rows`,
  );
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
