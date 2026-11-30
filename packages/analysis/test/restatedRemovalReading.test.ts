import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { restatedRemovalReading } from "../src/utils/auraRebroadcast";

/** Pipeline T397 (ruling X (i)): one predicate for the [PRESS] line's
 * overlap reading and the gate's life of the row it read. */
const row = (event: string, timestamp: number) => ({
  logLine: { event, timestamp },
});
const cast = (spellId: string, timestamp: number) => ({
  spellId,
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp },
});
const { SPELL_AURA_APPLIED: A, SPELL_AURA_REMOVED: R } = LogEvent;

describe("restatedRemovalReading", () => {
  it("a REMOVED with no APPLIED after it is an end", () => {
    expect(restatedRemovalReading([row(A, 0), row(R, 3000)], 1, [], "1")).toBe(
      "end",
    );
  });

  it("re-stated within 1 ms with the presser's next press 6 ms after it: a later press (12.1.5 Between the Eyes)", () => {
    const rows = [row(A, 0), row(R, 994), row(A, 994)];
    expect(restatedRemovalReading(rows, 1, [cast("1", 1000)], "1")).toBe(
      "later-press",
    );
  });

  it("…the press being read is never its own later press", () => {
    const own = cast("1", 1000);
    const rows = [row(A, 0), row(R, 994), row(A, 994)];
    expect(restatedRemovalReading(rows, 1, [own], "1", own)).toBe("same-aura");
  });

  it("re-stated with no press around it: the same aura (a Rewind, 0f780baf r2)", () => {
    const rows = [row(A, 0), row(R, 937), row(A, 937)];
    expect(restatedRemovalReading(rows, 1, [cast("2", 900)], "1")).toBe(
      "same-aura",
    );
    // a press of the spell outside the window is none either
    expect(restatedRemovalReading(rows, 1, [cast("1", 300)], "1")).toBe(
      "same-aura",
    );
  });

  it("an APPLIED 2 ms later, or stamped before the REMOVED, re-states nothing", () => {
    expect(
      restatedRemovalReading([row(A, 0), row(R, 994), row(A, 996)], 1, [], "1"),
    ).toBe("end");
    expect(
      restatedRemovalReading([row(A, 0), row(R, 994), row(A, 992)], 1, [], "1"),
    ).toBe("end");
  });
});
