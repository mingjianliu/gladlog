// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, test } from "vitest";

import type { RichDeps } from "../derive/inlineRich";
import { makeRichText } from "../derive/inlineRich";
import type { ReportSource } from "../derive/types";
import { findingKey, FindingsList } from "./FindingsList";

const findings = [
  {
    eventIds: ["e1"],
    severity: "high",
    category: "survival",
    title: "Death",
    explanation: "You died at 30s.",
  },
  {
    eventIds: ["e2"],
    severity: "low",
    category: "cd",
    title: "CD",
    explanation: "Held Barkskin.",
  },
];

describe("FindingsList", () => {
  it("renders finding cards in the given order with title + explanation + severity", () => {
    render(<FindingsList findings={findings as any} onSelect={() => {}} />);
    expect(screen.getByText(/You died at 30s/)).toBeTruthy();
    expect(screen.getByText(/Held Barkskin/)).toBeTruthy();
    // Render-side mapping of severity + category: the zh default shows
    // the Chinese high/med/low labels and the Chinese category vocabulary
    expect(screen.getByText(/高 · 生存/)).toBeTruthy();
  });
  it("EN 模式 severity / category 是英文(术语表:High / Survival)", () => {
    render(
      <FindingsList findings={findings as any} onSelect={() => {}} lang="en" />,
    );
    expect(screen.getByText(/High · Survival/)).toBeTruthy();
  });
  // Advice repair F1: a whole-round observation ("never pressed this
  // round") has no moment — its candidate's t is a placeholder 0. The card
  // offered "⏱ 0:00" and a replay button that went to the round's opening.
  it("纯整轮观察的卡:不印 0:00,不给回放按钮,整轮证据是标签不是按钮", () => {
    const jumped: string[][] = [];
    const selected: string[][] = [];
    render(
      <FindingsList
        findings={
          [
            {
              eventIds: ["cd-waste:P4:108271"],
              severity: "low",
              category: "cooldowns",
              title: "整轮没用星界转移",
              explanation: "x",
            },
          ] as never
        }
        candidates={
          [
            {
              id: "cd-waste:P4:108271",
              type: "cd-waste",
              t: 0,
              unitNames: ["A"],
              spell: "Astral Shift",
              facts: { spell: "Astral Shift" },
            },
          ] as never
        }
        onSelect={(ids) => selected.push(ids)}
        onJump={(ids) => jumped.push(ids)}
      />,
    );
    expect(screen.queryByText(/0:00/)).toBeNull();
    expect(screen.queryByRole("button", { name: /回放此刻/ })).toBeNull();
    // a label, not a button: there is nothing behind a click (codex f1-r1 —
    // the panel keeps no evidence selection)
    const chip = screen.getByTestId("finding-evt-wholeround");
    expect(chip.tagName).toBe("SPAN");
    expect(chip.textContent).toContain("Astral Shift");
    expect(chip.textContent).not.toContain("⏱");
    fireEvent.click(chip);
    expect(selected).toEqual([]);
    expect(jumped).toEqual([]);
  });
  it("一个真实发生在开场 0 秒的事件照旧印 0:00 并可回放", () => {
    const jumped: string[][] = [];
    render(
      <FindingsList
        findings={
          [
            {
              eventIds: ["kick-eaten:P1:0"],
              severity: "med",
              category: "interrupts",
              title: "开场被断",
              explanation: "x",
            },
          ] as never
        }
        candidates={
          [
            {
              id: "kick-eaten:P1:0",
              type: "kick-eaten",
              t: 0,
              unitNames: ["A"],
              facts: { t: "0" },
            },
          ] as never
        }
        onSelect={() => {}}
        onJump={(ids) => jumped.push(ids)}
      />,
    );
    expect(screen.getByText(/⏱ 0:00/)).toBeTruthy();
    expect(screen.queryByTestId("finding-evt-wholeround")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /回放此刻/ }));
    expect(jumped).toEqual([["kick-eaten:P1:0"]]);
  });
  it("renders an empty state when there are no findings", () => {
    render(<FindingsList findings={[]} onSelect={() => {}} />);
    // an empty list is not a verdict on the match (评审 D1)
    expect(screen.getByText("本场没有可列出的条目。")).toBeTruthy();
    expect(screen.queryByText(/没有失误/)).toBeNull();
    cleanup();
    render(<FindingsList findings={[]} onSelect={() => {}} lang="en" />);
    // the exact sentence: a verdict appended to it must fail here (codex d1-r1)
    expect(screen.getByText("No findings for this match.")).toBeTruthy();
  });
  it("long explanation clamps to 2 lines with 展开全文/收起 toggle", () => {
    const long = [
      {
        eventIds: [],
        severity: "med",
        category: "positioning",
        title: "Spread",
        explanation: "站位".repeat(80),
      },
    ];
    const { container } = render(
      <FindingsList findings={long as any} onSelect={() => {}} />,
    );
    expect(container.querySelector(".rpt-finding-body.clamp")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /展开全文/ }));
    expect(container.querySelector(".rpt-finding-body.clamp")).toBeNull();
    expect(screen.getByRole("button", { name: /收起/ })).toBeTruthy();
  });
});

