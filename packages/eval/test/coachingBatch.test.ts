import { buildFindingsPrompt } from "@gladlog/analysis";
import { evidenceNotes } from "@gladlog/analysis/src/analysis/coachingBatches";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { describe, expect, it } from "vitest";

import {
  acceptedSnapshot,
  digest,
  reviewPassed,
  stagePrompt,
  verifyReceipt,
} from "../src/ab/coachingBatch";
import { menuOf } from "../src/ab/menuOf";

const kick: CandidateEvent = {
  id: "kick:1",
  type: "kick-eaten",
  t: 78.2,
  unitNames: ["Mage", "Enemy"],
  facts: { t: "78.2", ourBurst: "Avenging Wrath" },
};
const id = "kick-ownership";
describe("逐批验收教练证据", () => {
  it("冻结输入与产品直接开启同一批次逐字一致，多个命中只加一次说明", () => {
    const rows = [kick, { ...kick, id: "kick:2" }];
    const before = buildFindingsPrompt(rows, "CTX", "Fire Mage");
    const r = stagePrompt(before, id);
    expect(before).not.toContain("is team context");
    expect(r.events).toEqual(["kick:1", "kick:2"]);
    expect(r.treatment).toEqual(
      buildFindingsPrompt(rows, "CTX", "Fire Mage", [id]),
    );
    expect(r.treatment.split("is team context")).toHaveLength(2);
    expect(menuOf(r.treatment)).toEqual(menuOf(before));
    expect(() => stagePrompt(r.treatment, id)).toThrow(/already/);
  });
  it("空菜单、仅敌方爆发或不同事件类型不改字节", () => {
    for (const rows of [
      [],
      [{ ...kick, facts: { enemyBurst: "Avatar" } }],
      [{ ...kick, type: "death" }],
    ]) {
      const before = buildFindingsPrompt(rows, "CTX", "Fire Mage");
      expect(stagePrompt(before, id)).toMatchObject({
        bytes: 0,
        treatment: before,
        events: [],
      });
    }
  });
  it("拒绝未知批次、重复配置、重复事件与损坏的菜单", () => {
    const prompt = buildFindingsPrompt([kick], "CTX", "Fire Mage");
    for (const bad of ["nope", "constructor", "__proto__"])
      expect(() => stagePrompt(prompt, bad)).toThrow();
    expect(() => evidenceNotes([], [id, id])).toThrow();
    for (const bad of [
      prompt + prompt,
      prompt.replace(" facts={", " facts=?"),
      buildFindingsPrompt([kick, kick], "CTX", "Fire Mage"),
    ])
      expect(() => stagePrompt(bad, id)).toThrow();
  });
});
it("响应绑定输入、原文、模型和运行配置，同局换组也拒绝", () => {
  const receipt = {
    promptHash: digest("before"),
    responseHash: digest("raw"),
    model: "test",
    harness: "medium",
  };
  expect(verifyReceipt(receipt, digest("before"), "raw")).toBe(
    JSON.stringify(["test", "medium"]),
  );
  expect(() => verifyReceipt(receipt, digest("after"), "raw")).toThrow();
  expect(() => verifyReceipt(receipt, digest("before"), "edited")).toThrow();
});
it("拒绝漏审、错序、未通过、无理由或已过期的验收", () => {
  const review = {
    reviewer: "test",
    evidence: digest("v1"),
    decisions: [{ ordinal: 3, pass: true, reason: "example" }],
  };
  expect(reviewPassed(review, "v1", [3])).toBe(true);
  for (const ids of [[1], [3, 5], []])
    expect(reviewPassed(review, "v1", ids)).toBe(false);
  expect(reviewPassed(review, "v2", [3])).toBe(false);
  for (const d of [{ pass: false }, { reason: " " }])
    expect(
      reviewPassed(
        { ...review, decisions: [{ ...review.decisions[0], ...d }] },
        "v1",
        [3],
      ),
    ).toBe(false);
});
it("上批的输入清单、审计结果和裁定都绑定已验收快照", () => {
  const baseline = acceptedSnapshot(
    "index",
    ["a", "b"],
    "plan",
    "answers",
    "review",
  );
  expect(
    acceptedSnapshot("index", ["b", "a"], "plan", "answers", "review"),
  ).not.toEqual(baseline);
  expect(
    acceptedSnapshot("index", ["a", "b"], "plan", "other", "review"),
  ).not.toEqual(baseline);
  expect(
    acceptedSnapshot("index", ["a", "b"], "plan", "answers", "other"),
  ).not.toEqual(baseline);
});
