/**
 * CLI: emit `hasteScaledCooldownsGenerated.json` — the spells whose cooldown a
 * spec's passive scales by haste (DB2 aura 416, "cooldown scaled by haste"),
 * per spec (pipeline T111, user ruling R47 2026-11-15).
 *
 * Pipeline T267: and the spells whose CHARGES a spec's passive recovers by
 * haste (DB2 aura 457, misc0 = the charge category). Discipline's Penance
 * (category 1230): 9 s modelled, the longest recharge a priest's presses fit
 * has a median of 7.0 s and follows 9 × (Smite cast time / 1.5) (82 priests,
 * 605 + 12.1.5 files). The row's basePoints say nothing here: the corpus
 * shows short recasts under rows carrying 0 (Penance, Prayer of Mending,
 * Throw Glaive, Verdant Embrace, Keg Smash) as under rows carrying 100
 * (Judgment, Raging Blow, Blade of Justice).
 *
 * Spec passives are read off `talentEffectInventoryGenerated.json` — legs
 * (a)+(b) of the Game-Behaviour Rule: the DB2 SpellEffect row (aura 416) and
 * the targets its class mask or SpellLabel resolves to, restricted to the
 * specs the row's source reaches through the inventory's `spec` edges.
 *
 * Aura 416 is a flag too (pipeline T363, codex 85-claude-b-T363-1 #1;
 * SimulationCraft sets it to 1 whatever the row carries). T111 kept only
 * rows with basePoints > 0, and the rows carrying 0 do scale. Corpus
 * (`cooldownRecastScan` at c7c07f9e0), presses the unhasted model calls
 * impossible, 605 | 1215: Fists of Fury (Windwalker, Monk 137022 row
 * 179705) 268 of 782 | 229 of 785; Lava Lash (Enhancement) 114 of 380 |
 * 63 of 265; Blizzard (Frost) 18 of 289 | 18 of 153.
 *
 * A spell the spec's own passives take the whole cooldown off is no
 * haste-scaled cooldown for that spec (codex 85-claude-b-T363-1 #2). An
 * example is Protection's Improved Execute 397708 (row 1040254, aura 108
 * misc0 11, -100 %) on Execute, which the Warrior class passive's mask
 * covers. The test runs on spec-edge rows of aura 107 / 108 (class mask)
 * and 219 / 218 (SpellLabel: Windwalker's 1258122 row 1305800 on Rushing
 * Wind Kick) on the cooldown (misc0 11). The spell drops when the percent
 * factors multiply to 0, as `applyCdModifiers` multiplies them, or when the
 * flat sum is at least the spell's DB2 recovery (spells with charges only by
 * percent). A mask row's targets are resolved over the class family's DB2
 * spells, the same candidates a class passive's 416 row is admitted from
 * (codex 85-claude-b-T363-2 #1, #2, #4).
 *
 * An aura 416 target needs a cooldown or charges in DB2 on both paths
 * (codex 85-claude-b-T363-2 #3: Temporal Anomaly's absorb 373862). The
 * spec-passive targets this drops vs c7c07f9e0 are 62 pairs of sub-spells
 * and no-cooldown spells (Consecration 81297, Holy Shock 25912, Throw
 * Glaive 337819, Void Ray, Tiger Palm, …). The repo's cooldown model has no
 * cooldown for any of them (`effectiveCooldownSeconds` undefined), and each
 * pressed id that has one (Consecration 26573, Holy Shock 20473, Throw
 * Glaive 185123, …) stays.
 *
 * Pipeline T363 (GH #219 step 2): two more sources, read from DB2 at the
 * inventory's own build (no hand list either way).
 * - CLASS passives. The talent inventory carries talents and spec passives
 *   only, and the class's own passive ("Monk" 137022, "Mage" 137018, …) holds
 *   aura 416 / 457 rows too: Monk 137022 row 1319513, aura 457 on charge
 *   category 1518 = Rising Sun Kick / Rushing Wind Kick. A class passive is a
 *   spell `SkillLineAbility` teaches on learning (AcquireMethod 2) on a skill
 *   line `SkillRaceClassInfo` gives to exactly one class (a hunter pet's line
 *   has no class row and stays out). Its rows reach every spec of the class:
 *   these passives carry no tooltip, so no `$?cN` branch narrows them. An
 *   aura 416 row's targets are the class family's spells its mask covers
 *   (`SpellClassOptions`, as the inventory resolves masks) that have a
 *   cooldown or charges to scale (`SpellCooldowns` / `SpellCategories`).
 * - Charge categories through `SpellCategories`: an aura 457 row's misc0 is a
 *   charge category, and DB2 lists that category's spells; before T363 only a
 *   category some other inventory row reached was resolved (Flurry 2031,
 *   Aimed Shot 1715, Crash Lightning 2458, Reversion 2010 and Infernal Strike
 *   1553 were not). `meta.unresolvedChargeCategories` keeps the categories DB2
 *   gives no spell.
 * Corpus (step 2, `cooldownRecastScan` at c7c07f9e0, 605 + 1215): presses the
 * unhasted model calls impossible are 42 % of the class-passive spells'
 * presses and 48 % of the unresolved categories', against 34 % of the spells
 * already in the table and 3.7 % of spells with no haste row.
 *
 * Usage: tsx packages/eval/scripts/hasteScaledCooldownGen.ts [--check]
 *   --check exits 1 when the committed table differs from what DB2 and the
 *   inventory give. DB2 tables are read through `fetchTable` (`DATAGEN_CACHE`
 *   to read a local cache).
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  applyHotfixOverlay,
  loadHotfixOverlay,
} from "@gladlog/analysis/scripts/datagen/lib/simcHotfix";
import {
  assertColumns,
  fetchTable,
  parseCsv,
} from "@gladlog/analysis/scripts/datagen/lib/wagoCsv";

const DATA = path.join(import.meta.dirname, "../../analysis/src/data");
const OUT = path.join(DATA, "hasteScaledCooldownsGenerated.json");
/** SPELL_AURA_MOD_COOLDOWN_BY_HASTE */
const AURA_COOLDOWN_BY_HASTE = 416;
/** SPELL_AURA_MOD_CHARGE_RECOVERY_BY_HASTE: misc0 is the DB2 charge
 * category, whatever the row's basePoints (pipeline T267) */
