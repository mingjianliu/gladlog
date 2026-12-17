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

  it("触发续上的载体(2c832cac):按键的归属到续上为止;后一次按键续上的另起一段", () => {
    const F = LogEvent.SPELL_AURA_REFRESH;
    const rows = [
      aura(CARRIER, A, 539),
      aura(CARRIER, F, 13_001),
      aura(CARRIER, R, 40_646),
    ];
    const u = ally(rows, [1500, 38_600]);
    expect(allyShieldCarrierSpansMs(u, paladin([[0, "ally"]]), SHIELD)).toEqual(
      [{ pressMs: T, fromMs: T + 539, toMs: T + 13_000 }],
    );
    // the run at +38.551–39.296 s is the renewal's, nobody's press
    expect(
      ownPressedShieldSpansMs(
        u,
        SHIELD,
        T + 38_551,
        T + 39_296,
        paladin([[0, "ally"]]),
      ),
    ).toEqual([]);
    // a second press made the renewal: two stretches, the run is the second's
    const twice = paladin([
      [0, "ally"],
      [12_900, "ally"],
    ]);
    expect(
      allyShieldCarrierSpansMs(u, twice, SHIELD).map((x) => x.fromMs - T),
    ).toEqual([539, 13_001]);
    expect(
      ownPressedShieldSpansMs(u, SHIELD, T + 38_551, T + 39_296, twice),
    ).toEqual([{ fromMs: T + 38_551, toMs: T + 39_296 }]);
  });

  it("目标重新可见时才写出的载体(bd5787bd):在载体时长内、落在重列批次里,算这次按键的", () => {
    // nine applications on the ally in one millisecond, 3.325 s after
    const batch = [
      ...["1", "2", "3", "4", "5", "6", "7", "8"].map((id) => ({
        ...aura(id, A, 3325),
        srcUnitId: "ally",
      })),
      aura(CARRIER, A, 3325),
      aura(CARRIER, R, 20_100),
    ];
    const u = ally(batch, [3400]);
    expect(allyShieldCarrierSpansMs(u, paladin([[0, "ally"]]), SHIELD)).toEqual(
      [
        {
          pressMs: T,
          fromMs: T + 3325,
          toMs: T + 20_100 + ALLY_SHIELD_CARRIER_END_SLACK_MS,
        },
      ],
    );
    // a press at the paladin itself does not reach a re-listed row
    expect(allyShieldCarrierSpansMs(u, paladin([[0, "pal"]]), SHIELD)).toEqual(
      [],
    );
  });

  it("按键后先上过又掉了的载体:之后重列批次里的那一份不算这次按键的", () => {
    // pressed 0, up 4 s, off 5 s, listed again in a batch 10 s
    const u = ally(
      [
        aura(CARRIER, A, 4000),
        aura(CARRIER, R, 5000),
        ...["1", "2", "3", "4", "5", "6", "7", "8"].map((id) => ({
          ...aura(id, A, 10_000),
          srcUnitId: "ally",
        })),
        aura(CARRIER, A, 10_000),
        aura(CARRIER, R, 20_000),
      ],
      [12_100],
    );
    expect(allyShieldCarrierSpansMs(u, paladin([[0, "ally"]]), SHIELD)).toEqual(
      [],
    );
  });

  it("落地那一毫秒里、排在它后面的 REMOVED 是这一段的结束", () => {
    const line = (r: ReturnType<typeof aura>, lineIndex: number) => ({
      ...r,
      logLine: { ...r.logLine, lineIndex },
    });
    const u = ally(
      [
        line(aura(CARRIER, A, 20), 10),
        line(aura(CARRIER, R, 20), 11),
        line(aura(CARRIER, A, 25_000), 90),
        line(aura(CARRIER, R, 45_000), 190),
      ],
      [25_100],
    );
    expect(allyShieldCarrierSpansMs(u, paladin([[0, "ally"]]), SHIELD)).toEqual(
      [
        {
          pressMs: T,
          fromMs: T + 20,
          toMs: T + 20 + ALLY_SHIELD_CARRIER_END_SLACK_MS,
        },
      ],
    );
  });

  it("重新列出的寒冰护体:旧按键只盖住往前推的起点时,重列的那一段照算", () => {
    // pressed 35 s, an absorb 94 s (the reader's start), listed again in a
    // batch 100 s, removed 110 s
    const ICE = "11426";
    const self = (id: string, event: LogEvent, ms: number) => ({
      spellId: id,
      srcUnitId: "mage",
      destUnitId: "mage",
      timestamp: T + ms,
      logLine: { event, timestamp: T + ms },
    });
    const mage = {
      id: "mage",
      spellCastEvents: [
        {
          spellId: ICE,
          destUnitId: "mage",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: T + 35_000,
          },
        },
      ],
      absorbsIn: [
        {
          spellId: ICE,
          srcUnitId: "mage",
          absorbedAmount: 5000,
          timestamp: T + 94_000,
          logLine: { timestamp: T + 94_000 },
        },
      ],
      auraEvents: [
        ...["1", "2", "3", "4", "5", "6", "7", "8"].map((id) =>
          self(id, A, 100_000),
        ),
        self(ICE, A, 100_000),
        self(ICE, R, 110_000),
      ],
    } as never;
    expect(
      ownPressedShieldSpansMs(
        mage,
        ICE,
        T + 94_000,
        T + 110_000,
        mage,
        T + 100_000,
      ),
    ).toEqual([
      { fromMs: T + 94_000, toMs: T + 95_000 },
      { fromMs: T + 100_000, toMs: T + 110_000 },
    ]);
  });

  it("重新列出的寒冰护体:吸收和重列之间按了一次,之前那次吸收照样算在内", () => {
    // an absorb 94 s, pressed 98 s, listed again in a batch 100 s
    const ICE = "11426";
    const self = (id: string, event: LogEvent, ms: number) => ({
      spellId: id,
      srcUnitId: "mage",
      destUnitId: "mage",
      timestamp: T + ms,
      logLine: { event, timestamp: T + ms },
    });
    const mage = {
      id: "mage",
      spellCastEvents: [
        {
          spellId: ICE,
          destUnitId: "mage",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: T + 98_000,
          },
        },
      ],
      absorbsIn: [
        {
          spellId: ICE,
          srcUnitId: "mage",
          absorbedAmount: 5000,
          timestamp: T + 94_000,
          logLine: { timestamp: T + 94_000 },
        },
      ],
      auraEvents: [
        ...["1", "2", "3", "4", "5", "6", "7", "8"].map((id) =>
          self(id, A, 100_000),
        ),
        self(ICE, A, 100_000),
        self(ICE, R, 110_000),
      ],
    } as never;
    const spans = ownPressedShieldSpansMs(
      mage,
      ICE,
      T + 94_000,
      T + 110_000,
      mage,
      T + 100_000,
    );
    expect(
      spans.some((o) => o.fromMs <= T + 94_000 && o.toMs >= T + 94_000),
    ).toBe(true);
    expect(spans.some((o) => o.toMs === T + 110_000)).toBe(true);
  });

  it("自己身上的盾不走载体这条路", () => {
    const pal = paladin([[0, "ally"]]);
    expect(allyShieldCarrierSpansMs(pal, pal, SHIELD)).toEqual([]);
  });
});

it("自放复制盾载体的重列保留原始归属，不重置寿命，也不越过真实移除", () => {
  const pal = paladin([[0, "pal"]]);
  const batch = Array.from({length: 6}, (_, i) => aura(String(i), A, 11152));
  const read = (other: unknown[]) => allyShieldCarrierSpansMs(ally([
    aura(CARRIER, A, 0), ...other, aura(CARRIER, A, 11152), ...batch,
  ], []), pal, SHIELD)[0]!.toMs - T;
  expect(read([])).toBe(20000 + ALLY_SHIELD_CARRIER_END_SLACK_MS);
  expect(read([aura(CARRIER, R, 5500)])).toBe(5500 + ALLY_SHIELD_CARRIER_END_SLACK_MS);
  expect(read([aura(CARRIER, LogEvent.SPELL_AURA_REFRESH, 7500)])).toBe(7499);
});
