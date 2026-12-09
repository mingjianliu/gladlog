/**
 * Race test of the log watcher chain against a streamed log (GH #151,
 * pipeline T579). Each seed is one generated session replayed by
 * support/logStreamSim.ts: random-sized appends, dropped fs events, late
 * acks from main, crashes and restarts, a second log file, an old file
 * going quiet. Whatever the interleaving, the store must end up holding
 * exactly what one uninterrupted read of the same files stores.
 *
 * A failing seed prints its trace; `runScenario(<seed>)` replays it.
 *
 * To replay real combat logs instead of generated sessions, set
 * GLADLOG_SIM_LOGS to their paths (comma-separated, plain or .gz; each is a
 * session of its own) and optionally GLADLOG_SIM_SEEDS (default 20 per log).
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { gunzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runScenario, type ScenarioResult } from "./support/logStreamSim";

const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
const sameRows = (r: ScenarioResult): boolean => same(r.actual, r.expected);
const idsOf = (rows: string[]): string[] =>
  rows.map((row) => row.split(" ")[1]!).sort();
/** Every stored match was announced to the renderer exactly once. */
const announcedOnce = (r: ScenarioResult): boolean =>
  same([...r.notified].sort(), idsOf(r.actual));
/** A session whose every item is closed is read to its end and checkpointed
 * there: one more start gives its parsers nothing. (Zero staging messages
 * alone would not show a full re-read: an id already stored is dropped
 * before it is staged.) */
const rereadAfterSettle = (r: ScenarioResult): boolean =>
  r.closed && r.parsedAfterSettle > 0;

