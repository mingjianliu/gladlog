// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";

import type { StoredMatchMeta } from "../src/main/matchStore";
import {
  deriveBracketLines,
  deriveCharacterBracket,
  deriveCharacterCards,
  deriveCurrentRating,
  deriveDashboard,
  deriveRatingDeltas,
  matchOutcome,
  periodStart,
  RATE_MIN_N_ROW,
  RATE_MIN_N_TOTAL,
  rateDisplay,
} from "../src/renderer/src/components/dashboard";
import { StatsDashboard } from "../src/renderer/src/components/StatsDashboard";

const NOW = new Date("2026-07-18T20:00:00Z").getTime();
const H = 3600_000;

const meta = (over: Partial<StoredMatchMeta>): StoredMatchMeta => ({
  id: Math.random().toString(36).slice(2),
  kind: "match",
  bracket: "3v3",
  zoneId: "1505",
  startTime: NOW - H,
  endTime: NOW - H + 300_000,
  result: "win",
  storedAt: 1,
  durationS: 300,
  avgRating: 2400,
  teams: [
    [{ specId: 105, classId: 11 }],
    [
      { specId: 64, classId: 8 },
      { specId: 71, classId: 1 },
    ],
  ],
  ...over,
});

describe("deriveDashboard", () => {
  const metas = [
    meta({}),
    meta({ result: "loss", avgRating: 2350, startTime: NOW - 2 * H }),
    // 8 days ago: outside the week period
    meta({ startTime: NOW - 8 * 24 * H, avgRating: 2200 }),
    // Legacy row: none of the rich fields
    meta({
      startTime: NOW - 3 * H,
      durationS: undefined,
      avgRating: undefined,
      teams: undefined,
      result: "loss",
      zoneId: "617",
    }),
    // One 2v2 match (a rating series needs >=2 points to form a line, so this
    // bracket should be filtered out)
    meta({ bracket: "2v2", startTime: NOW - 4 * H, avgRating: 1800 }),
  ];

  it("period 过滤 + 总览/中位数(旧行无时长不计中位)", () => {
    const week = deriveDashboard(metas, "week", NOW);
    expect(week.games).toBe(4);
    expect(week.wins).toBe(2);
    expect(week.medianDurationS).toBe(300);
    const all = deriveDashboard(metas, "all", NOW);
    expect(all.games).toBe(5);
    expect(periodStart("all", NOW)).toBe(0);
  });

  it("评分曲线按 bracket 分线且 ≥2 点;comp 表聚合敌方签名并数旧行", () => {
    const week = deriveDashboard(metas, "week", NOW);
    expect(week.ratingSeries.length).toBe(1); // 3v3 has two points; the single 2v2 point is filtered
    expect(week.ratingSeries[0]!.bracket).toBe("3v3");
    expect(week.ratingSeries[0]!.points.map((p) => p.rating)).toEqual([
      2350, 2400,
    ]);
    // comp: 64+71 appears in 3 matches (2 x 3v3 + 1 x 2v2 within the week)
    const comp = week.comps.find((c) => c.specIds.join("+") === "64+71")!;
    expect(comp.games).toBe(3);
    expect(comp.wins).toBe(2);
    expect(week.legacyRows).toBe(1);
    // Zones: legacy rows count too
    expect(week.zones.find((z) => z.zoneId === "617")!.games).toBe(1);
  });
});