const AURA_CHARGE_RECOVERY_BY_HASTE = 457;

/** SPELL_AURA_ADD_FLAT_MODIFIER / SPELL_AURA_ADD_PCT_MODIFIER (class mask),
 * their SpellLabel twins 219 / 218, and the modifier's misc0
 * SPELLMOD_COOLDOWN */
const FLAT_MODIFIER_AURAS = new Set([107, 219]);
const PCT_MODIFIER_AURAS = new Set([108, 218]);
const SPELLMOD_COOLDOWN = 11;
/** SkillLineAbility.AcquireMethod: learned with the skill line itself */
const ACQUIRE_ON_SKILL_LEARN = "2";

interface IInventory {
  _meta: { build: string; classFamily: Record<string, number> };
  rows: Array<{
    rowId: string;
    spellId: string;
    aura: number;
    misc0: number;
    basePoints: number;
    masks?: number[];
    targets: Array<{ spellId: string; via: string }>;
  }>;
  edges: Array<{
    talentSpellId: string;
    spellId: string;
    path: string;
    specIds?: number[];
  }>;
}

const toInt = (v: string | undefined): number => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) ? n : 0;
};

const inv = JSON.parse(
  readFileSync(path.join(DATA, "talentEffectInventoryGenerated.json"), "utf8"),
) as IInventory;
const build = inv._meta.build;
const cacheDir = process.env.DATAGEN_CACHE ?? undefined;
const table = async (name: string, cols: string[]) => {
  const csv = parseCsv(await fetchTable(name, build, cacheDir));
  assertColumns(csv.header, cols, name);
  return csv.rows;
};
const [
  effectRows,
  classOptionRows,
  categoryRows,
  cooldownRows,
  skillAbilityRows,
  skillClassRows,
  chrSpecRows,
] = await Promise.all([
  table("SpellEffect", [
    "ID",
    "SpellID",
    "EffectAura",
    "EffectBasePointsF",
    "EffectMiscValue_0",
    "EffectSpellClassMask_0",
  ]),
  table("SpellClassOptions", ["SpellID", "SpellClassSet", "SpellClassMask_0"]),
  table("SpellCategories", ["SpellID", "ChargeCategory"]),
  table("SpellCooldowns", ["SpellID", "RecoveryTime", "CategoryRecoveryTime"]),
  table("SkillLineAbility", ["SkillLine", "Spell", "AcquireMethod"]),
  table("SkillRaceClassInfo", ["SkillID", "ClassMask"]),
  table("ChrSpecialization", ["ID", "ClassID"]),
]);
// the same hotfix overlay the inventory's SpellEffect rows carry
applyHotfixOverlay(effectRows, loadHotfixOverlay(DATA));

