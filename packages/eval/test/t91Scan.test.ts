/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5/t91 `burstRatePastSliceEnd`: a burst window past the slice's end is
 * counted, and it is a violation only while the product's ratio sits under
 * the one the log's own seconds give.
 */
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  controlledMs,
  rateVerdict,
  run,
  sideDamage,
} from "../scripts/scan5/t91";

const START = 1_700_000_000_000;
const at = (s: number) => START + Math.round(s * 1000);
const END_S = 100;

beforeAll(async () => {
  await ensureAnalysisData();
});

function scan(
  pressS: number,
  opts: { afterEnd?: number[]; stunnedFromS?: number } = {},
) {
  const enemy: any = makeUnit("enemy-1", {
    name: "Warrior",
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Fury,
    reaction: CombatUnitReaction.Hostile,
    info: {} as never,
    spellCastEvents: [
      makeSpellCastEvent("1719", at(pressS), "enemy-1", "x", "enemy-1"),
      makeSpellCastEvent("107574", at(pressS), "enemy-1", "x", "enemy-1"),
    ],
  });
  const friend: any = makeUnit("player-1", {
    name: "Friend",
    info: {} as never,
    ...(opts.stunnedFromS === undefined
      ? {}
      : {
          class: CombatUnitClass.Priest,
          spec: CombatUnitSpec.Priest_Holy,
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "408",
              at(opts.stunnedFromS),
              "enemy-1",
              "player-1",
            ),
          ],
        }),
    damageIn: [
      ...Array.from({ length: END_S }, (_, s) =>
        makeDamageEvent(at(s + 0.5), s >= pressS ? 4000 : 1000, "player-1"),
      ),
      // rows the unit arrays keep after the slice's end
      ...(opts.afterEnd ?? []).map((s) =>
        makeDamageEvent(at(s), 50_000, "player-1"),
      ),
    ],
  });
  const seen: string[] = [];
  let checked = 0;
  let cc = 0;
  run({
    owner: friend,
    players: [enemy, friend],
    legacy: {
      units: { [enemy.id]: enemy, [friend.id]: friend },
      startInfo: { zoneId: "1672" },
    },
    start: START,
    end: at(END_S),
    violate: (c: string, kind: string) => seen.push(`${c}|${kind}`),
    bump: (c: string) => {
      if (c === "burstRatePastSliceEnd") checked++;
      else cc++;
    },
  } as any);
  return { checked, cc, seen };
}

describe("scan5/t91 burstRatePastSliceEnd", () => {
  it("reads the side's damage in a span and over the slice, no row after its end", () => {
    const u: any = {
      damageIn: [
        makeDamageEvent(at(1), 10),
        makeDamageEvent(at(9), 30),
        makeDamageEvent(at(11), 500),
      ],
    };
    expect(sideDamage([u], START, 5, 10, 10)).toEqual({
      inSpan: 30,
      total: 40,
    });
  });

  it("leaves out the health a teammate moved onto a unit (pipeline T223, the product's own test)", () => {
    const link: any = {
      ...makeDamageEvent(at(9), 70),
      spellId: "98021",
      srcUnitId: "Player-ally",
      srcUnitFlags: 0x511,
      destUnitFlags: 0x511,
    };
    const u: any = {
      id: "Player-u",
      reaction: 1,
      damageIn: [makeDamageEvent(at(1), 10), makeDamageEvent(at(9), 30), link],
    };
    expect(sideDamage([u], START, 5, 10, 10)).toEqual({
      inSpan: 30,
      total: 40,
    });
  });

  it("a window inside the slice is not counted", () => {
    expect(scan(40)).toEqual({ checked: 0, cc: 0, seen: [] });
  });

  it("a window past the slice's end is counted, and the product's ratio is the log's", () => {
    expect(scan(90)).toEqual({ checked: 1, cc: 0, seen: [] });
  });

  it("…also with rows after the slice's end in the arrays (codex 85-tk-G-T91-1 #1)", () => {
    expect(scan(90, { afterEnd: [100.4, 103, 108] })).toEqual({
      checked: 1,
      cc: 0,
      seen: [],
    });
  });
});