describe("shuffle 回合口径(1e)", () => {
  it("胜率按回合计;comp 按回合敌组;旧 shuffle 行回退按场", () => {
    const metas = [
      // Rich shuffle row: 6 rounds, 4 wins, two enemy comps
      meta({
        kind: "shuffle",
        bracket: "Rated Solo Shuffle",
        result: "win",
        roundStats: [
          { win: true, enemySpecIds: [64, 71, 105] },
          { win: true, enemySpecIds: [64, 71, 105] },
          { win: false, enemySpecIds: [62, 71, 105] },
          { win: true, enemySpecIds: [62, 71, 105] },
          { win: false, enemySpecIds: [64, 71, 105] },
          { win: true, enemySpecIds: [64, 71, 105] },
        ],
      }),
      // Legacy shuffle row (no roundStats): falls back to per-match, with
      // teams taken from the R1 roster
      meta({
        kind: "shuffle",
        bracket: "Rated Solo Shuffle",
        result: "loss",
        startTime: NOW - 2 * H,
      }),
      // A regular match, unchanged
      meta({ result: "win", startTime: NOW - 3 * H }),
    ];
    const d = deriveDashboard(metas, "week", NOW);
    // Match count is per match (3); win rate is per round: 6 (rich shuffle
    // row) + 1 (legacy shuffle) + 1 (match) = 8, wins = 4 + 0 + 1 = 5
    expect(d.games).toBe(3);
    expect(d.rateGames).toBe(8);
    expect(d.rateWins).toBe(5);
    // comp: the rich shuffle splits into two rows by per-round enemy comp;
    // the legacy shuffle and the match go through teams[1]
    const a = d.comps.find((c) => c.specIds.join("+") === "64+71+105")!;
    expect(a.games).toBe(4);
    expect(a.wins).toBe(3);
    const b = d.comps.find((c) => c.specIds.join("+") === "62+71+105")!;
    expect(b.games).toBe(2);
    expect(b.wins).toBe(1);
    const legacy = d.comps.find((c) => c.specIds.join("+") === "64+71")!;
    expect(legacy.games).toBe(2); // legacy shuffle row + match row
    expect(legacy.wins).toBe(1);
  });

  it("普通对局全场景下 rate 口径与按场一致(回归不变量)", () => {
    const metas = [meta({}), meta({ result: "loss", startTime: NOW - 2 * H })];
    const d = deriveDashboard(metas, "week", NOW);
    expect(d.rateGames).toBe(d.games);
    expect(d.rateWins).toBe(d.wins);
  });
});

describe("第二轮 P0:最近对局 + 评分涨跌单源", () => {
  it("recent 取期内按时间降序前 8", () => {
    const metas = Array.from({ length: 10 }, (_, i) =>
      meta({ id: `m${i}`, startTime: NOW - (i + 1) * H }),
    );
    const d = deriveDashboard(metas, "all", NOW);
    expect(d.recent.map((m) => m.id)).toEqual([
      "m0",
      "m1",
      "m2",
      "m3",
      "m4",
      "m5",
      "m6",
      "m7",
    ]);
  });

  it("recent 不随时间段收窄(「最近」就是最近,P0 空态填充的本意)", () => {
    const metas = [meta({ id: "old", startTime: NOW - 8 * 24 * H })];
    const d = deriveDashboard(metas, "week", NOW);
    expect(d.games).toBe(0);
    expect(d.recent.map((m) => m.id)).toEqual(["old"]);
  });

  it("deriveRatingDeltas:同 bracket+角色+评分源相邻差;CR 与队均 MMR 不混比", () => {
    const metas = [
      meta({
        id: "a",
        playerName: "A",
        playerRating: 2000,
        startTime: NOW - 3 * H,
      }),
      meta({
        id: "b",
        playerName: "A",
        playerRating: 2018,
        startTime: NOW - 2 * H,
      }),
      // Legacy row with no personal rating: falls back to the team average,
      // which is a different key and is never subtracted against CR
      meta({ id: "c", playerName: "A", startTime: NOW - H }),
    ];
    const d = deriveRatingDeltas(metas);
    expect(d.get("a")).toBeNull();
    expect(d.get("b")).toBe(18);
    expect(d.get("c")).toBeNull();
  });
});

