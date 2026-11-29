/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * FT-T06: a Stasis is RELEASED when its ready aura (370562) comes off — not
 * when storing ended (370537 REMOVED), which is where the line used to sit.
 * Shapes from 141470d0: storing 1:39.9 → 1:42.9, ready aura off at 1:51.9.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { emitStasisEntries } from "../src/context/timelineSections/stasis";
import {
  extractStasisEvents,
  isStasisReplayCast,
} from "../src/utils/combatStates";

const combat = { startTime: 0, endTime: 200_000 } as never;
const aura = (event: LogEvent, spellId: string, ms: number): any => ({
  logLine: { event, timestamp: ms },
  timestamp: ms,
  spellId,
  spellName: "Stasis",
});
const cast = (spellId: string, spellName: string, ms: number): any => ({
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
  spellId,
  spellName,
});
/** storing 99.9 → 102.9 s with three heals, then the ready aura */
const storing = [
  aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
  aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
  aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_800),
  aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
  aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
];
const storedCasts = [
  cast("370537", "Stasis", 99_901),
  cast("366155", "Reversion", 101_300),
  cast("355936", "Dream Breath", 101_800),
  cast("364343", "Echo", 102_900),
];
const replays = (ms: number) => [
  cast("366155", "Reversion", ms + 10),
  cast("355936", "Dream Breath", ms + 380),
  cast("364343", "Echo", ms + 710),
];
const unit = (auraEvents: any[], spellCastEvents: any[]): any => ({
  id: "evoker",
  auraEvents,
  spellCastEvents,
});
const render = (events: ReturnType<typeof extractStasisEvents>) => {
  const lines: string[] = [];
  emitStasisEntries({
    stasisEvents: events,
    addEntry: (_t: number, l: string) => lines.push(l),
  } as never);
  return lines;
};

