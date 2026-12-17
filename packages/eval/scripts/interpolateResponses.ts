/**
 * interpolateResponses.ts — post-process findings-prompt responses the way the
 * product does, so blind judges score what a player would read.
 *
 * For each `<arm>/responses/NNN.txt` (a `MATCHID:` header + the model's JSON
 * findings array with {{placeholders}}), reconstruct the candidate menu from
 * the paired prompt (`  - id=… type=… t=… units=… facts={k=v, …}` lines),
 * run the product's `auditFindings` gate, interpolate placeholders from the
 * cited events' facts, and write `<arm>/responses-interpolated/NNN.txt`
 * (same header, then one block per surviving finding). Also writes
 * `<arm>/audit-summary.json` — kept/dropped per ordinal with drop reasons —
 * a deterministic metric for candidate-menu A/Bs.
 *
 *   npx tsx packages/eval/scripts/interpolateResponses.ts --arm <dir>
 */
import { auditFindings, parseModelJsonArray } from "@gladlog/analysis";
import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

import { menuOf } from "../src/ab/menuOf";
import { renderAudit } from "../src/ab/renderAudit";

const argv = process.argv.slice(2);
const arm = argv[argv.indexOf("--arm") + 1];
if (!arm) {
  console.error("usage: --arm <arm dir>");
  process.exit(1);
}

const index = JSON.parse(readFileSync(join(arm, "index.json"), "utf8")) as {
  ordinal: number;
  file: string;
  matchId: string;
}[];
const outDir = join(arm, "responses-interpolated");
mkdirSync(outDir, { recursive: true });
const summary: Record<string, unknown> = {};
let done = 0;
for (const entry of index) {
  const nnn = String(entry.ordinal).padStart(3, "0");
  const respPath = join(arm, "responses", `${nnn}.txt`);
  if (!existsSync(respPath)) continue;
  const raw = readFileSync(respPath, "utf8");
  const header = raw.split("\n")[0] ?? "";
  const body = raw.slice(header.length);
  const parsed = parseModelJsonArray(body);
  const manifest = join(arm, "manifests", `${nnn}.json`);
  const archive = existsSync(manifest)
    ? JSON.parse(readFileSync(manifest, "utf8")).decisionArchive
    : undefined;
  if (argv.includes("--structured") && (!archive || header !== "MATCHID: " + entry.matchId))
    throw Error("Missing structured archive or mismatched response for " + nnn);
  const menu = menuOf(readFileSync(join(arm, entry.file), "utf8"), archive);
  const byId = new Map(menu.map((c) => [c.id, c]));
  if (!parsed) {
    summary[nnn] = { badJson: true, kept: 0, dropped: 0 };
    writeFileSync(
      join(outDir, `${nnn}.txt`),
      `${header}\n\n(model output was not a JSON findings array)\n`,
    );
    continue;
  }
  const audit = auditFindings(parsed as RawFinding[], menu);
  const blocks = renderAudit(audit, byId);
  writeFileSync(
    join(outDir, `${nnn}.txt`),
    `${header}\n\n${blocks.join("\n\n") || "(no findings survived the audit)"}\n`,
  );
  summary[nnn] = {
    kept: audit.findings.length,
    dropped: audit.dropped.length,
    dropReasons: audit.dropped.map((d) => d.reason),
    unresolvedPlaceholders:
      blocks.join("\n").match(/\{\{[^}]+\}\}/g)?.length ?? 0,
    typesCited: [
      ...new Set(
        audit.findings.flatMap((f) =>
          f.eventIds.map((id) => byId.get(id)?.type ?? "?"),
        ),
      ),
    ],
  };
  done++;
}
writeFileSync(
  join(arm, "audit-summary.json"),
  JSON.stringify(summary, null, 2) + "\n",
);
console.log(`interpolated ${done} responses → ${outDir}`);
