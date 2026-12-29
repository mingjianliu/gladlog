import { describe, expect, it } from "vitest";

import { zeroFindingText } from "../src/renderer/src/report/derive/zeroFindingText";
import type { AnalysisFallbackReason } from "../src/shared/analysisFallback";

const STALE = "未生成解说(旧版本缓存),点「重新分析」重新生成。";

describe("zeroFindingText:0 条 findings 时面板说的那句话,每种原因各一句", () => {
  it("empty-reply(模型跑过、回了空数组)有自己的话:说分析跑过、没有值得写的、时间线与统计还在 —— 不是旧缓存那句", () => {
    const text = zeroFindingText({ dropped: 0, fallbackReason: "empty-reply" });
    expect(text).toBe(
      "分析已完成:模型看过本场的候选事件,没有哪一件值得写成教练意见 —— 时间线与各项统计照常可看。",
    );
    expect(text).not.toBe(STALE);
    expect(text).not.toMatch(/旧版本|缓存|重新分析/);
  });

  it("没有原因、审计也没丢东西的结果仍是旧版本缓存那句(什么算旧缓存没有变)", () => {
    expect(zeroFindingText({ dropped: 0 })).toBe(STALE);
  });

  it("其余三种原因与审计全丢各自的话不变,五句互不相同", () => {
    const reasons: AnalysisFallbackReason[] = [
      "no-candidates",
      "no-client",
      "bad-json",
      "empty-reply",
    ];
    const texts = reasons.map((fallbackReason) =>
      zeroFindingText({ dropped: 0, fallbackReason }),
    );
    expect(texts[0]).toBe("本场没有符合条件的候选事件,不硬编教练意见。");
    expect(texts[1]).toBe(
      "未配置 AI(设置里填 API key 或本地 CLI 后端),仅展示确定性事件。",
    );
    expect(texts[2]).toBe(
      "模型返回格式异常,已回退为确定性展示 —— 可点「重新分析」再试。",
    );
    const dropped = zeroFindingText({ dropped: 3 });
    expect(dropped).toBe(
      "模型输出了 3 条,但全部未通过审计(裸数字/编造事件/因果断言)被丢弃 —— 可点「重新分析」再试。",
    );
    expect(new Set([...texts, dropped, STALE]).size).toBe(6);
    // an audit drop is said first, whatever the reason beside it
    expect(zeroFindingText({ dropped: 2, fallbackReason: "empty-reply" })).toBe(
      zeroFindingText({ dropped: 2 }),
    );
  });
});

describe("空菜单那句只说没有候选,不评价这一场(评审 D1,2026-12-28)", () => {
  // An empty menu proves only that no event qualified. The sentence used to
  // add "no one on your team died, no obvious problem with resource use —
  // that's good news" when no teammate had died: a verdict on the whole match
  // that an empty menu cannot carry (a unit at low HP with no reference row
  // makes no candidate either).
  const r = { dropped: 0, fallbackReason: "no-candidates" as const };
  it("中英都只说没有符合条件的候选事件", () => {
    expect(zeroFindingText(r, "zh")).toBe(
      "本场没有符合条件的候选事件,不硬编教练意见。",
    );
    expect(zeroFindingText(r, "en")).toBe(
      "No event in this match qualified for coaching, so no coaching advice is forced.",
    );
  });
  it("其余原因仍各说各的:英文六句互不相同,空菜单那句不和任何一句相同", () => {
    const en = [
      { dropped: 3 },
      r,
      { dropped: 0, fallbackReason: "no-client" as const },
      { dropped: 0, fallbackReason: "bad-json" as const },
      { dropped: 0, fallbackReason: "empty-reply" as const },
      { dropped: 0 },
    ].map((x) => zeroFindingText(x, "en"));
    expect(new Set(en).size).toBe(6);
    expect(en[0]).toMatch(/failed the audit/);
    expect(en[2]).toMatch(/No AI is set up/);
    // each reason keeps its own sentence: two of them swapped must fail
    // (codex d1-r1)
    expect(en[3]).toBe(
      'The model\'s reply was malformed, so the deterministic view is shown instead — click "Re-analyze" to try again.',
    );
    expect(en[4]).toBe(
      "Analysis complete: the model went through this match's candidate events and found none worth turning into coaching advice — the timeline and stats are all still here.",
    );
    expect(en[5]).toBe(
      'No commentary was generated (cache from an older version); click "Re-analyze" to generate it.',
    );
  });
  it("不说无人阵亡、资源没问题、好事", () => {
    expect(zeroFindingText(r, "zh")).not.toMatch(
      /无人阵亡|无明显问题|好事|无可指摘/,
    );
    expect(zeroFindingText(r, "en")).not.toMatch(
      /died|good news|nothing to fault|no obvious problem/i,
    );
  });
});
