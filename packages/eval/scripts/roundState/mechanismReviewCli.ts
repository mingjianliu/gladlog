/** Recompute exposure groups from a pinned audit, without generating any model outputs. */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isMainScan } from "../verify/scan";
import { createMechanismReview } from "./mechanismReview";
import type { discoverMechanisms } from "./mechanisms";

interface Audit {
  schema: number;
  run: string;
  dir: string;
  sources: { id: string; hash: string }[];
  views: { identity: string; path: string }[];
}

function read(file: string) {
  return JSON.parse(readFileSync(file, "utf8"));
}

export function reviewRun(root: string) {
  const summary: Audit = read(join(root, "latest.json"));
  assert(
    summary.schema === 1 && summary.views.length > 0,
    "Expected a completed audit",
  );
  const remaining = new Set(summary.views.map((v) => v.identity));
  assert.equal(remaining.size, summary.views.length, "Duplicate audit view");
  const mechanisms: ReturnType<typeof discoverMechanisms> = read(
    join(summary.dir, "mechanisms.json"),
  );
  const review = createMechanismReview(mechanisms.hypotheses);
  let input = 0;
  for (const source of summary.sources) {
    const dir = join(root, "cache", source.id);
    const entry = read(join(dir, "complete.json"));
    assert(
      entry.id === source.id &&
        entry.hash === source.hash &&
        entry.views.length,
      "Cache source mismatch",
    );
    for (const item of entry.views) {
      assert(
        remaining.delete(item.identity) &&
          item.name === item.identity + ".json",
        "Unpaired cache view",
      );
      const bytes = readFileSync(join(dir, item.name));
      assert.equal(
        createHash("sha256").update(bytes).digest("hex"),
        item.checksum,
        "Corrupted audit view",
      );
      const view = JSON.parse(bytes.toString());
      assert(
        view.identity === item.identity &&
          view.archive === source.hash &&
          Number.isFinite(view.start),
      );
      for (const row of view.observations) {
        review.add(row, view.start);
        input++;
      }
    }
  }
  assert.equal(remaining.size, 0, "Missing views");
  assert.equal(
    input,
    mechanisms.summary.inputRows,
    "Different number of input intervals",
  );
  const leads = review.results();
  const expected = mechanisms.hypotheses.filter((h) => h.replicated);
  assert.equal(leads.length, expected.length);
  for (const [i, row] of leads.entries()) {
    const stored = expected[i];
    assert(row.cell === stored.cell && row.feature === stored.feature);
    for (const group of ["exposed", "unexposed"] as const) {
      const previous = stored.holdout[group];
      const fresh = row[group];
      assert(
        fresh.n === previous.n &&
          fresh.prior === previous.positive &&
          fresh.actors === previous.actors,
        "Mismatched holdout counts at " + row.n + " " + group,
      );
    }
  }
  return {
    source: summary.run,
    views: summary.views.length,
    input,
    skipped: 0,
    baseline: mechanisms.summary,
    leads,
  };
}

if (isMainScan(import.meta.url)) {
  const [root, out, ...rest] = process.argv.slice(2);
  assert(
    root && out && !rest.length,
    "mechanismReviewCli.ts AUDIT_DIR OUT_JSON",
  );
  const result = reviewRun(root);
  const temp = out + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(result, null, 2), { mode: 0o600 });
    renameSync(temp, out);
  } finally {
    rmSync(temp, { force: true });
  }
  console.log({
    views: result.views,
    intervals: result.input,
    leads: result.leads.length,
  });
}
