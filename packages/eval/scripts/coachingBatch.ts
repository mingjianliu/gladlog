import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  acceptedSnapshot,
  digest,
  reviewPassed,
  stagePrompt,
  verifyReceipt,
} from "../src/ab/coachingBatch";
import { menuOf } from "../src/ab/menuOf";
import type { IndexEntry } from "../src/corpus/buildCorpus";
import { checkMatch } from "../src/quality/promptQualityCheck";

const [command, basePath, runPath, batch] = process.argv.slice(2);
if (!batch || !["stage", "check", "answers", "accept"].includes(command))
  throw new Error("stage|check|answers|accept BASE_ARM RUN_DIR BATCH");
const base = resolve(basePath),
  run = resolve(runPath);
const read = (f: string) => readFileSync(f, "utf8");
const json = (f: string) => JSON.parse(read(f));
const rows: (IndexEntry & { sha256?: string })[] = json(
  join(base, "index.json"),
);
if (!rows.length) throw new Error("No baseline");
function snapshot(dir: string) {
  const arm = join(dir, "treatment");
  return acceptedSnapshot(
    read(join(arm, "index.json")),
    rows.map((row) =>
      read(
        join(arm, "manifests", String(row.ordinal).padStart(3, "0") + ".json"),
      ),
    ),
    read(join(dir, "plan.json")),
    read(join(dir, "answers.json")),
    read(join(dir, "review.json")),
  );
}
const parent = dirname(base);
if (basename(base) === "treatment" && existsSync(join(parent, "plan.json"))) {
  const marker = join(parent, "accepted.sha256");
  if (!existsSync(marker) || read(marker) !== snapshot(parent))
    throw new Error("Unaccepted or edited parent batch");
}
const stage = command === "stage";
if (stage && existsSync(run)) throw new Error("Use a fresh run directory");
const dest = stage
  ? mkdtempSync(join(dirname(run), "." + basename(run) + "-"))
  : run;
function file(path: string, text: string) {
  const f = join(dest, path);
  if (stage) {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, text, { flag: "wx" });
  } else if (read(f) !== text) throw new Error("Drift: " + path);
}
const plan = rows.map((row, i) => {
  const { ordinal, matchId } = row;
  const key = String(ordinal).padStart(3, "0");
  if (
    ordinal !== i + 1 ||
    !matchId ||
    ![
      "prompts/" + key + ".txt",
      "prompts/" + key + "-" + matchId.slice(0, 8) + ".txt",
    ].includes(row.file) ||
    /[\\/]/.test(matchId)
  )
    throw new Error("Invalid baseline row " + i);
  const control = read(join(base, row.file));
  if (row.sha256 !== undefined && row.sha256 !== digest(control))
    throw new Error("Baseline hash mismatch " + key);
  const manifest = "manifests/" + key + ".json";
  const data = read(join(base, manifest));
  const coverage = JSON.parse(data);
  if (coverage.matchId !== matchId) throw new Error("Wrong manifest " + key);
  menuOf(control, coverage.decisionArchive);
  const { treatment, ...delta } = stagePrompt(
    control,
    batch,
    coverage.kickSources,
    coverage.deathAttempts,
    coverage.externalWindows,
  );
  for (const arm of ["control", "treatment"]) {
    file(join(arm, row.file), arm === "control" ? control : treatment);
    file(join(arm, manifest), data);
  }
  return { ordinal, matchId, ...delta };
});
const changed = plan.filter((r) => r.events.length);
if (!changed.length) throw new Error("Batch has no exposure");
for (const arm of ["control", "treatment"] as const) {
  file(
    arm + "/index.json",
    JSON.stringify(
      rows.map((r, i) => ({
        ...r,
        sha256: arm === "control" ? plan[i].controlHash : plan[i].treatmentHash,
      })),
      null,
      2,
    ),
  );
}
const summary = {
  batch,
  total: rows.length,
  changed: changed.length,
  events: changed.flatMap((r) => r.events).length,
  bytes: plan.reduce((n, r) => n + r.bytes, 0),
};
file("plan.json", JSON.stringify({ ...summary, plan }, null, 2));
if (stage) renameSync(dest, run);
else {
  const reports = ["control", "treatment"].map((arm) => {
    const dir = join(run, arm);
    const checks = rows.map((row) => {
      const key = String(row.ordinal).padStart(3, "0");
      return checkMatch(
        row,
        read(join(dir, row.file)),
        json(join(dir, "manifests", key + ".json")),
      );
    });
    writeFileSync(
      join(dir, "quality-report.json"),
      JSON.stringify(
        {
          baseDir: dir,
          generatedAt: new Date().toISOString(),
          skipped: 0,
          results: checks,
        },
        null,
        2,
      ),
    );
    return checks;
  });
  if (reports.flat().some((r) => r.hardFailures.length))
    throw new Error("See hard failures in quality reports");
}
if (command === "answers" || command === "accept") {
  const setups = new Set<string>();
  const arms = ["control", "treatment"].map((arm) => {
    const dir = join(run, arm);
    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("./interpolateResponses.ts", import.meta.url)),
        "--arm",
        dir,
      ],
      { stdio: "inherit" },
    );
    const audit = json(join(dir, "audit-summary.json"));
    return changed.map((r) => {
      const key = String(r.ordinal).padStart(3, "0");
      const raw = read(join(dir, "responses", key + ".txt"));
      const rendered = read(join(dir, "responses-interpolated", key + ".txt"));
      const a = audit[key];
      setups.add(
        verifyReceipt(
          json(join(dir, "responses", key + ".json")),
          arm === "control" ? r.controlHash : r.treatmentHash,
          raw,
        ),
      );
      if (
        raw.split("\n")[0] !== "MATCHID: " + r.matchId ||
        !a ||
        a.badJson ||
        a.unresolvedPlaceholders !== 0
      )
        throw new Error("Invalid response " + arm + " " + key);
      return {
        raw: digest(raw),
        rendered: digest(rendered),
        kept: a.kept,
        dropped: a.dropped,
      };
    });
  });
  if (setups.size !== 1) throw new Error("Mixed model or harness");
  const pairs = changed.map((r, i) => ({
    ...r,
    control: arms[0][i],
    treatment: arms[1][i],
  }));
  const evidence = JSON.stringify(
    {
      batch,
      setup: JSON.parse([...setups][0]),
      planHash: digest(read(join(run, "plan.json"))),
      pairs,
    },
    null,
    2,
  );
  if (command === "answers") {
    writeFileSync(join(run, "answers.json"), evidence);
    writeFileSync(
      join(run, "review-template.json"),
      JSON.stringify(
        {
          evidence: digest(evidence),
          reviewer: "",

          decisions: changed.map(({ ordinal }) => ({
            ordinal,
            pass: false,
            reason: "",
          })),
        },
        null,
        2,
      ),
    );
  } else {
    const review = json(join(run, "review.json"));
    if (
      read(join(run, "answers.json")) !== evidence ||
      !reviewPassed(
        review,
        evidence,
        changed.map((r) => r.ordinal),
      )
    )
      throw new Error("Missing, rejected or stale paired review");
    writeFileSync(join(run, "accepted.sha256"), snapshot(run));
  }
}
console.log({
  ...summary,
  status: {
    stage: "staged",
    check: "prompt checked; answer review pending",
    answers: "paired; review required",
    accept: "review accepted for this sample",
  }[command],
});
