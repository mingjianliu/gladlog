/**
 * Pipeline T340: one life source for the ownership of a press's own effect.
 * The timeline's lives (`auraOffensiveOccurrences`: the interval builder's
 * pairing, T308's run-on) say which applications of an inert own effect are
 * a press's own (`ownedEffectLives`; ruling R108: Kingsbane's stacks 394095
 * never stretch the 385627 press), and the `[friendly offensive CD active]`
 * tag (`friendlyOffensiveCdActiveAt`, `TAG_OFFENSIVE_READING`) leaves those
 * rows to the press.
 *
 * Only the tag (user ruling 2026-11-28, option B): the panic check,
 * `threatActiveAt` and the under-fire check keep the stack as an offensive
 * aura of its own — on real logs the ownership made panic presses of four
 * defensives that were none.
 *
 * The shapes are sol's from 80-WSL-BW57-8 #1, -9 #1 #2, -10 #1 #2 and
 * -11 #1 #2, and codex 85-tk-L4-T340-1 / -2's.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  detectPanicDefensives,
  friendlyOffensiveCdActiveAt,
  hasOffensiveSpellActive,
} from "../src/utils/cooldowns";
import { auraOffensiveOccurrences } from "../src/utils/offensiveAuraOccurrences";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const NO_SOURCE = "0000000000000000";
const { SPELL_AURA_APPLIED: ON, SPELL_AURA_REMOVED: OFF } = LogEvent;
const A = (ev: LogEvent, id: string, s: number, src = "rogue") =>
  makeAuraEvent(ev, id, at(s), src, "rogue", "BUFF");
type Row = ReturnType<typeof A>;

const rogueOf = (
  rows: Row[],
  casts: number[],
  hostile: boolean,
  tickAt?: number,
) => {
  const u = makeUnit("rogue", {
    spec: CombatUnitSpec.Rogue_Assassination,
    ...(hostile ? { reaction: CombatUnitReaction.Hostile } : {}),
    auraEvents: [...rows].sort((a, b) => a.timestamp - b.timestamp),
    spellCastEvents: casts.map((c) =>
      makeSpellCastEvent("385627", at(c), "rogue", "R", "pal", "P"),
    ),
  });
  // a Kingsbane tick: the evidence T308 runs an unclosed press on with
  if (tickAt !== undefined)
    (u as { damageOut: object[] }).damageOut = [
      {
        srcUnitId: "rogue",
        destUnitId: "pal",
        spellId: "385627",
        spellName: "Kingsbane",
        logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: at(tickAt) },
      },
    ];
  return u;
};
const palOf = (shieldAt: number) =>
  makeUnit("pal", {
    spec: CombatUnitSpec.Paladin_Holy,
    spellCastEvents: [
      makeSpellCastEvent("642", at(shieldAt), "pal", "P", "pal", "P"),
    ],
  });
/** Divine Shield at `shieldAt` against a hostile rogue with these rows */
const panics = (
  shieldAt: number,
  rows: Row[],
  casts: number[],
  tickAt?: number,
) => {
  const pal = palOf(shieldAt);
  const enemy = rogueOf(rows, casts, true, tickAt);
  return detectPanicDefensives([pal as never], [enemy as never], {
    startTime: T0,
    endTime: at(120),
    units: { pal, rogue: enemy },
  } as never).map((p) => p.spellId);
};
/** `[friendly offensive CD active]` at `s`, the rogue on the paladin's side */
const tagAt = (s: number, rows: Row[], casts: number[], tickAt?: number) => {
  const pal = palOf(s);
  const rogue = rogueOf(rows, casts, false, tickAt);
  return friendlyOffensiveCdActiveAt(
    [pal, rogue] as never,
    [],
    new Set(["pal", "rogue"]),
    at(s),
    { startTime: T0, endTime: at(120), units: { pal, rogue } } as never,
  );
};

