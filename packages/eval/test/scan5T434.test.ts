/**
 * T434 (codex 82-C-bundle-analysis #2): a kick-eaten row's printed
 * `kickersInRange=N` is asked in the total (scan5 t434 `kickerCountExact`);
 * the out-range verdict over a ready kicker with no position is a count for
 * the coordinator, out of it.
 */
import { describe, expect, it } from "vitest";

import { scan } from "../scripts/corpusFactScan5";

const inTotal = (check: string, kind: string): boolean =>
  scan.inTotal!(check, kind);

describe("T434 — kicker count accounting", () => {
  it("an exact count over a ready kicker with no position is in the total", () => {
    expect(inTotal("kickerCountExact", "readyKickerNoPosition")).toBe(true);
  });
  it("the out-range verdict's blind kicker is measured only", () => {
    expect(inTotal("blindKickerOutRangeYes", "readyKickerNoPosition")).toBe(
      false,
    );
  });
});
