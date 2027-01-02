// Pre-warm deepDive in the collect phase (see analysis.test.ts).
import "@gladlog/analysis/src/analysis/deepDive";

import type { CandidateEvent } from "@gladlog/analysis";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";

import type { AiBackend } from "../shared/aiModels";
import { PROMPT_VERSION } from "../shared/promptVersion";
import { createAnalysisService } from "./analysis";
import { appendMatchTurn, readMatchRecord } from "./matchRecord";

const candidates: CandidateEvent[] = [
  {
    id: "death:a:30",
    type: "death",
    t: 30,
    unitNames: ["Me-R"],
    facts: { t: "30", unit: "Me-R" },
  },
];
const input = {
  matchId: "m1",
  candidates,
  richContext: "ctx",
  spec: "Discipline Priest",
};
const reply = (title: string) =>
  JSON.stringify([
    {
      eventIds: ["death:a:30"],
      severity: "high",
      category: "survival",
      title,
      explanation: "You died at {{t}}s.",
    },
  ]);

/** A service on a real directory whose next model reply (or failure) and API
 * key the test sets between runs. */
function harness() {
  const dir = mkdtempSync(join(tmpdir(), "gl-record-"));
  const state: {
    text: string;
    fail: boolean;
    key: string | null;
    language: "zh" | "en";
    /** Runs when the stream has handed out its last piece. */
    afterStream: (() => void) | null;
  } = {
    text: "[]",
    fail: false,
    key: "k",
    language: "zh",
    afterStream: null,
  };
  const emitted: Array<{ ch: string; p: unknown }> = [];
  const s = createAnalysisService({
    getSettings: () => ({
      anthropicApiKey: state.key,
      wowDirectory: null,
      language: state.language,
    }),
    clientFactory: () => ({
      async *stream() {
        if (state.fail) throw new Error("backend down");
        yield { delta: state.text };
        state.afterStream?.();
      },
    }),
    matchesDir: dir,
    emit: (ch, p) => emitted.push({ ch, p }),
  });
  return { s, dir, state, emitted };
}

