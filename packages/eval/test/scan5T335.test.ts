/**
 * scan5/t335 (T335 / T336): a ledger press of Guardian Spirit is filed by
 * whether the model has it possible and whether a cast row of its own
 * stands beside it. Synthetic rows.
 */
import { describe, expect, it } from "vitest";

import type { IRoundCtx } from "../scripts/scan5/ctx";
import { load, run } from "../scripts/scan5/t335";

const T0 = 1_760_000_000_000;
const GS = "47788";

const cast = (sec: number, lineIndex: number) => ({
  spellId: GS,
  spellName: "Guardian Spirit",
  srcUnitId: "p",
  destUnitId: "p",
  timestamp: T0 + sec * 1000,
  logLine: {
    event: "SPELL_CAST_SUCCESS",
    timestamp: T0 + sec * 1000,
    parameters: [],
    lineIndex,
  },
});

function scan(seconds: number[]) {
  load({ embers: {} });
  const u = {
    id: "p",
    name: "P",
    class: 5,
    spec: "257",
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: seconds.map((s, i) => cast(s, 10 + i)),
    auraEvents: [],
    actionOut: [],
  };
  const legacy = { startTime: T0, endTime: T0 + 300_000, units: { p: u } };
  const out: Array<{ kind: string; detail: string }> = [];
  run({
    firstOwnerOfRound: true,
    start: T0,
    roundEndAt: T0 + 300_000,
    roundKey: "a|1",
    legacy,
    players: [u],
    units: [u],
    bump: () => undefined,
    violate: (
      _c: string,
      kind: string,
      _at: number,
      _key: string,
      detail: string,
    ) => out.push({ kind, detail }),
  } as unknown as IRoundCtx);
  return out;
}

describe("scan5/t335 which ledger presses have a cast row", () => {
  it("冷却内的第二次按键:impossible,且带自己的施法行", () => {
    const r = scan([10, 40]);
    expect(r.map((x) => x.kind)).toEqual([
      "Guardian Spirit | possible, cast row",
      "Guardian Spirit | impossible, cast row",
    ]);
    expect(r[1]?.detail).toContain("30.0s after the press before");
    expect(r[1]?.detail).toContain("cast row target self");
  });
  it("冷却转好之后的按键:possible", () => {
    const r = scan([10, 280]);
    expect(r.map((x) => x.kind)).toEqual([
      "Guardian Spirit | possible, cast row",
      "Guardian Spirit | possible, cast row",
    ]);
  });
});
