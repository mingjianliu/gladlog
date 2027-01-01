import type { ReferenceCorpus } from "@gladlog/analysis";
import { COMPARE_PROMPT_VERSION } from "@gladlog/analysis/src/compare/buildExemplarLedPrompt";
import { METRIC_REVISIONS } from "@gladlog/analysis/src/compare/metricRevisions";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";

import { PROMPT_VERSION } from "./ai";
import { listAiDebug } from "./aiDebugLog";
import { type CompareResult, createCompareService } from "./compare";

/** What these tests read of the payloads the service sends. */
type Sent = {
  matchId: string;
  contentLang?: string;
  result: CompareResult;
};

const corpus: ReferenceCorpus = {
  metricRevisions: METRIC_REVISIONS,
  wowPatchVersion: "12.1.0.68629",
  builtAt: "now",
  sourceFloor: 2300,
  buildGroups: {
    "Discipline Priest": {
      keystoneNodeIds: [82585],
      match: "any",
      groupPresent: "offensive",
      groupAbsent: "standard",
    },
  },
  cells: [
    {
      spec: "Discipline Priest",
      bracket: "3v3",
      archetype: "hybrid",
      buildGroup: "offensive",
      sampleN: 40,
      insufficient: false,
      metrics: { offensiveIndex: { p10: 0.2, p50: 0.49, p90: 0.7, n: 40 } },
      exemplarCrises: [],
    },
    {
      // build-agnostic bracket parent — the fallback target when fail-open
      // forces buildGroup="*".
      spec: "Discipline Priest",
      bracket: "3v3",
      archetype: "*",
      buildGroup: "*",
      sampleN: 200,
      insufficient: false,
      metrics: { offensiveIndex: { p10: 0.2, p50: 0.4, p90: 0.6, n: 200 } },
      exemplarCrises: [],
    },
  ],
};

function svc(
  streamText: string,
  opts?: {
    apiKey?: string | null;
    build?: string;
    dir?: string;
    /** null: neither table could be loaded */
    corpus?: ReferenceCorpus | null;
  },
) {
  const emitted: Array<{ ch: string; p: Sent }> = [];
  const s = createCompareService({
    getSettings: () => ({
      // respect an explicit null (nullish `??` would coerce it back to "k")
      anthropicApiKey: opts && "apiKey" in opts ? (opts.apiKey ?? null) : "k",
      wowDirectory: null,
    }),
    clientFactory: () => ({
      async *stream() {
        yield { delta: streamText };
      },
    }),
    loadCorpus: () => (opts?.corpus === undefined ? corpus : opts.corpus),
    gameBuild: () => opts?.build ?? "12.1.0.68629",
    matchesDir: opts?.dir ?? "/tmp/nonexistent-" + Math.random(),
    emit: (ch, p) => emitted.push({ ch, p: p as Sent }),
  });
  return { s, emitted };
}
const input = {
  matchId: "m1",
  healerMetrics: { offensiveIndex: 0.31 },
  spec: "Discipline Priest",
  talents: [82585],
  bracket: "3v3",
  archetype: "hybrid",
  wowBuild: "12.1.0.68629",
};

