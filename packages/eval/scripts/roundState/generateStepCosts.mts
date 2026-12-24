// Rebuild from a single DB2 revision and distinct archive cohorts. Nothing
// from the challenge archives nominates a skill, a spec or a grant.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { SPEC_NAME_TO_ID } from "@gladlog/analysis/scripts/datagen/genSpellManaCost";
import { parseCsv } from "@gladlog/analysis/scripts/datagen/lib/wagoCsv";
import { CHANNELED_SPELL_IDS } from "@gladlog/analysis/src/data/channeledGenerated";
import { pctManaCost } from "@gladlog/analysis/src/data/spellManaCost";
import names from "@gladlog/analysis/src/data/spellNames.json";

import shapes from "@gladlog/analysis/src/actionWindows/actionPower.json";

const [, , cache, train, hold] = process.argv;
type Row = Record<string, string>;
const table = (name: string) => parseCsv(readFileSync(join(cache, name + "-" + shapes.build + ".csv"), "utf8")).rows;
const durations = new Map(table("SpellDuration").map(r => [r.ID, +r.Duration]));
const duration = new Map(table("SpellMisc").filter(r => r.DifficultyID === "0")
  .map(r => [r.SpellID, durations.get(r.DurationIndex)]));
const families = new Map(table("SpellClassOptions").map(r => [r.SpellID, r]));
const effects = table("SpellEffect").filter(r => r.DifficultyID === "0" && r.Effect === "6");
// SpellModOp numbers refer to the original DB2 OrderIndex. Selecting
// the spec's two costs does not renumber them. In particular Holy
// Eternal Flame has a gap between Holy Power and its mana row.
const manaSlot = new Map([["34", "1"], ["39", "2"]]);
const secondary = effects.filter(r => r.EffectAura === "108" && manaSlot.has(r.EffectMiscValue_0) &&
  +r.EffectBasePointsF * +r.PvpMultiplier === -100);
const masks = effects.filter(r => r.EffectAura === "108" && r.EffectMiscValue_0 === "14" && +r.EffectBasePointsF * +r.PvpMultiplier === -100);
const ticks = new Map(effects.filter(r => r.EffectAura === "8" && +r.EffectAuraPeriod > 0)
  .map(r => [r.SpellID, +r.EffectAuraPeriod]));
const powers = new Map<string, Row[]>();
for (const r of table("SpellPower")) {
  const rows = powers.get(r.SpellID) ?? [];
  rows.push(r);
  powers.set(r.SpellID, rows);
}

type Evidence = { file: string; cost: Map<number, number>; aura?: string };
const seen = new Set<string>();
function census(dir: string) {
  const rows = new Map<string, Evidence[]>();
  for (const file of readdirSync(dir)) {
    if (!/^[a-f0-9]{64}$/.test(file) || seen.has(file)) throw Error("Duplicate or invalid archive");
    seen.add(file);
    const raw: Record<string, number> = JSON.parse(readFileSync(join(dir, file), "utf8"));
    for (const [key, count] of Object.entries(raw)) {
      const [id, spec, tags, aura] = key.split("/");
      if (!Number.isSafeInteger(count) || count < 1) throw Error("Bad count");
      const cost = new Map<number, number>();
      if (tags !== "?") for (const tag of tags.split(",")) {
        const [type, value] = tag.split(":").map(Number);
        if (cost.has(type) || !Number.isSafeInteger(value)) throw Error("Invalid cost");
        cost.set(type, value);
      }
      const pair = id + "/" + spec;
      const list = rows.get(pair) ?? [];
      list.push({ file, cost, aura });
      rows.set(pair, list);
    }
  }
  if (!rows.size) throw Error("No observations");
  return rows;
}

