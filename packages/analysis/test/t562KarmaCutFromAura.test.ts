/**
 * Pipeline T562 (GH #268 J4, db0c41fc D4): the Touch of Karma absorb aura
 * 125174 went up at 55.503, the monk's cast row is 1 ms later (55.504), and
 * a hunter's instant Aimed Shot came exactly 1.000 s after the aura
 * (56.503). The clause counts presses "1 s or more after it went up", yet
 * the cut ran from the cast row (56.504) and filed the 93k under "pressed
 * before that". The cut runs from the aura (`karmaUpMs`).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  karmaFeedOf,
  karmaUpMs,
  TOUCH_OF_KARMA_ABSORB_ID,
  TOUCH_OF_KARMA_ID,
} from "../src/utils/karmaFeed";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const AIMED_SHOT = "19434";
const applied = (s: number, spellId: string, src = "m", dest = "m"): any => ({
  spellId,
  timestamp: at(s),
  srcUnitId: src,
  destUnitId: dest,
  logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: at(s) },
});
const hunter: any = {
  id: "h",
  name: "Hunter-Realm",
  damageOut: [],
  spellCastEvents: [
    {
      spellId: AIMED_SHOT,
      spellName: "Aimed Shot",
      timestamp: at(56.503),
      logLine: { event: LogEvent.SPELL_CAST_START, timestamp: at(56.503) },
    },
    {
      spellId: AIMED_SHOT,
      spellName: "Aimed Shot",
      timestamp: at(56.503),
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: at(56.503) },
    },
  ],
};
const monk = (auraEvents: any[]): any => ({
  id: "m",
  damageOut: [],
  auraEvents,
  absorbsIn: [
    {
      spellId: TOUCH_OF_KARMA_ID,
      timestamp: at(56.584),
      attackerId: "h",
      absorbedAmount: 92_682,
      attackSpellId: AIMED_SHOT,
      attackSpellName: "Aimed Shot",
    },
  ],
});

describe("T562:业报之触的 1 秒截点从光环上身算,不从施法行算", () => {
  it("光环比施法行早 1 ms:正好 1.000 s 后按下的瞄准射击算 fed", () => {
    const f = karmaFeedOf(
      monk([
        applied(55.503, TOUCH_OF_KARMA_ABSORB_ID),
        applied(55.504, TOUCH_OF_KARMA_ID),
      ]),
      55.504,
      undefined,
      [hunter],
      [hunter],
      START,
    );
    expect(f.fed).toEqual([
      { playerId: "h", playerName: "Hunter-Realm", amount: 92_682 },
    ]);
    expect(f.pressedBefore).toBe(0);
  });

  it("没有光环行(或别人的、太早的):照旧从施法行算", () => {
    expect(karmaUpMs(monk([]), at(55.504))).toBe(at(55.504));
    expect(
      karmaUpMs(
        monk([applied(55.503, TOUCH_OF_KARMA_ABSORB_ID, "x")]),
        at(55.504),
      ),
    ).toBe(at(55.504));
    expect(
      karmaUpMs(monk([applied(55.3, TOUCH_OF_KARMA_ABSORB_ID)]), at(55.504)),
    ).toBe(at(55.504));
    const f = karmaFeedOf(
      monk([]),
      55.504,
      undefined,
      [hunter],
      [hunter],
      START,
    );
    expect(f.fed).toEqual([]);
    expect(f.pressedBefore).toBe(92_682);
  });

  it("光环早 51 ms(共用的 150 ms 光环先于施法行界内,codex -1 #3)", () => {
    const h = JSON.parse(JSON.stringify(hunter));
    for (const c of h.spellCastEvents) {
      c.timestamp = at(56.453);
      c.logLine.timestamp = at(56.453);
    }
    expect(
      karmaUpMs(monk([applied(55.453, TOUCH_OF_KARMA_ABSORB_ID)]), at(55.504)),
    ).toBe(at(55.453));
    const f = karmaFeedOf(
      monk([applied(55.453, TOUCH_OF_KARMA_ABSORB_ID)]),
      55.504,
      undefined,
      [h],
      [h],
      START,
    );
    expect(f.fed.map((x) => x.amount)).toEqual([92_682]);
  });
});