describe("createCompareService", () => {
  it("getCached returns null when the stored corpusVersion or promptVersion is stale", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmp-"));
    const mk = (corpusVer: string) =>
      createCompareService({
        getSettings: () => ({
          anthropicApiKey: "k",
          wowDirectory: null,
        }),
        clientFactory: () => ({
          async *stream() {
            yield { delta: "" };
          },
        }),
        loadCorpus: () => ({ ...corpus, wowPatchVersion: corpusVer }),
        gameBuild: () => corpusVer,
        matchesDir: dir,
        emit: () => {},
      });
    mkdirSync(join(dir, "m1"), { recursive: true });
    writeFileSync(
      join(dir, "m1", "compare.json"),
      JSON.stringify({
        corpusVersion: "12.1.0.68629",
        promptVersion: COMPARE_PROMPT_VERSION,
        language: "zh", // 语言分键:缺失/不匹配 → 缓存失效
        result: {
          verifiedComparison: { dims: [], facts: {} },
          report: "cached",
          droppedReason: null,
          cellMeta: null,
        },
      }),
    );
    expect((await mk("12.1.0.68629").getCached("m1"))?.report).toBe("cached"); // versions match
    expect(await mk("99.9.9.9").getCached("m1")).toBeNull(); // corpus version changed → stale
  });

  // Single-source predicate (2026-08-02): the compare cache's invalidation key
  // must be the cohort comparison's own prompt version, not the findings
  // PROMPT_VERSION — the latter was bumped twice within two days (13→14→15) and
  // each bump voided every stored cohort comparison in the library by
  // association, blanking the panel out of nowhere. This assertion pins the
  // decoupling down: writing the analysis version into the cache is no longer
  // accepted.
  it("缓存失效键与分析 PROMPT_VERSION 解耦", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmp-ver-"));
    const s = createCompareService({
      getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
      clientFactory: () => ({
        async *stream() {
          yield { delta: "" };
        },
      }),
      loadCorpus: () => corpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: dir,
      emit: () => {},
    });
    const write = (promptVersion: number) => {
      mkdirSync(join(dir, "m1"), { recursive: true });
      writeFileSync(
        join(dir, "m1", "compare.json"),
        JSON.stringify({
          corpusVersion: "12.1.0.68629",
          promptVersion,
          language: "zh",
          result: {
            verifiedComparison: { dims: [], facts: {} },
            report: "cached",
            droppedReason: null,
            cellMeta: null,
          },
        }),
      );
    };
    write(COMPARE_PROMPT_VERSION);
    expect((await s.getCached("m1"))?.report).toBe("cached");
    // The analysis prompt version (currently 15) is no longer compare's key
    expect(PROMPT_VERSION).not.toBe(COMPARE_PROMPT_VERSION);
    write(PROMPT_VERSION);
    expect(await s.getCached("m1")).toBeNull();
  });

  // 取整单第 2 轮复审:版本 4 写下的解说里,0.004 是 "0.00"
  it("极小值改写法之前的缓存不再拿来显示", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmp-tiny-"));
    const { s } = svc("", { dir });
    const write = (promptVersion: number, v: string) => {
      mkdirSync(join(dir, "m1"), { recursive: true });
      writeFileSync(
        join(dir, "m1", "compare.json"),
        JSON.stringify({
          corpusVersion: corpus.wowPatchVersion,
          promptVersion,
          language: "zh",
          result: {
            verifiedComparison: { dims: [], facts: { offensiveIndex: v } },
            report: `进攻指数 ${v}`,
            droppedReason: null,
            cellMeta: null,
          },
        }),
      );
    };
    write(4, "0.00");
    expect(await s.getCached("m1")).toBeNull();
    write(COMPARE_PROMPT_VERSION, "0.0040");
    expect((await s.getCached("m1"))?.report).toBe("进攻指数 0.0040");
  });

  it("interpolates placeholders and returns a verified report for the offensive build", async () => {
    const { s, emitted } = svc(
      "You hit {{offensiveIndex}} vs {{offensiveIndex.cohortMedian}}.",
    );
    await s.run(input);
    const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
    expect(done.p.result.report).toBe("You hit 0.31 vs 0.49.");
    expect(done.p.result.droppedReason).toBeNull();
    expect(done.p.result.cellMeta!.buildGroup).toBe("offensive");
  });

  // 用户裁定 2026-09-11: hero tree outranks the keystone gate. The corpus on
  // disk decides which of the two it can actually answer, so the candidates are
  // tried in ruling order against the cells that exist.
  it("hero group wins when the corpus carries it", async () => {
    const heroCorpus: ReferenceCorpus = {
      ...corpus,
      cells: [
        {
          spec: "Discipline Priest",
          bracket: "3v3",
          archetype: "hybrid",
          buildGroup: "Oracle",
          sampleN: 40,
          insufficient: false,
          metrics: { offensiveIndex: { p10: 0.2, p50: 0.55, p90: 0.7, n: 40 } },
          exemplarCrises: [],
        },
        ...corpus.cells,
      ],
    };
    const { s, emitted } = svc("{{offensiveIndex.cohortMedian}}", {
      corpus: heroCorpus,
    });
    await s.run({ ...input, heroGroup: "Oracle" });
    const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
    expect(done.p.result.cellMeta!.buildGroup).toBe("Oracle");
  });

  it("a corpus built before the ruling keeps its gate group instead of degrading", async () => {
    // The live reference_vectors still keys Discipline as offensive/standard.
    // Asking it for "Oracle" would find nothing; falling straight through to
    // "*" would answer with LESS than that corpus actually knows.
    const { s, emitted } = svc("{{offensiveIndex.cohortMedian}}");
    await s.run({ ...input, heroGroup: "Oracle" });
    const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
    expect(done.p.result.cellMeta!.buildGroup).toBe("offensive");
  });
  it("drops prose and returns numbers-only when BOTH attempts violate claimChecker", async () => {
    // svc 的 stream 每次都吐同一段违规文本 → 首次失败、重试同样失败
    const { s, emitted } = svc("Your index of 0.85 is great.");
    await s.run(input);
    const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
    expect(done.p.result.report).toBeNull();
    expect(done.p.result.droppedReason).toBe("CLAIM_CHECK_FAILED");
    expect(done.p.result.verifiedComparison.dims.length).toBeGreaterThan(0);
  });
  it("claimChecker 违规后带清单重试一次:第二稿干净则采纳,两稿的文字都不外发", async () => {
    const emitted: Array<{ ch: string; p: Sent }> = [];
    let calls = 0;
    const prompts: string[] = [];
    const s = createCompareService({
      getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
      clientFactory: () => ({
        async *stream(p: { messages: { content: string }[] }) {
          calls++;
          prompts.push(p.messages[0]!.content);
          yield {
            delta:
              calls === 1
                ? "Your index of 0.85 is great."
                : "You hit {{offensiveIndex}} vs {{offensiveIndex.cohortMedian}}.",
          };
        },
      }),
      loadCorpus: () => corpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: "/tmp/nonexistent-" + Math.random(),
      emit: (ch, p) => emitted.push({ ch, p: p as Sent }),
    });
    await s.run(input);
    expect(calls).toBe(2);
    // 重试 prompt = 单源 buildRetryPrompt:带违规清单与被拒草稿
    expect(prompts[1]).toMatch(/REJECTED/);
    expect(prompts[1]).toMatch(/0\.85/);
    const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
    expect(done.p.result.report).toBe("You hit 0.31 vs 0.49.");
    expect(done.p.result.droppedReason).toBeNull();
    // 两稿的文字都不随事件出主进程,事件只说「还在跑」
    expect(emitted.filter((e) => e.ch !== "gladlog:compare:done")).toEqual([
      { ch: "gladlog:compare:delta", p: { matchId: input.matchId } },
      { ch: "gladlog:compare:delta", p: { matchId: input.matchId } },
    ]);
  });
  it("后端只给了进度文字:也说「还在跑」,文字不出去、也不算进答案", async () => {
    const emitted: Array<{ ch: string; p: Sent }> = [];
    const s = createCompareService({
      getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
      clientFactory: () => ({
        async *stream() {
          yield { preview: "Checking..." };
          yield { delta: "You hit {{offensiveIndex}}." };
        },
      }),
      loadCorpus: () => corpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: "/tmp/nonexistent-" + Math.random(),
      emit: (ch, p) => emitted.push({ ch, p: p as Sent }),
    });
    await s.run(input);
    const alive = {
      ch: "gladlog:compare:delta",
      p: { matchId: input.matchId },
    };
    expect(emitted.slice(0, 2)).toEqual([alive, alive]);
    expect(emitted[2]!.p.result.report).toBe("You hit 0.31.");
  });
  it("未核对的文字不出主进程:两稿都埋标记,事件和 getState 都没有(用户裁决 2026-12-30)", async () => {
    const MARK = "ZZ-UNCHECKED-ZZ";
    for (const second of [
      `You hit {{offensiveIndex}} ${MARK}.`, // passes the check
      `Your index of 0.85 is great ${MARK}.`, // dropped again
    ]) {
      const emitted: Array<{ ch: string; p: Sent }> = [];
      const states: unknown[] = [];
      let calls = 0;
      const s = createCompareService({
        getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
        clientFactory: () => ({
          async *stream() {
            const text =
              ++calls === 1 ? `Your index of 0.85 is great ${MARK}.` : second;
            for (let i = 0; i < text.length; i += 10) {
              yield { delta: text.slice(i, i + 10) };
              states.push(await s.getState(input.matchId));
            }
          },
        }),
        loadCorpus: () => corpus,
        gameBuild: () => "12.1.0.68629",
        matchesDir: "/tmp/nonexistent-" + Math.random(),
        emit: (ch, p) => emitted.push({ ch, p: p as Sent }),
      });
      await s.run(input);
      expect(calls).toBe(2);
      const before = emitted.filter((e) => e.ch !== "gladlog:compare:done");
      expect(before.length).toBe(states.length);
      for (const e of before)
        expect(e).toEqual({
          ch: "gladlog:compare:delta",
          p: { matchId: input.matchId },
        });
      for (const st of states) {
        expect(st).toMatchObject({ phase: "running" });
        expect(JSON.stringify(st)).not.toMatch(/ZZ|0\.85/);
      }
      const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
      // the checked draft does carry the marker, so the test can see it
      expect(String(done.p.result.report).includes(MARK)).toBe(
        second.includes("{{"),
      );
    }
  });
  describe("被拒的解说:只给原因码,被拒的字不出主进程(复审 A1)", () => {
    const MARK = "UNCHECKED_MARKER";
    const LEAK = /UNCHECKED_MARKER|83%|0\.85|claimChecker:/;
    const REJECTED = [
      `Use {{${MARK}}} at 83%.`,
      `Your index of 0.85 is great ${MARK}.`,
    ];

    it.each(REJECTED)("两稿都被拒:%s", async (text) => {
      const dir = mkdtempSync(join(tmpdir(), "cmp-"));
      const { s, emitted } = svc(text, { dir });
      await s.run(input);
      const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
      expect(done.p.result.droppedReason).toBe("CLAIM_CHECK_FAILED");
      // every payload in full, the completion included
      const out = [
        ...emitted.map((e) => e.p),
        await s.getState("m1"),
        await s.getCached("m1"),
        await svc("", { dir }).s.getState("m1"), // after a restart
      ];
      expect(out.at(-1)).toMatchObject({ phase: "done" });
      for (const p of out) expect(JSON.stringify(p)).not.toMatch(LEAK);
      expect(
        readFileSync(join(dir, "m1", "compare.json"), "utf-8"),
      ).not.toMatch(LEAK);
      // the details stay in the diagnostics, under the match's own id (the
      // bug report picks its entries by it)
      expect(
        listAiDebug().some(
          (e) => e.matchId === "m1" && /claimChecker: /.test(e.raw),
        ),
      ).toBe(true);
    });

    it("以前落盘的原因文字:读出来只剩原因码,其余已知的码不动", async () => {
      const dir = mkdtempSync(join(tmpdir(), "cmp-"));
      const { s } = svc(REJECTED[0]!, { dir });
      await s.run(input);
      const file = join(dir, "m1", "compare.json");
      const doc = JSON.parse(readFileSync(file, "utf-8"));
      for (const [stored, read] of [
        [
          `claimChecker: unknown placeholder {{${MARK}}}; raw percentage outside placeholder: "83%"`,
          "CLAIM_CHECK_FAILED",
        ],
        [MARK, "CLAIM_CHECK_FAILED"],
        ["NO_DIMS", "NO_DIMS"],
        [null, null],
      ]) {
        doc.result.droppedReason = stored;
        writeFileSync(file, JSON.stringify(doc));
        const later = svc("", { dir }).s;
        expect((await later.getCached("m1"))!.droppedReason).toBe(read);
        expect(JSON.stringify(await later.getState("m1"))).not.toMatch(LEAK);
      }
    });
  });
  it("fail-open: a stale corpus major version forces buildGroup='*'", async () => {
    const { s, emitted } = svc("ok {{offensiveIndex}}", {
      build: "13.0.0.99999",
    });
    await s.run(input);
    const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
    expect(done.p.result.cellMeta!.buildGroup).toBe("*");
  });
  it("no API key: returns numbers-only without error", async () => {
    const { s, emitted } = svc("unused", { apiKey: null });
    await s.run(input);
    const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
    expect(done.p.result.report).toBeNull();
    expect(
      emitted.find((e) => e.ch === "gladlog:compare:error"),
    ).toBeUndefined();
  });

  // One cause behind the 2026-08-02 report "the cohort panel sometimes doesn't
  // show up": the generation counter used to be **one per service**, so any new
  // run() made the in-flight one hit `myGen !== generation` and bail with a bare
  // return — no done, no error, no compare.json — leaving that match's panel
  // blank forever. A local CLI backend takes minutes per call (TIMEOUT_MS=300s),
  // and "hit analyze on match A, then switch to B and hit it again before A
  // comes back" is entirely normal, so the window is wide. Generations have to
  // be bucketed per matchId: a re-run of the same match should supersede the
  // previous one (the new result overwrites it), different matches must not
  // interfere.
  it("跨 matchId 不互相腰斩:A 在飞时 B 起跑,A 仍会 emit done", async () => {
    const emitted: Array<{ ch: string; p: Sent }> = [];
    let releaseA: (() => void) | null = null;
    const gate = new Promise<void>((r) => {
      releaseA = r;
    });
    const s = createCompareService({
      getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
      clientFactory: () => ({
        async *stream(p: { messages: { content: string }[] }) {
          // A (started first) blocks on the gate, standing in for a CLI child
          // process that has not returned yet
          if (p.messages[0].content.includes("__A__")) await gate;
          yield { delta: "ok {{offensiveIndex}}" };
        },
      }),
      // A recognisable marker in the prompt tells the two matches' calls apart
      loadCorpus: () => corpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: mkdtempSync(join(tmpdir(), "cmp-gen-")),
      emit: (ch, p) => emitted.push({ ch, p: p as Sent }),
    });
    const runA = s.run({ ...input, matchId: "__A__" });
    const runB = s.run({ ...input, matchId: "mB" });
    await runB;
    releaseA!();
    await runA;
    const dones = emitted
      .filter((e) => e.ch === "gladlog:compare:done")
      .map((e) => e.p.matchId);
    expect(dones).toContain("mB");
    expect(dones).toContain("__A__");
  });

  it("同一 matchId 重跑:旧的那次被腰斩,新的照常 emit done(只有一条)", async () => {
    const emitted: Array<{ ch: string; p: Sent }> = [];
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let first = true;
    const s = createCompareService({
      getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
      clientFactory: () => ({
        async *stream() {
          if (first) {
            first = false;
            await gate;
          }
          yield { delta: "ok {{offensiveIndex}}" };
        },
      }),
      loadCorpus: () => corpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: mkdtempSync(join(tmpdir(), "cmp-same-")),
      emit: (ch, p) => emitted.push({ ch, p: p as Sent }),
    });
    const r1 = s.run(input);
    const r2 = s.run(input);
    await r2;
    release!();
    await r1;
    expect(emitted.filter((e) => e.ch === "gladlog:compare:done")).toHaveLength(
      1,
    );
  });

  // The **root cause** of "the cohort panel sometimes doesn't show up" (the one
  // that survived adversarial verification on 2026-08-02): compare only had push
  // events plus a file cache, with no pullable state. Unmounting the AI tab
  // (switching to report / replay / events / video, or changing shuffle rounds)
  // leaves nobody listening for gladlog:compare:done — IPC events are not queued
  // or replayed, so the result is gone for good; and after a remount lastSignal
  // is initialised to the current nonce, so the auto re-run branch never fires
  // either. NO_COHORT in particular is **never written to compare.json** (it only
  // emits done), so the "not enough cohort data yet" line never comes back after
  // a single tab switch — no timing race required, which is exactly the
  // "sometimes". The fix mirrors the neighbouring analysis.getState: main keeps
  // the terminal state, the renderer pulls it on mount and falls back to the
  // cache.
  it("getState:NO_COHORT 这种不写盘的终态,卸载重挂后仍拉得回来", async () => {
    const { s } = svc("unused");
    // The corpus has no cell for this spec → NO_COHORT
    await s.run({ ...input, spec: "Frost Mage" });
    const st = await s.getState(input.matchId);
    expect(st.phase).toBe("done");
    expect(st.phase === "done" && st.result.droppedReason).toBe("NO_COHORT");
  });

  it("getState:错误终态同样可拉取(而不是只发一次 error 事件)", async () => {
    const emitted: Array<{ ch: string; p: Sent }> = [];
    const s = createCompareService({
      getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
      clientFactory: () => ({
        async *stream() {
          yield { delta: "" };
        },
      }),
      loadCorpus: () => null,
      gameBuild: () => "12.1.0.68629",
      matchesDir: mkdtempSync(join(tmpdir(), "cmp-state-")),
      emit: (ch, p) => emitted.push({ ch, p: p as Sent }),
    });
    await s.run(input);
    const st = await s.getState(input.matchId);
    expect(st.phase).toBe("error");
    expect(st.phase === "error" && st.message).toBe(
      "没有载入高手参照数据,暂时不能对比。请重启应用后再试。",
    );
  });

  it("getState:在跑时带 startedAt(2026-08-05:CLI 后端假流式分钟级,重挂载后计时不归零的数据源)", async () => {
    let release!: () => void;
    const inFlight = new Promise<void>((r) => (release = r));
    const s = createCompareService({
      getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
      clientFactory: () => ({
        async *stream() {
          await inFlight;
          yield { delta: "" };
        },
      }),
      loadCorpus: () => corpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: mkdtempSync(join(tmpdir(), "cmp-running-")),
      emit: () => {},
    });
    const before = Date.now();
    const p = s.run({ ...input, autoTriggered: true });
    const st = await s.getState(input.matchId);
    expect(st.phase).toBe("running");
    if (st.phase === "running") {
      expect(st.startedAt).toBeGreaterThanOrEqual(before);
      expect(st.startedAt).toBeLessThanOrEqual(Date.now());
      // 自动补跑标注也从 main 拉回(agy review #2:重挂载不丢「为什么自己跑」)
      expect(st.autoTriggered).toBe(true);
    }
    release();
    await p;
  });

  it("getState:没跑过的场次是 idle;跑过并写了盘的场次回退读缓存", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmp-state2-"));
    const s = createCompareService({
      getSettings: () => ({ anthropicApiKey: null, wowDirectory: null }),
      clientFactory: () => ({
        async *stream() {
          yield { delta: "" };
        },
      }),
      loadCorpus: () => corpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: dir,
      emit: () => {},
    });
    expect((await s.getState("never-run")).phase).toBe("idle");
    // NO_COHORT:结论只取决于(语料 + 本场输入)→ 可缓存,会落盘。
    // (这里原本用 NO_API_KEY,那类结论 2026-08-22 起不再落盘,见下方 GH #27 三条)
    await s.run({ ...input, spec: "Frost Mage" });
    // A fresh service instance (stands in for restarting the app: the
    // in-memory state is gone, only disk remains)
    const s2 = createCompareService({
      getSettings: () => ({ anthropicApiKey: null, wowDirectory: null }),
      clientFactory: () => ({
        async *stream() {
          yield { delta: "" };
        },
      }),
      loadCorpus: () => corpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: dir,
      emit: () => {},
    });
    expect((await s2.getState(input.matchId)).phase).toBe("done");
  });

  // The first half of compare.run (loadCorpus→lookupCell→verifiedComparison→
  // resolveAiClient) used to sit entirely outside the try: anything thrown there
  // rejected the IPC invoke, the renderer got nothing but an unhandled rejection,
  // and the panel stayed on "running" with no error copy — the same presentation
  // as "the panel didn't show up". Every throw has to become a compare:error
  // event.
  it("前半段抛出也 emit compare:error(不是让 invoke reject)", async () => {
    const emitted: Array<{ ch: string; p: Sent }> = [];
    const s = createCompareService({
      getSettings: () => ({ anthropicApiKey: "k", wowDirectory: null }),
      clientFactory: () => ({
        async *stream() {
          yield { delta: "" };
        },
      }),
      // Missing buildGroups → `corpus.buildGroups[input.spec]` throws in compare.ts
      loadCorpus: () =>
        ({ ...corpus, buildGroups: undefined }) as unknown as ReferenceCorpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: mkdtempSync(join(tmpdir(), "cmp-throw-")),
      emit: (ch, p) => emitted.push({ ch, p: p as Sent }),
    });
    await expect(s.run(input)).resolves.toBeUndefined();
    expect(emitted.find((e) => e.ch === "gladlog:compare:error")).toBeTruthy();
  });

  // ── 生产反馈 GH #27(2026-08-22):升级 0.1.27→0.1.28 后,已分析对局的
  // 「同水平对比」一打开又跑了一遍。缓存键三项(corpusVersion /
  // COMPARE_PROMPT_VERSION / language)在两个 tag 之间一项都没动(语料文件是
  // 同一个 git blob),所以不是数据失效。真正的原因是**跑完了却没落盘的终态
  // 只活在进程内存的 states Map 里**:升级 = 重启 = Map 清空,而 renderer 的
  // 自动补跑(打开「有分析、无对比」的对局就自动跑一次)于是每次重启后都再
  // 跑一遍。落盘判据从此单源:**结论只取决于(语料 + 本场输入)的才可缓存,
  // 取决于设置/环境的一律不缓存**(isCacheableCompareResult)。
  it("NO_COHORT 落盘:重启(新服务实例)后仍是 done,不再触发自动补跑", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmp-nocohort-"));
    // 语料里没有这个专精的格子 → NO_COHORT
    await svc("unused", { dir }).s.run({ ...input, spec: "Frost Mage" });
    expect(existsSync(join(dir, input.matchId, "compare.json"))).toBe(true);
    // 新实例 = 重启后的 app:内存里什么都没有,只剩磁盘
    const st = await svc("unused", { dir }).s.getState(input.matchId);
    expect(st.phase).toBe("done");
    expect(st.phase === "done" && st.result.droppedReason).toBe("NO_COHORT");
  });

  // 反向的同族 bug(同一次排查发现):NO_API_KEY 反而**会**落盘,于是没配 key
  // 时打开一次,那份「没有 key」的结论就永久命中 —— 之后把 key 配好了,
  // getCached 照样返回它,面板永远停在这句话上,自动补跑也不触发
  // (renderer 的判据是 result !== null)。缓存键里没有任何一项与 key/后端有关,
  // 所以它只能靠「不进缓存」来修。
  it("NO_API_KEY 不落盘:配好 key 后同一场能重新跑出解说", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmp-nokey-"));
    const a = svc("unused", { apiKey: null, dir });
    await a.s.run(input);
    expect(
      a.emitted.find((e) => e.ch === "gladlog:compare:done")!.p.result
        .droppedReason,
    ).toBe("NO_API_KEY");
    expect(existsSync(join(dir, input.matchId, "compare.json"))).toBe(false);
    // 用户把 key 配好、重启 app:必须回到 idle,自动补跑才有机会跑
    const b = svc(
      "You hit {{offensiveIndex}} vs {{offensiveIndex.cohortMedian}}.",
      {
        dir,
      },
    );
    expect((await b.s.getState(input.matchId)).phase).toBe("idle");
    await b.s.run(input);
    expect(
      b.emitted.find((e) => e.ch === "gladlog:compare:done")!.p.result.report,
    ).toBe("You hit 0.31 vs 0.49.");
  });

  // 自愈:旧版本已经写在用户盘上的那份 NO_API_KEY 缓存,读侧也必须判为未命中,
  // 否则修了写侧,存量用户的面板照样被钉死。读写两侧共用同一个谓词。
  it("历史遗留的 NO_API_KEY 缓存判为未命中(读侧自愈)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmp-legacy-nokey-"));
    mkdirSync(join(dir, input.matchId), { recursive: true });
    writeFileSync(
      join(dir, input.matchId, "compare.json"),
      JSON.stringify({
        schemaVersion: 1,
        corpusVersion: corpus.wowPatchVersion,
        promptVersion: COMPARE_PROMPT_VERSION,
        language: "zh",
        createdAt: 1,
        result: {
          verifiedComparison: { dims: [], facts: {} },
          report: null,
          droppedReason: "NO_API_KEY",
          cellMeta: null,
        },
      }),
    );
    const { s } = svc("unused", { dir });
    expect(await s.getCached(input.matchId)).toBeNull();
    expect((await s.getState(input.matchId)).phase).toBe("idle");
  });

  it("内存终态按语言:zh 跑完、设置换成 en → getState 不把 zh 结果当当前结果(codex A#3);done 事件带 contentLang", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmp-lang-"));
    const settings: { language: "zh" | "en" } = { language: "zh" };
    const emitted: Array<{ ch: string; p: Sent }> = [];
    const s = createCompareService({
      getSettings: () => ({
        anthropicApiKey: "k",
        wowDirectory: null,
        language: settings.language,
      }),
      clientFactory: () => ({
        async *stream() {
          yield { delta: "You hit {{offensiveIndex.you}}." };
        },
      }),
      loadCorpus: () => corpus,
      gameBuild: () => "12.1.0.68629",
      matchesDir: dir,
      emit: (ch, p) => emitted.push({ ch, p: p as Sent }),
    });
    await s.run(input);
    const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
    expect(done.p.contentLang).toBe("zh");
    expect((await s.getState(input.matchId)).phase).toBe("done");
    settings.language = "en";
    expect(await s.getCached(input.matchId)).toBeNull();
    expect((await s.getState(input.matchId)).phase).toBe("idle");
    settings.language = "zh";
    expect((await s.getState(input.matchId)).phase).toBe("done");
  });

  it("错误终态也按语言:换语言后不再当当前状态(codex A#3)", async () => {
    const settings: { language: "zh" | "en" } = { language: "zh" };
    const s = createCompareService({
      getSettings: () => ({
        anthropicApiKey: "k",
        wowDirectory: null,
        language: settings.language,
      }),
      loadCorpus: () => null,
      gameBuild: () => "12.1.0.68629",
      matchesDir: "/tmp/nonexistent-" + Math.random(),
      emit: () => {},
    });
    await s.run(input);
    expect((await s.getState(input.matchId)).phase).toBe("error");
    settings.language = "en";
    expect((await s.getState(input.matchId)).phase).toBe("idle");
  });

  // FIX-GROUNDING-CC (codex on b8cc6feb4, #2): a Restoration Shaman's CC
  // avoidance rate counts every control a totem took since 2026-12-26; a
  // corpus aggregated before that holds the old count (fresh205 round 3
  // ranked 90th instead of 82nd on the shipped table).
  describe("指标口径版本", () => {
    const RESTO = "Restoration Shaman";
    const corpusOf = (
      over: Partial<ReferenceCorpus> = {},
    ): ReferenceCorpus => ({
      ...corpus,
      metricRevisions: undefined,
      cells: [RESTO, "Holy Priest", "Frost Mage"].map((spec) => ({
        spec,
        bracket: "3v3",
        archetype: "*",
        buildGroup: "*",
        sampleN: 200,
        insufficient: false,
        metrics: {
          offensiveIndex: { p10: 0.2, p50: 0.4, p90: 0.6, n: 200 },
          effectiveCastRatio: { p10: 0.5, p50: 0.7, p90: 0.95, n: 200 },
          ccAvoidanceRate: { p10: 0, p50: 0.08, p90: 0.2, n: 200 },
        },
        exemplarCrises: [],
      })),
      ...over,
    });
    const stamped = corpusOf({ metricRevisions: METRIC_REVISIONS });
    const inputOf = (spec: string) => ({
      ...input,
      spec,
      talents: [],
      healerMetrics: { offensiveIndex: 0.31, effectiveCastRatio: 0.86, ccAvoidanceRate: 0.1875 },
    });
    const run = async (c: ReferenceCorpus, spec: string, dir?: string) => {
      const { s, emitted } = svc("ok {{offensiveIndex}}", { corpus: c, dir });
      await s.run(inputOf(spec));
      const done = emitted.find((e) => e.ch === "gladlog:compare:done")!;
      return done.p.result.verifiedComparison as {
        dims: { key: string }[];
        facts: Record<string, string>;
      };
    };
    const keys = (v: { dims: { key: string }[] }) => v.dims.map((d) => d.key);

    it("withholds both healer metrics on old tables without changing other revisions", async () => {
      const old = await run(corpusOf(), RESTO);
      expect(keys(old)).toEqual([]);
      expect(Object.keys(old.facts).join()).not.toMatch(/ccAvoidanceRate|offensiveIndex|effectiveCastRatio/);
      expect(keys(await run(corpusOf(), "Holy Priest"))).toEqual(["ccAvoidanceRate"]);
      expect(keys(await run(corpusOf({
        metricRevisions: { [RESTO]: { ccAvoidanceRate: 2 } },
      }), RESTO))).toEqual(["ccAvoidanceRate"]);
      expect(keys(await run(stamped, RESTO))).toEqual([
        "offensiveIndex", "effectiveCastRatio", "ccAvoidanceRate",
      ]);
    });
    it("新表带同一口径版本:照排;表的口径比程序新,也不排", async () => {
      expect(keys(await run(stamped, RESTO))).toContain("ccAvoidanceRate");
      expect(
        keys(
          await run(
            corpusOf({ metricRevisions: { [RESTO]: { ccAvoidanceRate: 99 } } }),
            RESTO,
          ),
        ),
      ).not.toContain("ccAvoidanceRate");
    });
    it("invalidates healer caches after a corpus refresh on the same build", async () => {
      for (const [spec, kept] of [
        [RESTO, false],
        ["Holy Priest", false],
        ["Frost Mage", true],
      ] as const) {
        const dir = mkdtempSync(join(tmpdir(), "cmp-rev-"));
        await run(corpusOf(), spec, dir);
        const read = (c: ReferenceCorpus) =>
          svc("", { corpus: c, dir }).s.getCached("m1");
        expect(await read(corpusOf()), spec).not.toBeNull();
        expect((await read(stamped)) !== null, spec).toBe(kept);
      }
    });
    it("两张表都载不进来时,口径照样要核:旧口径的恢复萨满结论不再给出", async () => {
      const cached = async (
        spec: string,
        edit: (doc: { metricRevisions?: string }) => void,
      ) => {
        const dir = mkdtempSync(join(tmpdir(), "cmp-nocorpus-"));
        await run(corpusOf(), spec, dir);
        const fp = join(dir, "m1", "compare.json");
        const doc = JSON.parse(readFileSync(fp, "utf-8"));
        edit(doc);
        writeFileSync(fp, JSON.stringify(doc));
        const { s } = svc("", { corpus: null, dir });
        return (await s.getState("m1")).phase;
      };
      const unstamped = (doc: { metricRevisions?: string }) =>
        delete doc.metricRevisions;
      expect(await cached(RESTO, unstamped)).toBe("idle");
      expect(
        await cached(RESTO, (d) => (d.metricRevisions = "ccAvoidanceRate:1/1")),
      ).toBe("idle");
      // A current stamp still works without a corpus.
      expect(await cached(RESTO, () => {})).toBe("done");
      expect(await cached("Holy Priest", unstamped)).toBe("idle");
      expect(await cached("Frost Mage", unstamped)).toBe("done");
    });
    it("没有排名的那一项带着原来的位置交给界面;没有数值的不提", async () => {
      const pendingOf = async (c: ReferenceCorpus, over = {}) => {
        const { s, emitted } = svc("ok {{offensiveIndex}}", { corpus: c });
        const i = inputOf(RESTO);
        await s.run({ ...i, healerMetrics: { ...i.healerMetrics, ...over } });
        return emitted.find((e) => e.ch === "gladlog:compare:done")!.p.result
          .verifiedComparison.pending;
      };
      expect(await pendingOf(corpusOf())).toEqual([
        { key: "offensiveIndex", at: 0 },
        { key: "effectiveCastRatio", at: 0 },
        { key: "ccAvoidanceRate", at: 0 },
      ]);
      expect(await pendingOf(stamped)).toEqual([]);
      expect(await pendingOf(corpusOf(), { ccAvoidanceRate: null, offensiveIndex: null, effectiveCastRatio: null })).toEqual(
        [],
      );
    });
    it("invalidates unstamped healer caches", async () => {
      for (const [spec, kept] of [
        [RESTO, false],
        ["Holy Priest", false],
        ["Frost Mage", true],
      ] as const) {
        const dir = mkdtempSync(join(tmpdir(), "cmp-old-"));
        await run(corpusOf(), spec, dir);
        const fp = join(dir, "m1", "compare.json");
        const { metricRevisions: _, ...doc } = JSON.parse(
          readFileSync(fp, "utf-8"),
        );
        writeFileSync(fp, JSON.stringify(doc));
        const got = await svc("", { corpus: corpusOf(), dir }).s.getCached(
          "m1",
        );
        expect(got !== null, spec).toBe(kept);
      }
    });
  });
});