describe("跨对局惯性徽章(Task 7)", () => {
  it("habitOf 命中时渲染惯性徽章", () => {
    render(
      <FindingsList
        findings={
          [
            {
              eventIds: ["e1"],
              severity: "high",
              category: "survival",
              title: "t",
              explanation: "x",
            },
          ] as any
        }
        onSelect={() => {}}
        habitOf={() => "惯性问题 · 近 20 场已犯 9 次"}
      />,
    );
    expect(screen.getByText("惯性问题 · 近 20 场已犯 9 次")).toBeTruthy();
  });

  it("habitOf 返回 null 时不渲染徽章;无 habitOf 时也不炸", () => {
    const { container } = render(
      <FindingsList
        findings={findings as any}
        onSelect={() => {}}
        habitOf={() => null}
      />,
    );
    expect(container.querySelector(".rpt-finding-habit")).toBeNull();
  });
});

describe("finding 标记按钮(phase3 #3a)", () => {
  it("findingKey 语言无关(与 title 无关,eventIds 排序)", () => {
    const a = {
      eventIds: ["e2", "e1"],
      category: "survival",
      title: "死亡",
      severity: "high",
      explanation: "x",
    };
    const b = {
      eventIds: ["e1", "e2"],
      category: "survival",
      title: "Death",
      severity: "high",
      explanation: "y",
    };
    expect(findingKey(a as never)).toBe(findingKey(b as never));
  });

  it("点「已跟进」回调 done,再点清除;active 态跟随 flags", () => {
    const calls: Array<[string, string | null]> = [];
    const key = findingKey(findings[0] as never);
    const { rerender } = render(
      <FindingsList
        findings={findings as never}
        onSelect={() => {}}
        flags={{}}
        onFlag={(k, f) => calls.push([k, f])}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: /已跟进/ })[0]!);
    expect(calls).toEqual([[key, "done"]]);
    rerender(
      <FindingsList
        findings={findings as never}
        onSelect={() => {}}
        flags={{ [key]: "done" }}
        onFlag={(k, f) => calls.push([k, f])}
      />,
    );
    const btn = screen.getAllByRole("button", { name: /已跟进/ })[0]!;
    expect(btn.className).toContain("active");
    fireEvent.click(btn);
    expect(calls[1]).toEqual([key, null]);
  });
});

