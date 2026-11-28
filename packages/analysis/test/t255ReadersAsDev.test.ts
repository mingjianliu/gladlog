/**
 * B267 (user ruling 2026-11-28): T255 changes the timeline only. Every
 * reader that asks whether an offensive cooldown was active or started —
 * the pre-wall panic check (`detectPanicDefensives`), `[friendly offensive
 * CD active]` (`friendlyOffensiveCdActiveAt`), `threatActiveAt` and the
 * under-fire check, all through `hasOffensiveSpellActive` — reads as before
 * T255: every Kingsbane stack 394095 is its own offensive aura and its own
 * start. Ownership comes back to those readers with one life source (T340).
 *
 * The first block uses nothing T255 added, so the same file runs on the
 * tree before the batch and gives the same answers there: the shapes are
 * sol's from 80-WSL-BW57-8 #1, -9 #1 #2, -10 #1 #2 and -11 #1 #2.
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
} from "../src/utils/cooldowns";
import * as occurrences from "../src/utils/offensiveAuraOccurrences";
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

const rogueOf = (rows: Row[], casts: number[], hostile: boolean) =>
  makeUnit("rogue", {
    spec: CombatUnitSpec.Rogue_Assassination,
    ...(hostile ? { reaction: CombatUnitReaction.Hostile } : {}),
    auraEvents: [...rows].sort((a, b) => a.timestamp - b.timestamp),
    spellCastEvents: casts.map((c) =>
      makeSpellCastEvent("385627", at(c), "rogue", "R", "pal", "P"),
    ),
  });
const palOf = (shieldAt: number) =>
  makeUnit("pal", {
    spec: CombatUnitSpec.Paladin_Holy,
    spellCastEvents: [
      makeSpellCastEvent("642", at(shieldAt), "pal", "P", "pal", "P"),
    ],
  });
/** Divine Shield at `shieldAt` against a hostile rogue with these rows */
const panics = (shieldAt: number, rows: Row[], casts: number[]) => {
  const pal = palOf(shieldAt);
  const enemy = rogueOf(rows, casts, true);
  return detectPanicDefensives([pal as never], [enemy as never], {
    startTime: T0,
    endTime: at(120),
    units: { pal, rogue: enemy },
  } as never).map((p) => p.spellId);
};
/** `[friendly offensive CD active]` at `s`, the rogue on the paladin's side */
const tagAt = (s: number, rows: Row[], casts: number[]) => {
  const pal = palOf(s);
  const rogue = rogueOf(rows, casts, false);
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

describe("the active / started readers read every Kingsbane stack as its own offensive aura (as before T255)", () => {
  it("BW57-8 #1: Divine Shield at 28 s, a stack at 29 s after the press ended at 17 s — no panic press", () => {
    expect(panics(28, s8n1(NO_SOURCE), [10])).toEqual([]);
    expect(panics(28, s8n1("rogue"), [10])).toEqual([]);
  });
  it("BW57-9 #1: the stack from 26 s is an offensive aura — the tag at 31 s, no panic press at 32 s", () => {
    expect(tagAt(31, s9n1, [10])).toBe(true);
    expect(panics(32, s9n1, [10])).toEqual([]);
    // the control: without the stack rows nothing is up at 31 s
    expect(tagAt(31, [A(ON, "385627", 10), A(OFF, "385627", 24)], [10])).toBe(
      false,
    );
  });
  it("BW57-9 #2: the second press's stack, up to 98 s — the tag at 90 s", () => {
    expect(tagAt(90, s9n2, [10, 70])).toBe(true);
  });
  it("BW57-10 #1: a stack ended at 26 s by any closing row, a fresh one at 29 s — no panic press at 28 s", () => {
    for (const end of [
      LogEvent.SPELL_AURA_REMOVED,
      LogEvent.SPELL_AURA_BROKEN,
      LogEvent.SPELL_AURA_BROKEN_SPELL,
    ])
      expect(panics(28, s10n1(end), [10]), end).toEqual([]);
  });
  it("BW57-10 #2: the stack at 30.980 s is inside Divine Shield's window (29 s), wherever the own-id aura lands", () => {
    expect(panics(29, s10n2(31.03), [30.97])).toEqual([]);
    expect(panics(29, s10n2(30.99), [30.97])).toEqual([]);
  });
  it("BW57-11 #1: a recast whose first stack's REMOVED is missing — the 70.980 s stack is a start, no panic press at 69 s", () => {
    expect(panics(69, s11n1(false), [10, 70.97])).toEqual([]);
    expect(panics(69, s11n1(true), [10, 70.97])).toEqual([]);
  });
  it("BW57-11 #2: a stack ended by a REMOVED with no source, a fresh one at 29 s — no panic press at 28 s", () => {
    expect(panics(28, s11n2(NO_SOURCE), [10])).toEqual([]);
    expect(panics(28, s11n2("rogue"), [10])).toEqual([]);
  });
  it("a stack listed again while it is open is a start for these readers too, as before T255", () => {
    expect(panics(29, relisted, [10])).toEqual([]);
  });
});

describe("the timeline keeps T255: a stack inside its press's run is the press's, never a second line", () => {
  const own = (rows: Row[], casts: number[]) => {
    const rogue = rogueOf(rows, casts, false);
    return occurrences.auraOffensiveOccurrences(
      rogue as never,
      {
        startTime: T0,
        endTime: at(120),
        units: { rogue },
      } as never,
    ) as unknown as {
      pressOwnEffects?: Array<{ startMs: number; pressMs: number }>;
      occurrences: Array<{ startMs: number }>;
    };
  };
  const secs = (xs: Array<{ startMs: number }> | undefined) =>
    (xs ?? []).map((x) => (x.startMs - T0) / 1000);
  it("BW57-10 #1: the 16 s stack is the 10 s press's; the 29 s one is `Kingsbane (no press)`", () => {
    const r = own(s10n1(LogEvent.SPELL_AURA_REMOVED), [10]);
    expect(secs(r.pressOwnEffects)).toEqual([16]);
    expect(secs(r.occurrences)).toEqual([29]);
  });
  it("BW57-8 #1: the stack at 29 s, after the press ended at 17 s, is `Kingsbane (no press)`", () => {
    for (const src of [NO_SOURCE, "rogue"]) {
      const r = own(s8n1(src), [10]);
      expect(secs(r.pressOwnEffects), src).toEqual([]);
      expect(secs(r.occurrences), src).toEqual([29]);
    }
  });
  it("BW57-9 #2: the 76 s stack is the 70 s press's", () => {
    const r = own(s9n2, [10, 70]);
    expect(secs(r.pressOwnEffects)).toEqual([76]);
    expect(secs(r.occurrences)).toEqual([]);
  });
});
