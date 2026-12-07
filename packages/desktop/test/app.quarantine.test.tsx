// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";

import type { LogsStatusSnapshot } from "../src/preload/api";
import App from "../src/renderer/src/App";

it("列表显示最新隔离文件,忽略过期快照,可打开监控状态", async () => {
  let publish!: (s: LogsStatusSnapshot) => void;
  let resolve!: (s: LogsStatusSnapshot) => void;
  const snapshot = new Promise<LogsStatusSnapshot>((done) => { resolve = done; });
  const file = "WoWCombatLog-test.txt";
  const healthy = { watching: true, logsDir: "/Logs", files: [] };
  const bad = { ...healthy, latestQuarantinedFile: file };
  const fixture = {
    logs: {
      getStatus: () => snapshot,
      onStatusChanged: (cb: typeof publish) => { publish = cb; return () => {}; },
      onMatchStored: () => () => {},
    },
    matches: { page: async () => [], list: async () => [] },
    settings: { get: async () => ({ wowDirectory: "/Logs" }) },
  };
  vi.stubGlobal("__gladlogFixture", fixture);
  try {
    render(<App initialDevZone="diag" />);
    await act(async () => { publish(bad); resolve(healthy); });
    expect(screen.getByText(file, { exact: false })).toBeTruthy();
    act(() => publish(healthy));
    expect(screen.queryByText(file, { exact: false })).toBeNull();
    act(() => publish(bad));
    fireEvent.click(screen.getByRole("button", { name: "查看日志状态" }));
    expect(await screen.findByText("WoW 目录")).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});