describe("chip 技能图标", () => {
  // SpellIcon gets its dataURL through bridge().icon.get; the component already
  // treats a missing stub surface as optional, so we supply a fake one here in
  // order to assert that the <img> really renders.
  beforeEach(() => {
    (window as any).__gladlogFixture = {
      icon: { get: async () => "data:image/png;base64,iVBORw0KGgo=" },
    };
  });

  const withSpell = [
    {
      eventIds: ["e1"],
      severity: "high",
      category: "cc",
      title: "被控",
      explanation: "变形术开场。",
      deepDive: {
        text: "深挖正文",
        chips: [
          { t: 83, label: "变形术", unitNames: ["A"], spellId: "118" },
          { t: 90, label: "脱靶", unitNames: ["A"] }, // no spell → no icon
        ],
      },
    },
  ];
  const candidates = [
    {
      id: "e1",
      type: "cc",
      t: 83,
      unitNames: ["A"],
      spell: "变形术",
      spellId: "118",
      facts: {},
    },
  ];

  it("Evidence chip:有 spellId → 出图标;技能名进 tooltip", async () => {
    const { container } = render(
      <FindingsList
        findings={withSpell as any}
        candidates={candidates as any}
        onSelect={() => {}}
        onJump={() => {}}
      />,
    );
    const evChip = container.querySelector(
      ".rpt-finding-ev .rpt-finding-evt",
    ) as HTMLElement;
    expect(evChip.getAttribute("title")).toContain("变形术");
    // alt="" is deliberate (decorative), so we wait on the tag rather than on
    // role="img"
    await waitFor(() => expect(evChip.querySelector("img")).toBeTruthy());
  });

  it("深挖 chip:有技能的出图标,没技能的不留占位", async () => {
    const { container } = render(
      <FindingsList
        findings={withSpell as any}
        candidates={candidates as any}
        onSelect={() => {}}
        onJump={() => {}}
        onJumpT={() => {}}
      />,
    );
    await waitFor(() =>
      expect(
        container.querySelector(".rpt-finding-deep-chips img"),
      ).toBeTruthy(),
    );
    const deepChips = Array.from(
      container.querySelectorAll(".rpt-finding-deep-chips .rpt-finding-evt"),
    );
    expect(deepChips).toHaveLength(2);
    expect(deepChips[0].querySelector("img")).toBeTruthy(); // Polymorph
    expect(deepChips[1].querySelector("img")).toBeNull(); // missed cast: no spellId
    // The text was not crowded out by the icon
    expect(deepChips[0].textContent).toContain("变形术");
  });

  it("取图失败时不冒出首字母兜底 —— 否则会读成「变⏱ 0:38 变形术」", async () => {
    // The bridge's icon surface returns null (icon file missing / cache miss):
    // SpellIcon then degrades to the label's first character, which in a chip
    // is noise duplicating the spell name right next to it. Observed for real
    // on the test bed.
    (window as any).__gladlogFixture = { icon: { get: async () => null } };
    const { container } = render(
      <FindingsList
        findings={withSpell as any}
        candidates={candidates as any}
        onSelect={() => {}}
        onJump={() => {}}
        onJumpT={() => {}}
      />,
    );
    const chip = container.querySelector(
      ".rpt-finding-deep-chips .rpt-finding-evt",
    ) as HTMLElement;
    // An empty placeholder span is allowed, but it must contain no visible
    // character
    const iconSpan = chip.querySelector(".rpt-spellicon-fallback");
    expect(iconSpan?.textContent ?? "").toBe("");
    expect(chip.textContent?.startsWith("变形")).toBe(false);
  });

  it("spellId 不在生成表里 → 静默不渲染,不出问号占位", () => {
    const unknown = [
      {
        ...withSpell[0],
        deepDive: {
          text: "x",
          chips: [
            { t: 1, label: "怪技能", unitNames: [], spellId: "99999999" },
          ],
        },
      },
    ];
    const { container } = render(
      <FindingsList
        findings={unknown as any}
        onSelect={() => {}}
        onJumpT={() => {}}
      />,
    );
    const chip = container.querySelector(
      ".rpt-finding-deep-chips .rpt-finding-evt",
    ) as HTMLElement;
    expect(chip.querySelector("img")).toBeNull();
    expect(chip.textContent).toContain("怪技能");
  });
});

test("rich prop:explanation 里的技能名渲染为 SpellInline(title=英文)", () => {
  const deps: RichDeps = {
    nameIndex: new Map([["Tranquility", ["740"] as readonly string[]]]),
    zhNames: { "740": "宁静" },
    observed: new Set<string>(),
    specByName: {},
    specZh: {},
  };
  const rich = makeRichText(
    { units: {} } as unknown as ReportSource,
    "zh",
    deps,
  );
  const { container } = render(
    <FindingsList
      findings={
        [
          {
            eventIds: [],
            severity: "high",
            category: "cooldown-usage",
            title: "Tranquility 未使用",
            explanation: "整场 Tranquility 一次没按。",
          },
        ] as any
      }
      onSelect={() => {}}
      rich={rich}
    />,
  );
  const inline = container.querySelectorAll('[title="Tranquility"]');
  expect(inline.length).toBe(2); // one in the title, one in the explanation
  expect(container.textContent).toContain("宁静");
});
