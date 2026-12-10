// @vitest-environment jsdom
/**
 * B290 review 2: "an undecided round is no loss" — one round reading
 * (shared/matchOutcome.ts `roundOutcomeOf` / `storedRoundOutcomes`) for the
 * dashboard's rate and matchups, the shuffle report's header and tabs, the
 * lobby outcome and the ledger; old-shape metas re-derive it on load.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ledgerWin } from "../src/main/learning";
import type { StoredMatchMeta } from "../src/main/matchStore";
import {
  deriveDashboard,
  matchOutcome,
} from "../src/renderer/src/components/dashboard";
import { ShuffleHead } from "../src/renderer/src/report/components/ShuffleReport";
import { roundOutcomeOf } from "../src/shared/matchOutcome";

const NOW = new Date("2026-07-18T20:00:00Z").getTime();
type R = "W" | "L" | "U";
/** new shape: an undecided round carries the mark */
const marked = (...rs: R[]) =>
  rs.map((r) => ({
    win: r === "W",
    ...(r === "U" ? { undecided: true as const } : {}),
    enemySpecIds: [64],
  }));
/** old shape (stored before B290c): an undecided round is `win: false` */
const oldShape = (...rs: R[]) =>
  rs.map((r) => ({ win: r === "W", enemySpecIds: [64] }));
const shuffle = (over: Partial<StoredMatchMeta>): StoredMatchMeta =>
  ({
    id: Math.random().toString(36).slice(2),
    kind: "shuffle",
    bracket: "Rated Solo Shuffle",
    zoneId: "1505",
    startTime: NOW - 3_600_000,
    endTime: NOW - 3_000_000,
    result: "Lose",
    storedAt: 1,
    ...over,
  }) as StoredMatchMeta;

describe("一个回合的胜负:没有胜方的回合不算输(B290 第二轮)", () => {
  it("roundOutcomeOf:winningTeamId null 对 playerTeamId 0 是未决,不是输", () => {
    expect(roundOutcomeOf({ winningTeamId: null, playerTeamId: 0 })).toBe(
      "undecided",
    );
    expect(roundOutcomeOf({ winningTeamId: 0, playerTeamId: 0 })).toBe("win");
    expect(roundOutcomeOf({ winningTeamId: 1, playerTeamId: 0 })).toBe("loss");
  });

  it("#1 胜率:3 胜 2 负 1 未决按 3-2(60 %)算", () => {
    const d = deriveDashboard(
      [shuffle({ roundStats: marked("W", "W", "W", "L", "L", "U") })],
      "all",
      NOW,
    );
    expect([d.rateWins, d.rateGames]).toEqual([3, 5]);
  });

  it("#2 回合页头:未决的回合两边都不算,页头 3-2,第 6 个标签不是「负」", () => {
    render(
      <ShuffleHead
        roundCount={6}
        result="Lose"
        outcomes={["win", "win", "win", "loss", "loss", "undecided"]}
        active={0}
      />,
    );
    expect(document.querySelector(".rpt-shuffle-title")!.textContent).toContain(
      "3-2",
    );
    const tabs = screen.getAllByRole("tab");
    expect(tabs[5]!.className).not.toMatch(/\bl\b/);
    expect(tabs[5]!.className).not.toMatch(/\bw\b/);
  });

  it("#3 存了 7 轮(3 胜 3 负 1 未决)、大厅判给对面 → 负,不是平", () => {
    expect(
      matchOutcome(
        shuffle({ roundStats: marked("W", "W", "W", "L", "L", "L", "U") }),
      ),
    ).toBe(-1);
  });
});

describe("没有未决标记的旧 meta(B290c 之前存的)照 0.3.2 按回合读,不重新解释(用户 12-10,B290 第三轮)", () => {
  it("新存的(带标记)和旧的不同:记了 4 轮负、大厅 Win 的不全记录,新的按大厅结果(+1),旧的照 0.3.2 按回合(-1)", () => {
    const four = oldShape("L", "L", "L", "L");
    expect(
      matchOutcome(
        shuffle({ result: "Win", roundStats: four, roundOutcomesMarked: true }),
      ),
    ).toBe(1);
    expect(matchOutcome(shuffle({ result: "Win", roundStats: four }))).toBe(-1);
  });
  it("第三轮 #1:旧的 4-2、存成 Lose、没有完整性码 → 胜(+1),和 0.3.2 一样", () => {
    const m = shuffle({ roundStats: oldShape("W", "W", "W", "W", "L", "L") });
    expect(matchOutcome(m)).toBe(1);
    expect(ledgerWin(m)).toBe(true);
  });
  it("T619 之前存的、六轮已决的 3-3、存成 Lose(真实形状,如 07677a9c)→ 平,和 0.3.2 一样", () => {
    const m = shuffle({ roundStats: oldShape("W", "L", "W", "L", "W", "L") });
    expect(matchOutcome(m)).toBe(0);
    expect(ledgerWin(m)).toBeNull();
  });
  it("第三轮 #2(已记录、不修):没标记的 3 胜 2 负 1 未决、存成 Lose,和上一条逐字节相同,照 0.3.2 读成平", () => {
    // recorded case (user 12-10): an unmarked meta cannot tell this from the
    // decided 3-3 above; 0 real occurrences (605 / 1215 / r2100)
    const m = shuffle({
      roundStats: oldShape("W", "W", "W", "L", "L", "L"),
      structuralIssues: ["roster-size"],
    });
    expect(matchOutcome(m)).toBe(0);
  });
});
