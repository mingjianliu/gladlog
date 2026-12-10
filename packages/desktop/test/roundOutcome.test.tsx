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
import {
  roundOutcomeOf,
  storedRoundOutcomes,
} from "../src/shared/matchOutcome";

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

describe("旧形状的 meta(B290c 之前存的)在读时重推,拿不准时不当平(B290 第二轮)", () => {
  const r = oldShape("W", "W", "W", "L", "L", "L"); // the 6th was undecided
  it("完整性码说有回合没有胜方 → 不是平,按大厅结果(Lose → 负)", () => {
    const m = shuffle({ roundStats: r, structuralIssues: ["round-no-winner"] });
    expect(storedRoundOutcomes(m).lossesCertain).toBe(false);
    expect(matchOutcome(m)).toBe(-1);
    expect(ledgerWin(m)).toBe(false);
  });
  it("没有完整性码的更旧行 → 也不当平", () => {
    expect(matchOutcome(shuffle({ roundStats: r }))).toBe(-1);
  });
  it("完整性码说每轮都有胜方 → 六轮已决的 3-3 仍是平", () => {
    expect(matchOutcome(shuffle({ roundStats: r, structuralIssues: [] }))).toBe(
      0,
    );
  });
});
