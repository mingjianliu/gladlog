/**
 * Pipeline T621 (GH #268 A1, user ruling R173): an ally's shield laid by its
 * press's carrier buff — Holy Bulwark 432459 puts 432496 on its target, and
 * 432496 lays the shield 432607 again every 2 s — is a pressed shield for as
 * long as the holder carries that buff, and so is the copy a self-press puts
 * on a teammate (Lightsmith's Solidarity). A carrier no press put up is not.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  ALLY_SHIELD_CARRIER_END_SLACK_MS,
  ALLY_SHIELD_CARRIER_LAND_MAX_MS,
  allyShieldCarrierSpansMs,
  ownPressedShieldSpansMs,
} from "../src/utils/enemyDefensives";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T = 1_000_000;
const PRESS = "432459";
const CARRIER = "432496";
const SHIELD = "432607";
const aura = (spellId: string, event: LogEvent, ms: number, dest = "ally") => ({
  spellId,
  srcUnitId: "pal",
  destUnitId: dest,
  timestamp: T + ms,
  logLine: { event, timestamp: T + ms },
});
const absorb = (ms: number) => ({
  spellId: SHIELD,
  srcUnitId: "pal",
  absorbedAmount: 20_000,
  timestamp: T + ms,
  logLine: { timestamp: T + ms },
});
const paladin = (presses: Array<[number, string]>) =>
  ({
    id: "pal",
    spellCastEvents: presses.map(([ms, dest]) => ({
      spellId: PRESS,
      destUnitId: dest,
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: T + ms },
    })),
  }) as never;
const ally = (auraEvents: unknown[], absorbs: number[]) =>
  ({
    id: "ally",
    absorbsIn: absorbs.map(absorb),
    spellCastEvents: [],
    auraEvents,
  }) as never;
const A = LogEvent.SPELL_AURA_APPLIED;
const R = LogEvent.SPELL_AURA_REMOVED;
/** the carrier 1.04 s after the press, to 21.05 s — 0358b549's first press */
const carried = [aura(CARRIER, A, 1037), aura(CARRIER, R, 21_049)];

describe("T621 队友的盾由按键的载体光环铺出来", () => {
  it("按键后 1 秒多才落地的第一段、之后每 2 秒重铺的各段,都算按过", () => {
    const pal = paladin([[0, "ally"]]);
    const u = ally(carried, [1500, 13_100, 21_100]);
    expect(allyShieldCarrierSpansMs(u, pal, SHIELD)).toEqual([
      {
        pressMs: T,
        fromMs: T + 1037,
        toMs: T + 21_049 + ALLY_SHIELD_CARRIER_END_SLACK_MS,
      },
    ]);
    const span = (from: number, to: number) =>
      ownPressedShieldSpansMs(u, SHIELD, T + from, T + to, pal);
    // 1.05 s after the press: past the 1 s pairing
    expect(span(1049, 12_917)).toEqual([
      { fromMs: T + 1049, toMs: T + 12_917 },
    ]);
    expect(span(13_057, 13_157)).toEqual([
      { fromMs: T + 13_057, toMs: T + 13_157 },
    ]);
    // the last pulse, written 14 ms after the carrier's REMOVED
    expect(span(21_063, 21_525)).toEqual([
      { fromMs: T + 21_063, toMs: T + 21_525 },
    ]);
    // a run that starts after the carrier is gone is not this press's
    expect(span(21_049 + ALLY_SHIELD_CARRIER_END_SLACK_MS + 1, 23_000)).toEqual(
      [],
    );
  });

  it("对自己按、队友身上的团结副本:算(裁决 R173)", () => {
    const pal = paladin([[0, "pal"]]);
    const u = ally([aura(CARRIER, A, 19), aura(CARRIER, R, 20_019)], [3000]);
    expect(ownPressedShieldSpansMs(u, SHIELD, T + 2020, T + 4000, pal)).toEqual(
      [{ fromMs: T + 2020, toMs: T + 4000 }],
    );
  });

  it("没有按键的载体(触发出来的)、按给别人的:不算", () => {
    const u = ally(carried, [1500, 13_100]);
    expect(
      ownPressedShieldSpansMs(u, SHIELD, T + 13_057, T + 13_157, paladin([])),
    ).toEqual([]);
    expect(
      ownPressedShieldSpansMs(
        u,
        SHIELD,
        T + 13_057,
        T + 13_157,
        paladin([[0, "third"]]),
      ),
    ).toEqual([]);
    // a press too long before the carrier rose is not what put it up
    const atLimit = paladin([[1037 - ALLY_SHIELD_CARRIER_LAND_MAX_MS, "ally"]]);
    expect(allyShieldCarrierSpansMs(u, atLimit, SHIELD)).toHaveLength(1);
    const older = paladin([[1036 - ALLY_SHIELD_CARRIER_LAND_MAX_MS, "ally"]]);
    expect(allyShieldCarrierSpansMs(u, older, SHIELD)).toEqual([]);
  });

  it("盾在这一段里没有吸收行:照旧不算", () => {
    const pal = paladin([[0, "ally"]]);
    expect(
      ownPressedShieldSpansMs(
        ally(carried, []),
        SHIELD,
        T + 1049,
        T + 12_917,
        pal,
      ),
    ).toEqual([]);
  });

  it("自己身上的盾不走载体这条路", () => {
    const pal = paladin([[0, "ally"]]);
    expect(allyShieldCarrierSpansMs(pal, pal, SHIELD)).toEqual([]);
  });
});
