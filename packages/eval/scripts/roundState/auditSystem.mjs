import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { readManifest } from "../../src/corpus/logLines.ts";
import { isMainScan } from "../verify/scan.ts";
import { fingerprint } from "./reconciliation.ts";

const git = (...args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 16000000,
  }).trimEnd();
export function sourceHash() {
  const files = git(
    "ls-files",
    "-co",
    "--exclude-standard",
    "-z",
    "--",
    "packages",
    "package-lock.json",
    "package.json",
  )
    .split("\0")
    .filter(
      (f) =>
        f &&
        existsSync(f) &&
        !f.includes("/test/") &&
        /\.(?:[cm]?[tj]sx?|json|csv|lua|txt|wasm)$/.test(f) &&
        !/(?:mechanismReview\w*\.ts|regressionLibrary\w*\.ts|systemReport\.mjs|auditSystem\.mjs)$/.test(
          f,
        ),
    )
    .sort();
  assert(
    files.includes("packages/eval/scripts/roundState/systemWorker.mjs"),
    "Run from the repository root",
  );
  const digest = createHash("sha256").update(process.version);
  for (const f of files)
    digest
      .update(f + "\0")
      .update(createHash("sha256").update(readFileSync(f)).digest());
  return digest.digest("hex");
}
async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const data of createReadStream(path)) hash.update(data);
  return hash.digest("hex");
}
async function plan(manifest, snapshots, version) {
  const files = (
    statSync(manifest).isDirectory()
      ? readdirSync(manifest, { withFileTypes: true })
          .filter((f) => f.isFile() && /\.txt(?:\.gz)?$/i.test(f.name))
          .map((f) => join(manifest, f.name))
          .sort()
      : readManifest(manifest)
  ).map((f) => realpathSync(f));
  assert(files.length, "Empty manifest");
  const frozen = new Map();
  if (snapshots)
    for (const name of readdirSync(snapshots).sort()) {
      const m = /^\d+-(.+)\.json$/.exec(name);
      if (!m) continue;
      if (!frozen.has(m[1])) frozen.set(m[1], []);
      frozen.get(m[1]).push(name);
    }
  const jobs = [],
    seen = new Set();
  for (const [i, file] of files.entries()) {
    const stem = basename(file).replace(/\.txt(?:\.gz)?$/i, "");
    const hash = await hashFile(file);
    assert(!seen.has(hash), "Duplicate archive: " + file);
    seen.add(hash);
    const refs = {};
    if (snapshots) {
      assert(frozen.has(stem), "No frozen views for " + stem);
      for (const name of frozen.get(stem))
        refs[name.slice(0, -5)] = await hashFile(join(snapshots, name));
    }
    const id = fingerprint([version, file, hash, snapshots || "live", refs]);
    jobs.push({ file, index: i + 1, stem, hash, id, snapshots: refs });
  }
  return jobs;
}
function spawnWorker(script, args = [], data = "") {
  return new Promise((ok, fail) => {
    const proc = spawn(
      process.execPath,
      ["--max-old-space-size=4608", "--import", "tsx", script, ...args],
      { stdio: ["pipe", "inherit", "inherit"] },
    );
    proc.on("error", fail);
    proc.stdin.on("error", fail);
    proc.stdin.end(data);
    proc.on("close", (code) =>
      code === 0 ? ok() : fail(new Error("Worker failed " + code)),
    );
  });
}
export function cached(out, job) {
  try {
    const dir = join(out, "cache", job.id);
    const data = JSON.parse(readFileSync(join(dir, "complete.json"), "utf8"));
    return (
      data.id === job.id &&
      data.hash === job.hash &&
      data.views.length > 0 &&
      data.views.every(
        (v) =>
          v.name === v.identity + ".json" &&
          createHash("sha256")
            .update(readFileSync(join(dir, v.name)))
            .digest("hex") === v.checksum,
      )
    );
  } catch {
    return false;
  }
}
// A late batch of long personal logs can leave the other workers idle.
// Balance approximate bytes, still recycling each process within 14 files.
// Scheduling never reorders the manifest passed to verification or publish.
export function archiveBatches(pending, workers, size = (job) => statSync(job.file).size) {
  const total = Math.max(
    Math.ceil(pending.length / 14),
    Math.min(pending.length, workers),
  );
  const batches = Array.from({ length: total }, () => ({ jobs: [], bytes: 0 }));
  const weighted = pending.map((job) => ({ job, bytes: size(job) }));
  for (const { job, bytes } of weighted.sort((a, b) => b.bytes - a.bytes)) {
    const target = batches.reduce((a, b) =>
      a.jobs.length === 14 ||
      (b.jobs.length < 14 &&
        (b.bytes < a.bytes || (b.bytes === a.bytes && b.jobs.length < a.jobs.length))) ? b : a,
    );
    target.jobs.push(job);
    target.bytes += bytes;
  }
  return batches.sort((a, b) => b.bytes - a.bytes).map((b) => b.jobs);
}