const specsOf = new Map<string, Set<number>>();
for (const e of inv.edges) {
  if (e.path !== "spec" || !e.specIds) continue;
  const s = specsOf.get(e.spellId) ?? new Set<number>();
  for (const id of e.specIds) s.add(id);
  specsOf.set(e.spellId, s);
}

// A charge category's spells: DB2 `SpellCategories` (T363), which also
// holds every spell the inventory resolved for the rows that change a
// category's charges (`via: "chargeCategory"`, kept as a union). A category
// DB2 gives no spell is listed in `meta.unresolvedChargeCategories`.
const categorySpells = new Map<number, Set<string>>();
const addToCategory = (cat: number, spellId: string) => {
  if (cat === 0 || !spellId || spellId === "0") return;
  const s = categorySpells.get(cat) ?? new Set<string>();
  s.add(spellId);
  categorySpells.set(cat, s);
};
for (const r of categoryRows)
  addToCategory(toInt(r.ChargeCategory), r.SpellID!);
for (const r of inv.rows)
  for (const t of r.targets)
    if (t.via === "chargeCategory") addToCategory(r.misc0, t.spellId);

// spells with a cooldown or charges to scale (an aura 416 mask target)
const hasRecovery = new Set<string>();
for (const r of cooldownRows)
  if (toInt(r.RecoveryTime) > 0 || toInt(r.CategoryRecoveryTime) > 0)
    hasRecovery.add(r.SpellID!);
for (const r of categoryRows)
  if (toInt(r.ChargeCategory) > 0) hasRecovery.add(r.SpellID!);

// class passives (T363): taught with a one-class skill line
const classOfSkillLine = new Map<string, number>();
for (const r of skillClassRows) {
  const mask = toInt(r.ClassMask);
  // exactly one class bit
  if (mask <= 0 || (mask & (mask - 1)) !== 0) continue;
  classOfSkillLine.set(r.SkillID!, Math.log2(mask) + 1);
}
const classPassiveClass = new Map<string, number>();
for (const r of skillAbilityRows) {
  if (r.AcquireMethod !== ACQUIRE_ON_SKILL_LEARN) continue;
  const classId = classOfSkillLine.get(r.SkillLine!);
  if (classId !== undefined) classPassiveClass.set(r.Spell!, classId);
}
// the playable specs of a class: those the inventory knows from spec edges
// or a talent tree's class (ChrSpecialization also lists "Initial" specs)
const knownSpecs = new Set<number>();
for (const e of inv.edges) for (const id of e.specIds ?? []) knownSpecs.add(id);
const specsOfClass = new Map<number, Set<number>>();
for (const r of chrSpecRows) {
  const spec = toInt(r.ID);
  if (!knownSpecs.has(spec)) continue;
  const set = specsOfClass.get(toInt(r.ClassID)) ?? new Set<number>();
  set.add(spec);
  specsOfClass.set(toInt(r.ClassID), set);
}
// a class family's spells with their masks (the last SpellClassOptions row
// per spell, as the inventory resolves them)
const lastOption = new Map<string, Record<string, string>>();
for (const r of classOptionRows)
  if (r.SpellID && r.SpellID !== "0") lastOption.set(r.SpellID, r);
const spellsOfFamily = new Map<number, Array<[string, number[]]>>();
for (const [spellId, r] of lastOption) {
  const fam = toInt(r.SpellClassSet);
  const l = spellsOfFamily.get(fam) ?? [];
  l.push([spellId, [0, 1, 2, 3].map((i) => toInt(r[`SpellClassMask_${i}`]))]);
  spellsOfFamily.set(fam, l);
}

