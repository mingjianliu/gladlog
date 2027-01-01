import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SELF_REVIEW_PROMPT_VERSION } from "@gladlog/analysis/src/analysis/selfReview";
import { expect, it, vi } from "vitest";

import type { ChatEvidence } from "../shared/chatProtocol";
import { translate } from "../shared/i18n";
import { PROMPT_VERSION } from "../shared/promptVersion";
import { CliExitError } from "./aiErrors";
import { createCoachChatService } from "./coachChat";
import { withAnalysisBlockInstruction } from "./coachChatAnalysis";
import { continueCliChat } from "./localAiBackends";
import { readMatchRecord, writeMatchAudit } from "./matchRecord";

function seedAnalysisCache(
  dir: string,
  matchId: string,
  opts?: {
    sessionId?: string;
    selfReview?: unknown;
    emptySession?: boolean;
    slotKey?: string;
  },
) {
  const slotKey = opts?.slotKey ?? "claudeCli:claude-sonnet-5";
  mkdirSync(join(dir, matchId), { recursive: true });
  writeFileSync(
    join(dir, matchId, "analysis-v2.zh.json"),
    JSON.stringify({
      schemaVersion: 2,
      language: "zh",
      lastSlotKey: slotKey,
      slots: {
        [slotKey]: {
          promptVersion: PROMPT_VERSION,
          createdAt: 1,
          result: {
            findings: [],
            dropped: 0,
            hadNarration: true,
            ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
            ...(opts?.emptySession ? { sessionId: "" } : {}),
            ...(opts?.selfReview ? { selfReview: opts.selfReview } : {}),
          },
        },
      },
    }),
  );
}

const settings = () => ({
  aiBackend: "claudeCli" as const,
  aiBackendCommand: null,
  language: "zh" as const,
});

it("门槛:API 后端 unsupported;无分析 session not-ready;有则 ready", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  const svc = createCoachChatService({
    getSettings: () => ({ ...settings(), aiBackend: "anthropic" as const }),
    matchesDir: dir,
  });
  expect((await svc.getState("m1")).status).toBe("unsupported");

  const svc2 = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
  });
  expect((await svc2.getState("m1")).status).toBe("not-ready");
  seedAnalysisCache(dir, "m1", { sessionId: "sid-a" });
  const st = await svc2.getState("m1");
  expect(st.status).toBe("ready");
  expect((st as { model: string }).model).toBe("claude-sonnet-5");
});

it("旧缓存无 sessionId → not-ready(重新分析才解锁)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1"); // no sessionId
  const svc = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
  });
  expect((await svc.getState("m1")).status).toBe("not-ready");
});

it("send:resume 成功,消息追加并落盘;重开服务能读回(续聊)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", { sessionId: "sid-a" });
  const chatRunner = vi.fn(async (_params?: unknown) => "教练回答");
  const svc = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
    chatRunner: chatRunner as never,
  });
  const r = await svc.send({ matchId: "m1", question: "问", lang: "zh" });
  expect(r).toEqual({ status: "ok", reply: "教练回答" });
  expect(chatRunner.mock.calls[0]![0]).toMatchObject({
    backend: "claudeCli",
    sessionId: "sid-a",
    question: withAnalysisBlockInstruction("问"),
    model: "claude-sonnet-5",
  });
  // Persisted to disk + read back by a fresh instance
  const svc2 = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
  });
  const st = (await svc2.getState("m1")) as { messages: unknown[] };
  expect(st.messages).toHaveLength(2);
});

// 真的错误转换和真的判断:只有命令行本身是假的(第 6 轮复审 #2)
it("续聊超时(agy 自己的时限到了),问题可能已经付过钱:报错,不让页面重新播种再问一次", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", {
    sessionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
    slotKey: "agy:gemini-4-carbon-high",
  });
  const ask = async (stderr: string) => {
    const run = vi.fn(async () => {
      throw new CliExitError("agy", 1, stderr);
    });
    const got = await createCoachChatService({
      getSettings: () => ({
        ...settings(),
        aiBackend: "agy" as const,
        aiBackendCommand: "/fake/agy",
      }),
      matchesDir: dir,
      chatRunner: (p) => continueCliChat({ ...p, run }),
    }).send({ matchId: "m1", question: "问", lang: "zh" });
    expect(run).toHaveBeenCalledOnce();
    return got;
  };
  const status = (s: string) => `AGY_ERROR: ${JSON.stringify({ status: s })}`;
  expect(await ask(status("DEADLINE_EXCEEDED"))).toEqual({
    status: "error",
    message: translate("zh", "errors.ai.agyTimeout"),
  });
  expect(await ask("no such conversation")).toEqual({ status: "need-reseed" });
  expect(await ask(status("NOT_FOUND"))).toEqual({ status: "need-reseed" });
});