// the shapes
const s8n1 = (src: string) => [
  A(ON, "385627", 10),
  A(OFF, "385627", 17, src),
  A(ON, "394095", 29),
  A(OFF, "394095", 43),
];
const s9n1 = [A(ON, "385627", 10), A(ON, "394095", 26), A(OFF, "394095", 40)];
const s9n2 = [
  A(ON, "385627", 10),
  A(ON, "385627", 70),
  A(ON, "394095", 76),
  A(OFF, "394095", 98),
];
const s10n1 = (end: LogEvent) => [
  A(ON, "385627", 10),
  A(ON, "394095", 16),
  A(OFF, "385627", 24),
  A(end, "394095", 26),
  A(ON, "394095", 29),
  A(OFF, "394095", 43),
];
const s10n2 = (ownAt: number) => [
  A(ON, "394095", 30.98),
  A(ON, "385627", ownAt),
  A(OFF, "385627", ownAt + 14),
  A(OFF, "394095", 45),
];
const s11n1 = (firstStackRemoved: boolean) => [
  A(ON, "385627", 10),
  A(ON, "394095", 16),
  A(OFF, "385627", 24),
  ...(firstStackRemoved ? [A(OFF, "394095", 30)] : []),
  A(ON, "394095", 70.98),
  A(ON, "385627", 71.03),
  A(OFF, "385627", 85.03),
  A(OFF, "394095", 90),
];
const s11n2 = (src: string) => [
  A(ON, "385627", 10),
  A(ON, "394095", 16),
  A(OFF, "385627", 24),
  A(OFF, "394095", 26, src),
  A(ON, "394095", 29),
  A(OFF, "394095", 43),
];
const relisted = [
  A(ON, "385627", 10),
  A(ON, "394095", 16),
  A(OFF, "385627", 24),
  A(ON, "394095", 30.5),
  A(OFF, "394095", 44),
];

const withinLife = [
  A(ON, "385627", 25),
  A(ON, "394095", 25.4),
  A(OFF, "385627", 36.183),
  A(ON, "394095", 36.737),
  A(OFF, "394095", 42),
];
/** the timeline's answer for the rogue's rows */
const timeline = (rows: Row[], casts: number[], tickAt?: number) => {
  const rogue = rogueOf(rows, casts, false, tickAt);
  const r = auraOffensiveOccurrences(
    rogue as never,
    {
      startTime: T0,
      endTime: at(120),
      units: { rogue },
    } as never,
  );
  const secs = (xs: Array<{ startMs: number }>) =>
    xs.map((x) => (x.startMs - T0) / 1000);
  return {
    noPress: secs(r.occurrences),
    owned: r.ownedEffectLives.map((l) => [
      (l.startMs - T0) / 1000,
      (l.pressMs - T0) / 1000,
    ]),
  };
};

describe("a stack that is no press's own is an offensive start: no panic press ahead of it", () => {
  it("BW57-8 #1: the press ended at 17 s (a REMOVED with or without its source), a stack at 29 s", () => {
    for (const src of [NO_SOURCE, "rogue"]) {
      expect(timeline(s8n1(src), [10]), src).toEqual({
        noPress: [29],
        owned: [],
      });
      expect(panics(28, s8n1(src), [10]), src).toEqual([]);
    }
  });
  it("BW57-10 #1: a stack ended at 26 s by any closing row, a fresh one at 29 s", () => {
    for (const end of [
      LogEvent.SPELL_AURA_REMOVED,
      LogEvent.SPELL_AURA_BROKEN,
      LogEvent.SPELL_AURA_BROKEN_SPELL,
    ]) {
      expect(timeline(s10n1(end), [10]), end).toEqual({
        noPress: [29],
        owned: [[16, 10]],
      });
      expect(panics(28, s10n1(end), [10]), end).toEqual([]);
    }
  });
  it("BW57-11 #2: a stack ended by a REMOVED with no source, a fresh one at 29 s", () => {
    for (const src of [NO_SOURCE, "rogue"]) {
      expect(timeline(s11n2(src), [10]), src).toEqual({
        noPress: [29],
        owned: [[16, 10]],
      });
      expect(panics(28, s11n2(src), [10]), src).toEqual([]);
    }
  });
});

