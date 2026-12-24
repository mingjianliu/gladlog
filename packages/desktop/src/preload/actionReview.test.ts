import { expect, it, vi } from "vitest";

import type { GladlogApi } from "./api";

const { expose, invoke } = vi.hoisted(() => ({ expose: vi.fn(), invoke: vi.fn() }));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: expose },
  ipcRenderer: { invoke },
  webFrame: {},
}));

it("行动窗口桥接按原顺序传递库号、轮号和绝对时间", async () => {
  await import("./index");
  const api: GladlogApi = expose.mock.calls.find(([key]) => key === "gladlog")![1];
  invoke.mockResolvedValueOnce(null);
  expect(await api.matches.getActionReview("lobby", "round", 1234)).toBeNull();
  expect(invoke).toHaveBeenCalledWith("gladlog:matches:getActionReview", "lobby", "round", 1234);
});
