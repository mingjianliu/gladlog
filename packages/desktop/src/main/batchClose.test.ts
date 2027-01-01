import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { METRIC_REVISIONS } from "@gladlog/analysis/src/compare/metricRevisions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 批量在跑时关窗。窗口没了,应用就在退出(window-all-closed):本地 CLI 已经答完、
// 进程还没退的,和单场一样在宽限里收下(第 5 单的保证;第 6 单把关窗当成取消,
// Windows 真机复验查出它丢了)。页面重载或崩溃、应用还活着的,才是取消。
// 真的 IPC、归属、两个服务、CLI 调用层和退出流程;只有进程是假的。

interface IFakeCli extends EventEmitter {
  answer(text: string): void;
  gone(code: number): void;
  kills: number;
  exitCode: number | null;
}
const fake = vi.hoisted(() => ({
  started: [] as unknown[],
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (ch: string, fn: (...a: unknown[]) => unknown) =>
      fake.handlers.set(ch, fn),
  },
  app: { getPath: () => "/tmp", getVersion: () => "0.0.0" },
  dialog: {},
  shell: {},
}));
vi.mock("node:child_process", async (original) => {
  const { EventEmitter: EE } = await import("node:events");
  return {
    ...(await original<object>()),
    spawn: vi.fn(() => {
      const c = Object.assign(new EE(), {
        stdout: new EE(),
        stderr: new EE(),
        stdin: { end: () => {} },
        kills: 0,
        pid: 4242,
        exitCode: null as number | null,
        signalCode: null,
        gone(code: number) {
          c.exitCode = code;
          c.emit("exit", code);
          c.emit("close", code);
        },
        answer(text: string) {
          const record = JSON.stringify({ type: "result", result: text });
          c.stdout.emit("data", Buffer.from(record + "\n"));
        },
      });
      fake.started.push(c);
      return c;
    }),
  };
});
vi.mock("./processTree", async (original) => ({
  ...(await original<object>()),
  // what a kill leaves: the process is gone, and not by itself
  killProcessTree: vi.fn((child: IFakeCli) => {
    child.kills++;
    child.gone(1);
  }),
  leftWorkerBehind: () => false,
}));

import { stopAllAiActivity } from "./ai";
import { createAnalysisService } from "./analysis";
import { createBatchOwnership } from "./batchOwnership";
import { createCompareService } from "./compare";
import { registerIpc } from "./ipc";
import { __resetCliQuit, QUIT_GRACE_MS } from "./localAiBackends";
import { createQuitLifecycleHandler } from "./quitLifecycle";

const started = fake.started as IFakeCli[];
const settings = {
  anthropicApiKey: null,
  wowDirectory: null,
  aiBackend: "claudeCli" as const,
  aiBackendCommands: { claudeCli: "/fake/claude" },
  language: "zh" as const,
};
const finding = {
  eventIds: ["death:a:30"],
  title: "t",
  severity: "high",
  category: "survival",
  explanation: "You died at {{t}}s. SAVED.",
};
const analysisInput = {
  matchId: "m1",
  candidates: [
    {
      id: "death:a:30",
      type: "death",
      t: 30,
      unitNames: ["Me-R"],
      facts: { t: "30", unit: "Me-R" },
    },
  ],
  richContext: "ctx",
  spec: "Discipline Priest",
};
const compareInput = {
  matchId: "m1",
  healerMetrics: { offensiveIndex: 0.31 },
  spec: "Discipline Priest",
  talents: [],
  bracket: "3v3",
  archetype: "hybrid",
  wowBuild: "12.1.0.68629",
};
const corpus = {
  metricRevisions: METRIC_REVISIONS,
  wowPatchVersion: "12.1.0.68629",
  buildGroups: {},
  cells: [
    {
      spec: "Discipline Priest",
      bracket: "3v3",
      archetype: "hybrid",
      buildGroup: "*",
      sampleN: 40,
      insufficient: false,
      metrics: { offensiveIndex: { p10: 0.2, p50: 0.49, p90: 0.7, n: 40 } },
      exemplarCrises: [],
    },
  ],
};
const pack = {
  findingIndex: 0,
  anchorFrom: 30,
  anchorTo: 60,
  items: [
    {
      key: "p1",
      kind: "cc",
      t: 40,
      label: "Fear",
      unitNames: ["O-R"],
      facts: { t: "40", spell: "Fear" },
    },
  ],
  facts: { "p1.t": "40", "p1.spell": "Fear" },
};

