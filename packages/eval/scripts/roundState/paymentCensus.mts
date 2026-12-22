// One aggregate per training archive. Never include names, targets or timestamps.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

import { parseLine } from "@gladlog/parser";

import { readLogLines } from "../../src/corpus/logLines";
import { dropCensus, observationMs } from "./paymentReadings";

const [, , out, ...files] = process.argv;
mkdirSync(out);
for (const path of files) {
  const digest = createHash("sha256");
  const startDrops: Record<string, number> = {};
  const observe = dropCensus(startDrops);
  let maxDrop = 0;
  const counts: Record<string, number> = {};
  for (const raw of readLogLines(path)) {
    digest.update(raw).update("\n");
    const r = parseLine(raw);
    if (!r) continue;
    maxDrop = observe(r);
    if (r.eventName !== "SPELL_CAST_SUCCESS" || !r.params[0]?.startsWith("Player-")) continue;
    const costs = r.advanced?.actorGuid === r.params[0]
      ? JSON.stringify(r.castCosts?.map(p => [p.powerType, p.cost]) ?? []) : "absent";
    const key = r.spell?.spellId + "/" + costs;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  writeFileSync(out + "/" + digest.digest("hex"), JSON.stringify({ counts, maxDrop, startDrops, observationMs }), { flag: "wx" });
}
