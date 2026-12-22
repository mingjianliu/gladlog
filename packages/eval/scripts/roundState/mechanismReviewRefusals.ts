/** Post-run evidence review only. Nearby refusals do not prove the same
 * target, a continuing lockout, or the reason an alternative was skipped. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  type RawStreamsAbsolute,
  rawStreamsAbsoluteCollector,
} from "@gladlog/analysis/src/utils/rawStreams";

import { forEachLogFileLine } from "../../src/corpus/logLines";
import { isMainScan } from "../verify/scan";
import type { AlternativeWindow } from "./alternatives";

type Failure = RawStreamsAbsolute["failed"][number];
type View = {
  identity: string;
  archive: string;
  start: number;
  alternatives: { windows: AlternativeWindow[] };
};
type Source = { id: string; hash: string; file: string };

export function nearbyRefusals(
  rows: readonly Failure[],
  actor: string,
  spell: string,
  start: number,
  at: number,
  end: number,
  radius: number,
) {
  assert(Number.isSafeInteger(radius) && radius >= 0);
  return rows
    .filter(
      (row) =>
        row.unitGuid === actor &&
        String(row.spellId) === spell &&
        row.absMs >= start &&
        row.absMs < end &&
        Math.abs(row.absMs - at) <= radius,
    )
    .map((row) => ({
      offsetMs: row.absMs - at,
      rawLineNumber: row.rawLineNumber,
      reason: row.reason,
    }));
}

function read(path: string) {
  return JSON.parse(readFileSync(path, "utf8"));
}
async function checkSource(source: Source) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(source.file)) hash.update(chunk);
  assert.equal(hash.digest("hex"), source.hash, "Source bytes changed");
  const collector = rawStreamsAbsoluteCollector();
  forEachLogFileLine(source.file, (line) => {
    // Count every source line, even when skipping the cost of parsing it.
    collector.push(line.includes("  SPELL_CAST_FAILED,") ? line : "");
  });
  return collector.result().failed;
}

export async function refusalReview(root: string, radius: number) {
  const run = read(join(root, "latest.json"));
  const pending = new Set<string>(run.views.map((v: View) => v.identity));
  assert(
    run.schema === 1 && pending.size > 0 && pending.size === run.views.length,
  );
  const cases = [];
  let options = 0;
  for (const source of run.sources as Source[]) {
    const dir = join(root, "cache", source.id);
    const stamp = read(join(dir, "complete.json"));
    assert(
      stamp.id === source.id &&
        stamp.hash === source.hash &&
        stamp.views.length,
    );
    const rows = await checkSource(source);
    for (const item of stamp.views) {
      assert(
        pending.delete(item.identity) && item.name === item.identity + ".json",
      );
      const bytes = readFileSync(join(dir, item.name));
      assert.equal(
        createHash("sha256").update(bytes).digest("hex"),
        item.checksum,
      );
      const view: View = JSON.parse(bytes.toString());
      assert(view.archive === source.hash && view.identity === item.identity);
      for (const w of view.alternatives.windows) {
        for (const o of w.options) {
          if (o.status !== "conditional" || !o.spellId) continue;
          const at = o.firstEvidenceMs;
          assert(at !== null && at >= w.fromMs && at < w.toMs);
          options++;
          const hits = nearbyRefusals(
            rows,
            o.actorId,
            o.spellId,
            Math.max(view.start, w.fromMs),
            at,
            w.toMs,
            radius,
          );
          if (hits.length)
            cases.push({
              identity: view.identity,
              window: [w.anchorMs, w.fromMs, w.toMs, w.cause, w.targetId],
              action: [o.actorId, o.targetId, o.spellId, o.kind],
              at,
              hits,
            });
        }
      }
    }
  }
  assert.equal(pending.size, 0);
  return { run: run.run, radius, options, cases };
}
if (isMainScan(import.meta.url)) {
  const [root, out, ms] = process.argv.slice(2);
  const radius = Number(ms);
  assert(
    root && out && Number.isSafeInteger(radius) && radius >= 0,
    "Expected audit directory, new output path and review radius in ms",
  );
  const report = await refusalReview(root, radius);
  writeFileSync(out, JSON.stringify(report, null, 2), {
    mode: 0o600,
    flag: "wx",
  });
  console.log({
    options: report.options,
    near: report.cases.length,
    exact: report.cases.filter((c) => c.hits.some((h) => h.offsetMs === 0))
      .length,
  });
}