describe("StatsDashboard UI", () => {
  it("渲染总览/曲线/comp 表;comp 行点击回调 specId", async () => {
    // Build the data relative to the current instant: the component uses the
    // real Date.now() for its "last week" window, so a fixed NOW
    // (2026-07-18) slides out of the window 7 days later and dash-curve
    // disappears (confirmed as a date-rollover flake on 2026-07-25: CI green
    // in the morning, red in the afternoon).
    const now = Date.now();
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        list: async () => [
          meta({ startTime: now - H }),
          meta({ result: "loss", avgRating: 2350, startTime: now - 2 * H }),
        ],
      },
    };
    const picked: number[] = [];
    render(<StatsDashboard onCompClick={(id) => picked.push(id)} />);
    expect(await screen.findByText("场次")).toBeTruthy();
    // Two matches < RATE_MIN_N_TOTAL: the tile leads with counts (UI review #8)
    const tile = screen.getByTestId("dash-kpi-rate");
    expect(tile.querySelector(".dash-kpi-v")!.textContent).toBe("1-1");
    expect(tile.querySelector(".dash-kpi-k")!.textContent).toContain("50%");
    // 1e redesign: the full-width curve card is gone; the curve now lives in
    // the popover opened from the "current rating" sparkline
    expect(screen.getByTestId("dash-sparkline")).toBeTruthy();
    // First/last value labels (3.5-4(2)): HTML layer, first=2350 last=2400
    expect(
      [...document.querySelectorAll(".dash-spark-lab")].map(
        (e) => e.textContent,
      ),
    ).toEqual(["2350", "2400"]);
    fireEvent.click(screen.getByLabelText("展开评分曲线大图"));
    expect(screen.getByTestId("dash-curve")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("关闭"));
    expect(screen.queryByTestId("dash-curve")).toBeNull();
    const row = screen.getByTitle("Frost Mage + Arms Warrior");
    fireEvent.click(row);
    expect(picked).toEqual([64]);
  });

  it("分地图行式卡(规格二-3):行点击回调 onZoneClick 带 zoneId", async () => {
    const now = Date.now();
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        list: async () => [
          meta({ startTime: now - H }),
          meta({ zoneId: "617", startTime: now - 2 * H }),
        ],
      },
    };
    const picked: string[] = [];
    render(<StatsDashboard onZoneClick={(id) => picked.push(id)} />);
    const card = await screen.findByTestId("dash-zones");
    const rows = card.querySelectorAll(".dash-comp");
    expect(rows.length).toBe(2);
    fireEvent.click(rows[0]!);
    expect(picked.length).toBe(1);
    expect(["1505", "617"]).toContain(picked[0]);
  });

  it("最近对局卡(三点五-1①):MatchListRow 行,点击回调 onOpenMatch", async () => {
    const now = Date.now();
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        list: async () => [
          meta({ id: "r1", startTime: now - H }),
          meta({ id: "r2", startTime: now - 2 * H }),
        ],
      },
    };
    const opened: string[] = [];
    render(<StatsDashboard onOpenMatch={(id) => opened.push(id)} />);
    const card = await screen.findByTestId("dash-recent");
    const rows = card.querySelectorAll(".dash-recent-row");
    expect(rows.length).toBe(2);
    // Descending: the most recent comes first
    fireEvent.click(rows[0]!);
    expect(opened).toEqual(["r1"]);
  });

  it("阵容空态(三点五-1②):重建索引入口调 rebuildIndex 并刷新列表", async () => {
    const now = Date.now();
    const rebuildIndex = vi.fn().mockResolvedValue({ updated: 1, failed: 0 });
    const list = vi
      .fn()
      // First fetch: only legacy rows without teams -> empty comp state
      .mockResolvedValueOnce([
        meta({
          id: "old",
          startTime: now - H,
          teams: undefined,
          durationS: undefined,
          avgRating: undefined,
        }),
      ])
      // After the rebuild: rich rows are backfilled
      .mockResolvedValue([meta({ startTime: now - H })]);
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: { list, rebuildIndex },
    };
    render(<StatsDashboard />);
    const btn = await screen.findByTestId("dash-rebuild");
    fireEvent.click(btn);
    await screen.findByText(/已重建:更新 1 场/);
    expect(rebuildIndex).toHaveBeenCalledTimes(1);
    // The list has refreshed: the comp row appears
    expect(screen.getByTitle("Frost Mage + Arms Warrior")).toBeTruthy();
  });
});

