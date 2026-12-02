/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * T337: a Havoc demon form (162264) runs the press's 20 s, each Eye Beam's
 * 5 s past its channel, and what a form it took over had left; a Shattered
 * Destiny holder's has no fixed end.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";

import {
  buffDurationIsFloorForCaster,
  buffDurationOfApplication,
  buffFullDurationForCaster,
} from "../src/utils/buffDuration";
import {
  demonFormGrowsWithFury,
  demonFormSeconds,
} from "../src/utils/demonForm";
import { auraOffensiveOccurrences } from "../src/utils/offensiveAuraOccurrences";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const START = 1_000_000;
const s = (sec: number) => START + sec * 1000;
const APPLIED = LogEvent.SPELL_AURA_APPLIED;
const REMOVED = LogEvent.SPELL_AURA_REMOVED;
const aura = (ev: LogEvent, sec: number, id = "162264") =>
  makeAuraEvent(ev, id, s(sec), "dh", "dh", "BUFF");
const cast = (id: string, sec: number) =>
  makeSpellCastEvent(id, s(sec), "dh", "Self", "dh");
const DEMONIC = { id1: 90922, id2: 112831, count: 1 };
const SHATTERED_DESTINY = { id1: 91031, id2: 112954, count: 1 };
const FURIOUS_THROWS = { id1: 93013, id2: 115244, count: 1 };
const havoc = (casts: any[], auras: any[], talents: any[] = [DEMONIC]) =>
  makeUnit("dh", {
    name: "Havoc",
    spec: CombatUnitSpec.DemonHunter_Havoc,
    spellCastEvents: casts,
    auraEvents: auras,
    info: { talents, pvpTalents: [] } as any,
  });
/** an Eye Beam at `sec` whose channel ran `len` s (the channel aura is
 * re-stated once as it starts, as the log writes it) */
const beam = (sec: number, len = 1.6, id = "198013") => ({
  casts: [cast(id, sec)],
  auras: [
    aura(APPLIED, sec, id),
    aura(REMOVED, sec + 0.25, id),
    aura(APPLIED, sec + 0.25, id),
    aura(REMOVED, sec + len, id),
  ],
});

describe("T337 — demonFormSeconds", () => {
  it("a Demonic form: 5 s past the beam's channel", () => {
    const b = beam(10.001);
    const u = havoc(b.casts, [aura(APPLIED, 10), ...b.auras]);
    expect(demonFormSeconds(u, s(10)).seconds).toBeCloseTo(6.6, 3);
    expect(demonFormSeconds(u, s(10)).pressed).toBe(false);
  });

  it("a beam cut short gives what the unit's beams run, not less", () => {
    const full = [beam(10.001), beam(50.001)];
    const cut = beam(90.001, 0.3);
    const u = havoc(
      [...full, cut].flatMap((b) => b.casts),
      [
        aura(APPLIED, 10),
        aura(REMOVED, 16.6),
        aura(APPLIED, 50),
        aura(REMOVED, 56.6),
        aura(APPLIED, 90),
        ...[...full, cut].flatMap((b) => b.auras),
      ],
    );
    expect(demonFormSeconds(u, s(90)).seconds).toBeCloseTo(6.6, 3);
  });

  it("a press: 20 s, and each Eye Beam / Abyssal Gaze inside adds 5 s and its channel", () => {
    const press = [cast("200166", 30.9)];
    const up = [aura(APPLIED, 30)];
    expect(demonFormSeconds(havoc(press, up), s(30))).toEqual({
      seconds: 20,
      startMs: s(30),
      pressed: true,
      chainEndMs: s(50),
    });
    const gaze = beam(43, 1.5, "452497");
    const eye = beam(52, 1.5);
    const two = havoc(
      [...press, ...gaze.casts, ...eye.casts],
      [...up, ...gaze.auras, ...eye.auras],
    );
    // 20 + 6.5 + 6.5; the second beam is inside only because of the first
    expect(demonFormSeconds(two, s(30)).seconds).toBeCloseTo(33, 3);
    // a beam after the form was due off adds nothing
    const late = beam(51, 1.5);
    expect(
      demonFormSeconds(
        havoc([...press, ...late.casts], [...up, ...late.auras]),
        s(30),
      ).seconds,
    ).toBe(20);
  });

  it("without Demonic an Eye Beam adds nothing", () => {
    const b = beam(40);
    const u = havoc(
      [cast("200166", 30.9), ...b.casts],
      [aura(APPLIED, 30), ...b.auras],
      [FURIOUS_THROWS],
    );
    expect(demonFormSeconds(u, s(30)).seconds).toBe(20);
  });

  it("a press into a Demonic form takes over what that form had left", () => {
    // 0cb55930 r0: the Demonic form cut at 4.75 s of its 6.6, the press's
    // own run from that millisecond
    const b = beam(10.001);
    const u = havoc(
      [...b.casts, cast("200166", 15.7)],
      [
        aura(APPLIED, 10),
        ...b.auras,
        aura(REMOVED, 14.75),
        aura(APPLIED, 14.75),
      ],
    );
    expect(demonFormSeconds(u, s(14.75)).seconds).toBeCloseTo(
      20 + (6.6 - 4.75),
      3,
    );
    // the Demonic form itself keeps its own length
    expect(demonFormSeconds(u, s(12)).seconds).toBeCloseTo(6.6, 3);
    // a reader that takes the pair for one run (the interval builder drops
    // a same-millisecond REMOVED / APPLIED) reads to the press form's end:
    // the press is still an occurrence of its own, to that end (cover
    // s2/18-1-42: `Metamorphosis 2:30–2:52` had gone)
    const end = 14.75 + 20 + (6.6 - 4.75);
    expect(buffDurationOfApplication("162264", u, s(10))).toBeCloseTo(
      end - 10,
      3,
    );
    const occ = auraOffensiveOccurrences(u, {
      startTime: START,
      endTime: s(170),
    }).occurrences;
    expect(occ.map((o) => o.spellId)).toEqual(["162264", "191427"]);
    expect(occ[1]!.endMs).toBeCloseTo(s(end), 0);
  });

  it("a stop inside the run reads the run's start", () => {
    const u = havoc(
      [cast("200166", 30.9)],
      [aura(APPLIED, 30), aura(REMOVED, 50)],
    );
    expect(demonFormSeconds(u, s(30.9)).startMs).toBe(s(30));
  });
});