it("send:resume 失败且无 seed → need-reseed;带 seed → 播种新 session 后重问", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", { sessionId: "sid-dead" });
  const chatRunner = vi
    .fn()
    .mockRejectedValueOnce(new Error("session not found"))
    .mockResolvedValue("自愈后的回答");
  // seedClient stub: captureSession seeds the session, yielding an answer plus
  // a new sessionId
  const seedClient = () => ({
    async *stream(params: { sessionIdHint?: string }) {
      yield { delta: "播种回答(含新问题的答案)" };
      yield { sessionId: params.sessionIdHint ?? "new-sid" };
    },
  });
  const svc = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
    chatRunner: chatRunner as never,
    seedClient: seedClient as never,
  });
  const r1 = await svc.send({ matchId: "m1", question: "问", lang: "zh" });
  expect(r1).toEqual({ status: "need-reseed" });
  const r2 = await svc.send({
    matchId: "m1",
    question: "问",
    lang: "zh",
    seed: { richContext: "CTX", spec: "Holy Paladin", findingsSummary: "F1" },
  });
  expect(r2.status).toBe("ok");
  // The thread's sessionId has been updated to the new id (self-heal)
  const st = (await svc.getState("m1")) as { messages: unknown[] };
  expect(st.messages).toHaveLength(2); // user + assistant (the need-reseed attempt is not persisted)
});

it("并发守卫:同场在飞时再 send 得 busy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", { sessionId: "sid-a" });
  let release!: () => void;
  const gate = new Promise<string>((r) => (release = () => r("慢回答")));
  const chatRunner = vi.fn(() => gate);
  const svc = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
    chatRunner: chatRunner as never,
  });
  const p1 = svc.send({ matchId: "m1", question: "a", lang: "zh" });
  const r2 = await svc.send({ matchId: "m1", question: "b", lang: "zh" });
  expect(r2.status).toBe("busy");
  release();
  await p1;
});

it("每 CLI 各一条线程:切后端显示各自历史", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", { sessionId: "sid-a" });
  const chatRunner = vi.fn(async () => "答");
  let backend: "claudeCli" | "agy" = "claudeCli";
  const svc = createCoachChatService({
    getSettings: () => ({ ...settings(), aiBackend: backend }),
    matchesDir: dir,
    chatRunner: chatRunner as never,
  });
  await svc.send({ matchId: "m1", question: "问", lang: "zh" });
  backend = "agy"; // agy has no analysis session → not-ready (and no thread either)
  expect((await svc.getState("m1")).status).toBe("not-ready");
  backend = "claudeCli";
  const st = (await svc.getState("m1")) as { messages: unknown[] };
  expect(st.messages).toHaveLength(2);
});

it("AI 自查开关是分析会话的身份:切换后分析面板显示未分析,问教练也不续接另一类的会话(codex 50-SR-01 #4)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  let selfReview = false;
  const svc = createCoachChatService({
    getSettings: () => ({ ...settings(), aiSelfReview: selfReview }),
    matchesDir: dir,
  });
  seedAnalysisCache(dir, "m1", { sessionId: "sid-plain" });
  expect((await svc.getState("m1")).status).toBe("ready");
  selfReview = true;
  expect((await svc.getState("m1")).status).toBe("not-ready");
  expect(await svc.send({ matchId: "m1", question: "q", lang: "zh" })).toEqual({
    status: "not-ready",
  });
  seedAnalysisCache(dir, "m1", {
    sessionId: "sid-reviewed",
    selfReview: { version: SELF_REVIEW_PROMPT_VERSION, status: "reviewed" },
  });
  expect((await svc.getState("m1")).status).toBe("ready");
  selfReview = false;
  expect((await svc.getState("m1")).status).toBe("not-ready");
});