describe("角色区分(用户反馈:17 个号分数跳来跳去)", () => {
  const mk = (
    over: Partial<import("../src/main/matchStore").StoredMatchMeta>,
  ) =>
    ({
      id: Math.random().toString(36).slice(2),
      kind: "match",
      bracket: "3v3",
      zoneId: "1",
      startTime: Date.now() - 1000,
      endTime: Date.now(),
      result: "Win",
      storedAt: Date.now(),
      ...over,
    }) as import("../src/main/matchStore").StoredMatchMeta;

  it("listCharacters 按场次降序;deriveDashboard 按角色过滤", async () => {
    const { deriveDashboard, listCharacters } =
      await import("../src/renderer/src/components/dashboard");
    const metas = [
      mk({ playerName: "A-Realm", result: "Win" }),
      mk({ playerName: "A-Realm", result: "Loss" }),
      mk({ playerName: "B-Realm", result: "Win" }),
      mk({}), // Legacy row with no playerName
    ];
    const chars = listCharacters(metas);
    expect(chars.map((c) => c.name)).toEqual(["A-Realm", "B-Realm"]);
    const all = deriveDashboard(metas, "all");
    expect(all.games).toBe(4);
    const onlyA = deriveDashboard(metas, "all", Date.now(), "A-Realm");
    expect(onlyA.games).toBe(2);
    expect(onlyA.wins).toBe(1);
  });

  it("评分曲线优先记录者本人评分,旧行回退队均", async () => {
    const { deriveDashboard } =
      await import("../src/renderer/src/components/dashboard");
    const t = Date.now();
    const metas = [
      mk({ startTime: t - 5000, playerRating: 1800, avgRating: 2100 }),
      mk({ startTime: t - 4000, playerRating: 1820, avgRating: 2050 }),
      mk({ startTime: t - 3000, avgRating: 1500 }), // Legacy row: falls back to team average
    ];
    const d = deriveDashboard(metas, "all");
    const pts = d.ratingSeries[0]!.points.map((p) => p.rating);
    expect(pts).toEqual([1800, 1820, 1500]);
  });
});

describe("deriveCurrentRating(1h 总览带)", () => {
  it("取最近有评分场的 bracket,与期起点前最近同 bracket 场相减", () => {
    const metas = [
      meta({ id: "a", bracket: "3v3", playerRating: 2145, startTime: NOW - H }),
      meta({
        id: "b",
        bracket: "3v3",
        playerRating: 2082,
        startTime: NOW - 8 * 24 * H, // Before the period start (7 days) -> baseline
      }),
      meta({
        id: "c",
        bracket: "2v2",
        playerRating: 1800,
        startTime: NOW - 2 * H,
      }),
    ];
    const cur = deriveCurrentRating(metas, NOW - 7 * 24 * H);
    expect(cur).toEqual({ bracket: "3v3", rating: 2145, delta: 63 });
  });

  it("无基线 → delta null;全无评分 → null", () => {
    const cur = deriveCurrentRating(
      [meta({ playerRating: 2000, startTime: NOW - H })],
      NOW - 7 * 24 * H,
    );
    expect(cur!.delta).toBeNull();
    expect(
      deriveCurrentRating([meta({ playerRating: null, avgRating: null })], NOW),
    ).toBeNull();
  });
});

describe("rateDisplay (small-N honesty, UI review #8)", () => {
  it("below the floor leads with counts and demotes the percentage", () => {
    expect(rateDisplay(8, 12, RATE_MIN_N_TOTAL)).toEqual({
      primary: "8-4",
      secondary: "67%",
      belowFloor: true,
    });
  });
  it("at the floor leads with the percentage", () => {
    expect(rateDisplay(10, 20, RATE_MIN_N_TOTAL)).toEqual({
      primary: "50%",
      secondary: "10-10",
      belowFloor: false,
    });
  });
  it("zero games renders a dash and no secondary", () => {
    expect(rateDisplay(0, 0, RATE_MIN_N_ROW)).toEqual({
      primary: "—",
      secondary: null,
      belowFloor: true,
    });
  });
  it("row floor is lower than the total floor (3v3 rows count matches)", () => {
    expect(RATE_MIN_N_ROW).toBeLessThan(RATE_MIN_N_TOTAL);
    expect(rateDisplay(3, 4, RATE_MIN_N_ROW).belowFloor).toBe(true);
    expect(rateDisplay(3, 5, RATE_MIN_N_ROW).belowFloor).toBe(false);
  });
});

