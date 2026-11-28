/* eslint-disable @typescript-eslint/no-explicit-any -- hand-built legacy units and rows */
/**
 * B263 review (codex 85-tk-L1-T283-b263j): `fact2Scan` `killTargetInside`
 * reads who the team hit inside a KILL ATTEMPTS bracket by the producer's
 * pick rule — the most sent among the enemies that clear the burst floor on
 * what they took — not by every row's magnitude.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { insideBracketKillTop, killTargetReading } from "../scripts/fact2Scan";

const row = (
  destUnitId: string,
  ms: number,
  effectiveAmount: number,
  over: Record<string, unknown> = {},
): any => ({
  destUnitId,
  effectiveAmount,
  spellId: "1",
  logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: ms, parameters: [] },
  ...over,
});
const held = (destUnitId: string, ms: number, amount: number): any =>
  row(destUnitId, ms, amount, {
    spellId: "357170",
    logLine: {
      event: LogEvent.SPELL_ABSORBED,
      timestamp: ms,
      parameters: [],
    },
  });
const units = [
  { id: "f1", reaction: 1, info: {} },
  { id: "e1", reaction: 2, info: {} },
  { id: "e2", reaction: 2, info: {} },
];

describe("fact2Scan killTargetInside — the producer's pick rule", () => {
  it("an enemy held up by a deferral shield's rows under the taken floor is no rival", () => {
    // e1 took 20k, Time Dilation held 40k more; e2 took 35k
    const ours = [
      {
        id: "f1",
        damageOut: [
          row("e1", 31_000, -20_000),
          held("e1", 31_500, 40_000),
          row("e2", 33_000, -35_000),
        ],
      },
    ];
    expect(insideBracketKillTop(ours, units, 1, 30_000, 43_000).top?.[0]).toBe(
      "e2",
    );
  });

  it("without deferral rows the most-hit enemy over the floor, as before", () => {
    const ours = [
      {
        id: "f1",
        damageOut: [row("e1", 31_000, -60_000), row("e2", 33_000, -35_000)],
      },
    ];
    expect(insideBracketKillTop(ours, units, 1, 30_000, 43_000).top?.[0]).toBe(
      "e1",
    );
    // nobody over the floor: no reading
    expect(
      insideBracketKillTop(
        [{ id: "f1", damageOut: [row("e1", 31_000, -20_000)] }],
        units,
        1,
        30_000,
        43_000,
      ).top,
    ).toBeUndefined();
  });

  it("a printed target under the floor is not let through on what it was sent (codex b263k #1)", () => {
    const ours = [
      {
        id: "f1",
        damageOut: [
          row("e1", 31_000, -20_000),
          held("e1", 31_500, 40_000),
          row("e2", 33_000, -35_000),
        ],
      },
    ];
    // printed [0:30–0:42]
    const r = (t: string) =>
      killTargetReading(ours, units, 1, 30_000, 43_000, t).wrong;
    expect(r("e1")).toBe(true);
    expect(r("e2")).toBe(false);
  });

  it("a wrong target is one every span of the printed seconds reads wrong (codex b263k #2)", () => {
    // the bracket closed at 42.000; e1 took 80k at 42.5 s, inside the
    // printed 0:42 but past the producer's end
    const ours = [
      {
        id: "f1",
        damageOut: [row("e2", 33_000, -35_000), row("e1", 42_500, -80_000)],
      },
    ];
    const r = (t: string) =>
      killTargetReading(ours, units, 1, 30_000, 43_000, t).wrong;
    expect(r("e2")).toBe(false);
    // …and with e1's hit at 35 s, every span reads e1: e2 is wrong
    const early = [
      {
        id: "f1",
        damageOut: [row("e2", 33_000, -35_000), row("e1", 35_000, -80_000)],
      },
    ];
    expect(killTargetReading(early, units, 1, 30_000, 43_000, "e2").wrong).toBe(
      true,
    );
  });

  it("every cut a boundary-second row allows, not only the corners (843c7fff r1 1:06–1:12)", () => {
    // printed [1:06–1:12]; the producer's bracket closed between 72.6 and
    // 72.93 s, where e1 leads 69k to 66k; [66, 72) reads e2 46k vs 36k and
    // [66, 73) e2 99k vs 69k
    const ours = [
      {
        id: "f1",
        damageOut: [
          row("e1", 67_000, -36_000),
          row("e2", 68_000, -46_000),
          row("e1", 72_500, -33_000),
          row("e2", 72_600, -20_000),
          row("e2", 72_930, -33_000),
        ],
      },
    ];
    expect(killTargetReading(ours, units, 1, 66_000, 73_000, "e1").wrong).toBe(
      false,
    );
    // e2's line is right over [66, 72) — not wrong either
    expect(killTargetReading(ours, units, 1, 66_000, 73_000, "e2").wrong).toBe(
      false,
    );
  });

  it("rows of one millisecond are never split, and an instant every bracket holds is never cut away (codex b263l #1)", () => {
    // printed [0:30–0:42]: e2 60k at 35 s, then e1 70k and e2 60k at 42.5 s
    const sameMs = [
      {
        id: "f1",
        damageOut: [
          row("e2", 35_000, -60_000),
          row("e1", 42_500, -70_000),
          row("e2", 42_500, -60_000),
        ],
      },
    ];
    expect(
      killTargetReading(sameMs, units, 1, 30_000, 43_000, "e1").wrong,
    ).toBe(true);
    // a hit at 42.000 / 30.999 is inside every bracket the seconds print
    for (const ts of [42_000, 30_999]) {
      const held = [
        {
          id: "f1",
          damageOut: [
            row("e2", 35_000, -40_000),
            row("e2", ts, -60_000),
            row("e1", 36_000, -70_000),
          ],
        },
      ];
      expect(
        killTargetReading(held, units, 1, 30_000, 43_000, "e1").wrong,
      ).toBe(true);
    }
  });

  it("the printed target must be a candidate; an exact tie is the producer's order (codex b263l #2)", () => {
    // e2 took 40k with a −40k correction: eligible on 0 sent; e1 took nothing
    const zero = [
      {
        id: "f1",
        damageOut: [
          row("e2", 33_000, -40_000),
          row("e2", 33_500, -40_000, {
            spellId: "410355",
            logLine: {
              event: LogEvent.SPELL_ABSORBED,
              timestamp: 33_500,
              parameters: [],
            },
          }),
        ],
      },
    ];
    expect(killTargetReading(zero, units, 1, 30_000, 43_000, "e1").wrong).toBe(
      true,
    );
    // both took 30k with a −40k correction each: a −10k tie, either is right
    const corr = (id: string, ms: number) =>
      row(id, ms, -40_000, {
        spellId: "410355",
        logLine: {
          event: LogEvent.SPELL_ABSORBED,
          timestamp: ms,
          parameters: [],
        },
      });
    const tie = [
      {
        id: "f1",
        damageOut: [
          row("e1", 33_000, -30_000),
          corr("e1", 33_500),
          row("e2", 34_000, -30_000),
          corr("e2", 34_500),
        ],
      },
    ];
    for (const t of ["e1", "e2"])
      expect(killTargetReading(tie, units, 1, 30_000, 43_000, t).wrong).toBe(
        false,
      );
  });
});