describe("T337 — the readers", () => {
  const press = [cast("200166", 30.9)];
  const b = beam(40, 1.5);
  const u = havoc([...press, ...b.casts], [aura(APPLIED, 30), ...b.auras]);

  it("buffFullDurationForCaster: 20 s with no application, the form's own with one", () => {
    expect(buffFullDurationForCaster("191427", u)).toBe(20);
    expect(buffFullDurationForCaster("162264", u)).toBe(20);
    expect(buffDurationOfApplication("162264", u, s(30))).toBeCloseTo(26.5, 3);
    // asked at the landing row: what is left from there
    expect(buffDurationOfApplication("191427", u, s(30.9))).toBeCloseTo(
      25.6,
      3,
    );
  });

  it("another spec's 162264 is not read here", () => {
    const veng = makeUnit("dh", {
      spec: CombatUnitSpec.DemonHunter_Vengeance,
      spellCastEvents: [],
      auraEvents: [],
    });
    expect(buffDurationIsFloorForCaster("162264", veng)).toBe(false);
  });

  it("the enemy timeline's inferred end is the form's own", () => {
    const o = auraOffensiveOccurrences(u, {
      startTime: START,
      endTime: s(170),
    }).occurrences.find((x) => x.spellId === "191427")!;
    expect(o.endMs).toBe(s(56.5));
    expect(o.officialEndMs).toBe(s(56.5));
  });

  it("a Shattered Destiny holder's time-less 20 s is the least a press gives; a non-holder's is exact", () => {
    const holder = havoc(
      press,
      [aura(APPLIED, 30)],
      [DEMONIC, SHATTERED_DESTINY],
    );
    expect(demonFormGrowsWithFury(holder)).toBe(true);
    expect(buffDurationIsFloorForCaster("191427", holder)).toBe(true);
    expect(buffDurationIsFloorForCaster("162264", holder)).toBe(true);
    expect(demonFormGrowsWithFury(u)).toBe(false);
    expect(buffDurationIsFloorForCaster("191427", u)).toBe(false);
    // talents the log does not give: read as a holder, the longer way
    const unread = makeUnit("dh", {
      spec: CombatUnitSpec.DemonHunter_Havoc,
      spellCastEvents: press,
      auraEvents: [aura(APPLIED, 30)],
    });
    expect(demonFormGrowsWithFury(unread)).toBe(true);
  });

  describe("Shattered Destiny: 0.1 s per 12 Fury spent in the form (user ruling 2026-11-28)", () => {
    const SD = [DEMONIC, SHATTERED_DESTINY];
    it("a press: 20 s and the Fury of the casts inside it; a non-holder's same rows read 20 s", () => {
      // Annihilation 40 + Death Sweep 35 + Chaos Nova 25 = 100 Fury
      const rows = [
        cast("200166", 10.9),
        cast("201427", 12),
        cast("210152", 14),
        cast("179057", 16),
      ];
      const up = [aura(APPLIED, 10)];
      expect(demonFormSeconds(havoc(rows, up, SD), s(10)).seconds).toBeCloseTo(
        20 + 100 / 120,
        6,
      );
      expect(demonFormSeconds(havoc(rows, up), s(10)).seconds).toBe(20);
    });

    it("the Eye Beam that opens a Demonic form is spent in it", () => {
      const b = beam(10.001);
      const u = havoc(b.casts, [aura(APPLIED, 10), ...b.auras], SD);
      expect(demonFormSeconds(u, s(10)).seconds).toBeCloseTo(6.6 + 30 / 120, 3);
    });

    it("the seconds a cast adds admit the next cast, and a beam past the press's own 20 s", () => {
      // 20 s; an Annihilation every second from 11 s to 29 s (19 × 40 Fury =
      // 6.33 s) carries the form past 30 s, where an Abyssal Gaze at 30.5 s
      // (inside 36.33 s) adds 5 s + its 2 s channel and its own 30 Fury
      const rows = [
        cast("200166", 10.9),
        ...Array.from({ length: 19 }, (_, i) => cast("201427", 11 + i)),
        cast("452497", 30.5),
      ];
      const u = havoc(rows, [aura(APPLIED, 10)], SD);
      expect(demonFormSeconds(u, s(10)).seconds).toBeCloseTo(
        20 + (19 * 40 + 30) / 120 + 7,
        6,
      );
      // a non-holder's form was over at 30 s: the Gaze is no part of it
      expect(
        demonFormSeconds(havoc(rows, [aura(APPLIED, 10)]), s(10)).seconds,
      ).toBe(20);
    });

    it("a cast after the form's end adds nothing; Throw Glaive spends only with Furious Throws", () => {
      const late = havoc(
        [cast("200166", 10.9), cast("201427", 31)],
        [aura(APPLIED, 10)],
        SD,
      );
      expect(demonFormSeconds(late, s(10)).seconds).toBe(20);
      const rows = [cast("200166", 10.9), cast("185123", 12)];
      const up = [aura(APPLIED, 10)];
      expect(demonFormSeconds(havoc(rows, up, SD), s(10)).seconds).toBe(20);
      expect(
        demonFormSeconds(havoc(rows, up, [...SD, FURIOUS_THROWS]), s(10))
          .seconds,
      ).toBeCloseTo(20 + 25 / 120, 6);
    });

    it("the cast row's own stated cost is the reading: a Throw Glaive that states 0 spent nothing, whatever the talent", () => {
      const stated = (id: string, sec: number, cost: number) => ({
        ...cast(id, sec),
        powerCosts: [{ type: 17, cost }],
      });
      const up = [aura(APPLIED, 10)];
      const talents = [...SD, FURIOUS_THROWS];
      const free = havoc(
        [cast("200166", 10.9), stated("185123", 12, 0)],
        up,
        talents,
      );
      expect(demonFormSeconds(free, s(10)).seconds).toBe(20);
      const paid = havoc(
        [cast("200166", 10.9), stated("185123", 12, 25)],
        up,
        talents,
      );
      expect(demonFormSeconds(paid, s(10)).seconds).toBeCloseTo(
        20 + 25 / 120,
        6,
      );
    });

    it("a form taken over carries what it had left, its Fury included", () => {
      // a Demonic form from 10 s: 5 + 2 s and (30 + 40) Fury = 7.583 s, taken
      // over by a press at 12 s with 5.583 s left
      const u = havoc(
        [cast("198013", 10.001), cast("201427", 11), cast("200166", 12.9)],
        [aura(APPLIED, 10), aura(REMOVED, 12), aura(APPLIED, 12)],
        SD,
      );
      expect(demonFormSeconds(u, s(12)).seconds).toBeCloseTo(
        20 + 7 + 70 / 120 - 2,
        6,
      );
    });

    it("the enemy timeline's official end is the same number", () => {
      const rows = [cast("200166", 10.9), cast("201427", 12)];
      const o = auraOffensiveOccurrences(havoc(rows, [aura(APPLIED, 10)], SD), {
        startTime: START,
        endTime: s(170),
      }).occurrences.find((x) => x.spellId === "191427")!;
      expect(o.officialEndMs! - s(10)).toBeCloseTo(20_000 + 40_000 / 120, 3);
    });
  });
});