describe("战绩页改版:按角色 × 赛制", () => {
  const t0 = new Date("2026-10-20T20:00:00Z").getTime();
  const at = (min: number) => t0 + min * 60_000;
  const lib: StoredMatchMeta[] = [
    // Dr: two 3v3 sessions (gap > 60 min) + one shuffle lobby
    meta({ id: "a1", playerName: "Dr-Tich", startTime: at(0), endTime: at(5), playerRating: 2000, result: "win" }),
    meta({ id: "a2", playerName: "Dr-Tich", startTime: at(6), endTime: at(11), playerRating: 2015, result: "loss" }),
    meta({ id: "a3", playerName: "Dr-Tich", startTime: at(200), endTime: at(205), playerRating: 2004, result: "win" }),
    meta({ id: "a4", playerName: "Dr-Tich", startTime: at(206), endTime: at(211), playerRating: 2020, result: "win" }),
    meta({
      id: "s1",
      kind: "shuffle",
      bracket: "Rated Solo Shuffle",
      playerName: "Dr-Tich",
      startTime: at(300),
      endTime: at(330),
      playerRating: 2400,
      result: "Lose",
      roundStats: [true, true, true, false, false, false].map((win) => ({ win, enemySpecIds: [] })),
      // every round had a winner (the meta's completeness codes, B290c)
      structuralIssues: [],
    }),
    // Pal: one match, team MMR only on another
    meta({ id: "b1", playerName: "Pal-Illi", startTime: at(10), playerRating: 1800 }),
    // legacy row without a name
    meta({ id: "c1", startTime: at(20) }),
  ];

  it("一张卡一个角色,一行一个赛制;少于 3 场进 minor;无名旧行单独计数", () => {
    const { cards, minor, unnamed } = deriveCharacterCards(lib, "all", at(400));
    expect(cards.map((c) => c.name)).toEqual(["Dr-Tich"]);
    expect(minor.map((c) => c.name)).toEqual(["Pal-Illi"]);
    expect(unnamed).toBe(1);
    const [threes, shuffle] = cards[0]!.lines;
    expect(threes!.bracket).toBe("3v3");
    expect(threes!.games).toBe(4);
    expect([threes!.rateWins, threes!.rateGames]).toEqual([3, 4]);
    expect([threes!.baseline, threes!.rating, threes!.delta, threes!.peak]).toEqual([2000, 2020, 20, 2020]);
    // shuffle counts rounds; one reading → no delta
    expect(shuffle!.perRound).toBe(true);
    expect([shuffle!.rateWins, shuffle!.rateGames]).toEqual([3, 6]);
    expect(shuffle!.delta).toBeNull();
  });

  it("涨跌的基线是期前最后一次评分", () => {
    // a "week" that starts at at(100): a1/a2 fall before it
    const now = at(100) + 7 * 24 * 60 * 60_000;
    const lines = deriveBracketLines(lib, "week", now, "Dr-Tich");
    const threes = lines.find((l) => l.bracket === "3v3")!;
    expect(threes.games).toBe(2);
    expect([threes.baseline, threes.rating, threes.delta]).toEqual([2015, 2020, 5]);
  });

  it("按 60 分钟间隔切上线;一次上线的终点取下一场的开局分", () => {
    const { matches, sessions } = deriveCharacterBracket(lib, "all", at(400), "Dr-Tich", "3v3");
    expect(matches.map((m) => m.session)).toEqual([0, 0, 1, 1]);
    // newest first
    expect(sessions.map((s) => [s.from, s.to, s.settled])).toEqual([
      [2004, 2020, false],
      [2000, 2004, true],
    ]);
    expect(sessions[1]!.rateWins).toBe(1);
  });

  it("matchOutcome:3-3 的 shuffle 是平,不看大厅的 Lose", () => {
    expect(matchOutcome(lib[4]!)).toBe(0);
    expect(matchOutcome(lib[0]!)).toBe(1);
    expect(matchOutcome(lib[1]!)).toBe(-1);
  });

  it("UI:总览卡片 → 点进单角色页 → 切赛制标签 → 返回", async () => {
    const now = Date.now();
    const shift = now - at(400);
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        list: async () =>
          lib.map((m) => ({ ...m, startTime: m.startTime + shift, endTime: m.endTime + shift })),
      },
    };
    render(<StatsDashboard />);
    const card = await screen.findByTestId("cs-card");
    expect(card.textContent).toContain("Dr");
    expect(card.querySelectorAll("[data-testid='cs-line']").length).toBe(2);
    expect(screen.getByText(/另有 1 个角色少于 3 场/)).toBeTruthy();
    fireEvent.click(card);
    expect(await screen.findByTestId("cs-detail")).toBeTruthy();
    expect(screen.getByTestId("cs-chart")).toBeTruthy();
    expect(screen.getByTestId("cs-sessions").querySelectorAll("tbody tr").length).toBe(2);
    fireEvent.click(screen.getByRole("tab", { name: /Solo Shuffle/ }));
    expect(screen.getByRole("tab", { name: /Solo Shuffle/ }).getAttribute("aria-selected")).toBe("true");
    // switching character is a dropdown now, not a row of chips
    const sw = screen.getByTestId("cs-switch") as HTMLSelectElement;
    expect([...sw.options].map((o) => o.textContent)).toContain("Dr");
    fireEvent.click(screen.getByText("‹ 全部角色"));
    expect(await screen.findByTestId("cs-overview")).toBeTruthy();
  });
});

