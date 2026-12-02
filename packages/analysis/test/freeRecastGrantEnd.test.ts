/**
 * Pipeline T361 (codex 85-tk-L10-T359-1c #6, 85-tk-L10-T361-1 #1–#3): an
 * unused free-recast grant (`freeRecastUntil`) is read through
 * `CD_INSTANT_SLACK_S` like the cooldown itself. The exact-instant reading
 * `cdAvailableAt(view, s − CD_INSTANT_SLACK_S)` holds it to its own end — the
 * ledger free-press classifier's `c.timeSeconds <= opener.freeRecastUntil` —
 * and the rendered-second reading `cdAvailableAt(view, s)` answers for
 * s + 0.5. Reading the end at the query instant instead kept the grant 0.5 s
 * past its end for every exact-instant reader (cd-hoarded's rejected-press
 * credit, its feasibility window), and under a recovery-rate window (Blessing
 * of the Bronze) compared the warped instant.
 */
import { describe, expect, it } from "vitest";

import { CD_INSTANT_SLACK_S, cdAvailableAt } from "../src/utils/cooldowns";

const exact = (cd: never, s: number) =>
  cdAvailableAt(cd, s - CD_INSTANT_SLACK_S);

describe("a free-recast grant on the shared slack convention (T361)", () => {
  const cd = {
    casts: [{ timeSeconds: 10, freeRecastUntil: 13.6 }],
    cooldownSeconds: 90,
    neverUsed: false,
  } as never;
  it("exact instant: ready to the grant's own end, out after it", () => {
    expect(exact(cd, 13.1)).toBe(true);
    expect(exact(cd, 13.6)).toBe(true);
    expect(exact(cd, 13.61)).toBe(false);
  });
  it("rendered second: the reading at s answers for s + 0.5", () => {
    expect(cdAvailableAt(cd, 13.1)).toBe(true);
    expect(cdAvailableAt(cd, 13.11)).toBe(false);
  });
  it("under a recovery-rate window the grant still ends at its own instant", () => {
    const bronze = {
      casts: [{ timeSeconds: 10.02, freeRecastUntil: 16.02 }],
      cooldownSeconds: 90,
      neverUsed: false,
      rateWindows: [{ fromSeconds: 0, toSeconds: 60, mult: 1.15 }],
    } as never;
    expect(exact(bronze, 16)).toBe(true);
    expect(exact(bronze, 16.02)).toBe(true);
    expect(exact(bronze, 16.05)).toBe(false);
  });
});
