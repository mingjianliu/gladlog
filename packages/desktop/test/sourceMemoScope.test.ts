/** What a result is kept under besides its source (`onSourceMemoScope`): the
 * hook is a pair of questions and holds no value itself. */
import {
  onSourceMemoScope,
  resetSourceMemoForTest,
  sourceMemo,
} from "../src/renderer/src/report/derive/sourceMemo";
import type { ReportSource } from "../src/renderer/src/report/derive/types";

describe("存下的结果按读法分开", () => {
  it("读法不同,同一个键各存各的;进栈只在开着时问", () => {
    resetSourceMemoForTest(true);
    let under = "";
    const enter = vi.fn();
    onSourceMemoScope({ of: () => under, enter });
    const source = { id: "m" } as ReportSource;
    const ask = (v: string) => sourceMemo(source, "k", () => v);
    expect([ask("off"), ask("again")]).toEqual(["off", "off"]);
    expect(enter).not.toHaveBeenCalled();
    under = "D|drop";
    expect([ask("on"), ask("again")]).toEqual(["on", "on"]);
    expect(enter).toHaveBeenCalledTimes(1);
    under = "";
    expect(ask("again")).toBe("off");
  });
});