describe("T337 — codex 85-tk-L6-T337-1", () => {
  const occ = (u: any, endSec = 170) =>
    auraOffensiveOccurrences(u, { startTime: START, endTime: s(endSec) })
      .occurrences;

  it("#1: a form whose REMOVED the log lost does not swallow the next one", () => {
    const u = havoc(
      [cast("200166", 10.7), cast("198013", 60.001)],
      [aura(APPLIED, 10), aura(APPLIED, 60)],
    );
    // the new Demonic form: 5 s and the channel (none logged: 2 s)
    expect(buffDurationOfApplication("162264", u, s(60))).toBeCloseTo(7, 3);
    expect(demonFormSeconds(u, s(10)).seconds).toBe(20);
  });

  it("#1: an APPLIED written again inside a form with nothing opening it is the same form", () => {
    // 17664ae3 r3: the form re-stated 5.2 s in, one REMOVED for both
    const u = havoc(
      [cast("200166", 10.9)],
      [aura(APPLIED, 10), aura(APPLIED, 15.2), aura(REMOVED, 30)],
    );
    expect(demonFormSeconds(u, s(16))).toMatchObject({
      seconds: 20,
      startMs: s(10),
    });
  });

  it("#2: a cast after the slice's end does not move the form's end", () => {
    const u = havoc(
      [cast("200166", 10.9), cast("198013", 24)],
      [aura(APPLIED, 10)],
    );
    const o = occ(u, 20).find((x) => x.spellId === "191427")!;
    expect(o.officialEndMs).toBe(s(30));
  });

  it("#4: past the nominal end a beam holds the form the model's own amount, and nothing without Demonic", () => {
    const rows = [cast("200166", 10.9), cast("452497", 34), cast("201427", 35)];
    const up = [aura(APPLIED, 10)];
    const end = (talents: any[]) =>
      occ(havoc(rows, up, talents)).find((x) => x.spellId === "191427")!.endMs;
    expect(end([DEMONIC])).toBe(s(41));
    expect(end([FURIOUS_THROWS])).toBe(s(35));
    const early = havoc([cast("200166", 10.9), cast("452497", 29)], up, [
      FURIOUS_THROWS,
    ]);
    expect(occ(early).find((x) => x.spellId === "191427")!.endMs).toBe(s(30));
  });

  it("#5: a press with no form row reads up to the next logged form only", () => {
    const u = havoc(
      [cast("200166", 10), cast("198013", 15.001)],
      [aura(REMOVED, 13), aura(APPLIED, 15)],
    );
    expect(demonFormSeconds(u, s(10)).seconds).toBe(20);
  });

  it("#6: a hand-over's beam counts once, and the press's official end is the chain's", () => {
    const pair = [aura(APPLIED, 10), aura(REMOVED, 15), aura(APPLIED, 15)];
    const mid = havoc([cast("200166", 10.9), cast("452497", 22)], pair);
    expect(demonFormSeconds(mid, s(10)).chainEndMs).toBe(s(37));
    const o = occ(mid).find((x) => x.spellId === "191427")!;
    expect([o.endMs, o.officialEndMs]).toEqual([s(37), s(37)]);
    const edge = havoc([cast("200166", 10.9), cast("452497", 15)], pair);
    expect(demonFormSeconds(edge, s(10)).chainEndMs).toBe(s(37));
  });

  it("#8: a beam logged before the landing counts once the press does; a stop just before a hand-over reads the form it is in", () => {
    const u = havoc(
      [cast("198013", 10.4), cast("200166", 10.8)],
      [aura(APPLIED, 10)],
    );
    expect(demonFormSeconds(u, s(10))).toMatchObject({
      seconds: 27,
      pressed: true,
    });
    const b = beam(10.001);
    const handed = havoc(
      [...b.casts, cast("200166", 15.9)],
      [aura(APPLIED, 10), ...b.auras, aura(REMOVED, 15), aura(APPLIED, 15)],
    );
    expect(demonFormSeconds(handed, s(14.975)).startMs).toBe(s(10));
  });

  it("#9: a logged button row and its landing are one press", () => {
    const u = havoc(
      [cast("191427", 10), cast("200166", 11)],
      [aura(APPLIED, 10)],
    );
    expect(demonFormSeconds(u, s(10)).seconds).toBe(20);
  });
});