/** The app starts, on this folder. */
function app(dir = mkdtempSync(join(tmpdir(), "gl-close-"))) {
  const sender = new EventEmitter();
  const ownership = createBatchOwnership();
  const deps = {
    getSettings: () => settings,
    matchesDir: dir,
    ownership,
    emit: () => {},
  };
  const analysis = createAnalysisService(deps as never);
  const compare = createCompareService({
    ...deps,
    loadCorpus: () => corpus as never,
    gameBuild: () => corpus.wowPatchVersion,
  } as never);
  const getWindow = () => ({ webContents: sender });
  registerIpc({ ownership, analysis, compare, getWindow } as never);
  const send = (ch: string, ...a: unknown[]) =>
    fake.handlers.get(`gladlog:${ch}`)!({ sender, senderFrame: {} }, ...a);
  let exitedAt = 0;
  const quit = createQuitLifecycleHandler({
    stopRecorder: async () => {},
    stopHost: () => {},
    stopAiActivity: stopAllAiActivity,
    quit: () => (exitedAt = Date.now()),
    timeoutMs: 4_000,
  });
  return {
    dir,
    sender,
    send,
    analysis,
    compare,
    beforeQuit: () => quit.onBeforeQuit({ preventDefault: () => {} }),
    exitedAt: () => exitedAt,
  };
}
type App = ReturnType<typeof app>;
const turn = () => vi.advanceTimersByTimeAsync(0);
/** The nth call of the CLI. */
const nth = async (n: number) => {
  // modules load in real time
  for (let i = 0; i < 400 && !started[n]; i++) {
    await turn();
    await new Promise((r) => setImmediate(r));
  }
  return started[n]!;
};

const good = {
  analysis: JSON.stringify([finding]),
  dive: JSON.stringify([
    {
      findingIndex: 0,
      title: "t",
      deepDive: "At {{p1.t}}s you ate {{p1.spell}}. SAVED.",
      citedKeys: ["p1"],
    },
  ]),
  compare: "You hit {{offensiveIndex}}. SAVED.",
};
/** Each step of a batch up to its call, and whether its answer is there when
 * the app is opened again. */
const steps: Record<
  string,
  {
    ask(a: App, id: unknown): Promise<unknown>;
    good: string;
    there(a: App): Promise<boolean>;
  }
> = {
  分析: {
    ask: async (a, id) =>
      a.send("analysis:run", analysisInput, { id, skipAnalyzed: true }),
    good: good.analysis,
    there: async (a) =>
      (await a.analysis.getState("m1")).cached?.findings.length === 1,
  },
  深挖: {
    ask: async (a, id) => {
      const first = a.send("analysis:run", analysisInput, {
        id,
        skipAnalyzed: true,
      });
      const child = await nth(0);
      child.answer(good.analysis);
      child.gone(0);
      await first;
      started.length = 0;
      const { cached } = await a.analysis.getState("m1");
      return a.send(
        "analysis:deepen",
        {
          contentLang: "zh",
          matchId: "m1",
          findings: cached!.findings,
          packs: [pack],
          spec: "Discipline Priest",
        },
        id,
      );
    },
    good: good.dive,
    there: async (a) =>
      (await a.analysis.getState("m1")).cached?.deepened === true,
  },
  对比: {
    ask: async (a, id) =>
      a.send("compare:run", compareInput, { id, again: false }),
    good: good.compare,
    there: async (a) => (await a.compare.getCached("m1")) !== null,
  },
};
const files = (a: App) =>
  ["analysis-v2.zh.json", "compare.json"]
    .map((f) => join(a.dir, "m1", f))
    .filter((f) => existsSync(f))
    .map((f) => readFileSync(f, "utf8"))
    .join();

