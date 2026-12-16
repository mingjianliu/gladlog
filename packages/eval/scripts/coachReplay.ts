import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { ensureAnalysisData } from "@gladlog/analysis";

import { replayCorpus } from "../src/ab/coachReplay";
import { checkCoachFacts } from "../src/quality/coachFactConsistency";
import { isMainScan } from "./verify/scan";

async function main() {
  const { input, expect, mode } = parseArgs({
    options: {
      input: { type: "string" },
      expect: { type: "string" },
      mode: { type: "string" },
    },
  }).values;
  if (!input || (mode !== "prompts" && mode !== "answers"))
    throw new Error("Expected --input FILE --expect N --mode prompts|answers");
  await ensureAnalysisData();
  const lines = createInterface({
    input: createReadStream(input),
    crlfDelay: Infinity,
  });
  const total = {
    views: 0,
    empty: 0,
    duplicates: 0,
    rows: 0,
    citable: 0,
    exercised: 0,
    fields: 0,
    rejected: 0,
    archived: 0,
    generated: 0,
    kept: 0,
    dropped: 0,
    failedViews: 0,
  };
  const checked: Record<string, number> = {};
  const challenges: Record<string, number> = {};
  const issues: Record<string, number> = {};
  await replayCorpus(lines, Number(expect), (row, capture) => {
    if (Boolean(row.reply) !== (mode === "answers"))
      throw new Error("Unexpected reply coverage for " + row.key);
    const check = checkCoachFacts(capture.prompt, capture.reply?.rendered);
    for (const [k, v] of Object.entries(check.checked))
      checked[k] = (checked[k] ?? 0) + v;
    for (const { rule } of check.issues) issues[rule] = (issues[rule] ?? 0) + 1;
    for (const k of row.challenges) challenges[k] = (challenges[k] ?? 0) + 1;
    total.views++;
    total.empty += Number(!row.citable);
    total.duplicates += row.duplicates.length;
    for (const k of [
      "rows",
      "citable",
      "exercised",
      "fields",
      "rejected",
    ] as const)
      total[k] += row[k];
    if (row.reply) {
      total.archived++;
      total.generated += row.reply.raw;
      total.kept += row.reply.kept;
      total.dropped += row.reply.dropped.length;
    }
    if (check.issues.length || row.failures.length) total.failedViews++;
    console.log(JSON.stringify({ ...row, ...check }));
  });
  console.log(JSON.stringify({ total, checked, issues, challenges }));
  if (total.failedViews) process.exitCode = 1;
}

if (isMainScan(import.meta.url)) await main();
