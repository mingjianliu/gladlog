// Input: same-build SimC spell query and DB2 cache. Only commit identifiers,
// durations and eligible spec pairs, never source text or archive data.
import assert from "node:assert/strict";
import { createReadStream, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGunzip } from "node:zlib";

import { parseCsv } from "@gladlog/analysis/scripts/datagen/lib/wagoCsv";
import inventory from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";
import { COMPANION_CAST_ROWS } from "@gladlog/analysis/src/utils/castPress";
import { interruptibleCastOf } from "@gladlog/analysis/src/utils/spellMechanics";

const [, , dump, cache, training, comparison] = process.argv;
const build = inventory._meta.build;
// Keep one partial spell between chunks. A header, a multibyte name
// or an effect list may straddle any compressed-stream boundary.
async function* spellBlocks(file: string) {
  const gzip = createGunzip();
  const input = createReadStream(file);
  input.on("error", error => gzip.destroy(error));
  let pending = "";
  let header = true;
  for await (const chunk of input.pipe(gzip).setEncoding("utf8")) {
    const blocks = (pending + chunk).split(/^Name +: /m);
    pending = blocks.pop()!;
    for (const block of blocks) {
      if (header) {
        assert(block.split("\n", 1)[0].includes("World of Warcraft " + build + " Live "));
        header = false;
      } else yield block;
    }
  }
  assert(!header, "Missing spell query header");
  yield pending;
}
const db = (name: string) => parseCsv(readFileSync(join(cache, name+"-"+build+".csv"), "utf8")).rows;
const durations = new Map(db("SpellDuration").map(r => [r.ID, +r.Duration]));
const span = new Map(db("SpellMisc").filter(r => r.DifficultyID === "0")
  .map(r => [r.SpellID, durations.get(r.DurationIndex)]));
const families = new Map(db("SpellClassOptions").map(r => [r.SpellID, r]));
const effects = new Map(db("SpellEffect").filter(r => r.DifficultyID === "0" && r.Effect === "6" &&
  r.EffectAura === "108").map(r => [r.ID, r]));
