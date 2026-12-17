// Run one bounded batch per process so renderer and analysis caches die together.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawStreams } from "@gladlog/analysis/src/utils/rawStreams";

import { rawStreamsOfLines, readLogLines } from "../../src/corpus/logLines.ts";
import {
  archiveRoundHitsOf,
  buildRound,
  parseLines,
} from "../verify/rounds.ts";
import { isMainScan } from "../verify/scan.ts";
import { auditRound } from "./auditRound.ts";
import { createReader, digest } from "./reconcile.mjs";
import { fingerprint } from "./reconciliation.ts";

export function withContext(r, archive, fileNo, roundNo, lines, prompt, key) {
  const roster = new Map(
    [...prompt.matchAll(/<unit id="(\d+)" name="([^"]+)"/g)].map((m) => [
      m[1],
      m[2],
    ]),
  );
  const ownerName = /<unit id="\d+" name="([^"]+)" [^>]*role="log owner"/.exec(
    prompt,
  )?.[1];
  const owner = r.byName.get(ownerName);
  assert(
    owner?.info &&
      roster.size &&
      [...roster.values()].every((n) => r.byName.has(n)),
    "Unmapped rendered roster " + key,
  );
  const pids = new Map([...roster].map(([id, name]) => [name, id]));
  let hits;
  return {
    ...r,
    where: key,
    archive,
    round: roundNo,
    roundKey: archive + "#" + roundNo,
    f: { shard: "s0", fileNo, ownerNo: 1, round: roundNo, name: key },
    owner,
    ownerName,
    text: prompt,
    menu: "",
    lines: prompt.split("\n"),
    unitOfPid: (pid) => r.byName.get(roster.get(pid)),
    pidOf: (name) => pids.get(name),
    rawStreams: () =>
      (r.streams ??= parseRawStreams(
        r.rawLines.join("\n"),
        r.start,
        (r.end - r.start) / 1000,
      )),
    rawAbsolute: () => rawStreamsOfLines(lines),
    fileLines: () => lines,
    archiveRoundHits: () => (hits ??= archiveRoundHitsOf(lines)),
  };
}

function save(path, value) {
  const bytes = JSON.stringify(value);
  const tmp = path + "." + process.pid + ".tmp";
  writeFileSync(tmp, bytes, { mode: 0o600 });
  renameSync(tmp, path);
  return createHash("sha256").update(bytes).digest("hex");
}

async function processBatch({ jobs, out, snapshots, modules }) {
  await ensureAnalysisData();
  const reader = snapshots ? null : await createReader(process.cwd());
  const alternatives = modules.includes("alternatives")
    ? await import("./alternatives.ts")
    : null;
  const mechanisms = modules.includes("mechanisms")
    ? await import("./mechanisms.ts")
    : null;
  for (const job of jobs) {
    const { file, hash, id, index } = job;
    const lines = readLogLines(file);
    const items = parseLines(lines);
    assert(items.length, "No complete round in " + file);
    const target = join(out, "cache", id);
    mkdirSync(target, { recursive: true });
    const views = [];
    for (const [i, item] of items.entries()) {
      const r = buildRound(item, false);
      const key = r.start + "-" + job.stem;
      let view;
      if (snapshots) {
        const bytes = readFileSync(join(snapshots, key + ".json"));
        assert.equal(
          createHash("sha256").update(bytes).digest("hex"),
          job.snapshots[key],
          "Source changed: " + key,
        );
        view = JSON.parse(bytes);
      } else {
        const source = JSON.parse(
          JSON.stringify({
            ...item,
            id: fingerprint([hash, r.start, item.id]),
            rawLines: [],
          }),
        );
        view = await reader(source, async (_id, start, duration) =>
          parseRawStreams(r.rawLines.join("\n"), start, duration),
        );
      }
      assert(
        Array.isArray(view.candidates) &&
          Array.isArray(view.rows) &&
          view.prompt,
        "Missing product output: " + key,
      );
      const c = withContext(r, file, index, i + 1, lines, view.prompt, key);
      const identity = fingerprint([r.start, c.owner.id]);
      const analysis = auditRound(c, view);
      const why = alternatives?.analyzeAlternatives(c);
      const observations = mechanisms?.collectMechanisms(c);
      const value = {
        key,
        identity,
        archive: hash,
        round: i + 1,
        start: r.start,
        owner: c.owner.id,
        digest: digest(view),
        ...analysis,
        alternatives: why,
        observations,
      };
      const name = identity + ".json";
      const checksum = save(join(target, name), value);
      views.push({ key, identity, name, checksum });
    }
    if (snapshots)
      assert.equal(
        views.length,
        Object.keys(job.snapshots).length,
        "Missing frozen round",
      );
    save(join(target, "complete.json"), { id, hash, views });
  }
}
if (isMainScan(import.meta.url))
  await processBatch(JSON.parse(readFileSync(0, "utf8")));
