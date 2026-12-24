/** Explain the null cooldown reads and inspect the identity behind matched
 * incoming damage rows. No future spend is used to infer readiness. */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureAnalysisData } from "@gladlog/analysis";
import { unitCooldownOf } from "@gladlog/analysis/src/utils/cooldowns";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { replayCooldownGap } from "@gladlog/analysis/src/utils/replayCooldownGap";
import { GladLogParser, type GladMatch, parseLine } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";

import { readLogLines } from "../../src/corpus/logLines";
import { splitTeams } from "../../src/explore/storeAccess";
import { isMainScan } from "../verify/scan";
import { missingSourceEvidence, touchExplosionEvidence } from "./damageEvidence";
import type { FactCapture } from "./factCapture";
import { readRoundArtifact } from "./readCapture";
import { readRoundManifest } from "./roundManifest";

function inspect(m: GladMatch, root: string, out: string) {
  const c = toLegacyMatch({ ...m, rawLines: [] });
  const packet = JSON.parse(
    readRoundArtifact(root, c.startTime),
  ) as FactCapture;
  if (
    packet.hash !==
    createHash("sha256").update(m.rawLines.join("\n")).digest("hex")
  )
    throw Error("Input drift");
  const { friends, enemies } = splitTeams(c);
  const readers = new Map(
    [...friends, ...enemies].map((u) => [u.id, makeReplayCooldown(c, u)]),
  );
  const gaps: Record<string, number> = {},
    sources: Record<string, number> = {},
    examples: Record<string, number> = {};
  const names: Record<string, string> = {};
  const seen = new Set<number>();
  const missingSources = [];
  const damageLines = new Set<number>();
  for (const [lane, key, witness, actual] of packet.facts) {
    if (lane === "damage") {
      damageLines.add(Number(key));
      const [src] = witness.split("|");
      const u = c.units[src];
      const owner = u?.ownerId;
      const group = readers.has(src)
        ? "player"
        : owner && readers.has(owner)
          ? "owned"
          : !src || /^0+$/.test(src)
            ? "no-source"
            : u
              ? "other-unit"
              : "missing-unit";
      if (group === "no-source")
        missingSources.push(missingSourceEvidence(m.rawLines, Number(key)));
      sources[group] = (sources[group] ?? 0) + 1;
      if (group !== "player" && group !== "owned")
        examples[group] ??= Number(key);
    }
    if (lane !== "cooldown" || actual !== null) continue;
    const line = Number(key.replace(/^press:/, ""));
    const r = parseLine(m.rawLines[line]!);
    if (!r?.spell || !r.base || !readers.has(r.base.srcGuid))
      throw Error("Missing witness " + line);
    const id = String(r.spell.spellId),
      u = c.units[r.base.srcGuid]!;
    const before = readers.get(u.id)!(r.timestamp - 1, "live").find(
      (x) => x.id === id,
    );
    const seconds = unitCooldownOf(u, id)?.cooldownSeconds;
    const cause = replayCooldownGap(before, seconds) ?? before?.state;
    const label = [cause, id, seen.has(line) ? "repeat" : "first"].join("|");
    names[id] = r.spell.spellName;
    seen.add(line);
    gaps[label] = (gaps[label] ?? 0) + 1;
  }
  const touchExplosions = touchExplosionEvidence(m.rawLines).filter(
    ({ impact }) => damageLines.has(impact),
  );
  writeFileSync(
    join(out, c.startTime + ".json"),
    JSON.stringify({ gaps, sources, names, examples, missingSources, touchExplosions }),
    { flag: "wx" },
  );
}
if (isMainScan(import.meta.url)) {
  const [list, root, out, part] = process.argv.slice(2);
  if (!/^[0-3]$/.test(part)) throw Error("Expected shard 0..3");
  await ensureAnalysisData();
  mkdirSync(out, { recursive: true });
  const files = readRoundManifest(list);
  for (const [i, [file, selected]] of [...files].entries()) {
    if (i % 4 !== Number(part)) continue;
    const p = new GladLogParser();
    const missing = new Set(selected);
    let count = 0;
    const visit = (m: GladMatch) => {
      if (selected.size && !selected.has(m.startTime)) return;
      missing.delete(m.startTime);
      inspect(m, root, out);
      count++;
    };
    p.on("match", visit);
    p.on("shuffle", (s) =>
      s.rounds.forEach((m) => visit(m as unknown as GladMatch)),
    );
    for (const line of readLogLines(file, { crlf: true })) p.push(line);
    p.end();
    if (!count || missing.size) throw Error("Missing requested rounds in file " + i);
  }
}
