// Aggregate only. A nearby removal nominates a discount for DB2 validation;
// it never establishes that any specific observed cast was voluntary.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

import { parseLine } from "@gladlog/parser";

import { readLogLines } from "../../src/corpus/logLines";

const [, , out, ...paths] = process.argv;
mkdirSync(out);
for (const path of paths) {
  const hash = createHash("sha256");
  const specs = new Map<string, number>();
  type Hit = { at: number; id: string; spec: number; cost: string };
  const events = new Map<string, Hit[]>();
  const receipts: Record<string, number> = {};
  for (const line of readLogLines(path)) {
    hash.update(line).update("\n");
    if (!/ {2}(?:ARENA_MATCH_START|COMBATANT_INFO|SPELL_CAST_SUCCESS|SPELL_AURA_REMOVED(?:_DOSE)?),/.test(line)) continue;
    const r = parseLine(line);
    if (!r) continue;
    if (r.eventName === "ARENA_MATCH_START") specs.clear();
    if (r.combatantInfo) specs.set(r.combatantInfo.playerGuid, r.combatantInfo.specId);
    const actor = r.params[0];
    const spec = specs.get(actor);
    if (!spec || !r.spell) continue;
    const id = String(r.spell.spellId);
    const rows = events.get(actor) ?? [];
    if (r.eventName === "SPELL_CAST_SUCCESS") {
      const cost = r.advanced?.actorGuid === actor && r.castCosts?.length
        ? r.castCosts.map(p => p.powerType + ":" + p.cost).join(",") : "?";
      rows.push({ at: r.timestamp, spec, id, cost });
    } else if (r.eventName.startsWith("SPELL_AURA_REMOVED") && r.params[4] === actor && r.params[11]?.trim() === "BUFF") {
      rows.push({ at: r.timestamp, spec, id, cost: "" });
    }
    events.set(actor, rows);
  }
  for (const rows of events.values()) {
    rows.sort((a,b) => a.at - b.at);
    let start = 0;
    for (const cast of rows) {
      if (!cast.cost) continue;
      while (rows[start].at < cast.at - 5) start++;
      const nearby: Hit[] = [];
      for (let i = start; i < rows.length && rows[i].at <= cast.at + 5; i++) nearby.push(rows[i]);
      const key = [cast.id, cast.spec, cast.cost].join("/");
      receipts[key] = (receipts[key] ?? 0) + 1;
      if (nearby.some(r => r !== cast && r.cost)) continue;
      for (const aura of nearby) {
        if (aura.cost || aura.spec !== cast.spec) continue;
        const pair = key + "/" + aura.id;
        receipts[pair] = (receipts[pair] ?? 0) + 1;
      }
    }
  }
  writeFileSync(out + "/" + hash.digest("hex"), JSON.stringify(receipts), { flag: "wx" });
}