describe("战绩页:专精头像 + 按角色的错题本", () => {
  const now = Date.now();
  const H2 = 3600_000;
  const lib = (): StoredMatchMeta[] => [
    meta({ id: "a1", playerName: "Dr-Tich", startTime: now - 5 * H2, playerRating: 2000, playerSpecId: 1467, playerClassId: 13 }),
    meta({ id: "a2", playerName: "Dr-Tich", startTime: now - 4 * H2, playerRating: 2010, playerSpecId: 1468, playerClassId: 13 }),
    meta({ id: "a3", playerName: "Dr-Tich", startTime: now - 3 * H2, playerRating: 2020 }),
    meta({ id: "b1", playerName: "Pal-Illi", startTime: now - 2 * H2, playerRating: 1800 }),
    meta({ id: "b2", playerName: "Pal-Illi", startTime: now - H2, playerRating: 1810 }),
    meta({ id: "b3", playerName: "Pal-Illi", startTime: now - H2 / 2, playerRating: 1820 }),
  ];

  it("卡片取该角色最近一场带专精的记录;旧索引没有专精时不编一个", () => {
    const { cards } = deriveCharacterCards(lib(), "all", now);
    const dr = cards.find((c) => c.name === "Dr-Tich")!;
    expect([dr.specId, dr.classId]).toEqual([1468, 13]);
    const pal = cards.find((c) => c.name === "Pal-Illi")!;
    expect(pal.specId).toBeUndefined();
  });

  it("错题本:总览标出角色,进角色页只剩这个角色的条目", async () => {
    const entry = (matchId: string, playerName: string, title: string) => ({
      matchId,
      flagKey: title,
      flag: null,
      title,
      explanation: "",
      severity: "medium",
      startTime: now - H2,
      playerName,
    });
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: { list: async () => lib() },
      analysis: {
        notebook: async () => [
          {
            category: "positioning",
            count: 2,
            recurring: 0,
            done: 0,
            entries: [
              entry("a1", "Dr-Tich", "龙站位"),
              entry("b1", "Pal-Illi", "骑士站位"),
            ],
          },
        ],
      },
    };
    render(<StatsDashboard />);
    const nb = await screen.findByTestId("dash-notebook");
    fireEvent.click(nb.querySelector(".dash-nb-head")!);
    expect(
      [...nb.querySelectorAll(".dash-nb-char")].map((e) => e.textContent),
    ).toEqual(["Dr", "Pal"]);
    fireEvent.click(screen.getByLabelText(/查看 Dr 的战绩/));
    const nb2 = await screen.findByTestId("dash-notebook");
    expect(nb2.querySelector(".dash-nb-count")!.textContent).toBe("×1");
    // the category stays open from the overview (openCats is per category)
    expect(nb2.textContent).toContain("龙站位");
    expect(nb2.textContent).not.toContain("骑士站位");
    expect(nb2.querySelector(".dash-nb-char")).toBeNull();
  });

  it("错题本单排后几轮的条目:「打开该场」打开大厅并落在那一轮(GH #255 M4)", async () => {
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: { list: async () => lib() },
      analysis: {
        notebook: async () => [
          {
            category: "positioning",
            count: 2,
            recurring: 0,
            done: 0,
            entries: [
              {
                matchId: "round3id",
                flagKey: "k3",
                flag: null,
                title: "第三轮站位",
                explanation: "",
                severity: "medium",
                startTime: now - H2,
                playerName: "Dr-Tich",
                lobbyId: "lobbyid",
                roundIndex: 2,
              },
              {
                matchId: "a1",
                flagKey: "k1",
                flag: null,
                title: "三三站位",
                explanation: "",
                severity: "medium",
                startTime: now - H2 - 1,
                playerName: "Dr-Tich",
              },
            ],
          },
        ],
      },
    };
    const opened: Array<[string, number | undefined]> = [];
    render(<StatsDashboard onOpenMatch={(id, r) => opened.push([id, r])} />);
    const nb = await screen.findByTestId("dash-notebook");
    fireEvent.click(nb.querySelector(".dash-nb-head")!);
    for (const b of screen.getAllByRole("button", { name: "打开该场 →" }))
      fireEvent.click(b);
    expect(opened).toEqual([
      ["lobbyid", 2],
      ["a1", undefined],
    ]);
  });
});

