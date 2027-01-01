import { measureGroup } from "@gladlog/analysis/src/learning/patternScan";
import type { RulesDoc } from "@gladlog/analysis/src/learning/types";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it, vi } from "vitest";

import type { AnthropicLike } from "./ai";
import { listAiDebug } from "./aiDebugLog";
import { createBatchOwnership } from "./batchOwnership";
import { createLearningService, ledgerWin } from "./learning";
import { createLearningLedger } from "./learningLedger";

/** Build a matches directory: n matches, where the even-numbered ones carry an
 * analysis cache containing a survival finding. */
function seedMatches(root: string, n: number): string {
  const matchesDir = join(root, "matches");
  for (let i = 0; i < n; i++) {
    const dir = join(matchesDir, `m${i}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "meta.json"),
      JSON.stringify({
        id: `m${i}`,
        startTime: 1_000_000 + i * 60_000,
        result: i % 3 === 0 ? "win" : "loss",
        zoneId: "1552",
        bracket: "3v3",
        teams: [[], [{ specId: 62, classId: 8 }]],
      }),
    );
    writeFileSync(
      join(dir, "analysis-v2.zh.json"),
      JSON.stringify({
        schemaVersion: 1,
        // deliberately an old version: backfill must ignore promptVersion
        promptVersion: 7,
        language: "zh",
        createdAt: 1_000_000 + i * 60_000,
        result: {
          findings:
            i % 2 === 0
              ? [
                  {
                    eventIds: ["e1"],
                    severity: "high",
                    category: "survival",
                    title: "t",
                    explanation: "死于集火时没开减伤。",
                  },
                ]
              : [],
          dropped: 0,
          hadNarration: true,
        },
      }),
    );
  }
  return matchesDir;
}

const fakeClient = (raw: string): AnthropicLike => ({
  async *stream() {
    yield { delta: raw };
  },
});

const flush = () => new Promise((r) => setTimeout(r, 50));

function mkService(root: string, raw: string) {
  const events: Array<{ ch: string; payload: unknown }> = [];
  const svc = createLearningService({
    getSettings: () => ({
      anthropicApiKey: "k",
      aiModels: null,
      wowDirectory: null,
      language: "zh" as const,
    }),
    clientFactory: () => fakeClient(raw),
    matchesDir: join(root, "matches"),
    learningDir: join(root, "learning"),
    emit: (ch, payload) => events.push({ ch, payload }),
  });
  return { svc, events };
}

describe("learning 服务", () => {
  it("回填:全部旧 promptVersion 场也进台账;完成写标记 + 首次整合", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn-"));
    seedMatches(root, 20);
    const good = JSON.stringify([
      {
        patternId: "cat:survival",
        description: "近 {{windowMatches}} 场里 {{hits}} 场有生存问题。",
        advice: "留意减伤时机。",
      },
    ]);
    const { svc } = mkService(root, good);
    svc.init();
    // Backfill and the first consolidation are both async; poll the state
    for (let i = 0; i < 100; i++) {
      await flush();
      const st = await svc.getState();
      if (!st.backfill?.running && !st.consolidating) break;
    }
    const st = await svc.getState();
    expect(st.ledgerMatches).toBe(20);
    const doc = (await svc.getRules()) as RulesDoc;
    expect(doc).not.toBeNull();
    // 10 of 20 matches hit survival (the even ones), so an active rule must be
    // produced
    const r = doc.rules.find((x) => x.ruleId === "cat:survival");
    expect(r?.status).toBe("active");
    expect(r?.stats.hits).toBe(10);
    expect(r?.description.zh).toContain("{{hits}}");
  });

  // 第 6 单复审 t6r4:没人点的归并要有人能叫停
  it("取消过一批、没人再点:回填之后的归并不做;做到一半被叫停的不算做过", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn-stop-"));
    seedMatches(root, 20);
    const ownership = createBatchOwnership();
    const stream = vi.fn();
    const svc = createLearningService({
      getSettings: () => ({
        anthropicApiKey: "k",
        wowDirectory: null,
        language: "zh" as const,
      }),
      clientFactory: () => ({
        // the cancel comes while it is under way
        async *stream() {
          stream();
          ownership.begin(["x"]);
          ownership.end(true);
          yield { delta: "" };
          throw new Error("aborted");
        },
      }),
      matchesDir: join(root, "matches"),
      learningDir: join(root, "learning"),
      emit: () => {},
      ownership,
    });
    const filled = async () => {
      await vi.waitFor(async () => {
        const st = await svc.getState();
        expect(st.backfill?.running || st.consolidating).toBe(false);
      });
      rmSync(join(root, "learning", "backfill-done.json"));
    };
    ownership.begin(["x"]);
    ownership.end(true);
    svc.init();
    await filled();
    expect(stream).not.toHaveBeenCalled();
    ownership.clicked("x", "analysis");
    svc.init();
    await filled();
    expect(stream).toHaveBeenCalledTimes(1);
    expect(await svc.getRules()).toBeNull();
  });

  it("提炼输出裸数字 → 审计丢弃,规则仍在但无文本;stats 照常落盘", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn2-"));
    seedMatches(root, 20);
    const bad = JSON.stringify([
      { patternId: "cat:survival", description: "近 20 场 10 次", advice: "x" },
    ]);
    const { svc } = mkService(root, bad);
    svc.init();
    for (let i = 0; i < 100; i++) {
      await flush();
      const st = await svc.getState();
      if (!st.backfill?.running && !st.consolidating) break;
    }
    const doc = (await svc.getRules()) as RulesDoc;
    const r = doc.rules.find((x) => x.ruleId === "cat:survival")!;
    expect(r.stats.hits).toBe(10);
    expect(r.description.zh).toBeUndefined();
  });

  it("recordAnalysis:append 台账并带候选 type;自动整合按增量 10 场触发", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn3-"));
    const _matchesDir = seedMatches(root, 1);
    const { svc } = mkService(root, "[]");
    // Drop the backfill marker in by hand to skip the backfill path
    mkdirSync(join(root, "learning"), { recursive: true });
    writeFileSync(
      join(root, "learning", "backfill-done.json"),
      JSON.stringify({ at: 1, scanned: 0 }),
    );
    svc.init();
    svc.recordAnalysis({
      matchId: "m0",
      findings: [
        {
          eventIds: ["e1"],
          severity: "high",
          category: "survival",
          title: "t",
          explanation: "x",
        },
      ],
      candidates: [
        { id: "e1", type: "death", t: 30, unitNames: ["A"], facts: {} },
      ],
    });
    await flush();
    const ledger = readFileSync(
      join(root, "learning", "ledger.ndjson"),
      "utf-8",
    );
    expect(ledger).toContain('"eventTypes":["death"]');
    expect(ledger).toContain('"enemySpecs":[62]');
  });

  // 有意保留(第 6 单复审 t6r5):次数和状态是本机算的,不来自回答;断掉的回答一个字都不存
  it("AI 提炼抛错(401/429/超时/断在半路同类):确定性 stats/status 仍落盘,done 事件带 distillError", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn4-"));
    seedMatches(root, 20);
    const throwingClient: AnthropicLike = {
      async *stream() {
        yield {
          delta: JSON.stringify([
            {
              patternId: "cat:survival",
              description: "近 {{windowMatches}} 场里 {{hits}} 场。",
              advice: "留意。",
            },
          ]),
        };
        throw new Error(
          "simulated 429 rate limit: UNCHECKED_MARKER. Resets in 4h2m0s.",
        );
      },
    };
    const events: Array<{ ch: string; payload: unknown }> = [];
    const svc = createLearningService({
      getSettings: () => ({
        anthropicApiKey: "k",
        aiModels: null,
        wowDirectory: null,
        language: "zh" as const,
      }),
      clientFactory: () => throwingClient,
      matchesDir: join(root, "matches"),
      learningDir: join(root, "learning"),
      emit: (ch, payload) => events.push({ ch, payload }),
    });
    svc.init();
    for (let i = 0; i < 100; i++) {
      await flush();
      const st = await svc.getState();
      if (!st.backfill?.running && !st.consolidating) break;
    }
    const doc = (await svc.getRules()) as RulesDoc;
    expect(doc).not.toBeNull();
    const r = doc.rules.find((x) => x.ruleId === "cat:survival");
    expect(r?.stats.hits).toBe(10);
    expect(r?.status).toBe("active");
    expect(r?.description.zh).toBeUndefined();
    const done = events.find((e) => e.ch === "gladlog:learning:done");
    expect(done).toBeDefined();
    // which kind of failure, in fixed words: a backend may quote the reply
    expect(done?.payload).toMatchObject({
      distillError: {
        message: expect.stringContaining("额度"),
        resetAt: expect.any(Number),
      },
    });
    expect(JSON.stringify(events)).not.toMatch(
      /UNCHECKED_MARKER|simulated|4h2m/,
    );
    expect(listAiDebug().some((e) => e.raw.includes("UNCHECKED_MARKER"))).toBe(
      true,
    );
  });

  it("类别里的一句话不随规则出去:规则和它的编号都换成固定值,盘上不变", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn-"));
    const matches = seedMatches(root, 20);
    for (const m of readdirSync(matches)) {
      const f = join(matches, m, "analysis-v2.zh.json");
      const raw = readFileSync(f, "utf-8");
      writeFileSync(f, raw.replace('"survival"', '"MARK-CAT 你总是不按"'));
    }
    const { svc, events } = mkService(root, "[]");
    svc.init();
    for (let i = 0; i < 100; i++) {
      await flush();
      const st = await svc.getState();
      if (!st.backfill?.running && !st.consolidating) break;
    }
    const doc = (await svc.getRules()) as RulesDoc;
    expect(doc.rules).toMatchObject([
      { category: "other", ruleId: "other#0", stats: { hits: 10 } },
    ]);
    expect(JSON.stringify([doc, events])).not.toMatch(/MARK-/);
    expect(
      readFileSync(join(root, "learning", "rules.json"), "utf-8"),
    ).toContain("cat:MARK-CAT 你总是不按");
  });

  it("归并发出的提示不读三张懒加载表:全都加载失败时逐字相同", async () => {
    const DATA = "../../../analysis/src/data/";
    const TABLES = [DATA + "spellNames.json", DATA + "talentIdMap.json"];
    const promptWith = async (tables: "loaded" | "failed") => {
      vi.resetModules();
      if (tables === "failed")
        for (const t of TABLES)
          vi.doMock(t, () => {
            throw new Error("chunk missing");
          });
      try {
        const { analysisDataEpoch, ensureAnalysisData } = await import(
          "@gladlog/analysis"
        );
        await ensureAnalysisData().catch(() => {});
        expect(analysisDataEpoch()).toBe(tables === "loaded" ? 7 : 0);
        const learning = await import("./learning");
        const root = mkdtempSync(join(tmpdir(), "gl-learn-tables-"));
        seedMatches(root, 20);
        const asked: unknown[] = [];
        const svc = learning.createLearningService({
          getSettings: () => ({
            anthropicApiKey: "k",
            aiModels: null,
            wowDirectory: null,
            language: "zh" as const,
          }),
          clientFactory: () => ({
            async *stream(req: unknown) {
              asked.push(req);
              yield { delta: "[]" };
            },
          }),
          matchesDir: join(root, "matches"),
          learningDir: join(root, "learning"),
          emit: () => {},
        });
        svc.init();
        await vi.waitFor(() => expect(asked).toHaveLength(1), 5_000);
        return asked;
      } finally {
        for (const t of TABLES) vi.doUnmock(t);
        vi.resetModules();
      }
    };
    const want = await promptWith("loaded");
    expect(JSON.stringify(want)).toContain("死于集火时没开减伤");
    expect(await promptWith("failed")).toEqual(want);
  }, 60_000);

  // 第 5 单复审 #4
  it("新分析进台账:别名先归一,认不得的类别和级别写成固定值", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn-"));
    seedMatches(root, 1);
    const { svc } = mkService(root, "[]");
    const f = (category: string, severity: string) =>
      ({
        eventIds: ["e1"],
        severity,
        category,
        title: "t",
        explanation: "x",
      }) as never;
    svc.recordAnalysis({
      matchId: "m0",
      findings: [
        f("MARK-CAT 你总是不按", "MARK-SEV"),
        f("目标选择", "high"),
        f("constructor", "med"),
      ],
      candidates: [
        { id: "e1", type: "death", t: 30, unitNames: ["A"], facts: {} },
      ],
    });
    await flush();
    const row = JSON.parse(
      readFileSync(join(root, "learning", "ledger.ndjson"), "utf-8"),
    );
    const eventTypes = ["death"];
    expect(row.findings).toEqual([
      { category: "other", severity: "low", eventTypes },
      { category: "target-selection", severity: "high", eventTypes },
      { category: "other", severity: "med", eventTypes },
    ]);
  });

  // 第 5 单第 3 轮复审 #5
  it("「其他」不成规律:五种认不得的类别不并成一条新规则,也不拿去提炼", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn-"));
    const matches = seedMatches(root, 6);
    for (const m of readdirSync(matches))
      rmSync(join(matches, m, "analysis-v2.zh.json"));
    mkdirSync(join(root, "learning"), { recursive: true });
    const old = {
      ruleId: "cat:other",
      status: "active",
      category: "other",
      eventTypes: [],
      condition: null,
      stats: {},
      description: {},
      advice: {},
      evidence: [],
    };
    writeFileSync(
      join(root, "learning", "rules.json"),
      JSON.stringify({ schemaVersion: 1, ledgerMatches: 0, rules: [old] }),
    );
    const prompts: string[] = [];
    const svc = createLearningService({
      getSettings: () => ({
        anthropicApiKey: "k",
        aiModels: null,
        wowDirectory: null,
        language: "zh" as const,
      }),
      clientFactory: () => ({
        async *stream(p) {
          prompts.push(p.messages[0]!.content);
          yield { delta: "[]" };
        },
      }),
      matchesDir: matches,
      learningDir: join(root, "learning"),
      emit: () => {},
    });
    const record = (i: number, category: string) =>
      svc.recordAnalysis({
        matchId: `m${i}`,
        findings: [
          {
            eventIds: ["e1"],
            severity: "high",
            category,
            title: "t",
            explanation: "x",
          },
        ],
        candidates: [
          { id: "e1", type: "death", t: 30, unitNames: ["A"], facts: {} },
        ],
      });
    const ids = async () =>
      ((await svc.getRules()) as RulesDoc).rules.map((r) => r.ruleId);
    for (let i = 0; i < 5; i++) record(i, `unknown-${i}`);
    await svc.consolidate();
    expect(await ids()).toEqual(["other#0"]); // the one already on file
    expect(prompts).toEqual([]);
    const rows = readFileSync(join(root, "learning", "ledger.ndjson"), "utf-8");
    expect(rows.match(/"category":"other"/g)).toHaveLength(5);
    // the same five matches under one known category do make a rule
    for (let i = 0; i < 5; i++) record(i, "生存");
    await svc.consolidate();
    expect(await ids()).toContain("cat:survival|type:death");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain("other");
  });

  it("规则文件里坏了一条:只丢那一条", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn-"));
    mkdirSync(join(root, "learning"), { recursive: true });
    const rule = { ruleId: "cat:cc", category: "cc", evidence: [] };
    writeFileSync(
      join(root, "learning", "rules.json"),
      JSON.stringify({
        schemaVersion: 1,
        rules: [null, "MARK-TEXT", { ...rule, category: ["MARK-CAT"] }, rule],
      }),
    );
    const doc = (await mkService(root, "[]").svc.getRules()) as RulesDoc;
    expect(doc.rules).toEqual([
      { ...rule, category: "other", ruleId: "other#0" },
      rule,
    ]);
  });

  it("回填旧缓存:坏了一条只丢那一条,那一场照样进台账", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn-"));
    const matches = seedMatches(root, 1);
    const file = join(matches, "m0", "analysis-v2.zh.json");
    const cache = JSON.parse(readFileSync(file, "utf-8"));
    const good = cache.result.findings[0];
    cache.result.findings = [null, { ...good, category: ["cc"] }, good];
    writeFileSync(file, JSON.stringify(cache));
    const { svc } = mkService(root, "[]");
    svc.init();
    for (let i = 0; i < 100; i++) {
      await flush();
      if (!(await svc.getState()).backfill?.running) break;
    }
    const row = JSON.parse(
      readFileSync(join(root, "learning", "ledger.ndjson"), "utf-8"),
    );
    expect(row.findings).toEqual([
      { category: "", severity: "high", eventTypes: [] },
      { category: "survival", severity: "high", eventTypes: [] },
    ]);
  });

  it("既有 improved 规则缺文本也补(死角回归):曾限定 status==='active' 会让提炼失败后频次降回 improved 的规则永远拿不到文本", async () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn5-"));
    mkdirSync(join(root, "matches"), { recursive: true });
    mkdirSync(join(root, "learning"), { recursive: true });
    writeFileSync(
      join(root, "learning", "backfill-done.json"),
      JSON.stringify({ at: 1, scanned: 0 }),
    );
    // A 20-match ledger where only 1 match hits survival → hits=1
    // (<= RULE_RETIRE_MAX_HITS=2), so nextRuleStatus decides on / keeps
    // `improved` — reproducing the "frequency dropped, demoted to improved"
    // scenario.
    const runs = Array.from({ length: 20 }, (_, i) => ({
      v: 1,
      matchId: `m${i}`,
      startTime: 1_000_000 + i * 60_000,
      win: true,
      enemySpecs: [],
      promptVersion: 1,
      createdAt: 1_000_000 + i * 60_000,
      findings:
        i === 0
          ? [{ category: "survival", severity: "high", eventTypes: [] }]
          : [],
    }));
    writeFileSync(
      join(root, "learning", "ledger.ndjson"),
      runs.map((r) => JSON.stringify(r)).join("\n") + "\n",
    );
    // Pre-existing rule: status improved with no text — the blind spot before
    // the fix.
    writeFileSync(
      join(root, "learning", "rules.json"),
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: 1,
        ledgerMatches: 20,
        rules: [
          {
            ruleId: "cat:survival",
            status: "improved",
            category: "survival",
            eventTypes: [],
            condition: null,
            stats: {
              windowMatches: 20,
              hits: 1,
              firstSeen: 1,
              lastSeen: 1,
              trend: [],
            },
            description: {},
            advice: {},
            evidence: [],
            distilledAt: 0,
            distillModel: "",
          },
        ],
      }),
    );
    const good = JSON.stringify([
      {
        patternId: "cat:survival",
        description: "近 {{windowMatches}} 场里 {{hits}} 场有生存问题。",
        advice: "留意减伤时机。",
      },
    ]);
    const { svc } = mkService(root, good);
    await svc.consolidate();
    const doc = (await svc.getRules()) as RulesDoc;
    const r = doc.rules.find((x) => x.ruleId === "cat:survival")!;
    // hits=1 keeps it improved rather than active
    expect(r.status).toBe("improved");
    // blind-spot fix: improved rules get their text filled in too
    expect(r.description.zh).toContain("{{hits}}");
  });
});

describe("台账的胜负:平局两边都不算(T652,裁决 R211)", () => {
  it("recordAnalysis:Draw → win null,Win → true,Lose → false", () => {
    const root = mkdtempSync(join(tmpdir(), "gl-learn-draw-"));
    for (const [id, result] of [
      ["d", "Draw"],
      ["w", "Win"],
      ["l", "Lose"],
    ] as const) {
      mkdirSync(join(root, "matches", id), { recursive: true });
      writeFileSync(
        join(root, "matches", id, "meta.json"),
        JSON.stringify({
          id,
          startTime: 1_000_000,
          result,
          // matchStore writes kind on every meta (shuffle 536, match 579)
          kind: "shuffle",
          bracket: "Rated Solo Shuffle",
        }),
      );
    }
    mkdirSync(join(root, "learning"), { recursive: true });
    writeFileSync(
      join(root, "learning", "backfill-done.json"),
      JSON.stringify({ at: 1, scanned: 0 }),
    );
    const { svc } = mkService(root, "[]");
    for (const id of ["d", "w", "l"])
      svc.recordAnalysis({ matchId: id, findings: [], candidates: [] });
    const rows = readFileSync(join(root, "learning", "ledger.ndjson"), "utf-8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { matchId: string; win: boolean | null });
    expect(Object.fromEntries(rows.map((r) => [r.matchId, r.win]))).toEqual({
      d: null,
      w: true,
      l: false,
    });
  });
  it("ledgerWin 读的是战绩页 / 对局列表同一个结果(review T652-1 #1:按 6 轮判)", () => {
    const rounds = (w: number, l: number) => [
      ...Array.from({ length: w }, () => ({ win: true })),
      ...Array.from({ length: l }, () => ({ win: false })),
    ];
    // stored before T619 as Lose, rounds 3-3 / 4-2 (07677a9c, 8c74d3d2)
    expect(
      ledgerWin({ kind: "shuffle", result: "Lose", roundStats: rounds(3, 3) }),
    ).toBeNull();
    expect(
      ledgerWin({ kind: "shuffle", result: "Lose", roundStats: rounds(4, 2) }),
    ).toBe(true);
    // a 3v3 match by its result
    expect(ledgerWin({ kind: "match", result: "Win" })).toBe(true);
    expect(ledgerWin({ kind: "match", result: "Unknown" })).toBe(false);
  });
});

describe("shuffle learning uses each round, not the match-list outcome", () => {
  function setup(migrating = false) {
    const root = mkdtempSync(join(tmpdir(), "gl-learn-rounds-"));
    const matchesDir = seedMatches(root, 1);
    const learningDir = join(root, "learning");
    const wins = [false, true, false, null, true, true];
    const refs = new Map(
      wins.map(
        (win, index) =>
          [
            `m${index}`,
            { lobbyId: "m0", index, startTime: 1000 + index * 60_000, win },
          ] as const,
      ),
    );
    writeFileSync(
      join(matchesDir, "m0", "meta.json"),
      JSON.stringify({
        id: "m0",
        kind: "shuffle",
        result: "Win",
        startTime: 999,
        roundStats: wins.map((win, i) => ({ win, enemySpecIds: [100 + i] })),
      }),
    );
    for (const key of refs.keys()) {
      mkdirSync(join(matchesDir, key), { recursive: true });
      writeFileSync(
        join(matchesDir, key, "analysis-v2.zh.json"),
        readFileSync(join(matchesDir, "m0", "analysis-v2.zh.json")),
      );
    }
    const ledger = createLearningLedger(learningDir);
    if (migrating) {
      ledger.append([
        {
          v: 1,
          matchId: "m0",
          startTime: 999,
          win: true,
          createdAt: 2_000_000,
          promptVersion: 3,
          enemySpecs: [7],
          findings: [
            { category: "survival", severity: "high", eventTypes: ["death"] },
          ],
        },
      ]);
      writeFileSync(join(learningDir, "backfill-done.json"), "{}");
    }
    const svc = createLearningService({
      getSettings: () => ({ anthropicApiKey: null, wowDirectory: null }),
      matchesDir,
      learningDir,
      roundLobbies: () => refs,
      emit: () => {},
    });
    return { svc, ledger, refs, wins, matchesDir, learningDir };
  }
  it.each([false, true])(
    "backfills all six rounds from the lobby, including existing libraries (%s)",
    async (migrating) => {
      const { svc, ledger, wins } = setup(migrating);
      svc.init();
      await flush();
      const rows = ledger
        .read()
        .matches.sort((a, b) => a.startTime - b.startTime);
      expect(rows.map((r) => r.win)).toEqual(wins);
      expect(rows.map((r) => r.enemySpecs)).toEqual(
        wins.map((_, i) => [100 + i]),
      );
      expect(measureGroup(rows, "survival", [], null)).toMatchObject({
        windowMatches: 6,
        hits: 6,
        exampleMatchIds: ["m5", "m4", "m3"],
      });
      if (migrating) expect(rows[0].findings[0].eventTypes).toEqual(["death"]);
      svc.recordAnalysis({ matchId: "m2", findings: [], candidates: [] });
      expect(
        measureGroup(ledger.read().matches, "survival", [], null),
      ).toMatchObject({ windowMatches: 6, hits: 5 });
    },
  );
  it("catches up on sidecar completion without duplicating runs and resolves examples", async () => {
    const { svc, ledger, refs } = setup();
    const snapshot = new Map(refs);
    refs.clear();
    svc.init();
    await flush();
    expect(ledger.read().matches).toHaveLength(0);
    for (const [id, ref] of snapshot) refs.set(id, ref);
    svc.refreshRounds();
    await flush();
    expect(ledger.read().matches).toHaveLength(6);
    svc.refreshRounds();
    await flush();
    expect(ledger.read().totalLines).toBe(6);
    const rule = { evidence: ["m1", "m4", "not-a-round"] };
    writeFileSync(
      join(ledger.file, "..", "rules.json"),
      JSON.stringify({ schemaVersion: 1, rules: [rule] }),
    );
    expect((await svc.getRules())?.evidenceRounds).toEqual({
      m1: { lobbyId: "m0", index: 1 },
      m4: { lobbyId: "m0", index: 4 },
    });
  });
  it("does not certify unindexed lobbies, and keeps the newest successful run", async () => {
    const { svc, ledger, refs, matchesDir } = setup(true);
    const saved = new Map(refs);
    refs.clear();
    svc.init();
    await flush();
    for (const [k, r] of saved) refs.set(k, r);
    for (const [id, reason] of [
      "no-candidates",
      "bad-json",
      "no-client",
      "empty-reply",
    ].entries()) {
      writeFileSync(
        join(matchesDir, "m" + id, "analysis-v2.zh.json"),
        JSON.stringify({
          schemaVersion: 1,
          language: "zh",
          promptVersion: 7,
          createdAt: 3000000,
          result: { findings: [], fallbackReason: reason },
        }),
      );
    }
    svc.init();
    await flush();
    const rows = ledger.read().matches;
    expect(rows.map((m) => m.matchId).sort()).toEqual(["m0", "m3", "m4", "m5"]);
    expect(rows.find((m) => m.matchId === "m0")?.findings).toEqual([]);
  });
  it("retains the original roster only for round one if the legacy lobby has no roundStats", async () => {
    const { svc, ledger, matchesDir } = setup(true);
    writeFileSync(
      join(matchesDir, "m0", "meta.json"),
      JSON.stringify({
        id: "m0",
        kind: "shuffle",
        teams: [[], [{ specId: 65 }, { specId: 71 }]],
      }),
    );
    svc.init();
    await flush();
    const rows = ledger.read().matches;
    expect(rows.find((r) => r.matchId === "m0")?.enemySpecs).toEqual([65, 71]);
    expect(
      rows.filter((r) => r.matchId !== "m0").every((r) => !r.enemySpecs.length),
    ).toBe(true);
  });
  it("keeps the latest live zero-finding round pending until the sidecar arrives", async () => {
    const { svc, ledger, refs } = setup(true);
    const snapshot = new Map(refs);
    refs.clear();
    svc.recordAnalysis({ matchId: "m0", findings: [], candidates: [] });
    for (const [id, r] of snapshot) refs.set(id, r);
    svc.refreshRounds();
    await flush();
    expect(
      ledger.read().matches.find((r) => r.matchId === "m0")?.findings,
    ).toEqual([]);
  });
  it("only excludes a historical zero row proven to match a failed cache", async () => {
    const { svc, ledger, matchesDir, learningDir, refs } = setup(true);
    // Same sidecar IDs as an earlier run that included failed analyses.
    writeFileSync(
      join(learningDir, "rounds-backfilled.json"),
      JSON.stringify([...refs.keys()].sort()),
    );
    for (const id of ["m0", "m1", "m2"]) {
      ledger.append([
        {
          v: 1,
          matchId: id,
          startTime: 999,
          win: true,
          createdAt: 3000000,
          promptVersion: 3,
          enemySpecs: [],
          findings: [],
        },
      ]);
      writeFileSync(
        join(matchesDir, id, "analysis-v2.zh.json"),
        JSON.stringify({
          schemaVersion: 1,
          language: "zh",
          promptVersion: 3,
          createdAt: id === "m2" ? 3000001 : 3000000,
          result: { findings: [], fallbackReason: "bad-json" },
        }),
      );
    }
    svc.init();
    await flush();
    const rows = ledger.read().matches;
    expect(
      rows.find((r) => r.matchId === "m0")?.findings[0]?.eventTypes,
    ).toEqual(["death"]);
    expect(rows.some((r) => r.matchId === "m1")).toBe(false);
    expect(rows.some((r) => r.matchId === "m2")).toBe(true);
    ledger.compact();
    expect(ledger.read().matches).toEqual(rows);
  });
  it("recovers a newer valid slot even when a later failed slot is selected", async () => {
    const { svc, ledger, matchesDir } = setup(true);
    const entry = {
      promptVersion: 7,
      createdAt: 3000000,
      result: { findings: [], fallbackReason: "empty-reply" },
    };
    writeFileSync(
      join(matchesDir, "m0", "analysis-v2.zh.json"),
      JSON.stringify({
        schemaVersion: 2,
        language: "zh",
        lastSlotKey: "modelB",
        slots: {
          modelA: entry,
          modelB: {
            ...entry,
            createdAt: 4000000,
            result: { findings: [], fallbackReason: "no-client" },
          },
        },
      }),
    );
    svc.init();
    await flush();
    expect(
      ledger.read().matches.find((r) => r.matchId === "m0")?.findings,
    ).toEqual([]);
  });
  it("records live analyses once per round even with no per-round metadata", () => {
    const { svc, ledger, refs, wins } = setup();
    for (const matchId of refs.keys())
      svc.recordAnalysis({ matchId, findings: [], candidates: [] });
    expect(ledger.read().matches.map((m) => m.win)).toEqual(wins);
  });
});
