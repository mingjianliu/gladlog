/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T500 (GH #257 c7): the short-round DAMPENING n/a line says the
 * round "ended before dampening ramped" only when the logged stacks never
 * rose. 78ae1848 r0: 12 stacks at 1:02 and 14 at 1:07 of a 69 s round read
 * "n/a — match ended (69s) before dampening ramped (14% at end)".
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { formatDampeningForContext } from "../src/utils/dampening";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

const MATCH_START = 1_000_000;
const dose = (atMs: number, stacks: number) => {
  const d = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED_DOSE as any,
    "110310",
    MATCH_START + atMs,
    "h",
    "h",
  );
  (d.logLine as any).parameters[12] = stacks;
  return d as any;
};
const lines = (doses: any[]) =>
  formatDampeningForContext(
    "Rated Solo Shuffle",
    [makeUnit("p", { auraEvents: doses })] as any,
    MATCH_START,
    MATCH_START + 69_000,
  );

describe("T500: a short round's dampening that rose is no 'before it ramped'", () => {
  it("12 at 1:02, 14 at 1:07 of 69 s: the summary, not the n/a line", () => {
    const res = lines([dose(62_700, 12), dose(67_700, 14)]);
    expect(res[0]).not.toContain("before dampening ramped");
    expect(res[0]).toContain("ended at 14%");
  });
  it("no stack logged past the start: the n/a line as before", () => {
    const res = lines([]);
    expect(res).toHaveLength(1);
    expect(res[0]).toContain("before dampening ramped (10% at end)");
  });
});