describe("scan5/t91 burstHealerCcPastSliceEnd", () => {
  it("the ms under a control aura, runs merged and an open one closed at the span's end", () => {
    const row = (event: LogEvent, id: string, s: number) =>
      makeAuraEvent(event, id, at(s), "enemy-1", "player-1");
    const u = {
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, "408", 2),
        row(LogEvent.SPELL_AURA_APPLIED, "853", 4),
        row(LogEvent.SPELL_AURA_REMOVED, "408", 6),
        row(LogEvent.SPELL_AURA_REMOVED, "853", 8),
        // not a control
        row(LogEvent.SPELL_AURA_APPLIED, "1719", 8),
        row(LogEvent.SPELL_AURA_APPLIED, "408", 18),
      ],
    };
    // 2–8 s cut to 5–8, then 18–20 still open
    expect(controlledMs(u, at(5), at(20))).toBe(5000);
    expect(controlledMs(u, at(9), at(17))).toBe(0);
  });

  it("a BROKEN row its aura's REMOVED follows does not end the run (codex 85-tk-G-T91-1b #2)", () => {
    const row = (event: LogEvent, s: number) =>
      makeAuraEvent(event, "118", at(s), "enemy-1", "player-1");
    const u = {
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 99.5),
        row(LogEvent.SPELL_AURA_BROKEN_SPELL, 99.9),
        row(LogEvent.SPELL_AURA_REMOVED, 99.94),
      ],
    };
    expect(controlledMs(u, at(99.5), at(100))).toBe(440);
  });

  it("two casters' stuns of one id are two runs (codex 85-tk-L6-T371-1 #3)", () => {
    const row = (event: LogEvent, src: string, s: number) =>
      makeAuraEvent(event, "853", at(s), src, "player-1");
    const u = {
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-1", 11),
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-2", 12.5),
        row(LogEvent.SPELL_AURA_REMOVED, "enemy-1", 13),
        row(LogEvent.SPELL_AURA_REMOVED, "enemy-2", 16),
      ],
    };
    // 11–13 and 12.5–16: 11–16 of the 10–16 span; keyed by spell, 2 s
    expect(controlledMs(u, at(10), at(16))).toBe(5000);
  });

  it("a second caster's REFRESH opens no run (codex 85-tk-L6-T371-2)", () => {
    const row = (event: LogEvent, src: string, s: number) =>
      makeAuraEvent(event, "853", at(s), src, "player-1");
    const u = {
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, "enemy-1", 11),
        row(LogEvent.SPELL_AURA_REFRESH, "enemy-2", 12.5),
        row(LogEvent.SPELL_AURA_REMOVED, "enemy-1", 13),
        row(LogEvent.SPELL_AURA_REMOVED, "enemy-2", 16),
      ],
    };
    expect(controlledMs(u, at(10), at(16))).toBe(2000);
  });

  it("a control with no REMOVED ends at its official length, as the product closes it (codex 80-PIPE-267-M8 #4)", () => {
    const row = (event: LogEvent, s: number) =>
      makeAuraEvent(event, "118", at(s), "enemy-1", "player-1");
    // Polymorph lands at 1:30, no REMOVED; the slice ends at 1:40
    const u = { auraEvents: [row(LogEvent.SPELL_AURA_APPLIED, 90)] };
    // its official 6 s: 60 % of the 10 s, not the slice's whole 100 %
    expect(controlledMs(u, at(90), at(100))).toBe(6000);
    // re-APPLIED at 1:33 with no REMOVED and no cast: the game re-sent it
    // inside its 6 s (`reAppliedIsSameApplication`) — one run, 1:30–1:36
    // (codex 80-PIPE-267-M8-2 #1: this test had pinned 9 s)
    const resent = {
      id: "player-1",
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 90),
        row(LogEvent.SPELL_AURA_APPLIED, 93),
      ],
    };
    expect(controlledMs(resent, at(90), at(100))).toBe(6000);
  });

  it("a recast of an open control is a new run, as the product splits it (codex 80-PIPE-267-M8-2 #1)", () => {
    const row = (event: LogEvent, s: number) =>
      makeAuraEvent(event, "118", at(s), "enemy-1", "player-1");
    const mage = (castAt: number[]) => ({
      id: "enemy-1",
      spellCastEvents: castAt.map((s) =>
        makeSpellCastEvent("118", at(s), "player-1", "Target", "enemy-1"),
      ),
    });
    const casterOf = (castAt: number[]) => (id: string) =>
      id === "enemy-1" ? mage(castAt) : undefined;
    // Polymorph at 1:33, recast by the same mage at 1:37 logged as a REFRESH
    // with no REMOVED: 1:33–1:37, then 1:37 to the slice end at 1:40 — 7 s,
    // the producer's 70 %; read as one run capped at 6 s it was 60 %
    const refreshed = {
      id: "player-1",
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 93),
        row(LogEvent.SPELL_AURA_REFRESH, 97),
      ],
    };
    expect(controlledMs(refreshed, at(90), at(100), casterOf([93, 97]))).toBe(
      7000,
    );
    // the same REFRESH with no cast behind it stays inside the run: 6 s
    expect(controlledMs(refreshed, at(90), at(100), casterOf([93]))).toBe(6000);
    // a recast logged as a second APPLIED inside the first one's length:
    // 1:30–1:33, then 1:33–1:39
    const reapplied = {
      id: "player-1",
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 90),
        row(LogEvent.SPELL_AURA_APPLIED, 93),
      ],
    };
    expect(controlledMs(reapplied, at(90), at(100), casterOf([90, 93]))).toBe(
      9000,
    );
  });

  it("a label the log's ratio moves is reported inside the ratio tolerance too (codex 85-tk-G-T91-1b #1)", () => {
    // score 4.01 (High) on a ratio the product read 1 % low: 3.97, Moderate
    const high = rateVerdict(
      { damageRatio: 0.99, dangerScore: 3.9699, dangerLabel: "Moderate" },
      1,
    );
    expect(high).toEqual({ kind: "label reads low", logLabel: "High" });
    // …and 1 % high the other way
    expect(
      rateVerdict(
        { damageRatio: 1.01, dangerScore: 4.02, dangerLabel: "High" },
        1,
      ).kind,
    ).toBe("label reads high");
    // a hair off with the label standing is nothing; past 2 % it is
    expect(
      rateVerdict({ damageRatio: 0.99, dangerScore: 5, dangerLabel: "High" }, 1)
        .kind,
    ).toBeUndefined();
    expect(
      rateVerdict({ damageRatio: 0.9, dangerScore: 5, dangerLabel: "High" }, 1)
        .kind,
    ).toBe("ratio off, same label");
  });

  it("a healer stunned through all the slice shows of the window: counted, the score's share is the log's", () => {
    expect(scan(98, { stunnedFromS: 98 })).toEqual({
      checked: 1,
      cc: 1,
      seen: [],
    });
    expect(scan(96, { stunnedFromS: 98 })).toEqual({
      checked: 1,
      cc: 1,
      seen: [],
    });
  });
});
