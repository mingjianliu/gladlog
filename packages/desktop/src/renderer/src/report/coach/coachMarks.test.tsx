// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COACH_TIPS, CoachMarks, markAllCoachMarksSeen } from "./coachMarks";

// The local jsdom has no localStorage while CI's does — install an in-memory
// shim when it is missing (precedent: report.replaylayout.test).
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

beforeEach(() => {
  ensureLocalStorage();
  localStorage.clear();
});
afterEach(() => cleanup());

describe("首次进入小提示(T582)", () => {
  it("第一次进战报出一张卡,三条;点「知道了」收起,之后不再出现", () => {
    const { unmount } = render(<CoachMarks view="report" enabled />);
    const card = screen.getByTestId("coach-report");
    expect(card.querySelectorAll("li")).toHaveLength(COACH_TIPS.report.length);
    expect(card.textContent).toContain("阵亡标记");
    fireEvent.click(card.querySelector("button")!);
    expect(screen.queryByTestId("coach-report")).toBeNull();
    unmount();
    render(<CoachMarks view="report" enabled />);
    expect(screen.queryByTestId("coach-report")).toBeNull();
  });

  it("每个视图各记各的:战报收起不影响回放", () => {
    localStorage.setItem("gladlog.coachMarks.report", "1");
    render(<CoachMarks view="replay" enabled />);
    expect(
      screen.getByTestId("coach-replay").querySelectorAll("li"),
    ).toHaveLength(2);
  });

  it("没开(组件测试、截图台)→ 不出", () => {
    render(<CoachMarks view="report" enabled={false} />);
    expect(screen.queryByTestId("coach-report")).toBeNull();
  });

  it("markAllCoachMarksSeen:截图台把所有视图标成看过", () => {
    markAllCoachMarksSeen();
    render(
      <>
        <CoachMarks view="report" enabled />
        <CoachMarks view="replay" enabled />
      </>,
    );
    expect(screen.queryByTestId("coach-report")).toBeNull();
    expect(screen.queryByTestId("coach-replay")).toBeNull();
  });

  it("关掉再打开(回放切出纯地图又切回)→ 卡按存下的状态出现", () => {
    const { rerender } = render(<CoachMarks view="report" enabled={false} />);
    expect(screen.queryByTestId("coach-report")).toBeNull();
    rerender(<CoachMarks view="report" enabled />);
    expect(screen.getByTestId("coach-report")).toBeTruthy();
  });

  // last in the file: a dismissal that could not be saved holds for the rest
  // of the session (module state)
  it("还没画出来的控件不提(round 2:统计按钮出现前不提「统计」)", () => {
    render(
      <CoachMarks view="report" enabled without={["report.coach.stats"]} />,
    );
    const card = screen.getByTestId("coach-report");
    expect(card.querySelectorAll("li")).toHaveLength(
      COACH_TIPS.report.length - 1,
    );
    // the Stats tip's own words (the drag tip also names 「统计」)
    expect(card.textContent).not.toContain("驱散");
  });

  // last in the file: a dismissal that could not be saved holds for the rest
  // of the session (module state)
  it("存不进 localStorage 时「知道了」本次会话内仍然有效(review #7)", () => {
    // a controlled stub (round 2: jsdom's own Storage ignored an override on
    // the instance, so the old test never threw)
    const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const mem = new Map<string, string>();
    let throws = 0;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: () => {
          throws++;
          throw new DOMException("full", "QuotaExceededError");
        },
        removeItem: (k: string) => void mem.delete(k),
        clear: () => mem.clear(),
      },
    });
    try {
      const { unmount } = render(<CoachMarks view="replay" enabled />);
      fireEvent.click(
        screen.getByTestId("coach-replay").querySelector("button")!,
      );
      expect(throws).toBe(1);
      expect(mem.has("gladlog.coachMarks.replay")).toBe(false);
      expect(screen.queryByTestId("coach-replay")).toBeNull();
      unmount();
      render(<CoachMarks view="replay" enabled />);
      expect(screen.queryByTestId("coach-replay")).toBeNull();
    } finally {
      if (real) Object.defineProperty(globalThis, "localStorage", real);
    }
  });
});
