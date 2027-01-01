// Offline reverse check. A matching mask alone does not prove activation.
import { readFileSync, writeFileSync } from "node:fs";

import { MANA_COST_SOURCES, UNEXPLAINED_MANA_DEBITS } from "../../src/data/manaCostSources";
import prices from "../../src/data/spellManaCostGenerated.json";
import inventory from "../../src/data/talentEffectInventoryGenerated.json";

const uncertain = new Set<string>(UNEXPLAINED_MANA_DEBITS);
const modeled = new Set(prices.modifiers.map((m) => m.effect));
const entries = new Set(Object.keys(prices.entries));
for (const row of inventory.rows) {
  const school = row.aura === 72;
  if (row.effect !== 6 || !(school ||
      ([108, 218].includes(row.aura) && [14, 34, 39].includes(row.misc0)))) continue;
  const pct = row.basePoints * row.pvpMultiplier;
  const ids = row.targets.filter(t =>
    t.via === (row.aura === 218 ? "label" : "mask") && entries.has(t.spellId),
  ).map(t => t.spellId);
  if (pct < 0 && MANA_COST_SOURCES[row.spellId] && modeled.has(row.rowId)) continue;
  if (pct < 0) {
    // Conservative for unscoped school effects. There are none in 71319.
    for (const id of school ? entries : ids) uncertain.add(id);
  }
  console.log([pct < 0 ? "missing" : "unmodeled-nonnegative",
    row.spellId, row.rowId, pct, row.misc0, school ? "school" : ids.join(",") || "-"].join("\t"));
}

const output = new URL("../../src/data/uncertainManaDebitsGenerated.json", import.meta.url);
const text = JSON.stringify([...uncertain].sort((a, b) => Number(a) - Number(b)), null, 2) + "\n";
if (process.argv.includes("--write")) writeFileSync(output, text);
else if (readFileSync(output, "utf8") !== text)
  throw new Error("Uncertain mana targets changed. Review §7b and rerun with --write.");