describe("T337 — codex 85-tk-L6-T337-2", () => {
  const occ = (u: any, endSec = 170) =>
    auraOffensiveOccurrences(u, { startTime: START, endTime: s(endSec) })
      .occurrences;

  it("#1: a channel whose REMOVED the log lost is not read to a later channel's end", () => {
    const u = havoc(
      [cast("198013", 10.001), cast("198013", 50.001)],
      [
        aura(APPLIED, 10),
        aura(REMOVED, 16.6),
        aura(APPLIED, 10.001, "198013"),
        aura(APPLIED, 50),
        aura(APPLIED, 50.001, "198013"),
        aura(REMOVED, 51.6, "198013"),
      ],
    );
    // the second beam's own 1.6 s; the first reads the unit's typical one
    expect(demonFormSeconds(u, s(50)).seconds).toBeCloseTo(6.6, 2);
    expect(demonFormSeconds(u, s(10)).seconds).toBeCloseTo(6.6, 2);
  });

  it("#4: a channel after the slice's end does not change a length read inside it", () => {
    const late = beam(60, 1.2);
    const rows = [cast("200166", 10.9), cast("198013", 18)];
    const bare = havoc(rows, [aura(APPLIED, 10)]);
    const withLate = havoc(
      [...rows, ...late.casts],
      [aura(APPLIED, 10), ...late.auras],
    );
    expect(demonFormSeconds(withLate, s(10), s(20)).seconds).toBe(
      demonFormSeconds(bare, s(10), s(20)).seconds,
    );
  });

  it("#6: a press with no form row does not read the next form's own millisecond", () => {
    const u = havoc(
      [cast("200166", 10), cast("198013", 15)],
      [aura(REMOVED, 13), aura(APPLIED, 15)],
    );
    expect(demonFormSeconds(u, s(10)).seconds).toBe(20);
  });

  it("#8: a re-stated APPLIED is the form up at that instant, not a fresh 5 s", () => {
    // a beam and its form at 10 s (5 s + the 2 s channel: due at 17 s), the
    // form written again at 15.2 s, the slice over at 16 s
    const u = havoc(
      [cast("198013", 10.001)],
      [aura(APPLIED, 10), aura(APPLIED, 15.2)],
    );
    const o = occ(u, 16).find((x) => x.spellId === "162264")!;
    expect(o.officialEndMs).toBe(s(17));
  });

  it("#9: a REMOVED written with no source ends the run for the model as for the timeline", () => {
    const u = havoc(
      [cast("200166", 10.9), cast("198013", 20)],
      [
        aura(APPLIED, 10),
        makeAuraEvent(
          REMOVED,
          "162264",
          s(14),
          "0000000000000000",
          "dh",
          "BUFF",
        ),
      ],
    );
    const o = occ(u).find((x) => x.spellId === "191427")!;
    expect(o.endMs).toBe(s(14));
    expect(o.officialEndMs).toBe(s(30));
  });
});

