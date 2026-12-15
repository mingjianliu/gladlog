import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { archiveBatches, cached } from "../scripts/roundState/auditSystem.mjs";
import { outputs } from "../scripts/roundState/reconciliation";
import {
  changes,
  dashboard,
  publish,
} from "../scripts/roundState/systemReport.mjs";
const digest = {
  facts: Object.fromEntries(outputs.map((k) => [k, "a".repeat(64)])),
  bars: 0,
  excess: 0,
  unmatched: 0,
  stats: {},
  discrepancies: [],
};
const view = { identity: "v", digest };
const old = { identity: "x", view: "v", signature: "before" };
const baseline = { schema: 1, views: [view], incidents: [old] };
it("distinguishes initial, new, changed and persistent", () => {
  expect(changes(null, [view], [old])).toMatchObject({
    initial: ["x"],
    added: [],
  });
  expect(
    changes(baseline, [view], [old, { ...old, identity: "y" }]),
  ).toMatchObject({ added: ["y"], persistent: ["x"] });
  expect(
    changes(baseline, [view], [{ ...old, signature: "after" }]).changed,
  ).toEqual(["x"]);
  expect(
    changes(
      baseline,
      [
        {
          ...view,
          digest: {
            ...digest,
            facts: { ...digest.facts, rows: "b".repeat(64) },
          },
        },
      ],
      [old],
    ).outputs[0].changed,
  ).toEqual(["rows"]);
});
it("does not call lost coverage a clearance", () => {
  expect(changes(baseline, [{ ...view, identity: "new" }], [])).toMatchObject({
    missing: ["v"],
    fresh: ["new"],
    absent: [],
    unverified: [{ id: "x" }],
  });
  expect(
    changes(baseline, [{ ...view, unresolved: true }], []).unverified,
  ).toHaveLength(1);
  expect(changes(baseline, [view], []).absent).toHaveLength(1);
  expect(() => changes(null, [view, view], [])).toThrow();
  expect(() => changes(null, [view], [old, old])).toThrow();
});
it("refuses partial, changed or corrupt data without replacing the previous report", async () => {
  const out = mkdtempSync(join(tmpdir(), "audit-"));
  try {
    const job = { id: "id", hash: "hash", file: "log" };
    const dir = join(out, "cache", job.id);
    mkdirSync(dir, { recursive: true });
    const bytes = JSON.stringify({
      ...view,
      key: "k",
      archive: "hash",
      findings: [],
      counts: {},
      samples: [],
      inventory: [],
      alternatives: { windows: [] },
      observations: [],
    });
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const path = join(dir, "v.json");
    writeFileSync(path, bytes);
    expect(cached(out, job)).toBe(false);
    writeFileSync(
      join(dir, "complete.json"),
      JSON.stringify({
        ...job,
        views: [{ key: "k", name: "v.json", identity: "v", checksum }],
      }),
    );
    expect(cached(out, job)).toBe(true);
    const args = { jobs: [job], out, verify: async () => {}, expected: 1 };
    await publish(args);
    const latest = () => readFileSync(join(out, "latest.json"), "utf8");
    const initial = latest();
    await expect(publish({ ...args, expected: 2 })).rejects.toThrow();
    await expect(
      publish({
        ...args,
        verify: async () => {
          throw Error("stale");
        },
      }),
    ).rejects.toThrow("stale");
    writeFileSync(path, "{}");
    expect(cached(out, job)).toBe(false);
    await expect(publish(args)).rejects.toThrow();
    expect(latest()).toEqual(initial);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

it("keeps log text inert in the local report", () => {
  const text = "</script><script>trap()</script>";
  const html = dashboard(
    {
      views: [{ ...view, path: "cache/d/v.json", key: text }],
      incidents: [],
      stats: { options: {} },
      delta: {
        first: true,
        fresh: ["v"],
        added: [],
        initial: [],
        changed: [],
        persistent: [],
      },
    },
    { hypotheses: [] },
    [],
  );
  expect(html).not.toContain(text);
  expect(html).toContain("\\u003c/script>");
  expect(html.split("</script>")).toHaveLength(2);
});

it("balances large archives while preserving identities and the worker file cap", () => {
  const bytes = (j) => j.bytes;
  const jobs = Object.freeze(Array.from({ length: 423 }, (_, id) =>
    Object.freeze({ id, bytes: id % 31 === 0 ? 80 : 2 })));
  const batches = archiveBatches(jobs, 8, bytes);
  expect(batches).toHaveLength(31);
  expect(Math.max(...batches.map((b) => b.length))).toBeLessThanOrEqual(14);
  expect(batches.flat().sort((a, b) => a.id - b.id)).toEqual(jobs);
  expect(batches.every((b) => b.filter((j) => j.bytes === 80).length <= 1)).toBe(true);
  expect(archiveBatches([], 8, bytes)).toEqual([]);
  expect(archiveBatches(jobs.slice(0, 3), 8, () => 0)).toHaveLength(3);
  expect(archiveBatches(jobs, 8, bytes)).toEqual(batches);
});
