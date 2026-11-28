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
  demonFormHasNoFixedEnd,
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
      [SHATTERED_DESTINY],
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

  it("a Shattered Destiny holder's form is a floor; a non-holder's is not", () => {
    const holder = havoc(
      press,
      [aura(APPLIED, 30)],
      [DEMONIC, SHATTERED_DESTINY],
    );
    expect(demonFormHasNoFixedEnd(holder)).toBe(true);
    expect(buffDurationIsFloorForCaster("191427", holder)).toBe(true);
    expect(buffDurationIsFloorForCaster("162264", holder)).toBe(true);
    expect(demonFormHasNoFixedEnd(u)).toBe(false);
    expect(buffDurationIsFloorForCaster("191427", u)).toBe(false);
    // talents the log does not give: not known to have an end
    const unread = makeUnit("dh", {
      spec: CombatUnitSpec.DemonHunter_Havoc,
      spellCastEvents: press,
      auraEvents: [aura(APPLIED, 30)],
    });
    expect(demonFormHasNoFixedEnd(unread)).toBe(true);
  });
});