it("自查成功但没抓到自查会话的结果:问教练可用,第一问不续接任何会话而是走重新播种(codex 50-SR-02 #3)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", {
    selfReview: { version: SELF_REVIEW_PROMPT_VERSION, status: "reviewed" },
  });
  const chatRunner = vi.fn();
  const seedClient = () => ({
    async *stream(params: { sessionIdHint?: string }) {
      yield { delta: "播种回答" };
      yield { sessionId: params.sessionIdHint ?? "new-sid" };
    },
  });
  const svc = createCoachChatService({
    getSettings: () => ({ ...settings(), aiSelfReview: true }),
    matchesDir: dir,
    chatRunner: chatRunner as never,
    seedClient: seedClient as never,
  });
  expect((await svc.getState("m1")).status).toBe("ready");
  expect(await svc.send({ matchId: "m1", question: "问", lang: "zh" })).toEqual(
    {
      status: "need-reseed",
    },
  );
  expect(chatRunner).not.toHaveBeenCalled();
  const r2 = await svc.send({
    matchId: "m1",
    question: "问",
    lang: "zh",
    seed: { richContext: "CTX", spec: "Holy Paladin", findingsSummary: "F1" },
  });
  expect(r2.status).toBe("ok");
  expect(chatRunner).not.toHaveBeenCalled();
  expect(
    ((await svc.getState("m1")) as { messages: unknown[] }).messages,
  ).toHaveLength(2);

  // 自查失败 / 没开自查的老结果没有会话:仍是 not-ready(既有规则不变)
  const dir2 = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir2, "m1", {
    selfReview: { version: SELF_REVIEW_PROMPT_VERSION, status: "failed" },
  });
  const svc2 = createCoachChatService({
    getSettings: () => ({ ...settings(), aiSelfReview: true }),
    matchesDir: dir2,
  });
  expect((await svc2.getState("m1")).status).toBe("not-ready");
});

it("存了空串会话的未自查 / 自查失败结果:仍是 not-ready(codex 50-SR-03 #3)", async () => {
  for (const [selfReview, on] of [
    [undefined, false],
    [{ version: SELF_REVIEW_PROMPT_VERSION, status: "failed" }, true],
  ] as const) {
    const dir = mkdtempSync(join(tmpdir(), "chat-"));
    seedAnalysisCache(dir, "m1", { emptySession: true, selfReview });
    const svc = createCoachChatService({
      getSettings: () => ({ ...settings(), aiSelfReview: on }),
      matchesDir: dir,
    });
    expect((await svc.getState("m1")).status).toBe("not-ready");
    expect(
      await svc.send({ matchId: "m1", question: "q", lang: "zh" }),
    ).toEqual({
      status: "not-ready",
    });
  }
});

it("send 带上发送时固定的语言;与 main 要写的线程语言不一致 → 拒绝,不写任何线程(codex B2#1)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", { sessionId: "sid-a" });
  const chatRunner = vi.fn(async () => "reply");
  const seedClient = vi.fn();
  let language: "zh" | "en" = "en";
  const svc = createCoachChatService({
    getSettings: () => ({ ...settings(), language }),
    matchesDir: dir,
    chatRunner: chatRunner as never,
    seedClient: seedClient as never,
  });
  // pinned zh at send time, settings now en: the en thread must not be seeded
  const r = await svc.send({
    matchId: "m1",
    question: "问",
    lang: "zh",
    seed: { richContext: "CTX", spec: "Holy Paladin", findingsSummary: "F1" },
  });
  expect(r).toEqual({ status: "lang-mismatch" });
  expect(seedClient).not.toHaveBeenCalled();
  expect(chatRunner).not.toHaveBeenCalled();
  expect(existsSync(join(dir, "m1", "coachChat.en.json"))).toBe(false);
  // missing language is refused too
  expect(
    await (svc.send as (i: unknown) => Promise<unknown>)({
      matchId: "m1",
      question: "q",
    }),
  ).toEqual({ status: "lang-mismatch" });
  language = "zh";
  expect(
    (await svc.send({ matchId: "m1", question: "问", lang: "zh" })).status,
  ).toBe("ok");
});

it("当前语言没有线程、另一种语言有:getState 把它作为只读历史带语言返回(codex A#5 / B2#6)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", { sessionId: "sid-a" });
  const zh = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
    chatRunner: (async () => "中文回答") as never,
  });
  await zh.send({ matchId: "m1", question: "问", lang: "zh" });
  // en: no en analysis session, no en thread → not-ready, carrying the zh history
  const en = createCoachChatService({
    getSettings: () => ({ ...settings(), language: "en" as const }),
    matchesDir: dir,
  });
  const st = await en.getState("m1");
  expect(st.status).toBe("not-ready");
  expect((st as { history?: unknown }).history).toEqual({
    contentLang: "zh",
    model: "claude-sonnet-5",
    messages: [
      expect.objectContaining({ role: "user", content: "问" }),
      expect.objectContaining({ role: "assistant", content: "中文回答" }),
    ],
  });
  // zh itself: its own thread, no history field
  const zhSt = await zh.getState("m1");
  expect(zhSt.status).toBe("ready");
  expect((zhSt as { history?: unknown }).history).toBeUndefined();
});

