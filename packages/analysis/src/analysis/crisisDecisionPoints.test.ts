import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitType,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

// the [STATE] renderer's own HP sampler — imported, not re-derived
import { gridHpPct } from "../utils/cooldowns";
import { incomingPressureBySchool } from "../utils/incomingPressure";
import { coversCrisisSchool } from "./candidates/cooldownTiming";
import {
  CRISIS_HP_PCT,
  CRISIS_MIN_DMG2S,
  crisisDecisionPoints,
  DEATH_LOOKAHEAD_MS,
  RESPONSE_WINDOW_MS,
  TEAM_DEATH_LOOKAHEAD_MS,
} from "./crisisDecisionPoints";

const T0 = 1_000_000;
// `logLine.timestamp` + `advancedActorId` are what `gridHpPct`
// (utils/cooldowns.ts) reads — the [STATE] tick's sampler that the render-grid
// re-anchor now shares; `timestamp` is what this module's own `samplesOf`
// reads. A fixture must carry both or the two halves disagree about when the
// sample happened, which is the very defect the anchor exists to remove.
const hp = (
  t: number,
  cur: number,
  max = 100,
  x = 0,
  y = 0,
  actorId = "H",
) => ({
  timestamp: T0 + t,
  logLine: { timestamp: T0 + t },
  advancedActorId: actorId,
  advancedActorCurrentHp: cur,
  advancedActorMaxHp: max,
  advancedActorPositionX: x,
  advancedActorPositionY: y,
});
/** Production damage rows carry their log line; the school split
 * (`incomingPressureBySchool`) keys on its timestamp. */
const withLogLine = (rows: any[]) =>
  rows.map((d) => ({
    logLine: { timestamp: d.timestamp, parameters: [] },
    ...d,
  }));
function unit(over: Record<string, unknown> = {}) {
  const u: any = unitFields(over);
  u.damageIn = withLogLine(u.damageIn ?? []);
  // a heal row with no log line is a direct heal in these fixtures (the
  // product reads an unknown row kind as no fresh heal — codex 20-F15-23)
  u.healIn = (u.healIn ?? []).map((h: any) =>
    h.logLine
      ? h
      : {
          ...h,
          logLine: { event: LogEvent.SPELL_HEAL, timestamp: h.timestamp },
        },
  );
  return u;
}
function unitFields(over: Record<string, unknown> = {}) {
  return {
    id: "H",
    name: "Heals-R",
    reaction: CombatUnitReaction.Friendly,
    info: { teamId: "0" },
    advancedActions: [hp(0, 100), hp(1000, 70), hp(2000, 38), hp(3000, 35)],
    damageIn: [
      {
        timestamp: T0 + 1500,
        srcUnitId: "E1",
        amount: -30,
        effectiveAmount: -30,
      },
    ],
    healIn: [],
    healOut: [],
    spellCastEvents: [],
    auraEvents: [],
    actionIn: [],
    deathRecords: [],
    ...over,
  };
}
function combat(owner: any, others: any[] = []) {
  const units: Record<string, any> = { [owner.id]: owner };
  for (const u of others) units[u.id] = u;
  return {
    startTime: T0,
    endTime: T0 + 60_000,
    units,
    startInfo: { bracket: "3v3" },
  };
}
const enemy = (id = "E1", extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  reaction: CombatUnitReaction.Hostile,
  info: { teamId: "1" },
  spellCastEvents: [],
  advancedActions: [],
  ...extra,
});

