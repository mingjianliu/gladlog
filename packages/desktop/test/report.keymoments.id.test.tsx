// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { KeyMomentAxis } from "../src/renderer/src/report/components/KeyMomentAxis";
import {
  deriveKeyMoments,
  type KeyMoment,
  uniqueMomentIds,
} from "../src/renderer/src/report/derive/keyMoments";
import { resetSourceMemoForTest } from "../src/renderer/src/report/derive/sourceMemo";
import type { ReportSource } from "../src/renderer/src/report/derive/types";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

// T382-2 (codex 85-claude-b-T382-1 #1, global2): a key moment's identity is
// language-independent, like findingKey — the axis keys its rows and their
// expanded segments by `KeyMoment.id`, never by the translated title.
beforeEach(() => resetSourceMemoForTest(true));

describe("KeyMoment.id — 与语言无关(T382-2)", () => {
  it("真实对局 en / zh 两次推导:id 序列逐条相同、互不重复、不含中文", () => {
    const base = loadRealMatchFixture() as unknown as ReportSource;
    const zh = deriveKeyMoments(base, undefined, "zh");
    resetSourceMemoForTest(true);
    const en = deriveKeyMoments(base, undefined, "en");
    expect(zh.length).toBeGreaterThan(0);
    expect(en.map((m) => m.id)).toEqual(zh.map((m) => m.id));
    expect(new Set(zh.map((m) => m.id)).size).toBe(zh.length);
    expect(zh.some((m, i) => m.title !== en[i]!.title)).toBe(true);
    for (const m of zh) expect(m.id).not.toMatch(/[一-鿿]/);
  });

  it("长局阀门:展开的次要段在 zh → en 重渲后保持展开(驱散 / 被控 / 治疗空窗标题随语言变)", () => {
    const kinds = ["dispel", "cc", "heal-gap"] as const;
    const moments = (lang: "zh" | "en"): KeyMoment[] => [
      ...Array.from({ length: 45 }, (_, i): KeyMoment => {
        const kind = kinds[i % 3]!;
        return {
          id: `${kind}:${i * 6}`,
          t: i * 6,
          kind,
          weight: "minor",
          side: "friendly",
          title:
            kind === "dispel"
              ? `Purify(${lang === "zh" ? "关键" : "Critical"})`
              : `${lang === "zh" ? "被控" : "CC"} ${i}`,
          unitNames: ["A"],
          jumpT: i * 6,
        };
      }),
      {
        id: "death:B:400",
        t: 400,
        kind: "death",
        weight: "major",
        side: "friendly",
        title: lang === "zh" ? "阵亡" : "Died",
        unitNames: ["B"],
        jumpT: 400,
      },
    ];
    const props = { findings: [], candidates: [], onSelectEvidence: () => {} };
    const { rerender } = render(
      <KeyMomentAxis moments={moments("zh")} {...props} />,
    );
    fireEvent.click(screen.getAllByTestId("axis-more")[0]!);
    expect(screen.getAllByTestId("axis-node-minor").length).toBe(45);
    rerender(<KeyMomentAxis moments={moments("en")} {...props} />);
    expect(screen.getAllByTestId("axis-node-minor").length).toBe(45);
    expect(screen.getAllByText("Purify(Critical)").length).toBe(15);
  });

  it("同一毫秒、同一来源 / 目标 / 被驱散技能的两条驱散(一次强效净化驱掉两层)各有独立 id", () => {
    const d = (title: string): KeyMoment => ({
      id: "dispel:S:378:T:1044:6.066",
      t: 6.066,
      kind: "dispel",
      weight: "minor",
      side: "friendly",
      title,
      unitNames: ["S", "T"],
      jumpT: 6.066,
    });
    const ids = uniqueMomentIds([d("a"), d("b")]).map((m) => m.id);
    expect(ids).toEqual([
      "dispel:S:378:T:1044:6.066",
      "dispel:S:378:T:1044:6.066#1",
    ]);
  });
});
