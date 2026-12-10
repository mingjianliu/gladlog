// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import realMatch from "../../../../test/fixtures/real-match-sample.json";
import App from "../App";
import { ReplayView } from "../report/components/ReplayView";
import { AdvancedLoggingHelp } from "./AdvancedLoggingHelp";

type Source = Parameters<typeof ReplayView>[0]["source"];

/** The fixture's match with every unit's position samples removed, so the
 * replay has no tracks; `advanced` sets the log's advanced-logging flag. */
const noPositions = (advanced: boolean): Source => {
  const doc = structuredClone(realMatch) as unknown as Source & {
    hasAdvancedLogging: boolean;
    units: Record<string, { advancedSamples?: unknown[] }>;
  };
  doc.hasAdvancedLogging = advanced;
  for (const u of Object.values(doc.units)) u.advancedSamples = [];
  return doc;
};

describe("高级战斗记录指引(T581)", () => {
  it("三步:选项里勾选、/combatlog、之后的对局才完整", () => {
    render(<AdvancedLoggingHelp />);
    const help = screen.getByTestId("acl-help");
    expect(help.querySelectorAll("li")).toHaveLength(3);
    expect(help.textContent).toContain("高级战斗记录");
    expect(help.textContent).toContain("/combatlog");
  });

  it("回放空态:这场没开高级记录 → 出指引;开了但没有位置 → 不出", () => {
    const { unmount } = render(<ReplayView source={noPositions(false)} />);
    expect(
      screen.getByText(/No position data|没有位置数据|无位置数据/),
    ).toBeTruthy();
    expect(screen.getByTestId("acl-help")).toBeTruthy();
    unmount();
    render(<ReplayView source={noPositions(true)} />);
    expect(screen.queryByTestId("acl-help")).toBeNull();
  });

  it("新手引导:选目录那一屏带上指引", async () => {
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        page: async () => [],
        get: async () => null,
        list: async () => [],
      },
      logs: { onMatchStored: () => () => {} },
      settings: { get: async () => ({ wowDirectory: null }) },
    };
    render(<App />);
    const onboard = await screen.findByTestId("onboard");
    expect(onboard.querySelector("[data-testid=acl-help]")).toBeTruthy();
  });
  it("新手引导:已经找到 WoW 目录(正在监控)那一屏也带上指引(B290 审查)", async () => {
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        page: async () => [],
        get: async () => null,
        list: async () => [],
      },
      logs: { onMatchStored: () => () => {} },
      settings: {
        get: async () => ({ wowDirectory: "C:/Games/World of Warcraft/_retail_" }),
      },
    };
    render(<App />);
    const onboard = await screen.findByTestId("onboard");
    expect(onboard.textContent).toContain("_retail_");
    expect(onboard.querySelector("[data-testid=acl-help]")).toBeTruthy();
  });
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { __gladlogFixture?: unknown }).__gladlogFixture;
});