const evidence: ChatEvidence = {
  events: [{ id: "death:a:30", type: "death", t: "30", unitNames: ["Me-R"] }],
  unitNames: ["Me-R", "Mate-R"],
  durationS: 120,
};
const withBlock = (answer: string, steps: unknown) =>
  `${answer}\n\n<analysis-steps>${JSON.stringify(steps)}</analysis-steps>`;

it("每场记录(#262):答完一轮追加一条 turn,带分析步骤和核对过的引用;界面和线程只留正文", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", { sessionId: "sid-a" });
  const chatRunner = vi.fn(async (_params?: unknown) =>
    withBlock("重叠了 2 秒。", [
      {
        text: "对照两个减伤的生效区间",
        evidence: [
          { event: "death:a:30" },
          { event: "made-up" },
          { unit: "Mate-R", from: 28, to: 30 },
        ],
      },
    ]),
  );
  const svc = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
    chatRunner: chatRunner as never,
  });
  const r = await svc.send({
    matchId: "m1",
    question: "这波减伤重叠了多久?",
    lang: "zh",
    evidence,
  });
  expect(r).toEqual({ status: "ok", reply: "重叠了 2 秒。" });
  const st = (await svc.getState("m1")) as {
    messages: Array<{ role: string; content: string }>;
  };
  expect(st.messages.map((m) => m.content)).toEqual([
    "这波减伤重叠了多久?",
    "重叠了 2 秒。",
  ]);
  const rec = readMatchRecord(dir, "m1")!;
  expect(rec.turns).toHaveLength(1);
  expect(rec.turns[0]).toMatchObject({
    backend: "claudeCli",
    model: "claude-sonnet-5",
    question: "这波减伤重叠了多久?",
    answer: "重叠了 2 秒。",
    analysis: [
      {
        text: "对照两个减伤的生效区间",
        evidenceRefs: [
          { kind: "event", eventId: "death:a:30" },
          { kind: "hpRange", unit: "Mate-R", startS: 28, endS: 30 },
        ],
      },
    ],
  });
  expect(rec.turns[0]!.turnId).toMatch(/^[0-9a-f-]{36}$/);
  expect(typeof rec.turns[0]!.askedAt).toBe("number");
});

it("每场记录(#262):模型没给块或块写坏,回答照存、analysis 为空,这一轮不失败", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", { sessionId: "sid-a" });
  const chatRunner = vi
    .fn()
    .mockResolvedValueOnce("没有块的回答")
    .mockResolvedValueOnce(
      "坏块的回答\n<analysis-steps>[{oops</analysis-steps>",
    );
  const svc = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
    chatRunner: chatRunner as never,
  });
  expect(
    await svc.send({ matchId: "m1", question: "一", lang: "zh", evidence }),
  ).toEqual({ status: "ok", reply: "没有块的回答" });
  expect(
    await svc.send({ matchId: "m1", question: "二", lang: "zh", evidence }),
  ).toEqual({ status: "ok", reply: "坏块的回答" });
  const rec = readMatchRecord(dir, "m1")!;
  expect(rec.turns.map((t) => [t.question, t.answer, t.analysis])).toEqual([
    ["一", "没有块的回答", []],
    ["二", "坏块的回答", []],
  ]);
  expect(rec.turns[0]!.turnId).not.toBe(rec.turns[1]!.turnId);
});

it("每场记录(#262):失败或停止的一轮不追加;重新审计只换页首,问答原样", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", { sessionId: "sid-a" });
  const chatRunner = vi
    .fn()
    .mockResolvedValueOnce(withBlock("答", []))
    .mockRejectedValueOnce(new Error("session not found"));
  const svc = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
    chatRunner: chatRunner as never,
  });
  await svc.send({ matchId: "m1", question: "一", lang: "zh", evidence });
  expect(
    await svc.send({ matchId: "m1", question: "二", lang: "zh", evidence }),
  ).toEqual({ status: "need-reseed" });
  const turns = readMatchRecord(dir, "m1")!.turns;
  expect(turns).toHaveLength(1);
  writeMatchAudit(dir, "m1", {
    auditedAt: 7,
    backend: "codex",
    model: "y",
    findings: [],
  });
  expect(readMatchRecord(dir, "m1")!.turns).toEqual(turns);
});

