import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { ensureAnalysisData } from "@gladlog/analysis";

import {
  type replayCoach,
  replayCorpus,
  replayDelta,
} from "../src/ab/coachReplay";
import { checkCoachFacts } from "../src/quality/coachFactConsistency";
import { isMainScan } from "./verify/scan";

type Result = ReturnType<typeof replayCoach>;
function stream(path: string) {
  return createInterface({
    input: createReadStream(path),
    crlfDelay: Infinity,
  });
}

// Compare the previous build's audit, never re-evaluate both inputs using
// today's code. Accept only complete single-run reports from this format.
export async function baseline(
  lines: AsyncIterable<string> | Iterable<string>,
  count: number,
) {
  const reports = new Map<string, Result>();
  let finished = false;
  for await (const line of lines) {
    if (finished) throw Error("Unexpected data after replay summary");
    const row = JSON.parse(line);
    if (
      row?.schema === 1 &&
      row.total?.views === count &&
      reports.size === count
    ) {
      finished = true;
      continue;
    }
    if (
      row?.schema !== 1 ||
      typeof row.key !== "string" ||
      reports.has(row.key) ||
      !Array.isArray(row.events) ||
      row.events.length !== row.rows ||
      !["structured", "legacy"].includes(row.protocol) ||
      !Number.isSafeInteger(row.bytes) ||
      row.bytes < 0 ||
      row.events.some(
        (e: {
          id: string;
          evidenceHash: string;
          factsHash: string;
          unknown: unknown;
        }) =>
          !e?.id ||
          !Array.isArray(e.unknown) ||
          ![e.factsHash, e.evidenceHash].every((h) => /^[a-f0-9]{64}$/.test(h)),
      ) ||
      new Set(row.events.map((e: { id: string }) => e.id)).size !== row.rows ||
      !Array.isArray(row.duplicates) ||
      !/^[a-f0-9]{64}$/.test(row.promptHash)
    )
      throw Error("Malformed or repeated baseline perspective");
    reports.set(row.key, row);
  }
  if (!finished)
    throw Error("Missing replay summary or wrong perspective count");
  return reports;
}

async function main() {
  const { input, expect, mode, against, structured, legacy, trace } = parseArgs({
    options: {
      input: { type: "string" },
      against: { type: "string" },
      structured: { type: "boolean" },
      legacy: { type: "boolean" },
      trace: { type: "string" },
      expect: { type: "string" },
      mode: { type: "string" },
    },
  }).values;
  if (
    !input ||
    !Number.isSafeInteger(Number(expect)) ||
    Number(expect) <= 0 ||
    (mode !== "prompts" && mode !== "answers")
  )
    throw new Error("Expected --input FILE --expect N --mode prompts|answers");
  if (legacy && (structured || mode !== "prompts")) throw Error("Legacy inventory is prompt-only");
  if (legacy) console.error("历史清单缺少结构证据，仅核对菜单。No decision signals or answer scoring.");
  await ensureAnalysisData();
  const controls =
    against === undefined
      ? null
      : await baseline(stream(against), Number(expect));
  const lines = stream(input);
  const stages: Record<string, number> = {};
  const observations: Record<string, number> = {};
  const unknown: Record<string, number> = {};
  const byFactAndTactic: Record<string, number> = {};
  const evidenceUse: Record<string, number> = {};
  const delta = {
    changed: 0,
    lost: 0,
    added: 0,
    facts: 0,
    evidence: 0,
    unknownAdded: 0,
    prompt: 0,
    raw: 0,
    output: 0,
    lostCitations: 0,
    bytes: 0,
  };
  const total = {
    views: 0,
    structured: 0,
    noteChecks: 0,
    evidencedEvents: 0,
    bytes: 0,
    citedEvents: 0,
    citedWithEvidence: 0,
    billedViews: 0,
    reportedCostUsd: 0,
    reviewedFindings: 0,
    meteredViews: 0,
    inputTokens: 0,
    outputTokens: 0,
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
  await replayCorpus(
    lines,
    Number(expect),
    (row, capture) => {
      if (Boolean(row.reply) !== (mode === "answers"))
        throw new Error("Unexpected reply coverage for " + row.key);
      const check = checkCoachFacts(capture.prompt, capture.reply?.rendered);
      for (const [k, v] of Object.entries(check.checked))
        checked[k] = (checked[k] ?? 0) + v;
      for (const { rule } of check.issues)
        issues[rule] = (issues[rule] ?? 0) + 1;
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
        for (const v of row.reply.reviewed) {
          total.reviewedFindings++;
          const pair = v.fact + "/" + v.tactic;
          byFactAndTactic[pair] = (byFactAndTactic[pair] ?? 0) + 1;
          evidenceUse[v.use] = (evidenceUse[v.use] ?? 0) + 1;
        }
        total.dropped += row.reply.dropped.length;
      }
      total.structured += Number(row.protocol === "structured");
      total.bytes += row.bytes;
      total.noteChecks += row.noteChecks ?? 0;
      if (row.usage) {
        total.meteredViews++;
        if (row.usage.costUsd !== undefined) {
          total.billedViews++;
          total.reportedCostUsd += row.usage.costUsd;
        }
        total.inputTokens += row.usage.inputTokens;
        total.outputTokens += row.usage.outputTokens;
      }
      const citations = new Set(row.reply?.citations.flat() ?? []);
      for (const e of row.events) {
        if (citations.has(e.id)) {
          total.citedEvents++;
          if (e.kinds.length) total.citedWithEvidence++;
        }
        if (e.kinds.length) total.evidencedEvents++;
        for (const k of e.kinds) observations[k] = (observations[k] ?? 0) + 1;
        for (const k of e.unknown) unknown[k] = (unknown[k] ?? 0) + 1;
      }
      const prev = controls?.get(row.key);
      if (controls && !prev) throw Error("No baseline for " + row.key);
      const diff = prev && replayDelta(prev, row);
      if (diff) {
        if (diff.first) {
          stages[diff.first] = (stages[diff.first] ?? 0) + 1;
          delta.changed++;
        }
        for (const k of [
          "lost",
          "added",
          "facts",
          "evidence",
          "unknownAdded",
          "lostCitations",
        ] as const)
          delta[k] += diff[k].length;
        for (const k of ["prompt", "raw", "output"] as const)
          delta[k] += Number(diff[k]);
        delta.bytes += diff.bytesDelta;
      }
      if (check.issues.length || row.failures.length || row.duplicates.length)
        total.failedViews++;
      console.log(JSON.stringify({ schema: 1, ...row, ...check, diff }));
    },
    { structured, legacy, traceKey: trace },
  );
  console.log(
    JSON.stringify({
      schema: 1,
      total,
      checked,
      issues,
      challenges,
      observations,
      unknown,
      adjudication: {
        byFactAndTactic,
        evidenceUse,
        unreviewed: total.kept - total.reviewedFindings,
      },
      comparison: controls && { ...delta, stages },
    }),
  );
  // A difference needs adjudication, even when it appears beneficial.
  if (total.failedViews) process.exitCode = 1;
  else if (delta.changed) process.exitCode = 2;
}

if (isMainScan(import.meta.url)) await main();