describe("3-3 的单排算平局(T620,裁决 R172)", () => {
  const draw = (over: Partial<StoredMatchMeta> = {}) =>
    meta({ kind: "shuffle", bracket: "Rated Solo Shuffle", result: "Draw", ...over });
  it("没存逐轮记录的平局:既不算胜也不算负,胜率按 6 轮里 3 胜", () => {
    expect(matchOutcome(draw())).toBe(0);
    const d = deriveDashboard([draw(), meta({ result: "win" })], "all", NOW);
    expect([d.rateWins, d.rateGames]).toEqual([3 + 1, 6 + 1]);
  });
  it("有逐轮记录时仍按轮算(3-3 本来就是平)", () => {
    const rounds = [true, false, true, false, true, false].map((win) => ({
      win,
      enemySpecIds: [64],
    })) as unknown as StoredMatchMeta["roundStats"];
    expect(matchOutcome(draw({ roundStats: rounds }))).toBe(0);
    // a modern meta: its completeness codes say every round had a winner
    expect(
      matchOutcome(
        meta({ kind: "shuffle", result: "Lose", roundStats: rounds, structuralIssues: [] }),
      ),
    ).toBe(0);
  });
  it("普通对局照旧:win → 胜,其余 → 负", () => {
    expect(matchOutcome(meta({ result: "win" }))).toBe(1);
    expect(matchOutcome(meta({ result: "Lose" }))).toBe(-1);
  });
  it("逐轮记录不全时按大厅结果(review T620-1 #2:记了 4 轮负、大厅 Win)", () => {
    const four = [false, false, false, false].map((win) => ({
      win,
      enemySpecIds: [64],
    })) as unknown as StoredMatchMeta["roundStats"];
    const sh = (result: string) =>
      meta({ kind: "shuffle", bracket: "Rated Solo Shuffle", result, roundStats: four });
    expect(matchOutcome(sh("Win"))).toBe(1);
    expect(matchOutcome(sh("Lose"))).toBe(-1);
    expect(matchOutcome(sh("Draw"))).toBe(0);
    // no lobby result to keep: the rounds decide
    expect(matchOutcome(sh("Unknown"))).toBe(-1);
  });
});

describe("只有 3 个已决的胜 + 3 个已决的负才是平(B290 审查 #1)", () => {
  const rounds = (...rs: Array<"W" | "L" | "U">) =>
    rs.map((r) => ({
      win: r === "W",
      ...(r === "U" ? { undecided: true } : {}),
      enemySpecIds: [64],
    })) as unknown as StoredMatchMeta["roundStats"];
  const sh = (result: string, roundStats: StoredMatchMeta["roundStats"]) =>
    meta({
      kind: "shuffle",
      bracket: "Rated Solo Shuffle",
      result,
      roundStats,
      structuralIssues: [],
    });
  it("3 胜 2 负 1 未决、大厅判给对面(Lose)→ 负,不是平", () => {
    const r = rounds("W", "W", "W", "L", "L", "U");
    expect(matchOutcome(sh("Lose", r))).toBe(-1);
    // no named result: the decided rounds decide
    expect(matchOutcome(sh("Unknown", r))).toBe(1);
  });
  it("日志截断的 1-1、结果 Unknown → 不是平", () => {
    expect(matchOutcome(sh("Unknown", rounds("W", "L")))).toBe(-1);
  });
  it("六轮都已决的 3-3 仍是平", () => {
    expect(
      matchOutcome(sh("Lose", rounds("W", "L", "W", "L", "W", "L"))),
    ).toBe(0);
  });
});

describe("错题本条目的胜负标签(T620)", () => {
  it("Draw → 3-3 平局,不再显示为负", async () => {
    const { notebookResultKey } = await import(
      "../src/renderer/src/components/StatsDashboard"
    );
    expect(notebookResultKey("Draw")).toBe("stats.result.draw");
    expect(notebookResultKey("Win")).toBe("stats.result.win");
    expect(notebookResultKey("Lose")).toBe("stats.result.loss");
  });
});