describe("T337 — codex 85-tk-L6-T337-3", () => {
  const SD = [DEMONIC, SHATTERED_DESTINY];

  it("#2: the beam and Fury that open a new form are not the lost-REMOVED form's before it", () => {
    // a press form from 10 s (20 s + 40 Fury: due at 30.333 s) loses its
    // REMOVED; a beam opens a new form at 30.2 s
    const u = havoc(
      [cast("200166", 10.9), cast("201427", 15), cast("198013", 30.2)],
      [aura(APPLIED, 10), aura(APPLIED, 30.2)],
      SD,
    );
    expect(demonFormSeconds(u, s(10)).seconds).toBeCloseTo(20 + 40 / 120, 6);
    expect(demonFormSeconds(u, s(30.2)).seconds).toBeCloseTo(7 + 30 / 120, 6);
  });

  it("#4: a channel still open at the slice's end is no measured channel", () => {
    const b = beam(10.001);
    const u = havoc(b.casts, [aura(APPLIED, 10), ...b.auras]);
    // 10.6 s: the first segment closed at 10.25 s, the second is open
    expect(demonFormSeconds(u, s(10), s(10.6)).seconds).toBe(
      demonFormSeconds(u, s(10), s(10.1)).seconds,
    );
    expect(demonFormSeconds(u, s(10), s(10.6)).seconds).toBe(7);
  });

  it("#7: a hand-over after the slice's end does not move the form's end", () => {
    const rows = [cast("200166", 10.9)];
    const bare = havoc(rows, [aura(APPLIED, 10)]);
    const later = havoc(rows, [
      aura(APPLIED, 10),
      aura(REMOVED, 30.6),
      aura(APPLIED, 30.6),
    ]);
    expect(demonFormSeconds(later, s(10), s(25)).chainEndMs).toBe(
      demonFormSeconds(bare, s(10), s(25)).chainEndMs,
    );
  });
});