describe("crisisDecisionPoints", () => {
  it("emits one point at the downward crossing of CRISIS_HP_PCT with dmg2s and attackers", () => {
    const o = unit();
    const pts = crisisDecisionPoints(o, combat(o, [enemy()]));
    expect(pts).toHaveLength(1);
    expect(pts[0]!.hpPct).toBe(38);
    expect(pts[0]!.tSec).toBe(2);
    expect(pts[0]!.dmg2s).toBe(0.3);
    expect(pts[0]!.attackers2s).toBe(1);
    expect(CRISIS_HP_PCT).toBe(0.4);
  });

  it("merges a second crossing inside CRISIS_WINDOW_GAP_MS, keeps one after it", () => {
    const o = unit({
      advancedActions: [
        hp(0, 100),
        hp(1000, 38),
        hp(2000, 45),
        hp(3000, 39),
        hp(9000, 60),
        hp(10000, 30),
      ],
    });
    expect(crisisDecisionPoints(o, combat(o))).toHaveLength(2);
  });

  it("selfHeal response: owner heals self ≥15% maxHP inside the window with a spell cast in the window", () => {
    const o = unit({
      spellCastEvents: [{ timestamp: T0 + 2400, spellId: "2061" }],
      healIn: [
        {
          timestamp: T0 + 2500,
          srcUnitId: "H",
          spellId: "2061",
          amount: 20,
          effectiveAmount: 20,
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o))[0]!;
    expect(p.responses.selfHeal).toBe(true);
    expect(p.responses.carriedHeal).toBe(false);
    expect(p.selfHealPct).toBe(20);
    expect(p.responded).toBe(true);
    // crisis-external F-C1: the value the test above compares, and its presses
    expect(p.selfHealFreshPct).toBe(20);
    expect(p.selfHealCasts).toBe(1);
  });

  describe("direct self-heals with a different effect id (N4)", () => {
    const cast = (spellId = "20473", destUnitId = "H", at = 2400) => ({
      spellId,
      srcUnitId: "H",
      destUnitId,
      timestamp: T0 + at,
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, lineIndex: 103 },
    });
    const heal = (spellId = "25914", at = 2400) => ({
      spellId,
      srcUnitId: "H",
      destUnitId: "H",
      timestamp: T0 + at,
      amount: 24,
      effectiveAmount: 16,
      logLine: { event: LogEvent.SPELL_HEAL, lineIndex: 101 },
    });
    const point = (spellCastEvents: unknown[], healIn: unknown[]) => {
      const o = unit({ spellCastEvents, healIn });
      return crisisDecisionPoints(o, combat(o))[0]!;
    };
    it.each([
      ["202168", "202166", "E1", 1],
      ["49998", "45470", "E1", 2],
      ["433895", "434422", "E1", 0],
      ["132157", "281265", "0000000000000000", 1],
      ["20473", "25914", "H", 3],
    ] as const)(
      "counts only effective healing from %s → %s",
      (a, b, to, lead) => {
        const p = point([cast(a, to)], [heal(b, 2400 - lead)]);
        expect(p.selfHealCasts).toBe(1);
        expect(p.selfHealFreshPct).toBe(16);
        expect(p.responses.selfHeal).toBe(true);
        expect(p.responses.carriedHeal).toBe(false);
      },
    );
    it("7d64bd8a round 2: the self Shock precedes SUCCESS in its ms, unrelated healing stays out", () => {
      const p = point(
        [cast()],
        [
          { ...heal(), effectiveAmount: 5 },
          heal("1263002"),
          heal("25914", 2600),
        ],
      );
      expect(p.selfHealCasts).toBe(1);
      expect(p.selfHealFreshPct).toBe(5);
      expect(p.responses.selfHeal).toBe(false);
      expect(p.selfHealPct).toBe(37);
    });
    it.each([
      ["no press", [], [heal()]],
      ["another target", [cast("20473", "A")], [heal()]],
      ["unknown target", [cast("20473", "")], [heal()]],
      ["another source", [{ ...cast(), srcUnitId: "A" }], [heal()]],
      [
        "not successful",
        [
          {
            ...cast(),
            logLine: { event: LogEvent.SPELL_CAST_START, lineIndex: 102 },
          },
        ],
        [heal()],
      ],
      [
        "not a direct heal",
        [cast()],
        [
          {
            ...heal(),
            logLine: { event: LogEvent.SPELL_PERIODIC_HEAL, lineIndex: 101 },
          },
        ],
      ],
      ["healed someone else", [cast()], [{ ...heal(), destUnitId: "A" }]],
      ["later echo", [cast()], [heal("25914", 2401)]],
      ["earlier row outside batch", [cast()], [heal("25914", 2396)]],
      [
        "later in the same ms",
        [cast()],
        [
          {
            ...heal(),
            logLine: { event: LogEvent.SPELL_HEAL, lineIndex: 104 },
          },
        ],
      ],
      [
        "unknown order in same ms",
        [cast()],
        [{ ...heal(), logLine: { event: LogEvent.SPELL_HEAL } }],
      ],
      ["two presses", [cast(), cast("20473", "H", 2401)], [heal()]],
      ["two possible heals", [cast()], [heal(), heal("25914", 2399)]],
      ["rewind", [cast("342247")], [heal("1219545")]],
      ["passive", [cast("235313")], [heal("1265927")]],
      [
        "success after window",
        [cast("20473", "H", 2001 + RESPONSE_WINDOW_MS)],
        [heal("25914", 2000 + RESPONSE_WINDOW_MS)],
      ],
    ] as const)("does not infer a press for %s", (_, casts, heals) => {
      const p = point([...casts], [...heals]);
      expect(p.selfHealCasts).toBe(0);
      expect(p.selfHealFreshPct).toBe(0);
    });
  });

  // crisis-external F-C1 (ruling A48 = C): bd790c92 3:48 — two self-heals
  // pressed in the window landed 4 % of max HP into 79 % dampening. Not a
  // response (unchanged), but the point says what was pressed.
  it("two small self-heals in the window: not a selfHeal response, selfHealFreshPct / selfHealCasts report them; a HoT already ticking is in neither", () => {
    const o = unit({
      spellCastEvents: [
        { timestamp: T0 + 1800, spellId: "774" },
        { timestamp: T0 + 3200, spellId: "18562" },
      ],
      healIn: [
        {
          timestamp: T0 + 2200,
          srcUnitId: "H",
          spellId: "774",
          amount: 2,
          effectiveAmount: 2,
        },
        {
          timestamp: T0 + 3300,
          srcUnitId: "H",
          spellId: "18562",
          amount: 2,
          effectiveAmount: 2,
        },
        // a HoT pressed long before the window keeps ticking
        {
          timestamp: T0 + 2600,
          srcUnitId: "H",
          spellId: "33763",
          amount: 3,
          effectiveAmount: 3,
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o))[0]!;
    expect(p.responses.selfHeal).toBe(false);
    expect(p.selfHealFreshPct).toBe(4);
    expect(p.selfHealCasts).toBe(2);
    expect(p.selfHealPct).toBe(7); // all own healing, the carried HoT included
  });

  // codex post-hoc 60-POSTHOC-03 U3: a HoT tick belongs to the HoT's latest
  // (re)application on the owner, not to any cast of the spell id
  it("a self-HoT from before the window, ticking while the owner casts the same HoT on an ally, is no fresh self-heal; recast on self it is", () => {
    const tick = {
      timestamp: T0 + 2200,
      srcUnitId: "H",
      spellId: "774",
      amount: 5,
      effectiveAmount: 5,
      logLine: { event: LogEvent.SPELL_PERIODIC_HEAL, timestamp: T0 + 2200 },
    };
    const selfRejuv = (t: number, event: LogEvent) => ({
      timestamp: T0 + t,
      spellId: "774",
      srcUnitId: "H",
      destUnitId: "H",
      logLine: { event, timestamp: T0 + t },
    });
    const onAlly = unit({
      spellCastEvents: [
        { timestamp: T0 + 1800, spellId: "774", destUnitId: "A" },
      ],
      auraEvents: [selfRejuv(-5000, LogEvent.SPELL_AURA_APPLIED)],
      healIn: [tick],
    });
    const a = crisisDecisionPoints(onAlly, combat(onAlly))[0]!;
    expect(a.selfHealFreshPct).toBe(0);
    expect(a.selfHealCasts).toBe(0);
    expect(a.selfHealPct).toBe(5);
    const onSelf = unit({
      spellCastEvents: [
        { timestamp: T0 + 1800, spellId: "774", destUnitId: "H" },
      ],
      auraEvents: [
        selfRejuv(-5000, LogEvent.SPELL_AURA_APPLIED),
        selfRejuv(1800, LogEvent.SPELL_AURA_REFRESH),
      ],
      healIn: [tick],
    });
    const b = crisisDecisionPoints(onSelf, combat(onSelf))[0]!;
    expect(b.selfHealFreshPct).toBe(5);
    expect(b.selfHealCasts).toBe(1);
  });

  // codex 20-F15-20: one press association for the fresh amount and the count
  describe("codex 20-F15-20 — a heal belongs to its own press", () => {
    const heal = (
      t: number,
      id: string,
      a: number,
      periodic: boolean,
      line?: number,
    ) => ({
      timestamp: T0 + t,
      srcUnitId: "H",
      spellId: id,
      amount: a,
      effectiveAmount: a,
      logLine: {
        event: periodic ? LogEvent.SPELL_PERIODIC_HEAL : LogEvent.SPELL_HEAL,
        timestamp: T0 + t,
        ...(line === undefined ? {} : { lineIndex: line }),
      },
    });
    const cast = (t: number, id: string, dest: string, line?: number) => ({
      timestamp: T0 + t,
      spellId: id,
      destUnitId: dest,
      logLine: {
        timestamp: T0 + t,
        ...(line === undefined ? {} : { lineIndex: line }),
      },
    });
    const selfAura = (t: number, event: LogEvent, line?: number) => ({
      timestamp: T0 + t,
      spellId: "774",
      srcUnitId: "H",
      destUnitId: "H",
      logLine: {
        event,
        timestamp: T0 + t,
        ...(line === undefined ? {} : { lineIndex: line }),
      },
    });
    it("a HoT pressed before the window ticks inside it while a later press of it goes on an ally: not fresh", () => {
      const o = unit({
        // crisis at 2 s → window from 0.5 s: pressed 10 ms before it, landed
        // 10 ms inside it (codex's repro)
        spellCastEvents: [cast(490, "774", "H"), cast(3200, "774", "A")],
        auraEvents: [selfAura(510, LogEvent.SPELL_AURA_APPLIED)],
        healIn: [heal(2200, "774", 20, true)],
      });
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.selfHealFreshPct).toBe(0);
      expect(p.selfHealCasts).toBe(0);
      expect(p.responses.selfHeal).toBe(false);
    });
    it("a refresh logged after a tick in its ms does not claim that tick", () => {
      const o = unit({
        spellCastEvents: [
          cast(-5000, "774", "H", 10),
          cast(2200, "774", "H", 101),
        ],
        auraEvents: [
          selfAura(-4990, LogEvent.SPELL_AURA_APPLIED, 11),
          selfAura(2200, LogEvent.SPELL_AURA_REFRESH, 102),
        ],
        healIn: [heal(2200, "774", 20, true, 100)],
      });
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.selfHealFreshPct).toBe(0);
      expect(p.selfHealCasts).toBe(0);
    });
    it("103-5 2:31: an instant self-heal's aura and heal rows logged before its CAST_SUCCESS in the same ms are that press's", () => {
      const o = unit({
        spellCastEvents: [cast(2100, "156322", "H", 403)],
        auraEvents: [
          {
            ...selfAura(2100, LogEvent.SPELL_AURA_APPLIED, 401),
            spellId: "156322",
          },
        ],
        healIn: [heal(2100, "156322", 20, false, 402)],
      });
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.selfHealFreshPct).toBe(20);
      expect(p.selfHealCasts).toBe(1);
    });
    it("two presses of one spell in one ms keep their own heals (codex 20-F15-23)", () => {
      const o = unit({
        spellCastEvents: [
          cast(2100, "2061", "H", 101),
          cast(2100, "2061", "H", 103),
        ],
        healIn: [
          heal(2100, "2061", 2, false, 100),
          heal(2100, "2061", 2, false, 102),
        ],
      });
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.selfHealFreshPct).toBe(4);
      expect(p.selfHealCasts).toBe(2);
    });
    it("… also with each press logged before its heal (codex 20-F15-27)", () => {
      const o = unit({
        spellCastEvents: [
          cast(2100, "2061", "H", 100),
          cast(2100, "2061", "H", 102),
        ],
        healIn: [
          heal(2100, "2061", 2, false, 101),
          heal(2100, "2061", 2, false, 103),
        ],
      });
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.selfHealFreshPct).toBe(4);
      expect(p.selfHealCasts).toBe(2);
    });
    it("… also with a third press of the spell on an ally in that ms (codex 20-F15-34)", () => {
      const o = unit({
        spellCastEvents: [
          cast(2100, "2061", "H", 101),
          cast(2100, "2061", "H", 103),
          cast(2100, "2061", "A", 104),
        ],
        healIn: [
          heal(2100, "2061", 2, false, 100),
          heal(2100, "2061", 2, false, 102),
        ],
      });
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.selfHealFreshPct).toBe(4);
      expect(p.selfHealCasts).toBe(2);
    });
    it("an ally's cast of the HoT in the ms of the owner's own application is not its press (codex 20-F15-27, no line indexes)", () => {
      const o = unit({
        spellCastEvents: [cast(490, "774", "H"), cast(510, "774", "A")],
        auraEvents: [selfAura(510, LogEvent.SPELL_AURA_APPLIED)],
        healIn: [heal(2200, "774", 20, true)],
      });
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.selfHealFreshPct).toBe(0);
      expect(p.selfHealCasts).toBe(0);
    });
    it("a heal row whose kind is unknown is no fresh heal (codex 20-F15-23)", () => {
      const o = unitFields({
        spellCastEvents: [cast(1800, "774", "A")],
        healIn: [
          {
            timestamp: T0 + 2200,
            srcUnitId: "H",
            spellId: "774",
            amount: 20,
            effectiveAmount: 20,
          },
        ],
      }) as any;
      o.damageIn = withLogLine(o.damageIn);
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.selfHealFreshPct).toBe(0);
      expect(p.selfHealCasts).toBe(0);
    });
    it("a direct heal belongs to the press before it, not to a later press of the spell on an ally", () => {
      const o = unit({
        spellCastEvents: [cast(2100, "2061", "H"), cast(3600, "2061", "A")],
        healIn: [heal(2100, "2061", 20, false)],
      });
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.selfHealFreshPct).toBe(20);
      expect(p.selfHealCasts).toBe(1);
    });
  });

  // The rendered % sits on a line that names the 15 % bar, so it is floored:
  // 14.6 % is not a response and must not read 15.
  it("selfHealFreshPct is floored to the bar's grid: 14.6 % of max HP reads 14, and is not a selfHeal response", () => {
    const o = unit({
      spellCastEvents: [{ timestamp: T0 + 1800, spellId: "18562" }],
      healIn: [
        {
          timestamp: T0 + 2200,
          srcUnitId: "H",
          spellId: "18562",
          amount: 14.6,
          effectiveAmount: 14.6,
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o))[0]!;
    expect(p.responses.selfHeal).toBe(false);
    expect(p.selfHealFreshPct).toBe(14);
  });

  // BACKLOG #43 (user ruling 2026-09-14/17): a low-HP talent proc answers the
  // crisis on its own; the cast it made is the proc's, not the owner's press
  it("proc: Well-Honed Instincts marker + its Frenzied Regeneration cast in the window → proc, not selfHeal, responded", () => {
    const o = unit({
      auraEvents: [
        {
          timestamp: T0 + 2100,
          spellId: "382912",
          srcUnitId: "H",
          destUnitId: "H",
          logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: T0 + 2100 },
        },
      ],
      spellCastEvents: [{ timestamp: T0 + 2100, spellId: "22842" }],
      healIn: [
        {
          timestamp: T0 + 2500,
          srcUnitId: "H",
          spellId: "22842",
          amount: 20,
          effectiveAmount: 20,
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o))[0]!;
    expect(p.responses.proc).toBe(true);
    expect(p.responses.selfHeal).toBe(false);
    expect(p.responses.carriedHeal).toBe(false);
    expect(p.procNames).toEqual(["Well-Honed Instincts"]);
    expect(p.responded).toBe(true);
    // the same cast WITHOUT the marker is the owner's own press
    const pressed = unit({
      spellCastEvents: [{ timestamp: T0 + 2100, spellId: "22842" }],
      healIn: o.healIn,
    });
    const q = crisisDecisionPoints(pressed, combat(pressed))[0]!;
    expect(q.responses.proc).toBe(false);
    expect(q.responses.selfHeal).toBe(true);
    expect(q.procNames).toEqual([]);
  });

  it("a heal-shaped marker (Nature's Guardian 31616 self→self) is a proc, not a carried heal; a cheat-death marker (Cauterize 87023) is cheatDeath", () => {
    const ng = unit({
      healIn: [
        {
          timestamp: T0 + 2500,
          srcUnitId: "H",
          spellId: "31616",
          amount: 40,
          effectiveAmount: 40,
        },
      ],
    });
    const p = crisisDecisionPoints(ng, combat(ng))[0]!;
    expect(p.responses.proc).toBe(true);
    expect(p.responses.cheatDeath).toBe(false);
    expect(p.responses.carriedHeal).toBe(false);
    expect(p.responses.selfHeal).toBe(false);
    expect(p.procNames).toEqual(["Nature's Guardian"]);
    // the same heal from someone else is not the owner's proc
    const other = unit({
      healIn: [
        {
          timestamp: T0 + 2500,
          srcUnitId: "X",
          spellId: "31616",
          amount: 40,
          effectiveAmount: 40,
        },
      ],
    });
    expect(crisisDecisionPoints(other, combat(other))[0]!.responses.proc).toBe(
      false,
    );

    const cz = unit({
      auraEvents: [
        {
          timestamp: T0 + 2100,
          spellId: "87023",
          srcUnitId: "H",
          destUnitId: "H",
          logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: T0 + 2100 },
        },
      ],
    });
    const c = crisisDecisionPoints(cz, combat(cz))[0]!;
    expect(c.responses.cheatDeath).toBe(true);
    expect(c.responses.proc).toBe(false);
    expect(c.responded).toBe(true);
    expect(c.procNames).toEqual(["Cauterize"]);
  });

  // GH #93 (user ruling 2026-09-15): a HoT pressed before the window still
  // answers the crisis but is not a press
  it("carried heal: ≥15% from a HoT cast before the window is carriedHeal, not selfHeal, still responded", () => {
    const o = unit({
      spellCastEvents: [{ timestamp: T0 - 5000, spellId: "774" }],
      healIn: [
        {
          timestamp: T0 + 2500,
          srcUnitId: "H",
          spellId: "774",
          amount: 20,
          effectiveAmount: 20,
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o))[0]!;
    expect(p.responses.selfHeal).toBe(false);
    expect(p.responses.carriedHeal).toBe(true);
    expect(p.responded).toBe(true);
  });

  it("wall response counts only bigDefensiveSpellIds (Desperate Prayer yes, Divine Hymn no)", () => {
    const yes = unit({
      spellCastEvents: [{ timestamp: T0 + 2500, spellId: "19236" }],
    });
    const no = unit({
      spellCastEvents: [{ timestamp: T0 + 2500, spellId: "64843" }],
    });
    expect(crisisDecisionPoints(yes, combat(yes))[0]!.responses.wall).toBe(
      true,
    );
    expect(crisisDecisionPoints(no, combat(no))[0]!.responses.wall).toBe(false);
  });

  it("protective response (user ruling 2026-09-14): Divine Hymn / Power Word: Shield count as answered, not as a wall", () => {
    for (const id of ["64843", "17", "586", "215769", "366155"]) {
      const o = unit({
        spellCastEvents: [{ timestamp: T0 + 2500, spellId: id }],
      });
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.responses.protective).toBe(true);
      expect(p.responses.wall).toBe(false);
      expect(p.responded).toBe(true);
    }
  });

  it("control response: owner casts a CC / root / interrupt on an enemy", () => {
    const o = unit({
      spellCastEvents: [
        { timestamp: T0 + 2800, spellId: "8122", destUnitId: "E1" },
      ],
    }); // Psychic Scream
    expect(
      crisisDecisionPoints(o, combat(o, [enemy()]))[0]!.responses.control,
    ).toBe(true);
  });

  it("B5 (user 2026-10-24): a control answers only when its target, or its pet, was hitting the owner", () => {
    const scream = (dest: string) =>
      unit({
        spellCastEvents: [
          { timestamp: T0 + 2800, spellId: "8122", destUnitId: dest },
        ],
      });
    // E2 hit nobody: no answer
    const o = scream("E2");
    expect(
      crisisDecisionPoints(o, combat(o, [enemy(), enemy("E2")]))[0]!.responses
        .control,
    ).toBe(false);
    // E2's pet did the hitting: an answer
    const p = scream("E2");
    p.damageIn = p.damageIn.map((d: any) => ({ ...d, srcUnitId: "P2" }));
    const pet = { ...enemy("P2"), info: undefined, ownerId: "E2" };
    expect(
      crisisDecisionPoints(p, combat(p, [enemy("E2"), pet]))[0]!.responses
        .control,
    ).toBe(true);
  });

  it("B6 (user 2026-10-24): a shift back into Tree of Life with Incarnation up answers nothing", () => {
    const tree = (reshift: boolean) =>
      unit({
        spellCastEvents: [
          {
            timestamp: T0 + 2800,
            spellId: "33891",
            logLine: {
              event: LogEvent.SPELL_CAST_SUCCESS,
              timestamp: T0 + 2800,
            },
          },
        ],
        auraEvents: [
          {
            timestamp: reshift ? T0 + 100 : T0 + 2800,
            spellId: "117679",
            srcUnitId: "H",
            destUnitId: "H",
            logLine: {
              event: LogEvent.SPELL_AURA_APPLIED,
              timestamp: reshift ? T0 + 100 : T0 + 2800,
            },
          },
        ],
      });
    const fresh = tree(false);
    expect(
      crisisDecisionPoints(fresh, combat(fresh, [enemy()]))[0]!.responses
        .protective,
    ).toBe(true);
    const back = tree(true);
    expect(
      crisisDecisionPoints(back, combat(back, [enemy()]))[0]!.responses
        .protective,
    ).toBe(false);
  });

  it("peel: a teammate casts CC on the owner's attacker (does not count as responded)", () => {
    const mate = {
      ...enemy("M1"),
      reaction: CombatUnitReaction.Friendly,
      info: { teamId: "0" },
      spellCastEvents: [
        { timestamp: T0 + 2600, spellId: "8122", destUnitId: "E1" },
      ],
    };
    const o = unit();
    const p = crisisDecisionPoints(o, combat(o, [enemy(), mate]))[0]!;
    expect(p.responses.peel).toBe(true);
    expect(p.responded).toBe(false);
  });

  it("kite: distance to nearest attacker grows ≥ 8 yd over the window", () => {
    const o = unit({
      advancedActions: [
        hp(0, 100, 100, 0, 0),
        hp(1000, 70, 100, 0, 0),
        hp(2000, 38, 100, 0, 0),
        hp(5000, 35, 100, 12, 0),
      ],
    });
    const e = enemy("E1", {
      advancedActions: [hp(2000, 100, 100, 1, 0), hp(5000, 100, 100, 1, 0)],
    });
    expect(crisisDecisionPoints(o, combat(o, [e]))[0]!.responses.kite).toBe(
      true,
    );
  });

  // GH #93: the same distance gain opened by the ATTACKER walking away is
  // attackerMoved, not kite — still answered, never described as a kite
  it("attacker moving away: kitedAway holds but the owner stood still → attackerMoved, not kite", () => {
    const o = unit({
      advancedActions: [
        hp(0, 100, 100, 0, 0),
        hp(1000, 70, 100, 0, 0),
        hp(2000, 38, 100, 0, 0),
        hp(5000, 35, 100, 0, 0),
      ],
    });
    const e = enemy("E1", {
      advancedActions: [hp(2000, 100, 100, 1, 0), hp(5000, 100, 100, 13, 0)],
    });
    const p = crisisDecisionPoints(o, combat(o, [e]))[0]!;
    expect(p.responses.kite).toBe(false);
    expect(p.responses.attackerMoved).toBe(true);
    expect(p.responded).toBe(true);
  });

  // user ruling 2026-09-14: a trinket alone is no answer; a trinket that opens
  // a credited action within RESPONSE_WINDOW_MS of the press is, even when the
  // action lands after the crisis window (t + 3 s) closes
  it("trinket alone is not a response; trinket + wall within 3 s of the press is, even past the window", () => {
    const alone = unit({
      spellCastEvents: [
        {
          timestamp: T0 + 4500,
          spellId: "336126",
          logLine: { event: "SPELL_CAST_SUCCESS" },
        },
      ],
    });
    expect(crisisDecisionPoints(alone, combat(alone))[0]!.responded).toBe(
      false,
    );
    const followed = unit({
      spellCastEvents: [
        { timestamp: T0 + 4500, spellId: "336126" },
        // crossing at t = 2 s → window ends at 5 s; the wall lands at 6.5 s
        { timestamp: T0 + 6500, spellId: "19236" },
      ],
    });
    const p = crisisDecisionPoints(followed, combat(followed))[0]!;
    expect(p.responses.wall).toBe(true);
    expect(p.responded).toBe(true);
  });

  it("T293: a break press's follow-up does not take a proc's healing for a self-heal; the same heals with no proc marker are one", () => {
    const marker = (atMs: number) => ({
      timestamp: T0 + atMs,
      spellId: "382912",
      srcUnitId: "H",
      destUnitId: "H",
      logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: T0 + atMs },
    });
    // crossing at t = 2 s, trinket at 4.5 s → its follow-up reads to 7.5 s;
    // Frenzied Regeneration heals 20 % at 6 s, past the crisis window (5 s)
    const fields = (procAtMs?: number) => ({
      auraEvents: procAtMs === undefined ? [] : [marker(procAtMs)],
      spellCastEvents: [{ timestamp: T0 + 4500, spellId: "336126" }],
      healIn: [
        {
          timestamp: T0 + 6000,
          srcUnitId: "H",
          spellId: "22842",
          amount: 20,
          effectiveAmount: 20,
        },
      ],
    });
    // the proc fired inside the crisis window
    const inWindow = unit(fields(2100));
    const p = crisisDecisionPoints(inWindow, combat(inWindow))[0]!;
    expect(p.responses.proc).toBe(true);
    expect(p.responses.selfHeal).toBe(false);
    // the proc fired after the window, inside the press's follow-up
    const late = unit(fields(5800));
    const q = crisisDecisionPoints(late, combat(late))[0]!;
    expect(q.responses.selfHeal).toBe(false);
    expect(q.responded).toBe(false);
    // no proc: the heal after the break press is the owner's
    const none = unit(fields());
    const r = crisisDecisionPoints(none, combat(none))[0]!;
    expect(r.responses.selfHeal).toBe(true);
  });

  it("T293: the owner's own press of the proc's spell — its own cast row and aura, apart from the proc's — keeps its ticks (codex 85-tk-L9-T293-1 #1)", () => {
    const aura = (spellId: string, event: LogEvent, atMs: number) => ({
      timestamp: T0 + atMs,
      spellId,
      srcUnitId: "H",
      destUnitId: "H",
      logLine: { event, timestamp: T0 + atMs },
    });
    const tick = (atMs: number, amount: number) => ({
      timestamp: T0 + atMs,
      srcUnitId: "H",
      spellId: "22842",
      amount,
      effectiveAmount: amount,
      logLine: { event: LogEvent.SPELL_PERIODIC_HEAL, timestamp: T0 + atMs },
    });
    // 47955c2f r5 1:12: trinket, Well-Honed Instincts and its Frenzied
    // Regeneration, that aura gone 0.25 s later, then the druid's own press
    const procAuras = [
      aura("382912", LogEvent.SPELL_AURA_APPLIED, 1_820),
      aura("22842", LogEvent.SPELL_AURA_APPLIED, 1_820),
      aura("22842", LogEvent.SPELL_AURA_REMOVED, 2_067),
    ];
    const pressed = unit({
      auraEvents: [
        ...procAuras,
        aura("22842", LogEvent.SPELL_AURA_APPLIED, 2_300),
      ],
      spellCastEvents: [
        { timestamp: T0 + 1_708, spellId: "336126" },
        // the cast row a millisecond after its aura, as the log has it
        { timestamp: T0 + 2_301, spellId: "22842" },
      ],
      healIn: [tick(1_900, 5), tick(3_300, 10), tick(4_300, 10)],
    });
    const p = crisisDecisionPoints(pressed, combat(pressed))[0]!;
    expect(p.responses.proc).toBe(true);
    expect(p.responses.selfHeal).toBe(true);
    expect(p.selfHealFreshPct).toBe(20);
    expect(p.selfHealCasts).toBe(1);
    // the same ticks with no press of the owner's: the proc's, no self-heal
    const procOnly = unit({
      auraEvents: procAuras,
      spellCastEvents: [{ timestamp: T0 + 1_708, spellId: "336126" }],
      healIn: [tick(1_900, 5), tick(3_300, 10), tick(4_300, 10)],
    });
    const q = crisisDecisionPoints(procOnly, combat(procOnly))[0]!;
    expect(q.responses.selfHeal).toBe(false);
  });

  it("mobility press late in the window counts when distance opens within 3 s of the press", () => {
    const o = unit({
      advancedActions: [
        hp(0, 100, 100, 0, 0),
        hp(1000, 70, 100, 0, 0),
        hp(2000, 38, 100, 0, 0),
        hp(4500, 36, 100, 0, 0),
        hp(5000, 35, 100, 0, 0),
        hp(7500, 35, 100, 12, 0),
      ],
      spellCastEvents: [{ timestamp: T0 + 4500, spellId: "190784" }],
    });
    const e = enemy("E1", {
      advancedActions: [
        hp(2000, 100, 100, 1, 0),
        hp(4500, 100, 100, 1, 0),
        hp(5000, 100, 100, 1, 0),
        hp(7500, 100, 100, 1, 0),
      ],
    });
    const p = crisisDecisionPoints(o, combat(o, [e]))[0]!;
    expect(p.responses.kite).toBe(true);
  });

  it("gate 1: crossing inside enemy hard CC → inCC=true, feasible=false", () => {
    const o = unit({
      auraEvents: [
        {
          timestamp: T0 + 1200,
          spellId: "408",
          srcUnitId: "E1",
          destUnitId: "H",
          auraType: "DEBUFF",
          logLine: { event: "SPELL_AURA_APPLIED" },
        },
        {
          timestamp: T0 + 6000,
          spellId: "408",
          srcUnitId: "E1",
          destUnitId: "H",
          auraType: "DEBUFF",
          logLine: { event: "SPELL_AURA_REMOVED" },
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o, [enemy()]))[0]!;
    expect(p.inCC).toBe(true);
    expect(p.feasible).toBe(false);
  });

  it("fact4 D28: a CC landing just after the crossing that holds the owner for the response window → couldActInWindow=false, feasible=false (4184d534 1:54: Void Nova 79 ms after t, 4 s)", () => {
    const at = (ms: number, event: string) => ({
      timestamp: T0 + ms,
      spellId: "408",
      srcUnitId: "E1",
      destUnitId: "H",
      auraType: "DEBUFF",
      logLine: { event },
    });
    // crossing second = 2 s; the stun lands 79 ms in and runs past t + 3 s
    const o = unit({
      auraEvents: [
        at(2079, "SPELL_AURA_APPLIED"),
        at(6096, "SPELL_AURA_REMOVED"),
      ],
    });
    const p = crisisDecisionPoints(o, combat(o, [enemy()]))[0]!;
    expect(p.tSec).toBe(2);
    expect(p.inCC).toBe(false); // free at the instant…
    expect(p.couldActInWindow).toBe(false); // …0.08 s of the 3 s window
    expect(p.freeInWindowS).toBe(0.1);
    expect(p.feasible).toBe(false);
    // the same stun from a FRIEND is no cannot-cast interval (the predicate
    // cd-hoarded reads counts enemy sources only)
    const f = unit({
      auraEvents: [
        at(2079, "SPELL_AURA_APPLIED"),
        at(6096, "SPELL_AURA_REMOVED"),
      ],
    });
    expect(crisisDecisionPoints(f, combat(f))[0]!.feasible).toBe(true);
    // a stun of 1.5 s inside the window leaves the 1 s REACTION_WINDOW_S free
    const short = unit({
      auraEvents: [
        at(2079, "SPELL_AURA_APPLIED"),
        at(3579, "SPELL_AURA_REMOVED"),
      ],
    });
    const ps = crisisDecisionPoints(short, combat(short, [enemy()]))[0]!;
    expect(ps.couldActInWindow).toBe(true);
    expect(ps.feasible).toBe(true);
  });

  it("C1: official DR silence category locks the school — Strangulate 47476 and Garrote-Silence 1330 (only 3/61 of the official category was covered by the hand `interrupts` set before this fix)", () => {
    for (const sid of ["47476", "1330"]) {
      const o = unit({
        auraEvents: [
          {
            timestamp: T0 + 1200,
            spellId: sid,
            srcUnitId: "E1",
            destUnitId: "H",
            auraType: "DEBUFF",
            logLine: { event: "SPELL_AURA_APPLIED" },
          },
          {
            timestamp: T0 + 6000,
            spellId: sid,
            srcUnitId: "E1",
            destUnitId: "H",
            auraType: "DEBUFF",
            logLine: { event: "SPELL_AURA_REMOVED" },
          },
        ],
      });
      const p = crisisDecisionPoints(o, combat(o))[0]!;
      expect(p.lockedOut).toBe(true);
    }
  });

  it("I2: an orphan REMOVED (aura already up before the round started, no APPLIED seen) still counts as inCC at a crossing before the REMOVED — pairing goes through auraIntervals.ts's official-duration backdating, not a private copy", () => {
    const o = unit({
      advancedActions: [hp(0, 100), hp(500, 70), hp(1000, 38), hp(1500, 35)],
      auraEvents: [
        {
          // orphan REMOVED at t+2s (t = combat start) for Kidney Shot (408,
          // no official duration data) — no matching APPLIED was ever logged
          timestamp: T0 + 2000,
          spellId: "408",
          srcUnitId: "E1",
          destUnitId: "H",
          auraType: "DEBUFF",
          logLine: { event: "SPELL_AURA_REMOVED" },
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o))[0]!;
    expect(p.tSec).toBe(1); // crossing at t+1s
    expect(p.inCC).toBe(true);
  });

  it("I2: a fear (5782) closed by SPELL_AURA_BROKEN does NOT count as inCC after the break — the old hand-rolled pairing only listened for SPELL_AURA_REMOVED and left this aura open until end-of-match+8s, a false positive", () => {
    const o = unit({
      advancedActions: [hp(0, 100), hp(500, 70), hp(1000, 38), hp(1500, 35)],
      auraEvents: [
        {
          timestamp: T0 + 200,
          spellId: "5782",
          srcUnitId: "E1",
          destUnitId: "H",
          auraType: "DEBUFF",
          logLine: { event: "SPELL_AURA_APPLIED" },
        },
        {
          timestamp: T0 + 700,
          spellId: "5782",
          srcUnitId: "E1",
          destUnitId: "H",
          auraType: "DEBUFF",
          logLine: { event: "SPELL_AURA_BROKEN" },
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o))[0]!;
    expect(p.tSec).toBe(1); // crossing at t+1s, after the break at t+0.7s
    expect(p.inCC).toBe(false);
  });

  it("gate 2: SPELL_INTERRUPT on the owner ≤1.5s before the crossing → lockedOut", () => {
    const o = unit({
      actionIn: [
        {
          timestamp: T0 + 1000,
          srcUnitId: "E1",
          spellId: "2139", // Counterspell
          logLine: { event: LogEvent.SPELL_INTERRUPT },
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o, [enemy()]))[0]!;
    expect(p.lockedOut).toBe(true);
    expect(p.feasible).toBe(false);
  });

  it("gate 4: owner dies before t+3s → diedInWindow, feasible=false", () => {
    const o = unit({
      deathRecords: [{ timestamp: T0 + 2000 + RESPONSE_WINDOW_MS - 1 }],
    });
    const p = crisisDecisionPoints(o, combat(o))[0]!;
    expect(p.diedInWindow).toBe(true);
    expect(p.feasible).toBe(false);
  });

  it("enemyBurst: an enemy offensive major CD RUNNING at the crossing (fact4 D9: `burstCastSpan`, not a press in the last 8 s)", () => {
    const cast = (ms: number) => ({
      timestamp: T0 + ms,
      spellId: "31884", // Avenging Wrath
      spellName: "Avenging Wrath",
      srcUnitId: "E1",
      destUnitId: "E1",
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: T0 + ms },
    });
    const aura = (ms: number, event: string) => ({
      timestamp: T0 + ms,
      spellId: "31884",
      spellName: "Avenging Wrath",
      srcUnitId: "E1",
      srcUnitName: "E1",
      destUnitId: "E1",
      destUnitName: "E1",
      auraType: "BUFF",
      logLine: { event, timestamp: T0 + ms },
    });
    const o = unit();
    // pressed 0.5 s, its aura up to 30 s: running at the 2 s crossing
    const e = enemy("E1", {
      spellCastEvents: [cast(500)],
      auraEvents: [
        aura(500, "SPELL_AURA_APPLIED"),
        aura(30_000, "SPELL_AURA_REMOVED"),
      ],
    });
    expect(crisisDecisionPoints(o, combat(o, [e]))[0]!.enemyBurst).toBe(true);
    // pressed 0.5 s, its aura gone at 1.5 s: inside the old 8 s lookback,
    // no longer running
    const ended = enemy("E1", {
      type: CombatUnitType.Player, // the effect-end index reads player units
      spellCastEvents: [cast(500)],
      auraEvents: [
        aura(500, "SPELL_AURA_APPLIED"),
        aura(1_500, "SPELL_AURA_REMOVED"),
      ],
    });
    expect(crisisDecisionPoints(o, combat(o, [ended]))[0]!.enemyBurst).toBe(
      false,
    );
  });

  it("no advanced HP samples → no points", () => {
    const o = unit({ advancedActions: [] });
    expect(crisisDecisionPoints(o, combat(o))).toEqual([]);
  });

  it("gate 5 (spec §1b): dangerous is false below CRISIS_MIN_DMG2S, true at the boundary (inclusive)", () => {
    const low = unit({
      damageIn: [
        {
          timestamp: T0 + 1500,
          srcUnitId: "E1",
          amount: -5,
          effectiveAmount: -5,
        },
      ],
    }); // dmg2s = 0.05
    const boundary = unit({
      damageIn: [
        {
          timestamp: T0 + 1500,
          srcUnitId: "E1",
          amount: -10,
          effectiveAmount: -10,
        },
      ],
    }); // dmg2s = 0.10, exactly CRISIS_MIN_DMG2S
    expect(CRISIS_MIN_DMG2S).toBe(0.1);
    expect(
      crisisDecisionPoints(low, combat(low, [enemy()]))[0]!.dangerous,
    ).toBe(false);
    expect(
      crisisDecisionPoints(boundary, combat(boundary, [enemy()]))[0]!.dangerous,
    ).toBe(true);
  });

  it("diedWithin10s (table-only outcome, spec §1b): true when a deathRecords entry lies in (t, t+10000], false otherwise", () => {
    expect(DEATH_LOOKAHEAD_MS).toBe(10_000);
    const t = T0 + 2000; // the crossing timestamp for the default unit()
    const atEdge = unit({ deathRecords: [{ timestamp: t + 10_000 }] });
    const justPast = unit({ deathRecords: [{ timestamp: t + 10_001 }] });
    const atCrossing = unit({ deathRecords: [{ timestamp: t }] });
    const none = unit({ deathRecords: [] });
    expect(
      crisisDecisionPoints(atEdge, combat(atEdge, [enemy()]))[0]!.diedWithin10s,
    ).toBe(true);
    expect(
      crisisDecisionPoints(justPast, combat(justPast, [enemy()]))[0]!
        .diedWithin10s,
    ).toBe(false);
    // A death AT the crossing second is no longer a `diedWithin10s=false`
    // point — it is no point at all. `[STATE]` renders `unit:dead` from
    // Math.floor(deathSeconds) on (isDeadAtRenderSecond), so the render-grid
    // anchor refuses to place a numeric HP claim on that second: the
    // `(t, t+10000]` window's exclusion of `t` itself is now enforced one
    // layer earlier, by dropping the crossing.
    expect(
      crisisDecisionPoints(atCrossing, combat(atCrossing, [enemy()])),
    ).toEqual([]);
    expect(
      crisisDecisionPoints(none, combat(none, [enemy()]))[0]!.diedWithin10s,
    ).toBe(false);
  });

  it("friendDiedWithin15s (table-only outcome, spec §1c): true when any friendly player's deathRecords entry — owner's own death included — lies in (t, t+15000]; an enemy-only death does not count", () => {
    expect(TEAM_DEATH_LOOKAHEAD_MS).toBe(15_000);
    const t = T0 + 2000; // the crossing timestamp for the default unit()

    const mate = {
      ...enemy("M1"),
      reaction: CombatUnitReaction.Friendly,
      info: { teamId: "0" },
      deathRecords: [{ timestamp: t + 12_000 }],
    };
    const teammateDies = unit();
    expect(
      crisisDecisionPoints(
        teammateDies,
        combat(teammateDies, [enemy(), mate]),
      )[0]!.friendDiedWithin15s,
    ).toBe(true);

    const enemyDies = {
      ...enemy("E1"),
      deathRecords: [{ timestamp: t + 5000 }],
    };
    const noFriendDeath = unit();
    expect(
      crisisDecisionPoints(
        noFriendDeath,
        combat(noFriendDeath, [enemyDies]),
      )[0]!.friendDiedWithin15s,
    ).toBe(false);

    const ownerDies = unit({ deathRecords: [{ timestamp: t + 8000 }] });
    expect(
      crisisDecisionPoints(ownerDies, combat(ownerDies, [enemy()]))[0]!
        .friendDiedWithin15s,
    ).toBe(true);
  });

  it("feasible is unaffected by dangerous — gates 1/2/4 alone decide it", () => {
    const lowDmgFree = unit({
      damageIn: [
        {
          timestamp: T0 + 1500,
          srcUnitId: "E1",
          amount: -5,
          effectiveAmount: -5,
        },
      ],
    });
    const p1 = crisisDecisionPoints(
      lowDmgFree,
      combat(lowDmgFree, [enemy()]),
    )[0]!;
    expect(p1.dangerous).toBe(false);
    expect(p1.feasible).toBe(true);

    const highDmgCCd = unit({
      auraEvents: [
        {
          timestamp: T0 + 1200,
          spellId: "408",
          srcUnitId: "E1",
          destUnitId: "H",
          auraType: "DEBUFF",
          logLine: { event: "SPELL_AURA_APPLIED" },
        },
        {
          timestamp: T0 + 6000,
          spellId: "408",
          srcUnitId: "E1",
          destUnitId: "H",
          auraType: "DEBUFF",
          logLine: { event: "SPELL_AURA_REMOVED" },
        },
      ],
    }); // default damageIn → dmg2s 0.3 → dangerous
    const p2 = crisisDecisionPoints(
      highDmgCCd,
      combat(highDmgCCd, [enemy()]),
    )[0]!;
    expect(p2.dangerous).toBe(true);
    expect(p2.feasible).toBe(false);
  });

  it("attackers2s resolves pets/guardians to their owning player, ignores sources with no unit (measured 2026-08-29: a 3-enemy round rendered attackers=15, 13 of which were one warlock's imps/hounds)", () => {
    const o = unit({
      damageIn: [
        {
          timestamp: T0 + 1200,
          srcUnitId: "E1",
          amount: -10,
          effectiveAmount: -10,
        },
        {
          timestamp: T0 + 1400,
          srcUnitId: "P1",
          amount: -10,
          effectiveAmount: -10,
        },
        {
          timestamp: T0 + 1600,
          srcUnitId: "P2",
          amount: -10,
          effectiveAmount: -10,
        },
        {
          timestamp: T0 + 1700,
          srcUnitId: "GHOST", // no unit for this id at all
          amount: -10,
          effectiveAmount: -10,
        },
      ],
    });
    const e = enemy("E1");
    const p1 = {
      id: "P1",
      ownerId: "E1",
      info: undefined,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [],
      advancedActions: [],
    };
    const p2 = {
      id: "P2",
      ownerId: "E1",
      info: undefined,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [],
      advancedActions: [],
    };
    const p = crisisDecisionPoints(o, combat(o, [e, p1, p2]))[0]!;
    expect(p.attackers2s).toBe(1);
  });
});

describe("crisisDecisionPoints — role='dps' gate 3 (spec §1d, GH #59)", () => {
  // A DPS owner (Rogue, any spec — class-wide ability list). Root spell 339
  // (Entangling Roots) is a real official "roots"-typed spell; Cloak of
  // Shadows 31224 is a real Rogue Defensive ability in bigDefensiveSpellIds;
  // Kidney Shot 408 is a real Rogue Control ability. `unit()`'s default owner
  // fixture is reused verbatim (same HP/damage crossing shape), only
  // `class`/`spec`/response evidence differ per test.
  const dpsUnit = (over: Record<string, unknown> = {}) =>
    unit({
      class: CombatUnitClass.Rogue,
      spec: "259", // Assassination — non-healer, irrelevant to classMetadata (keyed by class only)
      ...over,
    });
  const rootedFromE1 = (extraApplied: number = T0 + 1200) => [
    {
      timestamp: extraApplied,
      spellId: "339", // Entangling Roots
      srcUnitId: "E1",
      destUnitId: "H",
      auraType: "DEBUFF",
      logLine: { event: "SPELL_AURA_APPLIED" },
    },
    {
      timestamp: T0 + 6000,
      spellId: "339",
      srcUnitId: "E1",
      destUnitId: "H",
      auraType: "DEBUFF",
      logLine: { event: "SPELL_AURA_REMOVED" },
    },
  ];
  // A cast far enough before combat start that any real cooldown has long
  // since elapsed by the crossing (t=T0+2000) — puts the ability in the
  // ledger via cast evidence, and cdAvailableAt reads it as long available,
  // without needing to know the ability's exact cooldown length.
  const castLongAgo = (spellId: string) => [
    {
      timestamp: T0 - 200_000,
      spellId,
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS },
    },
  ];

  it("rooted, no wall/control ready → hasTool=false, feasible=false", () => {
    const o = dpsUnit({ auraEvents: rootedFromE1() });
    const p = crisisDecisionPoints(o, combat(o, [enemy()]), "dps")[0]!;
    expect(p.hasTool).toBe(false);
    expect(p.feasible).toBe(false);
  });

  it("rooted but a personal wall (Cloak of Shadows, bigDefensiveSpellIds) is ready → hasTool=true, feasible=true", () => {
    const o = dpsUnit({
      auraEvents: rootedFromE1(),
      spellCastEvents: castLongAgo("31224"),
    });
    const p = crisisDecisionPoints(o, combat(o, [enemy()]), "dps")[0]!;
    expect(p.hasTool).toBe(true);
    expect(p.feasible).toBe(true);
  });

  it("rooted but a Control-tagged major CD (Kidney Shot) is ready → hasTool=true, feasible=true", () => {
    const o = dpsUnit({
      auraEvents: rootedFromE1(),
      spellCastEvents: castLongAgo("408"),
    });
    const p = crisisDecisionPoints(o, combat(o, [enemy()]), "dps")[0]!;
    expect(p.hasTool).toBe(true);
    expect(p.feasible).toBe(true);
  });

  it("not rooted, nothing ready → hasTool=true trivially (still free to move) → feasible=true", () => {
    const o = dpsUnit();
    const p = crisisDecisionPoints(o, combat(o, [enemy()]), "dps")[0]!;
    expect(p.hasTool).toBe(true);
    expect(p.feasible).toBe(true);
  });

  it("healer role: rooted still doesn't affect gate 3 — hasTool=true, feasible unaffected by root (gate 3 trivially true for a healer)", () => {
    const o = unit({ auraEvents: rootedFromE1() }); // role defaults to "healer"
    const p = crisisDecisionPoints(o, combat(o, [enemy()]))[0]!;
    expect(p.hasTool).toBe(true);
    expect(p.feasible).toBe(true);
  });

  it("kit not resolvable (no class on the unit) → wallReady/controlReady stay false, gate 3 reduces to !rooted", () => {
    // dpsUnit() without a `class` override still carries no `class` unless
    // set — construct directly so extractMajorCooldowns' classMetadata.find
    // returns undefined and the ledger comes back empty, exercising the same
    // "kit not resolvable" path the try/catch around extractMajorCooldowns
    // guards.
    const o = unit({ spellCastEvents: castLongAgo("31224") }); // no `class` at all
    const rooted = crisisDecisionPoints(
      unit({
        auraEvents: rootedFromE1(),
        spellCastEvents: castLongAgo("31224"),
      }),
      combat(o, [enemy()]),
      "dps",
    )[0]!;
    // no class → extractMajorCooldowns' classMetadata.find(...) finds
    // nothing → wallCds/controlCds stay empty regardless of cast evidence →
    // hasTool reduces to !rooted, which is false here.
    expect(rooted.hasTool).toBe(false);
    expect(rooted.feasible).toBe(false);
  });
});

/**
 * Render-grid anchoring (2026-08-30, CLAUDE.md Shared-Predicate Rule).
 *
 * A decision point's `hpPct` is rendered next to a floored second, and
 * `matchTimeline.ts`'s `[STATE]` tick renders `gridHpPct(unit, matchStartMs +
 * s*1000)` next to the same displayed second. Sampling the raw advancedAction
 * instead put the two in contradiction on 155/167 covered cd-hoarded lines and
 * 7/8 crisis-no-response lines across the 309-prompt A/B corpus; these cases
 * pin the anchor that removed it. The equality assertion imports `gridHpPct`
 * from utils/cooldowns — literally the symbol the STATE renderer calls, so a
 * change to either side can only move both together.
 */
describe("crisisDecisionPoints — render-grid anchoring", () => {
  // triage 2026-09-29 H3 (95127ab4 @23: sample 23.093, dmg2s 12 % → 33 %).
  // fact2 (2026-10-20): the tick reads the last sample at or before its
  // second, so the 2.09 s reading is the 3 s tick's — the crossing is at 3
  it("dmg2s is the damage in the 2 s before the HP reading the tick took", () => {
    const o = unit({
      advancedActions: [hp(0, 100), hp(1000, 70), hp(2090, 38), hp(4000, 35)],
      damageIn: [
        {
          timestamp: T0 + 1500,
          srcUnitId: "E1",
          amount: -10,
          effectiveAmount: -10,
        },
        // the crossing hit: after the whole second 2, before the 2.09 reading
        {
          timestamp: T0 + 2050,
          srcUnitId: "E1",
          amount: -22,
          effectiveAmount: -22,
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o, [enemy()]))[0]!;
    expect(p.tSec).toBe(3);
    expect(p.hpPct).toBe(38);
    expect(p.dmg2s).toBe(0.32);
  });

  // codex review of F-H3: the reading can sit seconds after t (±3 s radius);
  // damage after the displayed second is never "prior" to the crossing
  it("the damage window never passes the anchor second, however late the sample", () => {
    const o = unit({
      advancedActions: [hp(0, 100), hp(800, 38), hp(900, 70), hp(4700, 38)],
      damageIn: [
        {
          timestamp: T0 + 700,
          srcUnitId: "E1",
          amount: -8,
          effectiveAmount: -8,
        },
        {
          timestamp: T0 + 4600,
          srcUnitId: "E1",
          amount: -32,
          effectiveAmount: -32,
        },
      ],
    });
    const p = crisisDecisionPoints(o, combat(o, [enemy()]))[0]!;
    // fact2: the 0.8 s dip is gone by the 0.9 s reading before any tick;
    // the 4 s tick has no reading within the radius before it and takes the
    // 4.7 s one; the 4.6 s hit sits inside that anchor second, so it is the
    // reading's prior damage — and nothing after the second is
    expect(p.tSec).toBe(4);
    expect(p.dmg2s).toBe(0.32);
  });

  it("a crossing sampled between two whole seconds reports the grid second, not the raw instant", () => {
    const o = unit({
      advancedActions: [hp(0, 100), hp(1000, 70), hp(2400, 38), hp(3000, 35)],
    });
    const p = crisisDecisionPoints(o, combat(o, [enemy()]))[0]!;
    // raw crossing is at 2.4s; the first tick that reads it is 3 (fact2:
    // a tick reads the last sample at or before its second)
    expect(p.tSec).toBe(3);
    expect(Number.isInteger(p.tSec)).toBe(true);
    expect(p.tMs).toBe(T0 + 3000);
  });

  it("hpPct IS the [STATE] tick's own reading at tSec (same sampler, same instant)", () => {
    for (const actions of [
      [hp(0, 100), hp(1000, 70), hp(2400, 38), hp(3000, 35)],
      [hp(0, 100), hp(900, 90), hp(1800, 27), hp(4000, 22)],
    ]) {
      const o = unit({ advancedActions: actions });
      for (const p of crisisDecisionPoints(o, combat(o, [enemy()]))) {
        expect(p.hpPct).toBe(gridHpPct(o as never, T0 + p.tSec * 1000));
        expect(p.hpPct).toBeLessThanOrEqual(Math.round(CRISIS_HP_PCT * 100));
      }
    }
  });

  it("a dip that no whole second can see is dropped — the rendered prompt cannot support it", () => {
    // HP is only below 40% between 1.4s and 1.45s; every grid second in reach
    // samples a 100% reading nearer than the dip, so no [STATE] tick would
    // ever show a crisis and no candidate may cite one.
    const o = unit({
      advancedActions: [
        hp(0, 100),
        hp(1000, 100),
        hp(1400, 38),
        hp(1450, 100),
        hp(2000, 100),
        hp(3000, 100),
        hp(4000, 100),
        hp(5000, 100),
        hp(6000, 100),
        hp(7000, 100),
      ],
    });
    expect(crisisDecisionPoints(o, combat(o, [enemy()]))).toEqual([]);
  });
});

describe("dmg2sBySchool — what was aimed at the unit, shields included (user ruling U-KA2)", () => {
  const row = (
    t: number,
    amount: number,
    school: string,
    extra: Record<string, unknown> = {},
  ) => ({
    timestamp: T0 + t,
    srcUnitId: "E1",
    amount: -amount,
    effectiveAmount: -amount,
    spellSchoolId: school,
    ...extra,
  });
  // a SPELL_ABSORBED in the spell form: parameters[10] is the attack's school
  const absorbed = (t: number, amount: number, school: string) => {
    const parameters: unknown[] = [];
    parameters[10] = school;
    return {
      timestamp: T0 + t,
      logLine: { timestamp: T0 + t, parameters },
      absorbedAmount: amount,
      spellId: "17", // Power Word: Shield
      attackSpellId: "116",
      attackerId: "E1",
    };
  };
  const BOP = "1022"; // physical only

  it("an absorbed hit is in the split and not in dmg2s; the split is the shared predicate's", () => {
    const o = unit({
      damageIn: [row(1500, 30, "0x1")],
      absorbsIn: [absorbed(1800, 60, "0x10")],
    });
    const c = combat(o, [enemy()]);
    const p = crisisDecisionPoints(o, c)[0]!;
    expect(p.dmg2s).toBe(0.3); // landed damage only, as the reference tables read it
    expect(p.dmg2sBySchool).toEqual({ "1": 30, "16": 60 });
    // window of the point: (t − 2 s, t], t = the HP reading at 2.000
    expect(p.dmg2sBySchool).toEqual(
      incomingPressureBySchool(
        o as never,
        T0,
        T0 + 2000,
        undefined,
        undefined,
        true,
      ),
    );
  });

  it("a shield that ate the magic no longer makes the crisis look physical to a physical-only save", () => {
    const landedOnly = unit({ damageIn: [row(1500, 30, "0x1")] });
    expect(
      coversCrisisSchool(
        BOP,
        crisisDecisionPoints(landedOnly, combat(landedOnly, [enemy()]))[0]!,
      ),
    ).toBe(true);
    const shielded = unit({
      damageIn: [row(1500, 30, "0x1")],
      absorbsIn: [absorbed(1800, 60, "0x10")],
    });
    // 30 physical of 90 aimed at the unit: Blessing of Protection covers a third
    expect(
      coversCrisisSchool(
        BOP,
        crisisDecisionPoints(shielded, combat(shielded, [enemy()]))[0]!,
      ),
    ).toBe(false);
  });

  it("the look-back is half-open like dmg2s: a row exactly DMG_WINDOW_MS before the reading is in neither", () => {
    const o = unit({
      damageIn: [row(0, 40, "0x10"), row(1500, 30, "0x1")],
      absorbsIn: [absorbed(0, 50, "0x10")],
    });
    const p = crisisDecisionPoints(o, combat(o, [enemy()]))[0]!;
    expect(p.dmg2s).toBe(0.3);
    expect(p.dmg2sBySchool).toEqual({ "1": 30 });
  });

  it("a teammate's Void Leech is no hit: out of the school split and, since T227, out of dmg2s and its attackers", () => {
    const mate = {
      id: "M",
      name: "Mate-R",
      reaction: CombatUnitReaction.Friendly,
      info: { teamId: "0" },
      spellCastEvents: [],
      advancedActions: [],
    };
    const o = unit({
      damageIn: [
        row(1500, 30, "0x1"),
        row(1600, 20, "0x20", {
          spellId: "451963",
          srcUnitId: "M",
          srcUnitFlags: 0x511,
        }),
      ],
    });
    const p = crisisDecisionPoints(o, combat(o, [enemy(), mate]))[0]!;
    expect(p.dmg2s).toBe(0.3);
    expect(p.dmg2sBySchool).toEqual({ "1": 30 });
    // the same row from an ENEMY is a hit (the predicate asks whose side)
    const hostile = unit({
      damageIn: [
        row(1500, 30, "0x1"),
        row(1600, 20, "0x20", { spellId: "451963" }),
      ],
    });
    expect(
      crisisDecisionPoints(hostile, combat(hostile, [enemy(), mate]))[0]!.dmg2s,
    ).toBe(0.5);
  });
});