const base = census(train);
const checks = census(hold);
const replicated = (rows: Evidence[]) => archives(rows) >= 2;
const out: Record<string, unknown> = {};
const coverage: { key: string; main: number; holdout: number }[] = [];
const archives = (rows: Evidence[]) => new Set(rows.map(r => r.file)).size;
for (const [key, rows] of [...base].sort(([a],[b]) => a.localeCompare(b))) {
  const [id, spec] = key.split("/");
  const all = powers.get(id);
  if (!all || !all.some(r => +r.PowerType !== 0 || +r.PowerPctPerSecond)) continue;
  const gate = (r: Row) => SPEC_NAME_TO_ID.get((names as Record<string,string>)[r.RequiredAuraSpellID]);
  if (all.some(r => +r.RequiredAuraSpellID && !gate(r))) continue;
  const selected = all.filter(r => !+r.RequiredAuraSpellID || gate(r) === spec);
  if (!selected.length || selected.some(r => ![0,3,9,19].includes(+r.PowerType) ||
    +r.ManaCostPerLevel || +r.PowerDisplayID || +r.AltPowerBarID || +r.OptionalCostPct ||
    +r.PowerCostMaxPct || +r.OptionalCost || [+r.ManaCost,+r.PowerCostPct,+r.ManaPerSecond,+r.PowerPctPerSecond]
      .filter(Boolean).length !== 1 || (+r.PowerType !== 0 && (+r.PowerCostPct || +r.PowerPctPerSecond)))) continue;
  const types = new Set(selected.map(r => +r.PowerType));
  if (selected.length !== types.size || selected.length > 2 || (selected.length === 2 && !types.has(0))) continue;
  const costs = selected.map(r => ({
    row: +r.ID, type: +r.PowerType,
    units: +r.ManaCost || +r.ManaPerSecond || pctManaCost(+r.PowerCostPct || +r.PowerPctPerSecond),
    rate: !!(+r.ManaPerSecond || +r.PowerPctPerSecond),
  }));
  if (costs.some(r => !Number.isSafeInteger(r.units) || r.units <= 0)) continue;
  const rate = costs.some(r => r.rate);
  const span = duration.get(id);
  const period = ticks.get(id);
  if (rate && (!CHANNELED_SPELL_IDS.has(id) || costs.length !== 1 || !span || span <= 0 || !period || period > span)) continue;
  const covers = (r: Evidence) => costs.every(c => r.cost.get(c.type) === (rate ? 0 : c.units));
  if (!replicated(rows.filter(covers))) continue;
  const valid = (r: Evidence) => r.cost.size > 0 && [...r.cost].every(([type,n]) =>
    n === 0 || (n > 0 && costs.some(c => c.type === type && !c.rate && n <= c.units)));
  if (!rows.every(valid)) continue;
  const grants = [];
  // SpellMod 14 is PowerCost0. A family mask alone cannot tell us
  // whether it modifies mana or the token on a two-component spell.
  const token = selected.find(r => r.OrderIndex === "0" &&
    (+r.PowerType === 9 || +r.PowerType === 19 || (spec === "103" && +r.PowerType === 3)));
  const feralEnergy = token?.PowerType === "3";
  const family = families.get(id);
  if (token && family) for (const r of masks) {
    const aura = r.SpellID;
    const ms = duration.get(aura);
    if ((feralEnergy && aura !== "135700") || !ms || ms <= 0 ||
        family.SpellClassSet === "0" || families.get(aura)?.SpellClassSet !== family.SpellClassSet ||
        ![0,1,2,3].some(i => +family["SpellClassMask_"+i] & +r["EffectSpellClassMask_"+i])) continue;
    // A zero for another pool during a form transition does not establish free Energy.
    const paired = (w: Evidence) => w.aura === aura && (!feralEnergy || w.cost.has(3));
    const witnesses = rows.filter(paired);
    const waived = (w: Evidence) => feralEnergy ? w.cost.get(3) === 0 : !w.cost.get(+token.PowerType);
    const held = (checks.get(key) ?? []).filter(paired);
    if (!replicated(witnesses) || !witnesses.every(waived)) continue;
    if (held.some(w => !waived(w))) throw Error("Holdout grant conflict " + key + "/" + aura);
    coverage.push({ key: key + "/" + aura, main: archives(witnesses), holdout: archives(held) });
    // A second discount needs its own mask and explicit zero mana rows.
    // Missing mana is not zero. Never nominate from holdout observations.
    const mana = selected.find(c => c.PowerType === "0");
    const discounts = secondary.filter(e => e.SpellID === aura && manaSlot.get(e.EffectMiscValue_0) === mana?.OrderIndex &&
      [0,1,2,3].some(i => +family["SpellClassMask_"+i] & +e["EffectSpellClassMask_"+i]));
    const zeroMana = (w: Evidence) => w.cost.get(0) === 0;
    const manaEffect = mana && discounts.length === 1 && witnesses.every(zeroMana) ? +discounts[0].ID : undefined;
    if (manaEffect && checks.get(key)?.some(w => w.aura === aura && !zeroMana(w)))
      throw Error("Holdout mana conflict " + key + "/" + aura);
    grants.push({ aura, ms, effect: +r.ID, ...(manaEffect && { manaEffect }) });
  }
  coverage.push({ key, main: archives(rows.filter(covers)),
    holdout: archives((checks.get(key) ?? []).filter(covers)) });
  out[key] = { costs, ...(rate ? { span, period } : {}), ...(grants.length ? { grants } : {}) };
  if (checks.get(key)?.some(w => !valid(w))) throw Error("Holdout cost conflict " + key);
}
if (!Object.keys(out).length) throw Error("Empty generated cost table");
console.log(JSON.stringify(coverage));
writeFileSync(new URL("../../../analysis/src/actionWindows/stepCosts.json", import.meta.url), JSON.stringify({ build: shapes.build, entries: out },null,2)+"\n");