async function run(manifest, out, opts) {
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const version = sourceHash();
  const snapshots = opts.snapshots && resolve(opts.snapshots);
  const jobs = await plan(manifest, snapshots, version);
  const pending = jobs.filter((j) => !cached(out, j));
  const reportHash = fingerprint(
    ["auditSystem.mjs", "systemReport.mjs"].map((file) =>
      readFileSync(new URL(file, import.meta.url), "utf8"),
    ),
  );
  const latest = join(out, "latest.json");
  if (opts.poll && !pending.length && existsSync(latest) && !opts.baseline) {
    const before = JSON.parse(readFileSync(latest, "utf8"));
    if (
      before.schema === 1 &&
      before.reportHash === reportHash &&
      fingerprint(before.sources.map((s) => s.id)) ===
        fingerprint(jobs.map((j) => j.id)) &&
      [
        "summary.json",
        "REPORT.md",
        "mechanisms.json",
        "intake.json",
        "index.html",
      ].every((f) => existsSync(join(before.dir, f)))
    ) {
      if (opts.expect) assert.equal(before.views.length, opts.expect);
      console.log("Unchanged", before.run);
      return;
    }
  }
  const batches = archiveBatches(pending, opts.jobs);
  const total = batches.length;
  console.log({ archives: jobs.length, recompute: pending.length, version });
  let done = 0;
  const errors = [];
  async function work() {
    while (batches.length && !errors.length) {
      const batch = batches.shift();
      try {
        await spawnWorker(
          fileURLToPath(new URL("./systemWorker.mjs", import.meta.url)),
          [],
          JSON.stringify({
            jobs: batch,
            out,
            snapshots,
            modules: ["mechanisms", "alternatives"],
          }),
        );
        done += batch.length;
        console.log(done, "/", pending.length);
      } catch (e) {
        errors.push(e);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.jobs, total) }, work));
  if (errors.length) throw errors[0];
  const { publish } = await import("./systemReport.mjs");
  const verify = async () => {
    assert.equal(sourceHash(), version, "Worker dependencies changed, rerun");
    assert.equal(
      fingerprint(await plan(manifest, snapshots, version)),
      fingerprint(jobs),
      "Inputs changed, rerun",
    );
  };
  await publish({
    jobs,
    out,
    verify,
    reportHash,
    revision: git("rev-parse", "HEAD"),
    version,
    snapshots,
    expected: opts.expect,
    baseline: opts.baseline,
  });
}
function integer(value) {
  const n = Number(value);
  assert(Number.isSafeInteger(n) && n > 0, "Expected a positive integer");
  return n;
}
if (isMainScan(import.meta.url)) {
  const {
    positionals: [command, manifest, out, ...extra],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(
      [
        "poll",
        "jobs",
        "interval",
        "cycles",
        "expect",
        "baseline",
        "snapshots",
      ].map((k) => [k, { type: "string" }]),
    ),
  });
  assert(
    !extra.length && manifest && out && ["run", "watch"].includes(command),
    "run|watch MANIFEST OUT [--jobs N] [--expect N] [--snapshots DIR] [--baseline JSON]",
  );
  if (command === "run")
    await run(manifest, resolve(out), {
      ...values,
      jobs: integer(values.jobs ?? 3),
      expect: values.expect && integer(values.expect),
    });
  else {
    const cycles = values.cycles ? integer(values.cycles) : Infinity;
    const interval = integer(values.interval ?? 60) * 1000;
    const args = process.argv.slice(2);
    args[args.indexOf("watch")] = "run";
    args.push("--poll", "1");
    for (let i = 1; i <= cycles; i++) {
      try {
        await spawnWorker(process.argv[1], args);
      } catch (e) {
        console.error(e);
        if (i === cycles) throw e;
      }
      if (i < cycles) await delay(interval);
    }
  }
}