// cooldowns a spec's own passives take away whole (codex 85-claude-b-T363-1
// #2, -2 #1/#2/#4), read as the cooldown model reads them
// (`applyCdModifiers`: (base - flat) × Π(1 - pct/100)): per `spec:spell`,
// the summed flat cut (ms) and the product of the percent factors. A
// mask-keyed row's targets are resolved over the class family's DB2 spells
// (the same candidates a class passive's 416 row is admitted from), not only
// the inventory's narrower list; a label-keyed row (218 / 219) keeps the
// inventory's label targets.
const recoveryMs = new Map<string, number>();
for (const r of cooldownRows) {
  const ms = Math.max(toInt(r.RecoveryTime), toInt(r.CategoryRecoveryTime));
  if (ms > 0) recoveryMs.set(r.SpellID!, ms);
}
const chargeSpells = new Set<string>();
for (const r of categoryRows)
  if (toInt(r.ChargeCategory) > 0) chargeSpells.add(r.SpellID!);
const classOfSpec = new Map<number, number>();
for (const r of chrSpecRows) classOfSpec.set(toInt(r.ID), toInt(r.ClassID));
const maskTargets = (classId: number, masks: readonly number[]): string[] => {
  const fam = inv._meta.classFamily[String(classId)];
  if (fam === undefined || !masks.some((x) => x !== 0)) return [];
  return (spellsOfFamily.get(fam) ?? [])
    .filter(([, m]) => masks.some((x, i) => (x & m[i]!) !== 0))
    .map(([id]) => id);
};
const pctFactor = new Map<string, number>();
const flatCut = new Map<string, number>();
for (const r of inv.rows) {
  // both signs reach the sums (codex 85-claude-b-T363-3 #2: a +5 s row
  // beside a -15 s one leaves a cooldown)
  if (r.misc0 !== SPELLMOD_COOLDOWN || r.basePoints === 0) continue;
  const pct = PCT_MODIFIER_AURAS.has(r.aura);
  if (!pct && !FLAT_MODIFIER_AURAS.has(r.aura)) continue;
  const specs = specsOf.get(r.spellId);
  if (!specs) continue;
  for (const spec of specs) {
    const targets = new Set(r.targets.map((t) => t.spellId));
    const classId = classOfSpec.get(spec);
    if (classId !== undefined)
      for (const id of maskTargets(classId, r.masks ?? [])) targets.add(id);
    for (const t of targets) {
      const k = `${spec}:${t}`;
      if (pct)
        pctFactor.set(k, (pctFactor.get(k) ?? 1) * (1 + r.basePoints / 100));
      else flatCut.set(k, (flatCut.get(k) ?? 0) + r.basePoints);
    }
  }
}
const cooldownRemoved = (spec: number, spellId: string): boolean => {
  const k = `${spec}:${spellId}`;
  if ((pctFactor.get(k) ?? 1) <= 0) return true;
  const ms = recoveryMs.get(spellId);
  return (
    !chargeSpells.has(spellId) &&
    ms !== undefined &&
    ms + (flatCut.get(k) ?? 0) <= 0
  );
};

const bySpec = new Map<number, Set<string>>();
const rows: string[] = [];
const unresolved = new Set<string>();
const removed = new Set<string>();
const addTargets = (specs: Iterable<number>, targets: readonly string[]) => {
  for (const spec of specs) {
    const set = bySpec.get(spec) ?? new Set<string>();
    for (const t of targets)
      if (cooldownRemoved(spec, t)) removed.add(`${spec}:${t}`);
      else set.add(t);
    bySpec.set(spec, set);
  }
};
for (const r of inv.rows) {
  const specs = specsOf.get(r.spellId);
  let targetsOf: (spec: number) => string[];
  if (r.aura === AURA_COOLDOWN_BY_HASTE) {
    // the inventory's targets and, for a mask row, every DB2 spell of the
    // spec's class family the mask covers (codex 85-claude-b-T363-3 #1:
    // Devourer row 1195347 on Empowered Void Spear 1217611), the candidates
    // a class passive's row is resolved over; a target with no cooldown or
    // charges has nothing to scale (85-claude-b-T363-2 #3: Temporal
    // Anomaly's absorb aura 373862)
    const listed = r.targets.map((t) => t.spellId);
    targetsOf = (spec) => {
      const classId = classOfSpec.get(spec);
      const all = new Set(listed);
      if (classId !== undefined)
        for (const id of maskTargets(classId, r.masks ?? [])) all.add(id);
      return [...all].filter((id) => hasRecovery.has(id));
    };
  } else if (r.aura === AURA_CHARGE_RECOVERY_BY_HASTE) {
    const targets = [...(categorySpells.get(r.misc0) ?? [])];
    if (targets.length === 0 && specs)
      unresolved.add(`${r.misc0}(${r.spellId})`);
    targetsOf = () => targets;
  } else continue;
  if (!specs) continue;
  let reached = false;
  for (const spec of specs) {
    const targets = targetsOf(spec);
    if (targets.length === 0) continue;
    reached = true;
    addTargets([spec], targets);
  }
  if (reached) rows.push(`${r.rowId}(${r.spellId})`);
}

