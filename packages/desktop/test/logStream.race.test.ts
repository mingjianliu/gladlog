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

const sameRows = (r: ScenarioResult): boolean =>
  JSON.stringify(r.actual) === JSON.stringify(r.expected);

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
        results.filter(
          (r) =>
            JSON.stringify([...r.notified].sort()) !==
            JSON.stringify(r.actual.map((row) => row.split(" ")[1]).sort()),
        ),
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

    // The seeds really exercise the interleavings (a generator change that
    // stops producing crashes or shuffles must not pass silently).
    const sum = (f: (r: ScenarioResult) => number) =>
      results.reduce((n, r) => n + f(r), 0);
    expect(sum((r) => r.crashes)).toBeGreaterThan(100);
    expect(sum((r) => r.appends)).toBeGreaterThan(3000);
    expect(
      sum((r) => r.actual.filter((x) => x.startsWith("shuffle ")).length),
    ).toBeGreaterThan(50);
    expect(
      sum((r) => r.actual.filter((x) => x.startsWith("match ")).length),
    ).toBeGreaterThan(200);
  }, 120_000);

  it("变异自检:main 没落盘就确认然后崩溃 → 模拟器报出丢对局", async () => {
    const results: ScenarioResult[] = [];
    for (const seed of SEEDS.slice(0, 100))
      results.push(await runScenario(seed, { ackWithoutStoring: true }));
    const lost = results.filter((r) => r.actual.length < r.expected.length);
    expect(lost.length).toBeGreaterThan(0);
  }, 60_000);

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