const seen = new Set<string>();
function receipts(dir: string) {
  const counts = new Map<string, number>();
  for (const file of readdirSync(dir)) {
    assert(/^[a-f0-9]{64}$/.test(file) && !seen.has(file), "Invalid or repeated archive");
    seen.add(file);
    const unique = new Set<string>();
    for (const [key, n] of Object.entries(JSON.parse(readFileSync(join(dir, file), "utf8")) as Record<string, number>)) {
      assert(Number.isSafeInteger(n) && n > 0);
      const [button, spec, , aura] = key.split("/");
      if (aura) unique.add([button, aura, spec].join("/"));
    }
    for (const key of unique) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  assert(counts.size > 0);
  return counts;
}
const main = receipts(training), check = receipts(comparison);
const specs = new Map<string, string[]>();
for (const [key,n] of main) {
  if (n < 2) continue;
  const [button, aura, spec] = key.split("/");
  const pair = button + "/" + aura;
  specs.set(pair, [...(specs.get(pair) ?? []), spec].sort());
}
const kinds = new Map([["Cast Time", 10], ["Resource Cost 1", 14], ["Resource Cost 2", 34],
  ["Resource Cost 3", 39], ["Cooldown", 11]]);
const known = new Set(inventory.rows.flatMap(r => r.targets.map(t => r.rowId+"/"+t.spellId)));
type NextUse = { node: number; entry: number; talent: string };
const swift = "443454";
const swiftTalent: NextUse = { node: 94894, entry: 117491, talent: "448861" };
// Only the individually verified timing pairs may use the untimed path.
const swiftSpecs = new Map([["8004", "262"], ["77472", "264"]]);
const swiftEntry = db("TraitNodeEntry").find(r => Number(r.ID) === swiftTalent.entry);
assert(db("TraitDefinition").some(r => r.ID === swiftEntry?.TraitDefinitionID &&
  r.SpellID === swiftTalent.talent && r.VisibleSpellID === swift));
assert(db("TraitNodeXTraitNodeEntry").some(r => Number(r.TraitNodeID) === swiftTalent.node &&
  Number(r.TraitNodeEntryID) === swiftTalent.entry));
const groups = new Map<string, { aura: string; ms: number; consumers: string[];
  nextUse?: NextUse; buttons: { spell: string; effect: string; specs: string[] }[] }>();
const audit = [];
for await (const block of spellBlocks(dump)) {
  const aura = /\(id=(\d+)\)/.exec(block.split("\n",1)[0])?.[1];
  if (!aura) continue;
  const ms = span.get(aura) ?? 0;
  const nextUse = aura === swift && ms === -1 ? swiftTalent : undefined;
  // Count *possible consumers* separately from instant grants. A talent
  // can activate a zero-base modifier (Owlkin Adept), and spending a
  // proc on a shorter channel (Nightfall) can also consume the aura.
  const consumers = new Set<string>();
  for (const part of block.split(/^#\d+ /m).slice(1)) {
    const title = part.split("\n",1)[0];
    if (title.includes("Add Percent Modifier (108)") &&
        /Spell (Cast Time|Tick Time|Duration) \(/.test(title)) {
      for (const list of part.matchAll(/^ +Affected Spells: (.+)$/gm))
        for (const [,id] of list[1].matchAll(/\((\d+)\)/g)) consumers.add(id);
    }
    const effect = /id=(\d+)/.exec(title)?.[1];
    const kind = /Spell (Cast Time|Resource Cost [123]|Cooldown) \(/.exec(title)?.[1];
    if (!effect || !kind || !title.includes("Add Percent Modifier (108)") ||
      !(Number(/Base Value: ([-\d.]+)/.exec(part)?.[1]) <= -100)) continue;
    for (const list of part.matchAll(/^ +Affected Spells: (.+)$/gm)) {
      for (const [,spell] of list[1].matchAll(/\((\d+)\)/g)) {
        const f = families.get(spell), e = effects.get(effect);
        assert(e && e.SpellID === aura && +e.EffectMiscValue_0 === kinds.get(kind));
        assert(f && f.SpellClassSet !== "0" && f.SpellClassSet === families.get(aura)?.SpellClassSet &&
          [0,1,2,3].some(i => (+f["SpellClassMask_"+i] & +e["EffectSpellClassMask_"+i]) !== 0));
        const pct = +e.EffectBasePointsF * +e.PvpMultiplier;
        const ids = specs.get(spell+"/"+aura) ?? [];
        const listed = known.has(effect+"/"+spell);
        const bar = interruptibleCastOf(spell) === "bar";
        const witness = ids.map(s => [s, main.get([spell,aura,s].join("/")), check.get([spell,aura,s].join("/")) ?? 0]);
        audit.push({aura, spell, kind, effect, ms, pct, listed, bar, witness});
        if (kind !== "Cast Time" || pct > -100) continue;
        const group = groups.get(aura) ?? { aura, ms, consumers: [], buttons: [], ...(nextUse && { nextUse }) };
        // A witnessed aura is required even for an activated talent. Preserve
        // the existing inventory's handling of passives and special cases.
        const supported = nextUse && effect === "1144546" ? ids.filter(s => s === swiftSpecs.get(spell)) : ms > 0 ? ids : [];
        if (supported.length && !listed && bar && !COMPANION_CAST_ROWS.get(spell)?.includes(aura))
          group.buttons.push({ spell, effect, specs: supported });
        groups.set(aura, group);
      }
    }
  }
  const group = groups.get(aura);
  if (group?.nextUse) {
    // SimC lists representative spell IDs. Include every DB2 mask match
    // as a possible consumer, including cosmetic Hex button variants.
    for (const effect of effects.values()) {
      if (effect.SpellID !== aura || +effect.EffectMiscValue_0 !== 10 ||
          +effect.EffectBasePointsF * +effect.PvpMultiplier !== -100) continue;
      for (const [id, family] of families)
        if (family.SpellClassSet === families.get(aura)?.SpellClassSet &&
            [0, 1, 2, 3].some(i => !!(+family["SpellClassMask_" + i] & +effect["EffectSpellClassMask_" + i])))
          consumers.add(id);
    }
  }
  if (group) group.consumers = [...consumers].sort();
}
assert(audit.length > 0);
assert(groups.get(swift)?.buttons.length === swiftSpecs.size, "Missing verified Ancestral Swiftness pairs");
const sources = [...groups.values()].filter(g => g.buttons.length);
for (const g of sources) {
  assert(g.buttons.every(b => g.consumers.includes(b.spell)));
  g.buttons.sort((a,b) => +a.spell - +b.spell);
}
writeFileSync(new URL("../../../analysis/src/actionWindows/instantProcs.json", import.meta.url), JSON.stringify({build,sources}, null, 2)+"\n");
console.log(JSON.stringify(audit));
