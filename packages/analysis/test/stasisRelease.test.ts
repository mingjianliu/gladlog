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
  stasisReplayHealedUnit,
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
    // came off with nothing replayed and the Evoker dying with it
    const lost = extractStasisEvents(
      {
        ...unit(
          [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 108_000)],
          storedCasts,
        ),
        deathRecords: [{ timestamp: 108_010 }],
      },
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
        [
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
          aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
          // a hold takes its dose when it is released (T317)
          aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 102_000),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
          aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
          aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
        ],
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
  it("GH #225 B8 (96ada059 r0 1:34): the heal in flight when Stasis began is one of its stored spells", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 100_382),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 100_474),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 100_940),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_969),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_969),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("361509", "Living Flame", 100_135),
        cast("361469", "Living Flame", 100_136),
        cast("370537", "Stasis", 100_383),
        cast("360995", "Verdant Embrace", 100_615),
        cast("361195", "Verdant Embrace", 100_918),
        cast("360995", "Verdant Embrace", 102_624),
        cast("361195", "Verdant Embrace", 102_947),
      ],
    );
    const [e] = extractStasisEvents(v, combat);
    expect(e!.spells).toEqual([
      "Living Flame",
      "Verdant Embrace",
      "Verdant Embrace",
    ]);
    expect(e!.storedCount).toBe(3);
    // a heal cast before the aura that took no dose was not stored
    const w = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 100_382),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 100_940),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_969),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_969),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("361509", "Living Flame", 100_135),
        cast("370537", "Stasis", 100_383),
        cast("360995", "Verdant Embrace", 100_615),
        cast("361195", "Verdant Embrace", 100_918),
        cast("360995", "Verdant Embrace", 102_624),
        cast("361195", "Verdant Embrace", 102_947),
      ],
    );
    expect(extractStasisEvents(w, combat)[0]!.spells).toEqual([
      "Verdant Embrace",
      "Verdant Embrace",
    ]);
  });
  // codex 85-tk-L7-T375-1 #7 (49c8d198 r1 1:36): a Verdant Embrace pressed
  // 1 ms before the aura landed 553 ms into it and took a dose at +587 ms;
  // a Living Flame that healed before the storing began stored nothing
  it("B8:窗口前一毫秒按下、窗口里落地的治疗算储存;开始前已落地的不算", () => {
    const S = 100_000;
    const auras = [
      aura(LogEvent.SPELL_AURA_APPLIED, "370537", S),
      aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", S + 587),
      aura(LogEvent.SPELL_AURA_REMOVED, "370537", S + 2_000),
      aura(LogEvent.SPELL_AURA_APPLIED, "370562", S + 2_000),
      aura(LogEvent.SPELL_AURA_REMOVED, "370562", S + 9_000),
    ];
    const v = unit(auras, [
      cast("360995", "Verdant Embrace", S - 1),
      cast("370537", "Stasis", S + 1),
      cast("361195", "Verdant Embrace", S + 553),
      cast("355936", "Dream Breath", S + 1_990),
    ]);
    expect(extractStasisEvents(v, combat)[0]!.spells).toEqual([
      "Verdant Embrace",
      "Dream Breath",
    ]);
    const lf = (healMs: number) => ({
      ...unit(
        [
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", S),
          aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", S + 100),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", S + 2_000),
          aura(LogEvent.SPELL_AURA_APPLIED, "370562", S + 2_000),
          aura(LogEvent.SPELL_AURA_REMOVED, "370562", S + 9_000),
        ],
        [
          cast("361469", "Living Flame", S - 300),
          cast("370537", "Stasis", S + 1),
        ],
      ),
      healOut: [
        {
          logLine: { event: LogEvent.SPELL_HEAL, timestamp: healMs },
          spellId: "361509",
          spellName: "Living Flame",
        },
      ],
    });
    // healed 0.2 s before the storing: already landed
    expect(extractStasisEvents(lf(S - 200), combat)[0]!.spells).toEqual([]);
    // healed at the dose: in flight, stored
    expect(extractStasisEvents(lf(S + 100), combat)[0]!.spells).toEqual([
      "Living Flame",
    ]);
    // a self-heal under the same id before the storing, the press aimed at a
    // teammate: not that press's landing (25090816 r1 3:12)
    const aimed = lf(S - 200);
    aimed.spellCastEvents[0] = {
      ...aimed.spellCastEvents[0],
      destUnitId: "mate",
    };
    aimed.healOut[0] = { ...aimed.healOut[0], destUnitId: "evoker" };
    expect(extractStasisEvents(aimed, combat)[0]!.spells).toEqual([
      "Living Flame",
    ]);
  });
  // codex 85-tk-L7-T375-2 #3: a periodic heal of the same name (Verdant
  // Embrace's 409895, 25090816 line 16434) on the same target before the
  // storing is not the press's direct landing
  it("B8:同名同目标的周期治疗不算已落地", () => {
    const S = 100_000;
    const v = {
      ...unit(
        [
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", S),
          aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", S + 587),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", S + 2_000),
          aura(LogEvent.SPELL_AURA_APPLIED, "370562", S + 2_000),
          aura(LogEvent.SPELL_AURA_REMOVED, "370562", S + 9_000),
        ],
        [
          { ...cast("360995", "Verdant Embrace", S - 100), destUnitId: "mate" },
          cast("370537", "Stasis", S + 1),
          { ...cast("361195", "Verdant Embrace", S + 553), destUnitId: "mate" },
        ],
      ),
      healOut: [
        {
          logLine: { event: LogEvent.SPELL_PERIODIC_HEAL, timestamp: S - 50 },
          spellId: "409895",
          spellName: "Verdant Embrace",
          destUnitId: "mate",
        },
      ],
    };
    expect(extractStasisEvents(v, combat)[0]!.spells).toEqual([
      "Verdant Embrace",
    ]);
  });

  // codex 85-tk-L7-T375-2 #3 (two presses): A's landing is dated by the
  // press aimed at A, not by the later press aimed at B
  it("B8:落地行按同目标的那次按键定时", () => {
    const S = 100_000;
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", S),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", S + 587),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", S + 900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", S + 2_000),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", S + 2_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", S + 9_000),
      ],
      [
        { ...cast("360995", "Verdant Embrace", S - 100), destUnitId: "A" },
        cast("370537", "Stasis", S + 1),
        { ...cast("360995", "Verdant Embrace", S + 300), destUnitId: "B" },
        { ...cast("361195", "Verdant Embrace", S + 553), destUnitId: "A" },
        { ...cast("361195", "Verdant Embrace", S + 880), destUnitId: "B" },
      ],
    );
    expect(extractStasisEvents(v, combat)[0]!.spells).toEqual([
      "Verdant Embrace",
      "Verdant Embrace",
    ]);
  });

  // codex 85-tk-L7-T375-2 #4: an Echo that healed before the storing stored
  // nothing — the release line leaves it out, and so does the replay reader
  it("B8:开始前已落地的 Echo 也不被当成重放", () => {
    const S = 100_000;
    const v = {
      ...unit(
        [
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", S),
          aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", S + 587),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", S + 2_000),
          aura(LogEvent.SPELL_AURA_APPLIED, "370562", S + 2_000),
          aura(LogEvent.SPELL_AURA_REMOVED, "370562", S + 5_000),
        ],
        [
          { ...cast("364343", "Echo", S - 100), destUnitId: "mate" },
          cast("370537", "Stasis", S + 1),
          { ...cast("364343", "Echo", S + 5_200), destUnitId: "mate" },
        ],
      ),
      healOut: [
        {
          logLine: { event: LogEvent.SPELL_HEAL, timestamp: S - 50 },
          spellId: "364343",
          spellName: "Echo",
          destUnitId: "mate",
        },
      ],
    };
    expect(extractStasisEvents(v, combat)[0]!.spells).toEqual([]);
    expect(isStasisReplayCast(v, "364343", S + 5_200)).toBe(false);
  });

  // codex 85-tk-L7-T375-3 #2: the landed Echo is dropped from the dose it was
  // chosen for, so a Hover pressed beside it does not become the stored spell
  it("B8:已落地的治疗被剔除后,同一层旁边的 Hover 不顶上去", () => {
    const S = 100_000;
    const v = {
      ...unit(
        [
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", S),
          aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", S + 587),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", S + 2_000),
          aura(LogEvent.SPELL_AURA_APPLIED, "370562", S + 2_000),
          aura(LogEvent.SPELL_AURA_REMOVED, "370562", S + 5_000),
        ],
        [
          { ...cast("364343", "Echo", S - 100), destUnitId: "mate" },
          cast("370537", "Stasis", S + 1),
          cast("358267", "Hover", S + 100),
          cast("358267", "Hover", S + 5_200),
        ],
      ),
      healOut: [
        {
          logLine: { event: LogEvent.SPELL_HEAL, timestamp: S - 50 },
          spellId: "364343",
          spellName: "Echo",
          destUnitId: "mate",
        },
      ],
    };
    expect(extractStasisEvents(v, combat)[0]!.spells).toEqual([]);
    expect(isStasisReplayCast(v, "358267", S + 5_200)).toBe(false);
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
  it("T352 (34a9b9c8 r5): the release line names what the doses stored — a Naturalize, not the Chrono Flames cast between two doses", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 100_500),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 102_600),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 103_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 103_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("364343", "Echo", 100_490),
        cast("431443", "Chrono Flames", 101_400), // no dose beside it
        cast("360823", "Naturalize", 102_590),
        cast("360995", "Verdant Embrace", 103_600),
        cast("361195", "Verdant Embrace", 103_880),
        cast("364343", "Echo", 111_901),
        cast("360823", "Naturalize", 112_277),
        cast("361195", "Verdant Embrace", 112_641),
      ],
    );
    const [e] = extractStasisEvents(v, combat);
    expect(e!.spells).toEqual(["Echo", "Naturalize", "Verdant Embrace"]);
  });
  it("T352 (719b30bd r0): a storing window with no REMOVED_DOSE began before the log — the release stays `stored before this round`, not named after the one cast the log shows", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 2_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 2_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 2_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 33_000),
      ],
      [
        cast("360995", "Verdant Embrace", 2_600),
        cast("361195", "Verdant Embrace", 2_880),
        cast("361195", "Verdant Embrace", 33_016),
        cast("355941", "Dream Breath", 33_366),
        cast("361195", "Verdant Embrace", 33_700),
      ],
    );
    const events = extractStasisEvents(v, combat);
    expect(events).toHaveLength(1);
    expect(events[0]!.storedBeforeRound).toBe(true);
    expect(events[0]!.spells).toEqual([]);
  });
  it("T352 (20bba87d r3): a stored Reversion that comes back out as Merithra's Blessing is the replay while the upgrade's proc aura is on the Evoker — and a Merithra's Blessing pressed after it is a press", () => {
    const free = (c: any): any => ({
      ...c,
      powerCosts: [{ type: 0, cost: 0 }],
    });
    const proc = (event: LogEvent, ms: number): any => ({
      ...aura(event, "1256579", ms),
      destUnitId: "evoker",
    });
    const casts = [
      cast("370537", "Stasis", 99_901),
      cast("364343", "Echo", 101_300),
      cast("355936", "Dream Breath", 101_800),
      cast("366155", "Reversion", 102_900),
      free(cast("364343", "Echo", 111_910)),
      free(cast("1256581", "Merithra's Blessing", 112_686)),
      {
        ...cast("1256581", "Merithra's Blessing", 113_200),
        powerCosts: [{ type: 0, cost: 3850 }],
      },
    ];
    const ready = aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900);
    // without the proc aura a free Merithra's Blessing replays no Reversion
    const bare = unit([...storing, ready], casts);
    expect(isStasisReplayCast(bare, "1256581", 112_686)).toBe(false);
    const v = unit(
      [
        ...storing,
        proc(LogEvent.SPELL_AURA_APPLIED, 108_000),
        ready,
        proc(LogEvent.SPELL_AURA_REMOVED, 112_687),
      ],
      casts,
    );
    expect(isStasisReplayCast(v, "1256581", 112_686)).toBe(true);
    expect(isStasisReplayCast(v, "1256581", 113_200)).toBe(false);
    // the proc gained 50 ms before the row counts as up
    const fresh = unit(
      [
        ...storing,
        ready,
        proc(LogEvent.SPELL_AURA_APPLIED, 112_636),
        proc(LogEvent.SPELL_AURA_REMOVED, 112_687),
      ],
      casts,
    );
    expect(isStasisReplayCast(fresh, "1256581", 112_686)).toBe(true);
    // …but not one logged after the cast in the cast's own millisecond
    const line = (row: any, lineIndex: number): any => ({
      ...row,
      logLine: { ...row.logLine, lineIndex },
    });
    const late = unit(
      [
        ...storing,
        ready,
        line(proc(LogEvent.SPELL_AURA_APPLIED, 112_686), 101),
      ],
      casts.map((c, k) =>
        c.spellId === "1256581" && c.logLine.timestamp === 112_686
          ? line(c, 100)
          : line(c, k),
      ),
    );
    expect(isStasisReplayCast(late, "1256581", 112_686, 100)).toBe(false);
    const [e] = extractStasisEvents(v, combat);
    expect(e!.spells).toContain("Merithra's Blessing");
    expect(e!.spells).not.toContain("Reversion");
  });
  it("T352 (37c9c76d r5): the landing of a Verdant Embrace pressed just before the release is that press's — the stored one is the landing after it", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 102_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("364343", "Echo", 101_290),
        cast("366155", "Reversion", 101_990),
        cast("360995", "Verdant Embrace", 102_600),
        cast("361195", "Verdant Embrace", 102_880),
        // pressed 0.25 s before the release, lands 0.33 s after it
        cast("360995", "Verdant Embrace", 111_648),
        cast("364343", "Echo", 111_901),
        cast("361195", "Verdant Embrace", 112_234),
        cast("366155", "Reversion", 112_287),
        cast("361195", "Verdant Embrace", 112_653),
      ],
    );
    expect(isStasisReplayCast(v, "361195", 112_234)).toBe(false);
    expect(isStasisReplayCast(v, "361195", 112_653)).toBe(true);
  });
  it("T352 (2623a86e r2): a Verdant Embrace pressed between two replays — the landing on the stored one's slot is the replay, the later one the press's", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 102_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("366155", "Reversion", 101_290),
        cast("364343", "Echo", 101_990),
        cast("360995", "Verdant Embrace", 102_600),
        cast("361195", "Verdant Embrace", 102_880),
        cast("366155", "Reversion", 111_924),
        cast("364343", "Echo", 112_285),
        cast("360995", "Verdant Embrace", 112_555), // pressed
        cast("361195", "Verdant Embrace", 112_659), // the third slot
        cast("361195", "Verdant Embrace", 113_050), // the press lands
      ],
    );
    expect(isStasisReplayCast(v, "361195", 112_659)).toBe(true);
    expect(isStasisReplayCast(v, "361195", 113_050)).toBe(false);
  });
  it("T352 (05b762f1 r0): a Verdant Embrace that landed before the release leaves the replay after it alone", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("360995", "Verdant Embrace", 102_600),
        cast("361195", "Verdant Embrace", 102_880),
        // pressed and landed inside the second before the release
        cast("360995", "Verdant Embrace", 110_900),
        cast("361195", "Verdant Embrace", 111_300),
        cast("361195", "Verdant Embrace", 111_917),
      ],
    );
    expect(isStasisReplayCast(v, "361195", 111_917)).toBe(true);
  });
  it("T352 (ba812ef4 r0): the ready aura listed again while it is up is the same Stasis — one release, named, not a second one stored before the round", () => {
    const v = unit(
      [
        ...storing,
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 131_400), // listed again
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 132_900),
      ],
      [...storedCasts, ...replays(132_900)],
    );
    const events = extractStasisEvents(v, combat);
    expect(events).toHaveLength(1);
    expect(events[0]!.storedBeforeRound).toBeUndefined();
    expect(events[0]!.releaseSeconds).toBe(132.9);
    expect(events[0]!.spells).toEqual(["Reversion", "Dream Breath", "Echo"]);
    expect(isStasisReplayCast(v, "364343", 133_610)).toBe(true);
  });
  describe("T352 — a stored spell with no cast row at the release (user ruling 2026-11-29)", () => {
    // stored Reversion, Dream Breath, Echo; out: Reversion and the Dream
    // Breath's 355941, nothing for the Echo
    const silentEcho = (extraAuras: any[] = []) => ({
      ...unit(
        [
          ...storing,
          ...extraAuras,
          aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
        ],
        [
          ...storedCasts,
          cast("366155", "Reversion", 111_910),
          cast("355941", "Dream Breath", 112_280),
        ],
      ),
      reaction: 1,
      advancedActions: [],
    });
    const lineOf = (owner: any, enemies: any[] = []) => {
      const lines: string[] = [];
      emitStasisEntries({
        stasisEvents: extractStasisEvents(owner, combat),
        addEntry: (_t: number, l: string) => lines.push(l),
        owner,
        enemies,
        _allUnits: [owner, ...enemies],
      } as never);
      return lines;
    };
    it("free at the release: `(no cast logged)`", () => {
      expect(lineOf(silentEcho())).toEqual([
        "1:51  [YOU] [STASIS RELEASE] → Reversion, Dream Breath, Echo (no cast logged)",
      ]);
    });
    it("under a control at the release: `(not cast: under <control>)`, the one up at that instant", () => {
      const enemy = { id: "enemy-druid", reaction: 2, auraEvents: [] };
      const cyclone = (event: LogEvent, ms: number): any => ({
        ...aura(event, "33786", ms),
        spellName: "Cyclone",
        srcUnitId: "enemy-druid",
        destUnitId: "evoker",
      });
      const under = silentEcho([
        cyclone(LogEvent.SPELL_AURA_APPLIED, 110_000),
        cyclone(LogEvent.SPELL_AURA_REMOVED, 113_000),
      ]);
      expect(lineOf(under, [enemy])).toEqual([
        "1:51  [YOU] [STASIS RELEASE] → Reversion, Dream Breath, Echo (not cast: under Cyclone)",
      ]);
      // a control that ended before the release is not named
      const before = silentEcho([
        cyclone(LogEvent.SPELL_AURA_APPLIED, 105_000),
        cyclone(LogEvent.SPELL_AURA_REMOVED, 111_000),
      ]);
      expect(lineOf(before, [enemy])[0]).toContain("Echo (no cast logged)");
    });
    it("every stored spell out: the line as before", () => {
      const all = unit(
        [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
        [...storedCasts, ...replays(111_900)],
      );
      expect(lineOf(all)).toEqual([
        "1:51  [YOU] [STASIS RELEASE] → Reversion, Dream Breath, Echo",
      ]);
    });
  });
  it("T352 (6f35784a r5): a Verdant Embrace that landed just before the release does not take the stored one's slot — the landing after the release is the replay", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("360995", "Verdant Embrace", 102_600),
        cast("361195", "Verdant Embrace", 102_880),
        cast("360995", "Verdant Embrace", 111_548), // pressed
        cast("361195", "Verdant Embrace", 111_885), // lands 15 ms before
        cast("361195", "Verdant Embrace", 111_922), // the stored one
      ],
    );
    expect(isStasisReplayCast(v, "361195", 111_922)).toBe(true);
    expect(isStasisReplayCast(v, "361195", 111_885)).toBe(false);
  });
  it("T352 (37c9c76d r1): a ready aura that ran its full 30 s released by itself — with no cast row at all it is still a release, each spell marked", () => {
    const v = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 132_892)],
      storedCasts,
    );
    const events = extractStasisEvents(v, combat);
    expect(events).toHaveLength(1);
    expect(events[0]!.unreleased).toBeUndefined();
    expect(events[0]!.releaseSeconds).toBe(132.892);
    expect(events[0]!.notCast).toEqual([true, true, true]);
    // one that came off early with nothing out and the Evoker alive — the
    // ready aura cancelled — is a release too (user ruling 2026-11-29:
    // "活着就算释放"; f820ae35 r3, under Sleep Walk at 1.29 s)…
    const early = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 120_000)],
      storedCasts,
    );
    const [e] = extractStasisEvents(early, combat);
    expect(e!.unreleased).toBeUndefined();
    expect(e!.releaseSeconds).toBe(120);
    expect(e!.notCast).toEqual([true, true, true]);
    // …and with the Evoker dying with it, never released
    const died = { ...early, deathRecords: [{ timestamp: 120_010 }] };
    expect(extractStasisEvents(died, combat)[0]!.unreleased).toBe("lost");
  });
  it("T352: a row matched to a dose names it only when Stasis is known to store that spell", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("364343", "Echo", 101_290),
        cast("358267", "Hover", 102_890), // the only cast beside the dose
        cast("364343", "Echo", 111_910),
        cast("358267", "Hover", 113_100),
      ],
    );
    expect(extractStasisEvents(v, combat)[0]!.spells).toEqual(["Echo"]);
  });
  it("T352 (a38e62d8 r0): a dose logged as the storing aura's REMOVED + APPLIED in one millisecond is a dose — the release keeps its middle spell", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_000),
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 102_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("366155", "Reversion", 101_290),
        cast("364343", "Echo", 101_990),
        cast("360995", "Verdant Embrace", 102_600),
        cast("361195", "Verdant Embrace", 102_880),
        cast("366155", "Reversion", 111_910),
        cast("364343", "Echo", 112_280),
        cast("361195", "Verdant Embrace", 112_650),
      ],
    );
    expect(extractStasisEvents(v, combat)[0]!.spells).toEqual([
      "Reversion",
      "Echo",
      "Verdant Embrace",
    ]);
  });
  it("codex 80-WSL-BWC-2 #1 (0273385f r0): a REMOVED_DOSE and the final REMOVED in one millisecond are two doses, each its own cast — the release names Living Flame too", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 100_644),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 102_642),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_642),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_642),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 110_708),
      ],
      [
        cast("370537", "Stasis", 99_900),
        cast("366155", "Reversion", 100_632),
        cast("361509", "Living Flame", 102_394),
        cast("364343", "Echo", 102_632),
        cast("366155", "Reversion", 110_720),
        cast("364343", "Echo", 111_076),
        cast("361509", "Living Flame", 111_442),
      ],
    );
    expect(extractStasisEvents(v, combat)[0]!.spells).toEqual([
      "Reversion",
      "Echo",
      "Living Flame",
    ]);
    expect(isStasisReplayCast(v, "361509", 111_442)).toBe(true);
    expect(isStasisReplayCast(v, "364343", 111_076)).toBe(true);
  });
  describe("codex 80-WSL-BWC-3: doses of one millisecond claim one press each", () => {
    const pair = [
      aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
      aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 100_644),
      aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 102_642),
      aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_642),
      aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_642),
      aura(LogEvent.SPELL_AURA_REMOVED, "370562", 110_708),
    ];
    it("#1: two presses both at the pair — the first dose takes the later, the second the other", () => {
      const v = unit(pair, [
        cast("370537", "Stasis", 99_900),
        cast("366155", "Reversion", 100_632),
        cast("361509", "Living Flame", 102_570),
        cast("364343", "Echo", 102_632),
        cast("366155", "Reversion", 110_720),
        cast("364343", "Echo", 111_076),
        cast("361509", "Living Flame", 111_442),
      ]);
      expect(extractStasisEvents(v, combat)[0]!.spells).toEqual([
        "Reversion",
        "Echo",
        "Living Flame",
      ]);
      expect(isStasisReplayCast(v, "361509", 111_442)).toBe(true);
    });
    it("#2: a Verdant Embrace's flight and landing are one press — they fill one dose, not both", () => {
      const v = unit(pair, [
        cast("370537", "Stasis", 99_900),
        cast("366155", "Reversion", 100_632),
        cast("361509", "Living Flame", 102_394),
        cast("360995", "Verdant Embrace", 102_562),
        cast("361195", "Verdant Embrace", 102_632),
        cast("366155", "Reversion", 110_720),
        cast("361195", "Verdant Embrace", 111_076),
        cast("361509", "Living Flame", 111_442),
      ]);
      expect(extractStasisEvents(v, combat)[0]!.spells).toEqual([
        "Reversion",
        "Verdant Embrace",
        "Living Flame",
      ]);
      expect(isStasisReplayCast(v, "361509", 111_442)).toBe(true);
    });
    it("#3: two relisting pairs in one millisecond take one backfill slot — the later pair keeps its own", () => {
      const v = unit(
        [
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", 100_644),
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", 100_644),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", 100_644),
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", 100_644),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", 101_750),
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", 101_750),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_642),
          aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_642),
          aura(LogEvent.SPELL_AURA_REMOVED, "370562", 110_708),
        ],
        [
          cast("370537", "Stasis", 99_900),
          cast("366155", "Reversion", 100_632),
          cast("364343", "Echo", 101_740),
          cast("361509", "Living Flame", 102_632),
          cast("366155", "Reversion", 110_720),
          cast("364343", "Echo", 111_076),
          cast("361509", "Living Flame", 111_442),
        ],
      );
      // (no REMOVED_DOSE: the release line stays `stored before this
      // round` — the replays are still the doses')
      expect(isStasisReplayCast(v, "366155", 110_720)).toBe(true);
      expect(isStasisReplayCast(v, "364343", 111_076)).toBe(true);
      expect(isStasisReplayCast(v, "361509", 111_442)).toBe(true);
    });
  });
  it("T352: a full-length ready aura the Evoker died under released nothing", () => {
    const v = {
      ...unit(
        [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 132_892)],
        storedCasts,
      ),
      deathRecords: [{ timestamp: 132_891 }],
    };
    expect(extractStasisEvents(v as never, combat)[0]!.unreleased).toBe("lost");
    // the aura stripped just before the UNIT_DIED row (the death teardown)
    const stripped = {
      ...unit(
        [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 132_892)],
        storedCasts,
      ),
      deathRecords: [{ timestamp: 132_930 }],
    };
    expect(extractStasisEvents(stripped as never, combat)[0]!.unreleased).toBe(
      "lost",
    );
    // a death well after the expiry leaves the release a release
    const later = {
      ...unit(
        [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 132_892)],
        storedCasts,
      ),
      deathRecords: [{ timestamp: 133_400 }],
    };
    expect(
      extractStasisEvents(later as never, combat)[0]!.unreleased,
    ).toBeUndefined();
  });
  it("T352 (485e09e2 r0): a row that spent a proc is not the replay of a dose stored before one already out", () => {
    const free = (c: any): any => ({
      ...c,
      powerCosts: [{ type: 0, cost: 0 }],
    });
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 102_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
        {
          ...aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "369299", 112_899),
          destUnitId: "evoker",
        },
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("366155", "Reversion", 101_290),
        cast("364343", "Echo", 101_990),
        cast("360823", "Naturalize", 102_890),
        free(cast("366155", "Reversion", 111_910)),
        free(cast("360823", "Naturalize", 112_664)),
        free(cast("364343", "Echo", 112_898)), // pressed, Essence Burst
      ],
    );
    expect(isStasisReplayCast(v, "364343", 112_898)).toBe(false);
    expect(extractStasisEvents(v, combat)[0]!.notCast).toEqual([
      false,
      true,
      false,
    ]);
  });
  it("T352 (2036ffbf r1): a storing window that lost its first dose to the log's start — the Dream Breath row on the stored one's slot is its replay, not the first one out", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("360995", "Verdant Embrace", 101_000),
        cast("361195", "Verdant Embrace", 101_290),
        cast("355936", "Dream Breath", 102_890),
        cast("355941", "Dream Breath", 111_921), // the unseen first spell
        cast("361195", "Verdant Embrace", 112_300),
        cast("355941", "Dream Breath", 112_705),
      ],
    );
    expect(isStasisReplayCast(v, "355941", 112_705)).toBe(true);
    expect(isStasisReplayCast(v, "355941", 111_921)).toBe(false);
  });
  it("T352: a proc-spending row behind a later dose's Dream Breath replay is a press (Dream Breath placed after the matcher)", () => {
    const free = (c: any): any => ({
      ...c,
      powerCosts: [{ type: 0, cost: 0 }],
    });
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 102_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
        {
          ...aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "369299", 112_901),
          destUnitId: "evoker",
        },
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("361195", "Verdant Embrace", 101_290),
        cast("364343", "Echo", 101_990),
        cast("355936", "Dream Breath", 102_890),
        free(cast("361195", "Verdant Embrace", 111_910)),
        free(cast("355941", "Dream Breath", 112_640)),
        free(cast("364343", "Echo", 112_900)), // pressed, Essence Burst
      ],
    );
    expect(isStasisReplayCast(v, "364343", 112_900)).toBe(false);
    expect(extractStasisEvents(v, combat)[0]!.notCast).toEqual([
      false,
      true,
      false,
    ]);
  });
  it("T352 (719b30bd r0): with the leading doses unseen, the Verdant Embrace landing on the read dose's slot is its replay, not the first landing out", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
      ],
      [
        cast("361195", "Verdant Embrace", 102_890),
        cast("361195", "Verdant Embrace", 111_916), // the unseen first
        cast("361195", "Verdant Embrace", 112_600),
      ],
    );
    expect(isStasisReplayCast(v, "361195", 112_600)).toBe(true);
    expect(isStasisReplayCast(v, "361195", 111_916)).toBe(false);
  });
  it("T352 (4bd99377 r0, 55e6d459 r0): a ready aura taken off with the arena's Dampening is the arena letting the Evoker go, not a release", () => {
    const strip = (ms: number) => [
      aura(LogEvent.SPELL_AURA_REMOVED, "110310", ms),
      aura(LogEvent.SPELL_AURA_REMOVED, "370562", ms),
    ];
    const left = unit([...storing, ...strip(107_000)], storedCasts);
    expect(extractStasisEvents(left, combat)[0]!.unreleased).toBe("lost");
    // up and off within 1 ms, with Dampening, at the round's end
    const atOnce = unit(
      [
        ...storing.slice(0, 4),
        aura(LogEvent.SPELL_AURA_REMOVED, "110310", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 102_901),
      ],
      storedCasts,
    );
    expect(extractStasisEvents(atOnce, combat)[0]!.unreleased).toBe("lost");
    // Dampening coming off elsewhere in the round changes nothing
    const apart = unit(
      [
        ...storing,
        aura(LogEvent.SPELL_AURA_REMOVED, "110310", 106_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 107_000),
      ],
      storedCasts,
    );
    expect(extractStasisEvents(apart, combat)[0]!.unreleased).toBeUndefined();
  });
  it("T352: a proc-spending row out of order for its first dose is the replay of a later dose that stored the same spell", () => {
    const free = (c: any): any => ({
      ...c,
      powerCosts: [{ type: 0, cost: 0 }],
    });
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_300),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 102_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
        {
          ...aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "369299", 112_640),
          destUnitId: "evoker",
        },
      ],
      [
        cast("370537", "Stasis", 99_901),
        cast("364343", "Echo", 101_290),
        cast("355936", "Dream Breath", 101_990),
        cast("364343", "Echo", 102_890),
        free(cast("355941", "Dream Breath", 112_270)),
        free(cast("364343", "Echo", 112_640)), // replay, spends a stack
      ],
    );
    expect(isStasisReplayCast(v, "364343", 112_640)).toBe(true);
    expect(extractStasisEvents(v, combat)[0]!.notCast).toEqual([
      true,
      false,
      false,
    ]);
  });
  it("T352: the slot swap for a Verdant Embrace takes only a landing on the stored cast's own target, and only with the leading doses unseen", () => {
    const land = (ms: number, dest: string): any => ({
      ...cast("361195", "Verdant Embrace", ms),
      destUnitId: dest,
    });
    const auras = [
      aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
      aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
      aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
      aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900),
    ];
    // the landing on the slot is on another unit: the matched one stays
    const v = unit(auras, [
      land(102_890, "ally"),
      land(111_916, "ally"),
      land(112_600, "other"),
    ]);
    expect(isStasisReplayCast(v, "361195", 111_916)).toBe(true);
    expect(isStasisReplayCast(v, "361195", 112_600)).toBe(false);
  });
  it("T352: a full-length expiry with the Evoker read alive after it and before the lethal hit is a release", () => {
    const base = unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 132_892)],
      storedCasts,
    );
    const dying = {
      ...base,
      damageIn: [
        { logLine: { timestamp: 132_960 }, overkill: 10, amount: -100 },
      ],
      deathRecords: [{ timestamp: 132_990 }],
    };
    expect(extractStasisEvents(dying as never, combat)[0]!.unreleased).toBe(
      "lost",
    );
    const alive = {
      ...dying,
      advancedActions: [
        { logLine: { timestamp: 132_930 }, advancedActorCurrentHp: 5_000 },
      ],
    };
    expect(
      extractStasisEvents(alive as never, combat)[0]!.unreleased,
    ).toBeUndefined();
  });
  it("T352: a re-listing pair whose only cast is a read dose's missile (700 ms before it) is no dose", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 3_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 3_730),
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 3_730),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 4_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 6_500),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 6_500),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 15_000),
      ],
      [
        cast("364343", "Echo", 3_700),
        cast("366155", "Reversion", 6_490),
        cast("364343", "Echo", 15_010),
        cast("366155", "Reversion", 15_380),
      ],
    );
    const [e] = extractStasisEvents(v, combat);
    expect(e!.spells.filter((n) => n === "Echo")).toHaveLength(1);
  });
  it("T352: a Stasis stored before the round whose ready aura ran its full length is a release, contents unknown", () => {
    const v = unit(
      [
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 10_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 40_000),
      ],
      [],
    );
    const events = extractStasisEvents(v, combat);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      storedBeforeRound: true,
      releaseSeconds: 40,
    });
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

