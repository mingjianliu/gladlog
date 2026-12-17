import { rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { build } from "esbuild";

import { freshUserData, launchApp } from "../support/launch";

// Test a separate instance of the real renderer cache, without adding a
// debugging bridge or altering the user's running app. Only the main-process
// handler is replaced, after checking the real missing-file response.
test("跨回合原始证据保留、淘汰、失败重读与 IPC 缺失值", async () => {
  const entry = resolve(dirname(fileURLToPath(import.meta.url)),
    "../../src/renderer/src/report/derive/rawStreamsCache.ts");
  const bundle = await build({
    entryPoints: [entry], bundle: true, write: false, platform: "browser",
    format: "iife", globalName: "roundCache", define: { "import.meta.env.DEV": "false" },
  });
  const root = freshUserData("gladlog-streams-");
  const { app, page } = await launchApp(root);
  try {
    expect(await page.evaluate(() => window.gladlog.matches.getRawStreams("deadbeef", 0)))
      .toMatchObject({available: false});
    await app.evaluate(({ ipcMain }) => {
      const channel = "gladlog:matches:getRawStreams";
      const reads = new Map<string, number>();
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_, id: string) => {
        const n = (reads.get(id) ?? 0) + 1;
        reads.set(id, n);
        if (id === "retry" && n === 1) throw Error("deliberate read failure");
        return { available: true, manaSamples: [], castFailed: [], n, id,
          zero: 0, empty: null, unset: undefined, nan: NaN };
      });
    });
    const result = await page.evaluate(bundle.outputFiles[0]!.text + `
      ;(async () => {
        const {ensureRawStreams: open, subscribeRoundStreams: watch, getRawStreamsSync: get} = roundCache;
        const source = id => ({id, units: {}, events: [], startTime: 1000, endTime: 2000,
          duration: 1000, bracket: "3v3", winningTeamId: 0, playerId: "p1", arenaId: "arena1"});
        const active = source("active");
        const stop = watch(active, () => {});
        const first = await open(active);
        const reads = [];
        for (let i = 0; i < 10; i++) {
          const row = await open(source("r"+i));
          reads.push([row.id, row.n, get(active) === first]);
        }
        const evicted = get(source("r0")) === undefined;
        const hit = await open(source("r9"));
        // A listener lookup also refreshes LRU recency. Evict it again after unsubscribe.
        const pinned = get(source("active")) === first;
        stop();
        for (let i = 10; i < 19; i++) await open(source("r"+i));
        const released = get(source("active")) === undefined;
        const reread = await open(source("r0"));
        const miss = await open(source("retry"));
        const retry = await open(source("retry"));
        return {reads, pinned, evicted, released, hit:hit.n, reread:reread.n,
          failed:!miss.available, retry:retry.n, retained:get(active)===first,
          values:[first.zero === 0, first.empty === null, Object.hasOwn(first,"unset") &&
            first.unset === undefined, !Object.hasOwn(first,"absent"), Number.isNaN(first.nan)]};
      })()`);
    const memory = await app.evaluate(({ app: electron }) => ({
      mainPeakKiB: process.resourceUsage().maxRSS,
      mainResidentBytes: process.memoryUsage().rss,
      renderers: electron.getAppMetrics().filter(m => m.type === "Tab").map(m => m.memory),
    }));
    process.stdout.write(JSON.stringify({ result, memory }) + "\n");
    expect(result).toEqual({
      reads: Array.from({length: 10}, (_, i) => ["r" + i, 1, true]),
      pinned: true, evicted: true, released: true, hit: 1, reread: 2, failed: true, retry: 2,
      retained: true, values: [true, true, true, true, true],
    });
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
