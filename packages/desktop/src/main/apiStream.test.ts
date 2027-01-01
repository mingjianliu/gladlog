import type { ReferenceCorpus } from "@gladlog/analysis";
import { METRIC_REVISIONS } from "@gladlog/analysis/src/compare/metricRevisions";
import { existsSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { anthropicFetch, type ApiCall } from "../../test/support/modelApi";
import { realClientFactory } from "./ai";
import { AI_CALL_TIMEOUT_MS, AI_STALL_MS } from "./aiBudgets";
import { classifyAiError } from "./aiErrors";
import { __letStrangersAsk, withPermit } from "./aiQuit";
import { createBatchOwnership } from "./batchOwnership";
import { createCompareService } from "./compare";

// these call the clients directly, on nobody's behalf
__letStrangersAsk(true);

// 规则 C(第 6 单复审 t6r2 ⑥ ⑦):没有收到合法的终止事件就不算完成,一切等待
// 有界。真的 SDK,只有 fetch 是假的。

const realImmediate = setImmediate;
const realDelay = setTimeout;
/** Lets everything that is ready run. */
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await new Promise<void>((r) => realImmediate(r));
    await vi.advanceTimersByTimeAsync(0);
  }
};
/** The next request: the client loads the SDK first, in real time. */
const nextCall = async () => {
  const n = calls.length;
  // A fixed number of immediate turns can finish before the SDK import.
  // Give it real time without moving the simulated stall or request clock.
  for (let i = 0; i < 200 && calls.length === n; i++) {
    await settle();
    if (calls.length === n) await new Promise<void>((r) => realDelay(r, 10));
  }
  expect(calls[n]).toBeDefined();
  return calls[n]!;
};
const wait = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};
let calls: ApiCall[];
beforeAll(async () => void (await import("@anthropic-ai/sdk")));
beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  vi.stubGlobal(
    "fetch",
    anthropicFetch((c) => calls.push(c)),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function ask() {
  const got = { text: "", end: "" };
  void (async () => {
    try {
      for await (const { delta } of realClientFactory("k").stream({
        model: "m",
        max_tokens: 1,
        messages: [{ role: "user", content: "q" }],
      }))
        got.text += delta;
      got.end = "whole";
    } catch (e) {
      got.end = classifyAiError(e).code;
    }
  })();
  return { got, call: await nextCall() };
}

describe("Anthropic:一次回答算不算完整", () => {
  it.each([
    ["end_turn", "whole"],
    ["stop_sequence", "whole"],
    ["max_tokens", "cutOff"],
    ["something_new", "cutOff"],
    ["refusal", "unknown"],
  ])("终止原因 %s:%s", async (reason, end) => {
    const { got, call } = await ask();
    call.start("thinking");
    call.start();
    call.write("half");
    call.stop(reason);
    await settle();
    expect(got).toEqual({ text: "half", end });
  });

  it.each([
    ["写到一半", (c: ApiCall) => c.drop()],
    ["终止原因都来了", (c: ApiCall) => c.stop("end_turn", false)],
  ])("%s、没有 message_stop 就断了:按断开报错", async (_n, cut) => {
    const { got, call } = await ask();
    call.start();
    call.write("half");
    cut(call);
    await settle();
    expect(got.end).toBe("cutOff");
  });
});

describe("Anthropic:等多久", () => {
  it("写到一半不动了,只来 ping:空闲时限到就断开", async () => {
    const { got, call } = await ask();
    call.start();
    call.write("half");
    await settle();
    for (let s = 0; s < AI_STALL_MS - 10_000; s += 10_000) {
      call.ping();
      await wait(10_000);
    }
    expect(got.end).toBe("");
    await wait(10_000);
    expect(got.end).toBe("timeout");
    expect(call.aborted()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("思考时没有内容是正常的:等到总时限为止;一直在写也不超过总时限", async () => {
    const { got, call } = await ask();
    call.start("thinking");
    await settle();
    await wait(AI_STALL_MS * 3);
    expect(got.end).toBe("");
    call.start();
    for (let s = AI_STALL_MS * 3; s < AI_CALL_TIMEOUT_MS; s += 30_000) {
      call.write("x");
      await settle();
      expect(got.end).toBe("");
      await wait(30_000);
    }
    expect(got.end).toBe("timeout");
  });

  it("一个字节都没来:总时限到就断开", async () => {
    const { got } = await ask();
    await wait(AI_CALL_TIMEOUT_MS - 1);
    expect(got.end).toBe("");
    await wait(1);
    expect(got.end).toBe("timeout");
  });
});

// 第 6 单复审 t6r3:许可在真正发请求的那一刻问,不是在开始的时候
describe("没人点的调用:每次发请求之前都问", () => {
  const askWhile = (may: () => boolean) => withPermit({ may }, ask);

  it("SDK 还在载入时许可没了:不发", async () => {
    let may = true;
    const asked = withPermit({ may: () => may }, async () => {
      const it = realClientFactory("k")
        .stream({
          model: "m",
          max_tokens: 1,
          messages: [{ role: "user", content: "q" }],
        })
        [Symbol.asyncIterator]();
      const first = it.next();
      may = false;
      return first;
    });
    const end = asked.then(
      () => "sent",
      (e: Error) => e.message,
    );
    for (let i = 0; i < 50; i++) await settle();
    expect(calls).toHaveLength(0);
    expect(await end).toBe("aborted");
  });

  it.each([
    [true, 2],
    [false, 1],
  ])(
    "服务端说忙,SDK 过一会儿自己重发;那时许可还在 %s:共 %i 次",
    async (still, n) => {
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      let may = true;
      const { got, call } = await askWhile(() => may);
      call.refuse(503);
      await settle();
      may = still;
      await wait(2_000);
      expect(calls).toHaveLength(n);
      if (!still) expect(got.end).not.toBe("");
    },
  );
});

describe("对比服务接真的流", () => {
  const cell = {
    spec: "Discipline Priest",
    bracket: "3v3",
    archetype: "*",
    buildGroup: "*",
    sampleN: 200,
    insufficient: false,
    metrics: { offensiveIndex: { p10: 0.2, p50: 0.4, p90: 0.6, n: 200 } },
    exemplarCrises: [],
  };
  const compare = async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmp-api-"));
    const ownership = createBatchOwnership();
    ownership.begin(["a"]);
    const s = createCompareService({
      ownership,
      getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
      loadCorpus: () =>
        ({
          metricRevisions: METRIC_REVISIONS,
          wowPatchVersion: "12.1.0.68629",
          builtAt: "now",
          sourceFloor: 2300,
          buildGroups: {},
          cells: [cell],
        }) satisfies ReferenceCorpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: dir,
      emit: () => {},
    });
    let outcome = "";
    void s
      .run(
        {
          matchId: "a",
          healerMetrics: { offensiveIndex: 0.31 },
          spec: "Discipline Priest",
          talents: [],
          bracket: "3v3",
          archetype: "hybrid",
          wowBuild: "12.1.0.68629",
        },
        { id: 1, again: false },
      )
      .then((o) => (outcome = o));
    return {
      call: await nextCall(),
      outcome: () => outcome,
      saved: () => existsSync(join(dir, "a", "compare.json")),
    };
  };

  it("⑥ 断在半句:不存,不算做成", async () => {
    const h = await compare();
    h.call.start();
    h.call.write("Here is {{offensiveIndex}} and the next");
    h.call.drop();
    await settle();
    expect(h.outcome()).toBe("unsaved");
    expect(h.saved()).toBe(false);
  });

  it("⑦ 只剩 ping:到时限就结束,不永远挂着", async () => {
    const h = await compare();
    h.call.start();
    h.call.write("Here is");
    await settle();
    h.call.ping();
    await wait(AI_STALL_MS);
    expect(h.outcome()).toBe("unsaved");
    expect(h.saved()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("完整的照存", async () => {
    const h = await compare();
    h.call.answer("ok {{offensiveIndex}}");
    await settle();
    expect(h.outcome()).toBe("saved");
    expect(h.saved()).toBe(true);
  });
});