describe("FT-T06 — Stasis release", () => {
  it("释放时刻 = 就绪光环的 REMOVED,不是储存完成那一刻", () => {
    const u = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
      [...storedCasts, ...replays(111_900)],
    );
    const [e] = extractStasisEvents(u, combat);
    expect(e).toMatchObject({
      startSeconds: 99.9,
      storedSeconds: 102.9,
      releaseSeconds: 111.9,
      spells: ["Reversion", "Dream Breath", "Echo"],
    });
    expect(render([e!])).toEqual([
      "1:51  [YOU] [STASIS RELEASE] → Reversion, Dream Breath, Echo",
    ]);
  });

  it("回合结束时还存着 / 掉了但什么都没重放 → 不印 RELEASE,在储存时刻说明", () => {
    const held = extractStasisEvents(unit(storing, storedCasts), combat);
    expect(held[0]).toMatchObject({
      releaseSeconds: undefined,
      unreleased: "held",
    });
    expect(render(held)).toEqual([
      "1:42  [YOU] [STASIS STORED] → Reversion, Dream Breath, Echo (not released before the round ended)",
    ]);
    const lost = extractStasisEvents(
      unit(
        [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 108_000)],
        storedCasts,
      ),
      combat,
    );
    expect(lost[0]).toMatchObject({
      releaseSeconds: undefined,
      unreleased: "lost",
    });
    expect(render(lost)[0]).toContain(
      "(never released: it came off with nothing replayed)",
    );
  });

  it("开场前存好的:释放时刻在日志里,内容不在 —— 不从重放去猜(codex 审查)", () => {
    const u = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 2_400),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 21_000),
      ],
      // replays use their own ids and real presses land between them
      [
        cast("355941", "Dream Breath", 21_000),
        cast("364343", "Echo", 21_289),
        cast("355941", "Dream Breath", 21_361),
      ],
    );
    const events = extractStasisEvents(u, combat);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      releaseSeconds: 21,
      storedBeforeRound: true,
      spells: [],
      storedCount: 0,
    });
    expect(render(events)).toEqual([
      "0:21  [YOU] [STASIS RELEASE] → stored before this round (its contents are not in this round's log)",
    ]);
  });

  it("回合结束之后才释放 = 回合内没放出来(codex 审查):本回合存的和开场前存的都一样", () => {
    const round = { startTime: 0, endTime: 100_454 } as never;
    const stored = extractStasisEvents(
      unit(
        [
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", 90_000),
          aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 91_000),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", 93_813),
          aura(LogEvent.SPELL_AURA_APPLIED, "370562", 93_813),
          aura(LogEvent.SPELL_AURA_REMOVED, "370562", 103_920),
        ],
        [
          cast("370537", "Stasis", 90_000),
          cast("366155", "Reversion", 91_000),
          cast("364343", "Echo", 93_813),
          ...replays(103_920),
        ],
      ),
      round,
    );
    expect(stored[0]).toMatchObject({
      releaseSeconds: undefined,
      unreleased: "held",
    });
    expect(render(stored)).toEqual([
      "1:33  [YOU] [STASIS STORED] → Reversion, Echo (not released before the round ended)",
    ]);
    const before = extractStasisEvents(
      unit(
        [
          aura(LogEvent.SPELL_AURA_APPLIED, "370562", 80_000),
          aura(LogEvent.SPELL_AURA_REMOVED, "370562", 110_000),
        ],
        replays(110_000),
      ),
      round,
    );
    expect(before[0]).toMatchObject({
      releaseSeconds: undefined,
      unreleased: "held",
      storedBeforeRound: true,
    });
    expect(render(before)[0]).toContain(
      "[YOU] [STASIS STORED] → stored before this round (not released before the round ended",
    );
  });

  it("A4 (user 2026-10-24): Solo Shuffle — a release in the log's tail after the round's deciding death is not the round's", () => {
    const dead = { info: {}, deathRecords: [{ timestamp: 105_000 }] };
    const shuffle = {
      startTime: 0,
      endTime: 107_000,
      startInfo: { bracket: "Rated Solo Shuffle" },
      units: { x: dead },
    } as never;
    const u = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 106_000)],
      [...storedCasts, ...replays(106_000)],
    );
    expect(extractStasisEvents(u, shuffle)[0]).toMatchObject({
      releaseSeconds: undefined,
      unreleased: "held",
    });
    // the same release in a 3v3 (the round ends with the log) is one
    const threes = {
      ...(shuffle as object),
      startInfo: { bracket: "3v3" },
    } as never;
    expect(extractStasisEvents(u, threes)[0]!.releaseSeconds).toBe(106);
  });

  it("日志里没有就绪光环:退回储存结束时刻(旧行为);一次按键写两个 id 只算一个", () => {
    const u = unit(storing.slice(0, 4), [
      cast("370537", "Stasis", 99_901),
      cast("360995", "Verdant Embrace", 101_300),
      cast("361195", "Verdant Embrace", 101_301),
      cast("355936", "Dream Breath", 101_800),
    ]);
    const [e] = extractStasisEvents(u, combat);
    expect(e!.releaseSeconds).toBe(102.9);
    expect(e!.spells).toEqual(["Verdant Embrace", "Dream Breath"]);
  });
  it("Verdant Embrace's 361195 landing past the twin window is still no second stored spell (fact5 D3: 746 ms, the press predicate's COPY_CAST_IDS)", () => {
    const u = unit(storing.slice(0, 4), [
      cast("370537", "Stasis", 99_901),
      cast("360995", "Verdant Embrace", 100_100),
      cast("361195", "Verdant Embrace", 100_846),
      cast("364343", "Echo", 101_800),
    ]);
    expect(extractStasisEvents(u, combat)[0]!.spells).toEqual([
      "Verdant Embrace",
      "Echo",
    ]);
  });
  it("储存光环中途被重播(REMOVED / APPLIED 同毫秒)仍是一次储存,不被读成开场前存好的", () => {
    const u = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 85_000),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 86_000),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 87_500),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 90_300),
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 90_300),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 92_400),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 92_400),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 110_400),
      ],
      [
        cast("370537", "Stasis", 85_000),
        cast("355936", "Dream Breath", 86_000),
        // one Verdant Embrace press: 360995 at the press, 361195 when it lands
        cast("360995", "Verdant Embrace", 87_500),
        cast("361195", "Verdant Embrace", 87_657),
        cast("364343", "Echo", 92_400),
        ...replays(110_400),
      ],
    );
    const events = extractStasisEvents(u, combat);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      startSeconds: 85,
      storedSeconds: 92.4,
      releaseSeconds: 110.4,
      spells: ["Dream Breath", "Verdant Embrace", "Echo"],
    });
    expect(events[0]!.storedBeforeRound).toBeUndefined();
  });
});