describe("a press's own stack stands for its press, at the press's instant", () => {
  it("BW57-10 #2: cast 30.970 s, the stack 30.980 s, the own-id aura 31.030 s or 30.990 s — inside Divine Shield's window (29 s)", () => {
    for (const ownAt of [31.03, 30.99]) {
      expect(timeline(s10n2(ownAt), [30.97]), String(ownAt)).toEqual({
        noPress: [],
        owned: [[30.98, 30.97]],
      });
      expect(panics(29, s10n2(ownAt), [30.97]), String(ownAt)).toEqual([]);
    }
  });
  it("BW57-11 #1: a recast whose first stack's REMOVED is missing — the 70.980 s stack is the 70.970 s press's", () => {
    for (const removed of [false, true]) {
      expect(timeline(s11n1(removed), [10, 70.97]).owned).toEqual([
        [16, 10],
        [70.98, 70.97],
      ]);
      expect(panics(69, s11n1(removed), [10, 70.97])).toEqual([]);
    }
  });
});

describe("a press's own stack keeps nothing up past the press's life (R108)", () => {
  it("BW57-9 #1: pressed at 10 s with no REMOVED, a tick at 28 s runs the press on — the 26 s stack is its own, the tag is off at 31 s", () => {
    expect(timeline(s9n1, [10], 28)).toEqual({
      noPress: [],
      owned: [[26, 10]],
    });
    expect([tagAt(27, s9n1, [10], 28), tagAt(31, s9n1, [10], 28)]).toEqual([
      true,
      false,
    ]);
    // with no tick the press ended at its official 24 s: the stack at 26 s
    // is no press's, `Kingsbane (no press)` on the timeline and up here
    expect(timeline(s9n1, [10])).toEqual({ noPress: [26], owned: [] });
    expect(tagAt(31, s9n1, [10])).toBe(true);
  });
  it("BW57-9 #2: presses at 10 s and 70 s, neither own-id removal logged — the 76 s stack is the second press's; the tag is off at 90 s", () => {
    expect(timeline(s9n2, [10, 70])).toEqual({
      noPress: [],
      owned: [[76, 70]],
    });
    expect([tagAt(80, s9n2, [10, 70]), tagAt(90, s9n2, [10, 70])]).toEqual([
      true,
      false,
    ]);
  });
  it("73296efc r4's rows: the stack listed again inside its life, after the own-id aura ended, starts nothing", () => {
    expect(timeline(withinLife, [25])).toEqual({
      noPress: [],
      owned: [[25.4, 25]],
    });
    expect([tagAt(30, withinLife, [25]), tagAt(37, withinLife, [25])]).toEqual([
      true,
      false,
    ]);
  });
  it("…and one listed again past its official length is a new life: `Kingsbane (no press)`, an offensive start", () => {
    expect(timeline(relisted, [10])).toEqual({
      noPress: [30.5],
      owned: [[16, 10]],
    });
    expect(panics(29, relisted, [10])).toEqual([]);
  });
});

describe("the press is up from its press to the end of its own life, whatever rows the log has (codex 85-tk-L4-T340-1 #2)", () => {
  it("the press's own APPLIED lost: cast 10 s, the stack 12 s, 385627 off 24 s — up at 16 s, no panic press", () => {
    const rows = [
      A(ON, "394095", 12),
      A(OFF, "385627", 24),
      A(OFF, "394095", 26),
    ];
    expect(tagAt(16, rows, [10])).toBe(true);
    expect(panics(16, rows, [10])).toEqual([]);
    expect(tagAt(25, rows, [10])).toBe(false);
    // …not before the log shows an aura (codex -3 #3), and off at the own
    // aura's closing instant itself (-3 #1, 4b54036e r6)
    expect(tagAt(11.5, rows, [10])).toBe(false);
    expect([tagAt(23.999, rows, [10]), tagAt(24, rows, [10])]).toEqual([
      true,
      false,
    ]);
  });
  it("BW57-10 #2's rows: up at 30.990 s, between the stack (30.980 s) and the own-id aura (31.030 s)", () => {
    expect(tagAt(30.99, s10n2(31.03), [30.97])).toBe(true);
    expect(tagAt(30.96, s10n2(31.03), [30.97])).toBe(false);
  });
});

