import { describe, expect, it } from "vitest";

import { loadRealMatchFixture } from "../../../../../test/fixtures/loadFixture";
import { deriveVideoMoments } from "./videoMoments";

const m = loadRealMatchFixture();

describe("deriveVideoMoments", () => {
  it("合并 keyMoments,按 tS 升序,label 非空", () => {
    const ms = deriveVideoMoments(m);
    expect(ms.length).toBeGreaterThan(0);
    for (let i = 1; i < ms.length; i++) {
      expect(ms[i]!.tS).toBeGreaterThanOrEqual(ms[i - 1]!.tS);
    }
    for (const v of ms) {
      expect(v.label.length).toBeGreaterThan(0);
      expect(Number.isFinite(v.tS)).toBe(true);
    }
  });

  it("AI chips 注入为 kind=ai;非法条目跳过", () => {
    const ms = deriveVideoMoments(m, [
      { t: 12, label: "恐惧 → 治疗(4.0s)", unitNames: ["Healer"] },
      { t: Number.NaN, label: "bad" } as never,
      { t: 5, label: "" } as never,
    ]);
    const ai = ms.filter((v) => v.kind === "ai");
    expect(ai).toHaveLength(1);
    expect(ai[0]).toMatchObject({ tS: 12, weight: "major" });
  });

  it("AI chip 的 id 互不重复:标签里自带的 #1 不会撞上重复序号(codex 85-claude-b-T382-3 #2)", () => {
    const ms = deriveVideoMoments(
      {} as never,
      [
        { t: 8.202, label: "Kick" },
        { t: 8.202, label: "Kick" },
        { t: 8.202, label: "Kick#1" },
      ],
      "en",
    ).filter((m) => m.kind === "ai");
    // the two identical "Kick" chips are one moment (codex -5 #1)
    expect(ms.length).toBe(2);
    expect(new Set(ms.map((m) => m.id)).size).toBe(2);
  });

  it("同标签的两个 AI chip 按单位区分:刷新后只剩一个时它的 id 不变;畸形标签不抛错(codex 85-claude-b-T382-4)", () => {
    const ids = (
      chips: Array<{ t: number; label: string; unitNames?: string[] }>,
    ) =>
      deriveVideoMoments({} as never, chips, "en")
        .filter((m) => m.kind === "ai")
        .map((m) => m.id);
    const priest = { t: 8.202, label: "Kick", unitNames: ["Priest"] };
    const both = ids([
      { t: 8.202, label: "Kick", unitNames: ["Mage"] },
      priest,
    ]);
    expect(new Set(both).size).toBe(2);
    expect(ids([priest])[0]).toBe(both[1]);
    expect(() => ids([{ t: 1, label: "Kick\ud800" }])).not.toThrow();
    expect(ids([{ t: 1, label: "Kick\ud800" }])).toHaveLength(1);
  });

  it("同一 AI chip 的单位顺序变了 id 不变(codex 85-claude-b-T382-7 #1)", () => {
    const id = (unitNames: string[]) =>
      deriveVideoMoments(
        {} as never,
        [{ t: 39, label: "Held cooldown", unitNames }],
        "en",
      ).find((m) => m.kind === "ai")!.id;
    expect(id(["Mage", "Priest"])).toBe(id(["Priest", "Mage"]));
  });
});
