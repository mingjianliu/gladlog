// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { StoredMatchMeta } from "../src/main/matchStore";
import App from "../src/renderer/src/App";

// GH #255 M4: a notebook entry of a shuffle round opens its lobby on that
// round — and only that open: coming back to the lobby from the match list
// opens it as usual (codex T461-1b #2).

vi.mock("../src/renderer/src/report/components/ShuffleReport", () => ({
  ShuffleReport: ({ initialRound }: { initialRound?: number }) => (
    <div data-testid="shuffle">{`round ${initialRound ?? 0}`}</div>
  ),
}));
vi.mock("../src/renderer/src/report/components/MatchReport", () => ({
  MatchReport: () => <div data-testid="match" />,
}));
vi.mock("../src/renderer/src/components/StatsDashboard", () => ({
  StatsDashboard: ({
    onOpenMatch,
  }: {
    onOpenMatch?: (id: string, round?: number) => void;
  }) => (
    <button data-testid="nb-open" onClick={() => onOpenMatch?.("A", 1)}>
      open
    </button>
  ),
}));

const NOW = Date.now();
const meta = (
  id: string,
  kind: "match" | "shuffle",
  ageH: number,
): StoredMatchMeta =>
  ({
    id,
    kind,
    bracket: kind === "shuffle" ? "Rated Solo Shuffle" : "3v3",
    zoneId: "1505",
    startTime: NOW - ageH * 3600_000,
    endTime: NOW - ageH * 3600_000 + 300_000,
    result: "win",
    storedAt: 1,
    durationS: 300,
    teams: [[{ specId: 105, classId: 11 }], [{ specId: 64, classId: 8 }]],
  }) as StoredMatchMeta;

describe("App — 错题本打开单排某一轮", () => {
  it("从错题本打开 A 第 2 轮;去 B 再从列表回 A,照常从第 1 轮开", async () => {
    const metas = [meta("A", "shuffle", 1), meta("B", "match", 2)];
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        page: async () => metas,
        list: async () => metas,
        get: async () => null,
        getLazy: async (id: string) =>
          id === "A"
            ? {
                kind: "shuffle",
                data: { rounds: [{ id: "r0" }, { id: "r1" }] },
              }
            : { kind: "match", data: { id: "b" } },
        getRound: async () => null,
      },
      logs: { onMatchStored: () => () => {} },
      settings: { get: async () => ({ wowDirectory: null }) },
    };
    render(<App initialAppView="stats" />);
    fireEvent.click(await screen.findByTestId("nb-open"));
    await waitFor(() =>
      expect(screen.getByTestId("shuffle").textContent).toBe("round 1"),
    );
    const list = screen.getByTestId("match-list");
    const row = (i: number) =>
      list.querySelectorAll("li:not(.loading-more):not(.mlr-group)")[
        i
      ] as HTMLElement;
    fireEvent.click(row(1)); // B
    await screen.findByTestId("match");
    fireEvent.click(row(0)); // back to A from the list
    await waitFor(() =>
      expect(screen.getByTestId("shuffle").textContent).toBe("round 0"),
    );
  });
});