describe("round-1 retest idx 18 — an unreleased empower stores nothing", () => {
  it("a Dream Breath whose hold ended in SPELL_EMPOWER_INTERRUPT is not a stored spell", () => {
    const empower = (event: string, ms: number): any => ({
      logLine: { event, timestamp: ms },
      timestamp: ms,
      spellId: "355936",
      spellName: "Dream Breath",
    });
    const u = {
      ...unit(
        [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
        [
          cast("370537", "Stasis", 99_901),
          cast("366155", "Reversion", 101_300),
          cast("355936", "Dream Breath", 100_500), // the cut hold
          cast("355936", "Dream Breath", 101_800),
          cast("364343", "Echo", 102_900),
          ...replays(111_900),
        ],
      ),
      empowerStarts: [
        empower("SPELL_EMPOWER_START", 100_500),
        empower("SPELL_EMPOWER_START", 101_800),
      ],
      empowerInterrupts: [empower("SPELL_EMPOWER_INTERRUPT", 100_700)],
      empowerEnds: [empower("SPELL_EMPOWER_END", 102_000)],
    };
    const [e] = extractStasisEvents(u, combat);
    expect(e!.spells).toEqual(["Reversion", "Dream Breath", "Echo"]);
  });
});

describe("GH #176 — a replayed stored spell is not a press", () => {
  const u = () =>
    unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
      [
        ...storedCasts,
        ...replays(111_900),
        cast("366155", "Reversion", 140_000),
      ],
    );
  it("the row after the release of a spell stored in it is a replay", () => {
    expect(isStasisReplayCast(u(), "366155", 111_910)).toBe(true);
    expect(isStasisReplayCast(u(), "364343", 112_610)).toBe(true);
  });
  it("the stored cast itself, a later press and an unstored spell are not", () => {
    expect(isStasisReplayCast(u(), "366155", 101_300)).toBe(false);
    expect(isStasisReplayCast(u(), "366155", 140_000)).toBe(false);
    expect(isStasisReplayCast(u(), "374251", 111_950)).toBe(false);
  });
  it("a hostile-aimed cast while storing is not stored: its press after the release is a press", () => {
    const quell = (ms: number): any => ({
      ...cast("351338", "Quell", ms),
      srcUnitFlags: 0x511,
      destUnitFlags: 0x548,
      destUnitId: "Player-1-0000000A",
    });
    const v = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
      [...storedCasts, quell(100_000), ...replays(111_900), quell(112_100)],
    );
    expect(isStasisReplayCast(v, "351338", 112_100)).toBe(false);
    expect(isStasisReplayCast(v, "366155", 111_910)).toBe(true);
  });
  it("each stored cast replays once: a second cast of it after the release is a press", () => {
    const v = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
      [
        ...storedCasts,
        ...replays(111_900),
        cast("366155", "Reversion", 112_300),
      ],
    );
    expect(isStasisReplayCast(v, "366155", 111_910)).toBe(true);
    expect(isStasisReplayCast(v, "366155", 112_300)).toBe(false);
  });
  it("T317: a cast that took no dose while storing was not stored — pressed again after the release it is a press", () => {
    const v = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
      [
        ...storedCasts,
        // Hover between two stored casts: no dose of the storing aura
        cast("358267", "Hover", 102_300),
        ...replays(111_900),
        cast("358267", "Hover", 112_855),
      ],
    );
    expect(isStasisReplayCast(v, "358267", 112_855)).toBe(false);
    expect(isStasisReplayCast(v, "364343", 112_610)).toBe(true);
  });
  it("T317: Verdant Embrace stores under its landing id — the dose falls with 361195, and a 360995 pressed after the release is a press", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 100_800),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 104_000),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 104_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("360995", "Verdant Embrace", 100_400),
        cast("361195", "Verdant Embrace", 100_800),
        cast("361195", "Verdant Embrace", 112_290), // the replay
        cast("360995", "Verdant Embrace", 112_700), // pressed again
        cast("361195", "Verdant Embrace", 113_100), // …and its landing
      ],
    );
    expect(isStasisReplayCast(v, "361195", 112_290)).toBe(true);
    expect(isStasisReplayCast(v, "360995", 112_700)).toBe(false);
    expect(isStasisReplayCast(v, "361195", 113_100)).toBe(false);
  });
  it("T317 (37c9c76d r5): the stored spells need not come out in the order they went in", () => {
    const v = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
      [
        ...storedCasts,
        // Echo (stored last) out before Reversion (stored first)
        cast("364343", "Echo", 111_910),
        cast("366155", "Reversion", 112_290),
      ],
    );
    expect(isStasisReplayCast(v, "364343", 111_910)).toBe(true);
    expect(isStasisReplayCast(v, "366155", 112_290)).toBe(true);
  });
  it("T317 (f68e62bc r2): a Hover pressed 0.68 s before the dose an Echo took is not that dose's — pressed first after the release it is a press", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_568),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 104_000),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 104_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("358267", "Hover", 100_886),
        cast("364343", "Echo", 101_542),
        cast("358267", "Hover", 111_966),
        cast("364343", "Echo", 112_348),
      ],
    );
    expect(isStasisReplayCast(v, "358267", 111_966)).toBe(false);
    expect(isStasisReplayCast(v, "364343", 112_348)).toBe(true);
  });
  it("T317 (2c8867a8 r2): the replay comes back on the stored cast's target — the same spell pressed on another ally first is a press", () => {
    const on = (c: any, destUnitId: string): any => ({ ...c, destUnitId });
    const v = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
      [
        cast("370537", "Stasis", 99_901),
        cast("366155", "Reversion", 101_300),
        cast("355936", "Dream Breath", 101_800),
        on(cast("364343", "Echo", 102_900), "Player-1-0000000A"),
        on(cast("364343", "Echo", 111_978), "Player-1-0000000B"),
        on(cast("364343", "Echo", 112_656), "Player-1-0000000A"),
      ],
    );
    expect(isStasisReplayCast(v, "364343", 111_978)).toBe(false);
    expect(isStasisReplayCast(v, "364343", 112_656)).toBe(true);
  });
  it("T317 (96ada059 r0): a missile in flight when Stasis began is stored by the dose it lands on", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 100_382),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 100_474),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 104_000),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 104_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("361509", "Living Flame", 100_135),
        cast("370537", "Stasis", 100_383),
        cast("361509", "Living Flame", 111_983),
      ],
    );
    expect(isStasisReplayCast(v, "361509", 111_983)).toBe(true);
  });
  it("T317 (1e9169e3 r0): a replay costs nothing — the row that spent mana is the press, whichever target it is on", () => {
    const row = (ms: number, destUnitId: string, cost: number): any => ({
      ...cast("1256581", "Merithra's Blessing", ms),
      destUnitId,
      powerCosts: [{ type: 0, cost }],
    });
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 104_000),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 104_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        row(101_300, "Player-1-0000000A", 3850),
        // out on the Evoker, free; then pressed on the stored ally
        row(112_294, "evoker", 0),
        row(112_755, "Player-1-0000000A", 3850),
      ],
    );
    expect(isStasisReplayCast(v, "1256581", 112_294)).toBe(true);
    expect(isStasisReplayCast(v, "1256581", 112_755)).toBe(false);
  });
  it("T317 (eded2603 r1): two rows of one spell in one millisecond are told apart by their log line", () => {
    const row = (ms: number, lineIndex: number): any => ({
      ...cast("366155", "Reversion", ms),
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: ms,
        lineIndex,
      },
    });
    const v = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
      [...storedCasts, row(111_901, 500), row(111_901, 501)],
    );
    // one Reversion was stored: the first row is its replay
    expect(isStasisReplayCast(v, "366155", 111_901, 500)).toBe(true);
    expect(isStasisReplayCast(v, "366155", 111_901, 501)).toBe(false);
    // a caller with no row in hand reads the millisecond
    expect(isStasisReplayCast(v, "366155", 111_901)).toBe(true);
  });
  it("T317 (fa06e324 r0): a free Echo that spent an Essence Burst stack is the press — the stored Echo is the one after it", () => {
    const v = unit(
      [
        ...storing,
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
        {
          ...aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "369299", 112_530),
          destUnitId: "evoker",
        },
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("366155", "Reversion", 101_300),
        cast("355936", "Dream Breath", 101_800),
        cast("364343", "Echo", 102_900),
        cast("364343", "Echo", 112_529),
        cast("364343", "Echo", 112_657),
      ],
    );
    expect(isStasisReplayCast(v, "364343", 112_529)).toBe(false);
    expect(isStasisReplayCast(v, "364343", 112_657)).toBe(true);
  });
  it("T317: a missile takes its dose when it lands (Living Flame, 0.4 s after its row)", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_400),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 104_000),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 104_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("361509", "Living Flame", 101_000),
        // the same press under its second id, a millisecond later
        cast("361469", "Living Flame", 101_001),
        cast("361509", "Living Flame", 112_650),
      ],
    );
    expect(isStasisReplayCast(v, "361509", 112_650)).toBe(true);
  });
  it("T317 (25388a88 r1): a cast with its own empower bar after the release is the player's, not the replay", () => {
    const emp = (event: string, ms: number): any => ({
      spellId: "355936",
      timestamp: ms,
      logLine: { event, timestamp: ms },
    });
    const v = {
      ...unit(
        [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
        [
          ...storedCasts,
          cast("366155", "Reversion", 111_910),
          cast("364343", "Echo", 112_610),
          // held again right after the replay went out under its own id
          cast("355936", "Dream Breath", 113_200),
        ],
      ),
      empowerStarts: [emp("SPELL_EMPOWER_START", 113_198)],
      empowerEnds: [emp("SPELL_EMPOWER_END", 113_600)],
      empowerInterrupts: [],
    };
    expect(isStasisReplayCast(v, "355936", 113_200)).toBe(false);
    expect(isStasisReplayCast(v, "366155", 111_910)).toBe(true);
  });
  it("a ready aura up before the log (no APPLIED) has no storing to check", () => {
    const v = unit(
      [aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
      [cast("366155", "Reversion", 111_910)],
    );
    expect(isStasisReplayCast(v, "366155", 111_910)).toBe(false);
  });
});