describe("每场记录的页首(#262)", () => {
  it("成功的审计写进页首:时间、后端、模型、最终展示的 findings", async () => {
    const h = harness();
    h.state.text = reply("Death");
    const t0 = Date.now();
    await h.s.run(input);
    const rec = readMatchRecord(h.dir, "m1")!;
    expect(rec.schemaVersion).toBe(1);
    expect(rec.matchId).toBe("m1");
    expect(rec.audit!.backend).toBe("anthropic");
    expect(typeof rec.audit!.model).toBe("string");
    expect(rec.audit!.auditedAt).toBeGreaterThanOrEqual(t0);
    expect(rec.audit!.findings).toEqual([
      {
        eventIds: ["death:a:30"],
        severity: "high",
        category: "survival",
        title: "Death",
        explanation: "You died at 30s.",
      },
    ]);
    expect(rec.audit!.fallbackReason).toBeUndefined();
    expect(rec.turns).toEqual([]);
  });

  it("换模型再跑成功:覆盖页首;已有问答原样", async () => {
    const h = harness();
    h.state.text = reply("First");
    await h.s.run(input);
    appendMatchTurn(h.dir, "m1", {
      turnId: "t1",
      askedAt: 1,
      backend: "claudeCli",
      model: "m",
      question: "问",
      answer: "答",
    });
    const turns = readMatchRecord(h.dir, "m1")!.turns;
    h.state.text = reply("Second");
    await h.s.run({
      ...input,
      backendOverride: { backend: "deepseek" as AiBackend, model: "deepseek-chat" },
    });
    const rec = readMatchRecord(h.dir, "m1")!;
    // deepseek has no key here -> no client -> a fallback, not a report
    expect(rec.audit!.findings[0]!.title).toBe("First");
    h.state.text = reply("Third");
    await h.s.run({
      ...input,
      backendOverride: { backend: "anthropic", model: "claude-opus-4-8" },
    });
    const rec2 = readMatchRecord(h.dir, "m1")!;
    expect(rec2.audit).toMatchObject({
      backend: "anthropic",
      model: "claude-opus-4-8",
    });
    expect(rec2.audit!.findings[0]!.title).toBe("Third");
    expect(rec2.turns).toEqual(turns);
  });

  it("失败不动页首:回复不是 JSON、没有可用的 AI、后端报错", async () => {
    const h = harness();
    h.state.text = reply("Kept");
    await h.s.run(input);
    const before = readMatchRecord(h.dir, "m1");

    h.state.text = "not json at all";
    await h.s.run(input);
    expect(readMatchRecord(h.dir, "m1")).toEqual(before);

    h.state.key = null;
    await h.s.run(input);
    expect(readMatchRecord(h.dir, "m1")).toEqual(before);

    h.state.key = "k";
    h.state.fail = true;
    await h.s.run(input);
    expect(h.emitted.some((e) => e.ch === "gladlog:analysis:error")).toBe(true);
    expect(readMatchRecord(h.dir, "m1")).toEqual(before);
  });

  it("从没成功过:失败不建记录", async () => {
    const h = harness();
    h.state.text = "not json at all";
    await h.s.run(input);
    expect(readMatchRecord(h.dir, "m1")).toBeNull();
  });

  it("空报告带着原因进页首:模型答了空数组 / 这一局没什么可讲", async () => {
    const h = harness();
    h.state.text = "[]";
    await h.s.run(input);
    expect(readMatchRecord(h.dir, "m1")!.audit).toMatchObject({
      findings: [],
      fallbackReason: "empty-reply",
    });
    await h.s.run({ ...input, matchId: "m2", candidates: [] });
    expect(readMatchRecord(h.dir, "m2")!.audit).toMatchObject({
      findings: [],
      fallbackReason: "no-candidates",
    });
  });

  it("深挖改了展示的 findings:页首跟着更新,审计时间不变", async () => {
    const h = harness();
    h.state.text = reply("Death");
    await h.s.run(input);
    const first = readMatchRecord(h.dir, "m1")!.audit!;
    const pack = {
      findingIndex: 0,
      anchorFrom: 0,
      anchorTo: 30,
      items: [
        {
          key: "p1",
          kind: "cc" as const,
          t: 28,
          label: "Fear → Healer(4.0s)",
          unitNames: ["Healer-R"],
          facts: { t: "28", spell: "Fear", duration: "4.0" },
        },
      ],
      facts: { "p1.t": "28", "p1.spell": "Fear", "p1.duration": "4.0" },
    };
    h.state.text = JSON.stringify([
      {
        findingIndex: 0,
        deepDive: "At {{p1.t}}s the healer ate {{p1.spell}}. Swap earlier.",
        citedKeys: ["p1"],
      },
    ]);
    await h.s.deepen({
      contentLang: "zh" as const,
      matchId: "m1",
      findings: first.findings,
      packs: [pack] as never,
      spec: "Discipline Priest",
    });
    const deepened = readMatchRecord(h.dir, "m1")!.audit!;
    expect(deepened.findings[0]!.deepDive!.text).toContain(
      "At 28s the healer ate Fear",
    );
    expect(deepened.auditedAt).toBe(first.auditedAt);
    expect(deepened.backend).toBe(first.backend);
  });

  it("跑完之前被取消的分析不进页首(取消时机逐个微任务试)", async () => {
    // The gap that matters is a few microtasks wide: after the stream's
    // last generation check, before run() reaches finish(). Try every depth.
    // A cancel that lands before finish() emitted `done` cancelled the run;
    // one that lands after it cancelled nothing.
    let cancelledBeforeDone = 0;
    let completedBeforeCancel = 0;
    for (let depth = 0; depth <= 8; depth++) {
      const h = harness();
      h.state.text = reply("Kept");
      await h.s.run(input);
      const before = readMatchRecord(h.dir, "m1");
      h.emitted.length = 0;
      h.state.text = reply("Cancelled");
      h.state.afterStream = () => {
        let p = Promise.resolve();
        for (let i = 0; i < depth; i++) p = p.then(() => {});
        void p.then(() => {
          h.emitted.push({ ch: "test:cancel", p: null });
          return h.s.cancel("m1");
        });
      };
      await h.s.run(input);
      await new Promise((r) => setTimeout(r, 0));
      const order = h.emitted.map((e) => e.ch);
      const done = order.indexOf("gladlog:analysis:done");
      const cancel = order.indexOf("test:cancel");
      expect(cancel).toBeGreaterThanOrEqual(0);
      const record = readMatchRecord(h.dir, "m1");
      if (done !== -1) {
        expect(done, `depth ${depth}`).toBeLessThan(cancel);
        expect(record?.audit?.findings[0]?.title).toBe("Cancelled");
        completedBeforeCancel++;
      } else {
        expect(record, `depth ${depth}`).toEqual(before);
        cancelledBeforeDone++;
      }
    }
    // Exercise both sides of the final generation check. A cancelled
    // generation must neither emit done nor overwrite the prior record.
    expect(cancelledBeforeDone).toBeGreaterThan(0);
    expect(completedBeforeCancel).toBeGreaterThan(0);
  });

  it("深挖旧语言的槽:页首已是另一种语言的新报告(同模型、同 findings)就不动", async () => {
    const h = harness();
    const pack = {
      findingIndex: 0,
      anchorFrom: 0,
      anchorTo: 30,
      items: [
        {
          key: "p1",
          kind: "cc" as const,
          t: 28,
          label: "Fear → Healer(4.0s)",
          unitNames: ["Healer-R"],
          facts: { t: "28", spell: "Fear", duration: "4.0" },
        },
      ],
      facts: { "p1.t": "28", "p1.spell": "Fear", "p1.duration": "4.0" },
    };
    h.state.language = "en";
    h.state.text = reply("Death");
    await h.s.run(input);
    const en = readMatchRecord(h.dir, "m1")!.audit!;
    await new Promise((r) => setTimeout(r, 5));
    h.state.language = "zh";
    await h.s.run(input);
    const zh = readMatchRecord(h.dir, "m1")!.audit!;
    expect(zh.auditedAt).toBeGreaterThan(en.auditedAt);
    expect(zh.findings).toEqual(en.findings);

    h.state.language = "en";
    h.state.text = JSON.stringify([
      {
        findingIndex: 0,
        deepDive: "At {{p1.t}}s the healer ate {{p1.spell}}. Swap earlier.",
        citedKeys: ["p1"],
      },
    ]);
    h.emitted.length = 0;
    await h.s.deepen({
      contentLang: "en" as const,
      matchId: "m1",
      findings: en.findings,
      packs: [pack] as never,
      spec: "Discipline Priest",
    });
    // the English slot was deepened...
    const done = h.emitted
      .filter((e) => e.ch === "gladlog:analysis:done")
      .pop()!;
    expect((done.p as { result: { deepened?: boolean } }).result.deepened).toBe(
      true,
    );
    // ...and the head, the Chinese report, is as it was
    expect(readMatchRecord(h.dir, "m1")!.audit).toEqual(zh);
  });

  it("页首连同被引用事件当时的事实一起存,以后重算改不到它", async () => {
    const h = harness();
    h.state.text = reply("t");
    await h.s.run({
      ...input,
      candidates: [
        ...candidates,
        { ...candidates[0]!, id: "death:b:40", facts: { t: "40" } },
      ],
    });
    const { audit } = readMatchRecord(h.dir, "m1")!;
    expect(audit!.cited).toEqual([
      {
        id: "death:a:30",
        type: "death",
        t: "30",
        unitNames: ["Me-R"],
        facts: { t: "30", unit: "Me-R" },
      },
    ]);
    expect(audit!.promptVersion).toBe(PROMPT_VERSION);
  });
});