// class-passive rows (T363)
const classRows: string[] = [];
const inventoryRowIds = new Set(inv.rows.map((r) => r.rowId));
for (const r of effectRows) {
  const classId = classPassiveClass.get(r.SpellID!);
  if (classId === undefined || inventoryRowIds.has(r.ID!)) continue;
  const aura = toInt(r.EffectAura);
  let targets: string[];
  if (aura === AURA_COOLDOWN_BY_HASTE) {
    const masks = [0, 1, 2, 3].map((i) =>
      toInt(r[`EffectSpellClassMask_${i}`]),
    );
    const fam = inv._meta.classFamily[String(classId)];
    targets = (fam === undefined ? [] : (spellsOfFamily.get(fam) ?? []))
      .filter(
        ([id, m]) =>
          hasRecovery.has(id) && masks.some((x, i) => (x & m[i]!) !== 0),
      )
      .map(([id]) => id);
  } else if (aura === AURA_CHARGE_RECOVERY_BY_HASTE) {
    const cat = toInt(r.EffectMiscValue_0);
    targets = [...(categorySpells.get(cat) ?? [])];
    if (targets.length === 0) unresolved.add(`${cat}(${r.SpellID})`);
  } else continue;
  const specs = specsOfClass.get(classId);
  if (targets.length === 0 || !specs) continue;
  classRows.push(`${r.ID}(${r.SpellID})`);
  addTargets(specs, targets);
}

const out = {
  meta: {
    producer: "packages/eval/scripts/hasteScaledCooldownGen.ts",
    build: inv._meta.build,
    rule: "aura 416 rows (targets by class mask / SpellLabel) and aura 457 rows (the spells of the charge category in misc0, DB2 SpellCategories), whatever their basePoints, on spec passives (talentEffectInventory spec edges: that spec) and on class passives (SkillLineAbility AcquireMethod 2 on a one-class skill line: every spec of the class); a 416 target needs a cooldown or charges; minus a spell the spec's own passives take the whole cooldown off (aura 107 / 108 / 218 / 219 misc0 11: percent factors multiplying to 0, or a flat cut at least its recovery)",
    rows: rows.sort(),
    classPassiveRows: classRows.sort(),
    unresolvedChargeCategories: [...unresolved].sort(),
    cooldownRemovedBySpec: [...removed].sort(),
  },
  bySpec: Object.fromEntries(
    [...bySpec]
      .sort((a, b) => a[0] - b[0])
      .map(([spec, ids]) => [
        String(spec),
        [...ids].sort((a, b) => Number(a) - Number(b)),
      ]),
  ),
};
const text = `${JSON.stringify(out, null, 2)}\n`;

if (process.argv.includes("--check")) {
  // compared as data: the committed file is prettier-formatted
  const committed = JSON.stringify(JSON.parse(readFileSync(OUT, "utf8")));
  if (committed !== JSON.stringify(out)) {
    console.error(
      "hasteScaledCooldownsGenerated.json is stale: re-run without --check",
    );
    process.exit(1);
  }
  console.log(
    "hasteScaledCooldownsGenerated.json matches DB2 and the inventory",
  );
} else {
  writeFileSync(OUT, text);
  console.log(
    `wrote ${OUT}: ${bySpec.size} specs, ${rows.length} spec-passive rows, ${classRows.length} class-passive rows, ${new Set([...bySpec.values()].flatMap((s) => [...s])).size} spells`,
  );
}
