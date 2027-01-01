import type { CandidateEvent } from "@gladlog/analysis";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";

import type { SentPayload } from "../../test/support/sentPayload";
import { createAnalysisService } from "./analysis";

// 未核对的模型文字不出主进程(用户裁决 2026-12-30):假模型的每次回答都埋一个
// 标记,走五条路,完成之前的全部事件和 getState 返回里都不能有它。

const MARK = "ZZ-UNCHECKED-ZZ";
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
const finding = (explanation: string) => ({
  eventIds: ["death:a:30"],
  title: `Review ${MARK}`,
  severity: "med",
  category: "survival",
  explanation,
});
const GOOD = JSON.stringify([finding(`At {{t}}s you were low ${MARK}.`)]);
// the audit drops the middle sentence, so one sentence is sent for repair
const NEEDS_FIX = JSON.stringify([
  finding(
    `At {{t}}s you were low. You died because you lost the trade ${MARK}. Check your positioning.`,
  ),
]);
const FIXED = JSON.stringify({ sentence: `Review the trade ${MARK}.` });
const REVIEW = JSON.stringify({
  findings: [finding(`At 30s you were low ${MARK}.`)],
  changes: [],
});

type Reply = string | { hang: string };

/** Runs the replies in order, reading getState at every chunk — the moments a
 * panel can mount and ask. */
async function runWith(
  replies: Reply[],
  o: { selfReview?: boolean; cancelAt?: number } = {},
) {
  const emitted: Array<{ ch: string; p: SentPayload }> = [];
  const states: Array<Awaited<ReturnType<typeof s.getState>>> = [];
  let call = 0;
  const s = createAnalysisService({
    getSettings: () => ({
      anthropicApiKey: "k",
      wowDirectory: null,
      aiSelfReview: o.selfReview,
    }),
    matchesDir: mkdtempSync(join(tmpdir(), "gl-stage-")),
    clientFactory: () => ({
      async *stream() {
        const reply = replies[call++]!;
        const text = typeof reply === "string" ? reply : reply.hang;
        for (let i = 0; i < text.length; i += 40) {
          yield { delta: text.slice(i, i + 40) };
          states.push(await s.getState("m1"));
        }
        if (typeof reply !== "string") {
          await s.cancel("m1");
          yield { delta: MARK };
        }
      },
    }),
    emit: (ch, p) => emitted.push({ ch, p: p as SentPayload }),
  });
  await s.run(input);
  const doneAt = emitted.findIndex((e) => e.ch === "gladlog:analysis:done");
  return {
    calls: () => call,
    states,
    before: doneAt < 0 ? emitted : emitted.slice(0, doneAt),
    done: doneAt < 0 ? null : emitted[doneAt]!.p,
    after: await s.getState("m1"),
  };
}

const step = (stage: string, attempt = 1) => ({
  ch: "gladlog:analysis:stage",
  p: { matchId: "m1", stage, attempt },
});

// what a cancel says to an open panel: which match, nothing else
const cancelled = { ch: "gladlog:analysis:cancelled", p: { matchId: "m1" } };

const PATHS: Array<{
  name: string;
  replies: Reply[];
  selfReview?: boolean;
  events: unknown[];
  done: boolean;
}> = [
  { name: "正常", replies: [GOOD], events: [step("writing")], done: true },
  {
    name: "格式错重来",
    replies: [`not json ${MARK}`, GOOD],
    events: [step("writing"), step("writing", 2)],
    done: true,
  },
  {
    name: "单句修正",
    replies: [NEEDS_FIX, FIXED],
    events: [step("writing"), step("fixing")],
    done: true,
  },
  {
    name: "重来 + 单句修正 + 自查",
    replies: [`not json ${MARK}`, NEEDS_FIX, FIXED, REVIEW],
    selfReview: true,
    events: [
      step("writing"),
      step("writing", 2),
      step("fixing"),
      step("reviewing"),
    ],
    done: true,
  },
  {
    name: "自查",
    replies: [GOOD, REVIEW],
    selfReview: true,
    events: [step("writing"), step("reviewing")],
    done: true,
  },
  {
    name: "中途取消",
    replies: [{ hang: GOOD }],
    events: [step("writing"), cancelled],
    done: false,
  },
  {
    name: "自查中途取消",
    replies: [GOOD, { hang: REVIEW }],
    selfReview: true,
    events: [step("writing"), step("reviewing"), cancelled],
    done: false,
  },
];

describe("AI 分析的进度事件:只有步骤,没有未核对的文字", () => {
  it.each(PATHS)("$name", async ({ replies, selfReview, events, done }) => {
    const r = await runWith(replies, { selfReview });
    expect(r.calls()).toBe(replies.length);
    // the exact payloads: a field nobody agreed on fails here too
    expect(r.before).toEqual(events);
    expect(r.states.length).toBeGreaterThan(replies.length);
    for (const st of r.states) {
      expect(JSON.stringify(st)).not.toContain(MARK);
      expect(st.running).toBe(true);
      expect(Object.keys(st.runningMeta!).sort()).toEqual([
        "backend",
        "model",
        "since",
        "steps",
      ]);
    }
    expect(r.after.running).toBe(false);
    expect(r.after.runningMeta).toBeNull();
    if (done) {
      // the marker does travel once the audit is through: the check can see it
      expect(JSON.stringify(r.done)).toContain(MARK);
    } else {
      expect(r.done).toBeNull();
      expect(r.after.cached).toBeNull();
    }
  });

  it("切走再回来:getState 给出已走过的步骤,和事件累起来的一样", async () => {
    const r = await runWith([`not json ${MARK}`, NEEDS_FIX, FIXED, REVIEW], {
      selfReview: true,
    });
    const seen = [
      ...new Set(r.states.map((s) => JSON.stringify(s.runningMeta!.steps))),
    ].map((s) => JSON.parse(s));
    const w2 = { stage: "writing", attempt: 2 };
    const fix = { stage: "fixing", attempt: 1 };
    expect(seen).toEqual([
      [{ stage: "writing", attempt: 1 }],
      [w2],
      [w2, fix],
      [w2, fix, { stage: "reviewing", attempt: 1 }],
    ]);
  });
});
