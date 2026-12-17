// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { RoundRiskPanel } from "../src/renderer/src/report/components/RoundRiskPanel";

it("shows missing health and separates the matched warning and final-moment windows", async () => {
  const start = 10000;
  const replay = {
    start,
    duration: 10,
    deaths: [{ i: 0, t: 8 }],
    players: [{ id: "a", name: "甲", spec: "Mage", side: 0, healer: false }],
    riskAt: (second: number) => [
      second === 2 || second >= 8 ? null : second === 4 ? 0.9 : second / 10,
    ],
    at: (second: number) => ({
      units: [{
        hp: second === 2 ? null : second === 5 ? 10 : 50,
        dead: second >= 8,
        sampleMs: second === 2 ? start : start + second * 1000,
      }],
    }),
  };
  const seek = vi.fn(), append = vi.fn(), choose = vi.fn();
  const renderAt = (at: number) => (
    <RoundRiskPanel replay={replay} at={at} index={0} {...{ seek, append, choose }} />
  );
  const view = render(renderAt(2));
  await screen.findByTestId("risk-panel");
  expect(screen.getAllByText(/血量读数已过期 · 2.000s/)).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /加入提问草稿/ })).toBeNull();

  const early = screen.getByRole("heading", { name: "首死前 2–5 秒 · 提前预警回看" });
  const terminal = screen.getByRole("heading", { name: "首死前最后 2 秒 · 临死定位" });
  fireEvent.click(within(early.parentElement!).getByRole("button", { name: /综合评分/ }));
  expect(seek).toHaveBeenLastCalledWith(4);
  fireEvent.click(within(early.parentElement!).getByRole("button", { name: /血量参照/ }));
  expect(seek).toHaveBeenLastCalledWith(5);
  fireEvent.click(within(terminal.parentElement!).getByRole("button", { name: /综合评分/ }));
  expect(seek).toHaveBeenLastCalledWith(7.5);

  view.rerender(renderAt(5));
  fireEvent.click(screen.getByRole("button", { name: /加入提问草稿/ }));
  expect(append).toHaveBeenCalledWith(expect.stringContaining("血量 · 10% · 新鲜样本"));
});
