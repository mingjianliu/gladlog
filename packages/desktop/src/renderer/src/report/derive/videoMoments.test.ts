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

  // Advice repair F1 (codex f1-r1 #2): a whole-round observation is not a
  // moment of the recording — its placeholder tS of 0 was a marker at the
  // battle's start. A real mistake of the first second still is one.
  it("失误标记:整场观察不成为录像时刻,0 秒的真实失误照旧", () => {
    // the fixture's own mistakes are three whole-round rows
    expect(deriveVideoMoments(m).filter((v) => v.kind === "mistake")).toEqual(
      [],
    );
    const row = (type: string, timed: boolean) => ({
      tS: 0,
      unitName: "Player1-Test",
      type,
      label: type,
      severity: "major" as const,
      detail: "",
      seekNames: ["Player1-Test"],
      isOwner: true,
      timed,
    });
    const ms = deriveVideoMoments(m, [], "zh", [
      row("cd-waste", false),
      row("cc-held", true),
    ]).filter((v) => v.kind === "mistake");
    expect(ms.map((v) => v.id)).toEqual(["mk:cc-held:Player1-Test:0"]);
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

  it("AI chip 的 id 就是基线的 feed 键:时间 + 标签(codex 85-claude-b-T382-3 #2、-4、-7 #1、-8 #1)", () => {
    const ai = (
      chips: Array<{ t: number; label: string; unitNames?: string[] }>,
    ) =>
      deriveVideoMoments({} as never, chips, "en").filter(
        (m) => m.kind === "ai",
      );
    // a "#1" in a label never reads as a repeat suffix; identical labels share
    // the key (one feed row, as on the base) and the strip keeps both markers
    const k = ai([
      { t: 8.202, label: "Kick", unitNames: ["Mage"] },
      { t: 8.202, label: "Kick", unitNames: ["Priest"] },
      { t: 8.202, label: "Kick#1" },
    ]);
    expect(k).toHaveLength(3);
    expect(k[0]!.id).toBe(k[1]!.id);
    expect(k[2]!.id).not.toBe(k[0]!.id);
    // a refresh that drops, reorders or adds a chip's players keeps its id
    const id = (unitNames: string[]) =>
      ai([{ t: 39, label: "Held cooldown", unitNames }])[0]!.id;
    expect(id(["Priest"])).toBe(id(["Mage", "Priest"]));
    expect(id(["Priest", "Mage"])).toBe(id(["Mage", "Priest", "Rogue"]));
    // a malformed label does not throw
    expect(ai([{ t: 1, label: "Kick\ud800" }])).toHaveLength(1);
  });
});
