// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { RoundOverview } from "../src/renderer/src/report/components/RoundOverview";
import { inspectRound } from "../src/renderer/src/report/derive/roundInspector";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

it("labels a dated health reading without sending it to the coach draft", async () => {
  const replay = await inspectRound(loadRealMatchFixture());
  const frame = replay.at(12, "live");
  const append = vi.fn();
  const controls = {
    choose: vi.fn(),
    rescue: vi.fn(),
    details: vi.fn(),
    seek: vi.fn(),
  };
  const show = (estimate: boolean) => {
    const sample = { hp: 73, ageMs: 2250, line: 13 };
    return (
      <RoundOverview
        replay={replay}
        frame={{
          ...frame,
          facts(id) {
            const actual = frame.facts(id);
            if (id !== replay.players[0]!.id) return actual;
            return {
              ...actual,
              vitals: {
                ...actual.vitals,
                hp: null,
                healthDeath: null,
                hpEstimate: estimate ? sample : null,
                hpHistory: estimate ? null : sample,
              },
            };
          },
        }}
        at={12}
        index={0}
        append={append}
        {...controls}
      />
    );
  };
  const view = render(show(false));
  expect(screen.getAllByText("当前未知 · 2.25 秒前实测 73.0%")).toHaveLength(2);
  fireEvent.click(screen.getByTestId("round-summary-draft"));
  expect(append.mock.lastCall?.[0]).not.toContain("73.0");
  view.rerender(show(true));
  expect(
    screen.getAllByText("未知 · 最近估计 73.0% · 样本距今 2.25 秒"),
  ).toHaveLength(2);
  expect(screen.queryByText("当前未知 · 2.25 秒前实测 73.0%")).toBeNull();
  fireEvent.click(screen.getByTestId("round-summary-draft"));
  expect(append.mock.lastCall?.[0]).not.toContain("73.0");
});