it("每场记录(#262):播种新 session 时把事件菜单和块指令一起发出去", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", {
    emptySession: true,
    selfReview: {
      version: SELF_REVIEW_PROMPT_VERSION,
      status: "reviewed",
    },
  });
  let sent = "";
  const seedClient = () => ({
    async *stream(params: {
      sessionIdHint?: string;
      messages: Array<{ content: string }>;
    }) {
      sent = params.messages[0]!.content;
      yield {
        delta: withBlock("播种回答", [
          { text: "s", evidence: [{ event: "death:a:30" }] },
        ]),
      };
      yield { sessionId: params.sessionIdHint ?? "new-sid" };
    },
  });
  const svc = createCoachChatService({
    getSettings: () => ({ ...settings(), aiSelfReview: true }),
    matchesDir: dir,
    seedClient: seedClient as never,
  });
  const r = await svc.send({
    matchId: "m1",
    question: "问",
    lang: "zh",
    seed: { richContext: "CTX", spec: "Holy Paladin", findingsSummary: "F1" },
    evidence,
  });
  expect(r).toEqual({ status: "ok", reply: "播种回答" });
  expect(sent).toContain("  - id=death:a:30 type=death t=30s units=Me-R");
  expect(sent).toContain(withAnalysisBlockInstruction("问"));
  expect(readMatchRecord(dir, "m1")!.turns[0]!.analysis).toEqual([
    { text: "s", evidenceRefs: [{ kind: "event", eventId: "death:a:30" }] },
  ]);
});

it("每场记录(#262):问题不是文字(IPC 不带类型)→ 拒绝,不调后端,不写线程和记录", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-"));
  seedAnalysisCache(dir, "m1", { sessionId: "sid-a" });
  const chatRunner = vi.fn(async (_params?: unknown) => "答");
  const svc = createCoachChatService({
    getSettings: settings,
    matchesDir: dir,
    chatRunner: chatRunner as never,
  });
  await svc.send({ matchId: "m1", question: "一", lang: "zh", evidence });
  const r = await svc.send({
    matchId: "m1",
    question: 7 as unknown as string,
    lang: "zh",
    evidence,
  });
  expect(r.status).toBe("error");
  expect(chatRunner).toHaveBeenCalledTimes(1);
  expect(readMatchRecord(dir, "m1")!.turns.map((t) => t.question)).toEqual([
    "一",
  ]);
});

// 第 5 单第 3 轮复审 #4:盘上存的模型名会进命令行
it.each(["--help", "claude-retired-1"])(
  "存着的模型名不在列表里(%s):不拿它续聊,用当前设置的模型开新会话,聊天记录还在",
  async (model) => {
    const dir = mkdtempSync(join(tmpdir(), "chat-"));
    mkdirSync(join(dir, "m1"), { recursive: true });
    const old = [{ role: "user", content: "早先问的", at: 1 }];
    writeFileSync(
      join(dir, "m1", "coachChat.zh.json"),
      JSON.stringify({
        version: 1,
        threads: { claudeCli: { sessionId: "sid-a", model, messages: old } },
      }),
    );
    const chatRunner = vi.fn();
    const asked: Array<{ model: string; prompt: string }> = [];
    const svc = createCoachChatService({
      getSettings: settings,
      matchesDir: dir,
      chatRunner: chatRunner as never,
      seedClient: () => ({
        async *stream(p) {
          asked.push({ model: p.model, prompt: p.messages[0]!.content });
          yield { delta: "答", sessionId: "sid-b" };
        },
      }),
    });
    const q = { matchId: "m1", question: "问", lang: "zh" as const };
    expect(await svc.send(q)).toEqual({ status: "need-reseed" });
    const seed = { spec: "x", findingsSummary: "f", richContext: "c" };
    expect(await svc.send({ ...q, seed })).toMatchObject({ status: "ok" });
    expect(chatRunner).not.toHaveBeenCalled();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.model).toBe("claude-opus-5-5");
    expect(asked[0]!.prompt).toContain("早先问的");
    expect(await svc.getState("m1")).toMatchObject({
      model: "claude-opus-5-5",
      messages: [{ content: "早先问的" }, {}, {}],
    });
  },
);
