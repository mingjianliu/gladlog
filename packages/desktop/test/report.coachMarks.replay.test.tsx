// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ReplayView } from "../src/renderer/src/report/components/ReplayView";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

// The local jsdom has no localStorage while CI's does (precedent:
// report.replaylayout.test).
function ensureLocalStorage(): void {
  if (globalThis.localStorage) return;
  const mem = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
      clear: () => mem.clear(),
    },
  });
}

const m = loadRealMatchFixture();
const layout = (mode: "split" | "map" | "gcd") =>
  localStorage.setItem("gladlog.replaySplit", JSON.stringify({ mode }));

beforeEach(() => {
  ensureLocalStorage();
  localStorage.clear();
});
afterEach(() => cleanup());

describe("回放小提示跟着泳道走(T582 review #5)", () => {
  it("纯地图布局没有泳道 → 不出卡;地图 + GCD、纯 GCD → 出", () => {
    layout("map");
    const { unmount } = render(<ReplayView source={m} coachMarks />);
    expect(screen.queryByTestId("coach-replay")).toBeNull();
    unmount();
    for (const mode of ["split", "gcd"] as const) {
      layout(mode);
      const r = render(<ReplayView source={m} coachMarks />);
      expect(screen.getByTestId("coach-replay")).toBeTruthy();
      r.unmount();
    }
  });

  it("没开 coachMarks(组件测试、截图台)→ 不出", () => {
    layout("split");
    render(<ReplayView source={m} />);
    expect(screen.queryByTestId("coach-replay")).toBeNull();
  });
});