describe("流式日志模拟器:监视链路的竞态(T579)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it(`${SEEDS.length} 个种子:入库结果与一次读完相同,每场只通知一次,不留暂存目录,稳定后不再重读`, async () => {
    const results: ScenarioResult[] = [];
    for (const seed of SEEDS) results.push(await runScenario(seed));

    const report = (bad: ScenarioResult[], what: string) =>
      bad.length === 0
        ? ""
        : `${what}: seeds ${bad.map((r) => r.seed).join(", ")}\n` +
          `first (seed ${bad[0]!.seed}):\n  expected ${JSON.stringify(bad[0]!.expected)}\n  actual   ${JSON.stringify(bad[0]!.actual)}\n  notified ${JSON.stringify(bad[0]!.notified)}\n  ${bad[0]!.trace.join("\n  ")}`;

    // lost or extra matches
    expect(
      report(
        results.filter((r) => !sameRows(r)),
        "store differs from one uninterrupted read",
      ),
    ).toBe("");
    // every stored match was announced to the renderer exactly once
    expect(
      report(
        results.filter((r) => !announcedOnce(r)),
        "stored ids were not each announced exactly once",
      ),
    ).toBe("");
    expect(
      report(
        results.filter((r) => r.leftoverStagings.length > 0),
        "staging directories left behind",
      ),
    ).toBe("");
    expect(
      report(
        results.filter((r) => r.restagedAfterSettle > 0),
        "a settled session staged a match again",
      ),
    ).toBe("");
    expect(
      report(
        results.filter(rereadAfterSettle),
        "a settled, closed session was read again",
      ),
    ).toBe("");

    // The seeds really exercise the interleavings (a generator change that
    // stops producing crashes or shuffles must not pass silently).
    const sum = (f: (r: ScenarioResult) => number) =>
      results.reduce((n, r) => n + f(r), 0);
    process.stdout.write(
      `[logStream.race] seeds ${results.length}: starts ${sum((r) => r.starts)}, crashes ${sum((r) => r.crashes)} (${sum((r) => r.crashesWithAckInFlight)} with an ack in flight), appends ${sum((r) => r.appends)}, rows compared ${sum((r) => r.actual.length)}, closed sessions ${results.filter((r) => r.closed).length}, two-file sessions ${results.filter((r) => r.fileCount === 2).length}\n`,
    );
    expect(sum((r) => r.crashes)).toBeGreaterThan(100);
    expect(sum((r) => r.crashesWithAckInFlight)).toBeGreaterThan(5);
    expect(results.filter((r) => r.closed).length).toBeGreaterThan(50);
    expect(sum((r) => r.appends)).toBeGreaterThan(3000);
    expect(
      sum((r) => r.actual.filter((x) => x.startsWith("shuffle ")).length),
    ).toBeGreaterThan(50);
    expect(
      sum((r) => r.actual.filter((x) => x.startsWith("match ")).length),
    ).toBeGreaterThan(200);
  }, 300_000);

  it("变异自检:main 没落盘就确认然后崩溃 → 模拟器报出丢对局", async () => {
    const results: ScenarioResult[] = [];
    for (const seed of SEEDS.slice(0, 100))
      results.push(await runScenario(seed, { ackWithoutStoring: true }));
    const lost = results.filter((r) => r.actual.length < r.expected.length);
    process.stdout.write(
      `[logStream.race] premature-ack mutation: ${lost.length} of ${results.length} seeds lose a match\n`,
    );
    expect(lost.length).toBeGreaterThan(0);
  }, 300_000);

  it("变异自检:启动时不恢复暂存对局 → 模拟器报出留下的暂存目录", async () => {
    const results: ScenarioResult[] = [];
    for (const seed of SEEDS.slice(0, 100))
      results.push(await runScenario(seed, { skipRecovery: true }));
    const left = results.filter((r) => r.leftoverStagings.length > 0);
    process.stdout.write(
      `[logStream.race] no-recovery mutation: ${left.length} of ${results.length} seeds leave ${left.reduce((n, r) => n + r.leftoverStagings.length, 0)} staged directories\n`,
    );
    expect(left.length).toBeGreaterThan(0);
  }, 300_000);

  // Without this, the restarts hide a dead live path: every seed above ends
  // in clean starts that catch up whatever the running app never stored.
  it("实时路径:一个不重启的 app 写完即入库并通知(单文件会话,100 个种子)", async () => {
    const bad: ScenarioResult[] = [];
    let compared = 0;
    let rowsSeen = 0;
    for (const seed of SEEDS.slice(0, 100)) {
      const r = await runScenario(seed, { live: true });
      // Two files: the first one's unfinished last item is stored by a later
      // start's retirement, not by the running app.
      if (r.fileCount !== 1) continue;
      compared++;
      rowsSeen += r.liveActual!.length;
      if (
        !same(r.liveActual, r.expected) ||
        !same([...r.liveNotified!].sort(), idsOf(r.expected))
      )
        bad.push(r);
    }
    expect(
      bad.map(
        (r) =>
          `seed ${r.seed}: live ${JSON.stringify(r.liveActual)} notified ${JSON.stringify(r.liveNotified)} expected ${JSON.stringify(r.expected)}`,
      ),
    ).toEqual([]);
    expect(compared).toBeGreaterThan(30);
    expect(rowsSeen).toBeGreaterThan(50);
  }, 300_000);

  const realLogs = (process.env["GLADLOG_SIM_LOGS"] ?? "")
    .split(",")
    .filter(Boolean);
  it.skipIf(realLogs.length === 0)(
    "真实日志(GLADLOG_SIM_LOGS):同样的不变量",
    async () => {
      const seeds = Number(process.env["GLADLOG_SIM_SEEDS"] ?? 20);
      const bad: string[] = [];
      let stored = 0;
      for (const path of realLogs) {
        const raw = readFileSync(path);
        let bytes: Buffer =
          raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
        // An extracted archive may stop right after its last row; the client
        // always ends a row with a line break, and without one that row
        // (the match's END) is a half line that never completes.
        if (bytes[bytes.length - 1] !== 0x0a)
          bytes = Buffer.concat([bytes, Buffer.from("\n")]);
        const files = [{ name: "WoWCombatLog-063026_000000.txt", bytes }];
        for (let seed = 1; seed <= seeds; seed++) {
          const r = await runScenario(seed, { files });
          stored += r.actual.length;
          if (
            !sameRows(r) ||
            !announcedOnce(r) ||
            r.leftoverStagings.length > 0 ||
            r.restagedAfterSettle > 0
          )
            bad.push(`${basename(path)} seed ${seed}`);
        }
      }
      process.stdout.write(
        `[logStream.race] real logs ${realLogs.length}, seeds ${seeds} each, stored rows compared ${stored}, failing ${bad.length}\n`,
      );
      expect(bad).toEqual([]);
      // comparing nothing with nothing proves nothing
      expect(stored).toBeGreaterThan(0);
    },
    1_800_000,
  );
});