describe("T502 codex -1b — a release counts for the unit its replayed spells healed", () => {
  const heal = (spellId: string, ms: number): any => ({
    logLine: { event: LogEvent.SPELL_HEAL, timestamp: ms },
    srcUnitId: "evoker",
    spellId,
  });
  const evoker = (extra: any[] = []) =>
    unit(
      [...storing, aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111_900)],
      [...storedCasts, ...replays(111_900), ...extra],
    );
  it("the replayed Echo's own heal on the unit counts", () => {
    expect(
      stasisReplayHealedUnit(evoker(), 111_900, {
        healIn: [heal("364343", 112_611)],
      }),
    ).toBe(true);
  });
  it("58e8cf55 r1 shape: an Echo pressed after the replays, and a Lifebind tick, are not the replays landing", () => {
    expect(
      stasisReplayHealedUnit(evoker([cast("364343", "Echo", 112_850)]), 111_900, {
        healIn: [heal("364343", 112_850), heal("373268", 112_300)],
      }),
    ).toBe(false);
  });
  it("a heal of a replayed spell logged before its replay row, or past the window, is not it", () => {
    expect(
      stasisReplayHealedUnit(evoker(), 111_900, {
        healIn: [heal("364343", 112_000), heal("366155", 113_500)],
      }),
    ).toBe(false);
  });
  it("a heal of another source is not the owner's", () => {
    expect(
      stasisReplayHealedUnit(evoker(), 111_900, {
        healIn: [{ ...heal("364343", 112_611), srcUnitId: "other" }],
      }),
    ).toBe(false);
  });
});