describe("a life's rows end with the row that closes it (codex 85-tk-L4-T340-1 #3)", () => {
  it("a stack removed with no source and applied again in one instant (29 s): the new one is `Kingsbane (no press)`, a start", () => {
    const rows = [
      A(ON, "385627", 10),
      A(ON, "394095", 16),
      A(OFF, "385627", 24),
      A(OFF, "394095", 29, NO_SOURCE),
      A(ON, "394095", 29),
      A(OFF, "394095", 43),
    ];
    expect(timeline(rows, [10])).toEqual({ noPress: [29], owned: [[16, 10]] });
    expect(panics(28, rows, [10])).toEqual([]);
    expect(tagAt(35, rows, [10])).toBe(true);
  });
});

describe("only an inert effect is left to its press (codex 85-tk-L4-T340-1 #1)", () => {
  it("Bestial Wrath's 1285912 has a modifier of its own: up for its own 2 s past 19574 (b81efd46 r1's rows)", () => {
    const H = (ev: LogEvent, id: string, s: number) =>
      makeAuraEvent(ev, id, at(s), "hunter", "hunter", "BUFF");
    const hunter = makeUnit("hunter", {
      spec: CombatUnitSpec.Hunter_BeastMastery,
      auraEvents: [
        H(ON, "19574", 85.57),
        H(ON, "1285912", 85.6),
        H(OFF, "19574", 100.57),
        H(OFF, "1285912", 102.579),
      ],
      spellCastEvents: [
        makeSpellCastEvent("19574", at(85.57), "hunter", "H", "pal", "P"),
      ],
    });
    const up = (s: number) =>
      friendlyOffensiveCdActiveAt(
        [hunter] as never,
        [],
        new Set(["hunter"]),
        at(s),
        { startTime: T0, endTime: at(120), units: { hunter } } as never,
      );
    expect([up(90), up(101.575), up(103)]).toEqual([true, true, false]);
  });
});

describe("only the tag leaves the stack to its press; the panic check and the threat readers keep it (option B)", () => {
  it("BW57-9 #1 with the run-on tick: the tag is off at 31 s, the threat reading is up, Divine Shield at 32 s is no panic press", () => {
    expect(tagAt(31, s9n1, [10], 28)).toBe(false);
    const rogue = rogueOf(s9n1, [10], true, 28);
    expect(
      hasOffensiveSpellActive(rogue as never, at(31), null, undefined, {
        startTime: T0,
        endTime: at(120),
        units: { rogue },
      } as never),
    ).toBe(true);
    expect(panics(32, s9n1, [10], 28)).toEqual([]);
  });
  it("73296efc r4's rows: a defensive 0.3 s after the press ended, the stack still up, is no panic press", () => {
    expect(panics(36.5, withinLife, [25])).toEqual([]);
    expect(tagAt(36.5, withinLife, [25])).toBe(false);
  });
  it("codex -2 #2 / #3: the cast row after the stack; a stack that opens on a DOSE row — no panic press", () => {
    const lateCast = [
      A(ON, "394095", 30.98),
      A(ON, "385627", 31.03),
      A(OFF, "385627", 45.03),
      A(OFF, "394095", 45.5),
    ];
    expect(panics(29, lateCast, [31.02])).toEqual([]);
    const doseFirst = [
      A(LogEvent.SPELL_AURA_APPLIED_DOSE, "394095", 10.7),
      A(ON, "394095", 11),
      A(OFF, "385627", 24),
      A(OFF, "394095", 25),
    ];
    expect(panics(9.1, doseFirst, [10])).toEqual([]);
  });
});