/** Closing the last window: on one system its page is gone before the quit
 * begins, on another (or with a quit from the menu) after. */
const closings: Record<string, (a: App) => void> = {
  "窗口先没,再开始退出": (a) => {
    a.sender.emit("destroyed");
    a.beforeQuit();
  },
  "先开始退出,窗口再没": (a) => {
    a.beforeQuit();
    a.sender.emit("destroyed");
  },
  "先开始退出,页面进程再没": (a) => {
    a.beforeQuit();
    a.sender.emit("render-process-gone");
  },
};

beforeEach(() => {
  started.length = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  __resetCliQuit();
});

async function inBatch(step: (typeof steps)[string]) {
  const a = app();
  mkdirSync(join(a.dir, "m1"));
  const id = a.send("batch:begin", ["m1"]);
  const over = Promise.resolve(step.ask(a, id)).catch(() => {});
  return { a, over, child: await nth(0) };
}

describe.each(Object.entries(steps))("批量里的%s在跑时关窗", (_s, step) => {
  describe.each(Object.entries(closings))("%s", (_c, close) => {
    it.each([300, 1_000])(
      "答完了、%i 毫秒后进程才退:存下,重开就在,不再付",
      async (ms) => {
        const { a, over, child } = await inBatch(step);
        child.answer(step.good);
        const from = Date.now();
        close(a);
        await vi.advanceTimersByTimeAsync(ms);
        expect(child.kills).toBe(0);
        child.gone(0);
        await over;
        await vi.advanceTimersByTimeAsync(4_000);
        expect(a.exitedAt() - from).toBe(ms);
        expect(started).toHaveLength(1);
        __resetCliQuit();
        expect(await step.there(app(a.dir))).toBe(true);
      },
    );

    it("没答完的:宽限用完就停,按时退出,不存", async () => {
      const { a, over, child } = await inBatch(step);
      const before = files(a);
      const from = Date.now();
      close(a);
      await vi.advanceTimersByTimeAsync(QUIT_GRACE_MS - 1);
      expect(child.kills).toBe(0);
      await vi.advanceTimersByTimeAsync(4_000);
      await over;
      expect(child.kills).toBe(1);
      expect(a.exitedAt() - from).toBe(QUIT_GRACE_MS);
      expect(files(a)).toBe(before);
      expect(started).toHaveLength(1);
    });
  });

  it("窗口没了、退出还没开始:答案要重问的也不再问", async () => {
    const { a, over, child } = await inBatch(step);
    a.sender.emit("destroyed");
    child.answer("BADDRAFT 83%");
    child.gone(0);
    await over;
    await turn();
    expect(started).toHaveLength(1);
    expect(files(a)).not.toContain("BADDRAFT");
  });

  it.each(["did-navigate", "render-process-gone"])(
    "%s、应用还活着:当作取消,立刻停,答完的也不存",
    async (event) => {
      const { a, over, child } = await inBatch(step);
      const before = files(a);
      child.answer(step.good);
      a.sender.emit(event);
      expect(child.kills).toBe(1);
      await over;
      expect(files(a)).toBe(before);
      expect(started).toHaveLength(1);
    },
  );
});

it("单场面板点的分析在跑时关窗:一直就存得下", async () => {
  const a = app();
  mkdirSync(join(a.dir, "m1"));
  const over = a.send("analysis:run", analysisInput);
  const child = await nth(0);
  child.answer(good.analysis);
  a.sender.emit("destroyed");
  a.beforeQuit();
  await vi.advanceTimersByTimeAsync(300);
  child.gone(0);
  await over;
  __resetCliQuit();
  expect(await steps["分析"]!.there(app(a.dir))).toBe(true);
});
