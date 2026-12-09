// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import App from "../src/renderer/src/App";

afterEach(() => {
  cleanup();
  delete (window as unknown as { __gladlogFixture?: unknown }).__gladlogFixture;
});

describe("新手引导:主进程稍后才找到 WoW 目录(T577)", () => {
  it("监视开始后重读设置,引导从「选择目录」换成「正在监视」", async () => {
    let wowDirectory: string | null = null;
    let statusCb: ((s: unknown) => void) | null = null;
    let settingsReads = 0;
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        page: async () => [],
        get: async () => null,
        list: async () => [],
      },
      logs: {
        onMatchStored: () => () => {},
        onStatusChanged: (cb: (s: unknown) => void) => {
          statusCb = cb;
          return () => {};
        },
        getStatus: async () => null,
      },
      settings: {
        get: async () => {
          settingsReads++;
          return { wowDirectory };
        },
      },
    };
    render(<App />);
    const onboard = await screen.findByTestId("onboard");
    expect(onboard.querySelector(".onboard-cta")).toBeTruthy();
    // main finds the install after the window opened and starts the watcher
    wowDirectory = "C:\\World of Warcraft\\_retail_";
    await act(async () => {
      statusCb!({
        watching: true,
        logsDir: "x",
        files: [],
        latestQuarantinedFile: undefined,
      });
    });
    expect(
      screen.getByTestId("onboard").querySelector("code")?.textContent,
    ).toBe("C:\\World of Warcraft\\_retail_");
    // later status messages do not read the settings again
    const reads = settingsReads;
    await act(async () => {
      statusCb!({
        watching: true,
        logsDir: "x",
        files: [],
        latestQuarantinedFile: undefined,
      });
    });
    expect(settingsReads).toBe(reads);
  });
});
