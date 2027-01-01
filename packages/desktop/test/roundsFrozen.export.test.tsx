// @vitest-environment jsdom
/** `roundsFrozen.test.ts` for the page the image export draws: every panel of a
 * report mounted, on a frozen round, the action stack on. */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { setRoundsFrozenForTest } from "@gladlog/analysis/src/utils/combatMemo";
import { stackCounts } from "@gladlog/analysis/src/utils/stackReadiness";
import { render, screen, waitFor } from "@testing-library/react";

import { ExportReportPage } from "../src/renderer/src/report/ExportReportPage";
import { storedRounds } from "./support/productSurface";
import { AFTER_1215, writtenRound } from "./support/writtenRounds";

type Page = { __gladlogFixture?: unknown; __gladlogExportReady?: boolean };

describe("导出页", () => {
  it("回合冻住、行动栈开着:画得出来,没有人改写,都有绑定", async () => {
    const { source } = storedRounds(writtenRound(AFTER_1215))[0]!;
    const page = window as unknown as Page;
    page.__gladlogFixture = {
      matches: {
        get: async () => ({ schemaVersion: 1, kind: "match", data: source }),
      },
      icon: { get: async () => null },
    };
    page.__gladlogExportReady = undefined;
    const logged = vi.spyOn(console, "error");
    const back = setActionStack("D", { unknown: "drop" });
    setRoundsFrozenForTest(true);
    stackCounts.errors.clear();
    stackCounts.readings.clear();
    try {
      render(<ExportReportPage matchId="m" roundSeq={null} range={null} />);
      expect(
        await screen.findByTestId("rpt-overflow-btn", {}, { timeout: 30_000 }),
      ).toBeTruthy();
      await waitFor(() => expect(page.__gladlogExportReady).toBe(true), {
        timeout: 30_000,
      });
      // the page did ask the stack
      expect(stackCounts.readings.size).toBeGreaterThan(0);
      expect([...stackCounts.errors]).toEqual([]);
      const thrown = logged.mock.calls.filter((c) =>
        /TypeError|read only|not extensible/.test(c.map(String).join(" ")),
      );
      expect(thrown).toEqual([]);
    } finally {
      setRoundsFrozenForTest(false);
      back();
      logged.mockRestore();
      delete page.__gladlogFixture;
    }
  }, 90_000);
});
