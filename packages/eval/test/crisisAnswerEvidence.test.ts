/**
 * Step-2 acceptance tests for the temporal-evidence experiment (GH #94, spec
 * amendment 1): information cutoffs and the counterexample fixtures codex
 * required (2026-09-13 ruling S4). Synthetic rounds only; the 20 real anchors
 * get the same invariance check inside crisisEvidenceProbe.ts.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { OFFENSIVE_CD_SPELL_IDS } from "@gladlog/analysis/src/utils/spellDanger";
import { beforeAll, describe, expect, it } from "vitest";

import {
  buildCrisisAnswerEvidence,
  cutoffViolations,
  truncateRound,
  WINDOW_MS,
} from "../src/explore/crisisAnswerEvidence";

beforeAll(async () => {
  await ensureAnalysisData();
});

const START = 1_000_000;
const T_SEC = 60;
const T = START + T_SEC * 1000;
const OWNER = "Player-owner";
const MATE = "Player-mate";
const FOE = "Player-foe";

function ev(
  event: string,
  ts: number,
  f: {
    spellId?: string;
    spellName?: string;
    src: string;
    dest: string;
    [k: string]: any;
  },
): any {
  const { src, dest, spellId = "0", spellName = "", ...rest } = f;
  return {
    spellId,
    spellName,
    timestamp: ts,
    srcUnitId: src,
    srcUnitName: src,
    destUnitId: dest,
    destUnitName: dest,
    srcUnitFlags: 0,
    destUnitFlags: 0,
    logLine: { event, timestamp: ts, parameters: [] },
    ...rest,
  };
}

function sample(ts: number, x: number, y: number, hp = 400_000): any {
  return {
    advancedActorPowers: [],
    advancedActorCurrentHp: hp,
    advancedActorMaxHp: 1_000_000,
    advancedActorPositionX: x,
    advancedActorPositionY: y,
    advanced: true,
    timestamp: ts,
    advancedActorId: "",
    logLine: { event: "ADVANCED_SAMPLE", timestamp: ts },
  };
}

function unit(id: string, extra: Record<string, any> = {}): any {
  return {
    id,
    name: id,
    ownerId: "0",
    damageIn: [],
    damageOut: [],
    healIn: [],
    healOut: [],
    absorbsIn: [],
    absorbsOut: [],
    auraEvents: [],
    spellCastEvents: [],
    castStartEvents: [],
    petSpellCastEvents: [],
    actionIn: [],
    actionOut: [],
    deathRecords: [],
    advancedActions: [],
    ...extra,
  };
}

/** A baseline round: owner stationary at (0,0), foe hitting them before t. */
function baseRound(): any {
  const owner = unit(OWNER, {
    advancedActions: [
      sample(T - 1000, 0, 0),
      sample(T, 0, 0),
      sample(T + 1000, 0, 0),
      sample(T + 2000, 0, 0),
      sample(T + WINDOW_MS, 0, 0),
    ],
    damageIn: [
      ev("SPELL_DAMAGE", T - 1500, {
        src: FOE,
        dest: OWNER,
        effectiveAmount: -150_000,
        amount: -150_000,
      }),
    ],
  });
  const foe = unit(FOE, {
    advancedActions: [
      sample(T - 1000, 5, 0),
      sample(T, 5, 0),
      sample(T + 1000, 8, 0),
      sample(T + 2000, 11, 0),
      sample(T + WINDOW_MS, 13, 0),
    ],
  });
  const mate = unit(MATE, {
    advancedActions: [sample(T, 20, 0), sample(T + WINDOW_MS, 20, 0)],
  });
  return {
    startTime: START,
    endTime: START + 300_000,
    units: { [OWNER]: owner, [FOE]: foe, [MATE]: mate },
    rawLines: [],
  };
}

const TEAMS = { friendIds: [OWNER, MATE], enemyIds: [FOE] };
const evidence = (r: any) => buildCrisisAnswerEvidence(r, OWNER, T_SEC, TEAMS);
const atT = (r: any) => evidence(r).items.filter((i) => i.phase === "at-t");
const clone = (r: any) => structuredClone(r);

describe("crisisAnswerEvidence: information cutoffs", () => {
  it("truncateRound filters every timestamped unit array and clamps endTime", () => {
    const r = baseRound();
    const { round, untimed } = truncateRound(r, T);
    expect(round.endTime).toBe(T);
    expect(untimed).toEqual([]);
    for (const u of Object.values(round.units) as any[])
      for (const v of Object.values(u))
        if (Array.isArray(v))
          for (const el of v as any[])
            expect(el.logLine?.timestamp ?? el.timestamp).toBeLessThanOrEqual(
              T,
            );
  });

  it("adversarially changing everything after t leaves every at-t item identical", () => {
    const r = baseRound();
    const r2 = clone(r);
    const o = r2.units[OWNER];
    o.healIn.push(
      ev("SPELL_HEAL", T + 500, {
        src: MATE,
        dest: OWNER,
        spellId: "2061",
        effectiveAmount: 300_000,
        amount: 300_000,
      }),
    );
    o.spellCastEvents.push(
      ev("SPELL_CAST_SUCCESS", T + 400, {
        src: OWNER,
        dest: OWNER,
        spellId: "102342",
      }),
    );
    o.auraEvents.push(
      ev("SPELL_AURA_APPLIED", T + 400, {
        src: OWNER,
        dest: OWNER,
        spellId: "102342",
        auraType: "BUFF",
      }),
    );
    o.advancedActions.push(sample(T + 300, 40, 40, 900_000));
    o.advancedActions.sort((a: any, b: any) => a.timestamp - b.timestamp);
    o.deathRecords.push({
      event: "UNIT_DIED",
      timestamp: T + 2500,
      parameters: [],
    });
    expect(atT(r2)).toEqual(atT(r));
  });

  it("adversarially changing everything after t + 3 s leaves the WHOLE evidence identical", () => {
    const r = baseRound();
    const r2 = clone(r);
    const o = r2.units[OWNER];
    const late = T + WINDOW_MS + 200;
    o.healIn.push(
      ev("SPELL_HEAL", late, {
        src: MATE,
        dest: OWNER,
        spellId: "2061",
        effectiveAmount: 999_000,
        amount: 999_000,
      }),
    );
    o.spellCastEvents.push(
      ev("SPELL_CAST_SUCCESS", late, {
        src: OWNER,
        dest: OWNER,
        spellId: "102342",
      }),
    );
    o.advancedActions.push(sample(late, 99, 99));
    expect(evidence(r2)).toEqual(evidence(r));
  });

  it("every supporting timestamp is within its phase cutoff", () => {
    const r = baseRound();
    r.units[OWNER].healIn.push(
      ev("SPELL_HEAL", T + 1000, {
        src: MATE,
        dest: OWNER,
        spellId: "2061",
        effectiveAmount: 100_000,
        amount: 100_000,
      }),
    );
    expect(cutoffViolations(evidence(r))).toEqual([]);
  });
});

describe("crisisAnswerEvidence: counterexample fixtures", () => {
  it("a wall applied 3 s before t is protection at t, with zero casts in the window — and no verdict", () => {
    const r = baseRound();
    r.units[OWNER].auraEvents.push(
      ev("SPELL_AURA_APPLIED", T - 3000, {
        src: OWNER,
        dest: OWNER,
        spellId: "102342",
        spellName: "Ironbark",
        auraType: "BUFF",
      }),
    );
    const e = evidence(r);
    const mit = e.items.find((i) => i.kind === "mitigation");
    expect(mit).toBeDefined();
    expect(mit!.phase).toBe("at-t");
    expect(mit!.amount).toBe(20);
    expect(mit!.atMs).toEqual([T - 3000]);
    expect(e.items.some((i) => i.kind === "cast")).toBe(false);
    expect(Object.keys(e)).not.toContain("verdict");
  });

  it("Survival Instincts is priced for its caster and date (T296 review #1: a context-free lookup read 40 % for an August Oakskin holder)", () => {
    const r = baseRound();
    // the fixture clock is 1970: before the 2026-09-01 Feral hotfix
    Object.assign(r.units[OWNER], {
      spec: "103",
      logClockOffsetMs: 0,
      info: {
        talents: [{ id1: 100176, id2: 123795, count: 1 }],
        pvpTalents: [],
      },
    });
    r.units[OWNER].auraEvents.push(
      ev("SPELL_AURA_APPLIED", T - 2000, {
        src: OWNER,
        dest: OWNER,
        spellId: "61336",
        spellName: "Survival Instincts",
        auraType: "BUFF",
      }),
    );
    const mit = evidence(r).items.find(
      (i) => i.kind === "mitigation" && i.spellId === "61336",
    );
    expect(mit?.amount).toBe(60);
  });

  it("an Aura Mastery pressed under Concentration Aura prices nothing (ruling R53; codex 85-tk-WIN-T213-3 #4) — under Devotion it is the wall", () => {
    const press = (immunity: boolean) => {
      const r = baseRound();
      const row = (spellId: string, spellName: string) =>
        ev("SPELL_AURA_APPLIED", T - 3000, {
          src: OWNER,
          dest: OWNER,
          spellId,
          spellName,
          auraType: "BUFF",
        });
      r.units[OWNER].auraEvents.push(row("31821", "Aura Mastery"));
      if (immunity)
        r.units[OWNER].auraEvents.push(row("317929", "Aura Mastery"));
      return evidence(r).items.filter(
        (i) => i.kind === "mitigation" && i.spellId === "31821",
      );
    };
    expect(press(true)).toEqual([]);
    expect(press(false)).toHaveLength(1);
  });

  it("attackers retreating is not the owner moving", () => {
    const e = evidence(baseRound());
    const mv = e.items.find((i) => i.kind === "movement")!;
    expect(mv.amount).toBe(0);
    expect(mv.text).toContain("owner moved 0 yd");
    expect(mv.text).toContain("distance 5 → 13 yd, attacker moved 8 yd");
    expect(mv.text.toLowerCase()).not.toContain("kite");
  });

  it("moving a future aura removal from t + 1 s to t + 5 s does not change the at-t view", () => {
    const withRemoval = (removeMs: number) => {
      const r = baseRound();
      r.units[OWNER].auraEvents.push(
        ev("SPELL_AURA_APPLIED", T - 2000, {
          src: MATE,
          dest: OWNER,
          spellId: "102342",
          auraType: "BUFF",
        }),
        ev("SPELL_AURA_REMOVED", removeMs, {
          src: MATE,
          dest: OWNER,
          spellId: "102342",
          auraType: "BUFF",
        }),
      );
      return r;
    };
    expect(atT(withRemoval(T + 5000))).toEqual(atT(withRemoval(T + 1000)));
  });

  it("an HP / position sample after t cannot establish the at-t HP", () => {
    const r = baseRound();
    const o = r.units[OWNER];
    o.advancedActions.push(sample(T + 200, 50, 50, 950_000));
    o.advancedActions.sort((a: any, b: any) => a.timestamp - b.timestamp);
    const hp = atT(r).find(
      (i) => i.kind === "pressure" && i.text.startsWith("HP"),
    )!;
    expect(hp.text).toContain("HP 40%");
    expect(hp.atMs.every((ms) => ms <= T)).toBe(true);
  });

  it("a non-periodic heal without a linked cast is healing received, not a new cast; an established HoT needs no cast", () => {
    const r = baseRound();
    const o = r.units[OWNER];
    o.healIn.push(
      ev("SPELL_HEAL", T + 1000, {
        src: MATE,
        dest: OWNER,
        spellId: "2061",
        spellName: "Flash Heal",
        effectiveAmount: 120_000,
        amount: 120_000,
      }),
      ev("SPELL_PERIODIC_HEAL", T - 2000, {
        src: OWNER,
        dest: OWNER,
        spellId: "774",
        spellName: "Rejuvenation",
        effectiveAmount: 20_000,
        amount: 20_000,
      }),
    );
    o.auraEvents.push(
      ev("SPELL_AURA_APPLIED", T - 5000, {
        src: OWNER,
        dest: OWNER,
        spellId: "774",
        spellName: "Rejuvenation",
        auraType: "BUFF",
      }),
    );
    const e = evidence(r);
    expect(e.items.some((i) => i.kind === "cast")).toBe(false);
    const heal = e.items.find(
      (i) => i.kind === "healing" && i.spellId === "2061",
    )!;
    expect(heal.text).toContain("non-periodic healing");
    const hot = e.items.find((i) => i.kind === "hot")!;
    expect(hot.spellId).toBe("774");
    expect(hot.atMs.every((ms) => ms <= T)).toBe(true);
  });

  it("T303: a deferral shield's rows are damage held back, not absorbed (Fortifying Brew on a Mistweaver)", () => {
    const r = baseRound();
    const o = r.units[OWNER];
    const row = (spellId: string, spellName: string, amount: number) => ({
      ...ev("SPELL_ABSORBED", T + 1000, { src: OWNER, dest: OWNER }),
      spellId,
      spellName,
      absorbedAmount: amount,
    });
    o.absorbsIn.push(
      row("120954", "Fortifying Brew", 14_000),
      row("17", "Power Word: Shield", 9_000),
    );
    const e = evidence(r);
    const brew = e.items.find((i) => i.spellId === "120954")!;
    expect(brew.kind).toBe("deferred-damage");
    expect(brew.text).toContain("14k damage held back by Fortifying Brew");
    const shield = e.items.find((i) => i.spellId === "17")!;
    expect(shield.kind).toBe("absorbed-damage");
    expect(shield.text).toContain("damage absorbed by Power Word: Shield");
  });

  it("T303 (codex 1b #6): a Fel Armor correction row nets against what it held", () => {
    const r = baseRound();
    const o = r.units[OWNER];
    const row = (amount: number) => ({
      ...ev("SPELL_ABSORBED", T + 1000, { src: OWNER, dest: OWNER }),
      spellId: "386124",
      spellName: "Fel Armor",
      absorbedAmount: amount,
    });
    o.absorbsIn.push(row(20_000), row(-18_090));
    const fel = evidence(r).items.find((i) => i.spellId === "386124")!;
    expect(fel.kind).toBe("deferred-damage");
    expect(fel.amount).toBe(1910);
  });

  it("T303 (codex 1b #3): the brew's aura reads as its 20 % wall that holds damage back, not as an absorb", () => {
    const r = baseRound();
    r.units[OWNER].auraEvents.push(
      ev("SPELL_AURA_APPLIED", T + 300, {
        src: OWNER,
        dest: OWNER,
        spellId: "120954",
        spellName: "Fortifying Brew",
        auraType: "BUFF",
      }),
    );
    const item = evidence(r).items.find(
      (i) => i.kind === "aura-applied" && i.spellId === "120954",
    );
    expect(item?.text).toContain("20% mitigation");
    expect(item?.text).toContain("holds damage back");
    expect(item?.text).not.toMatch(/\babsorb\b/);
  });

  it("an aura whose first tick comes after t is NOT classified as a HoT at t", () => {
    const r = baseRound();
    const o = r.units[OWNER];
    o.auraEvents.push(
      ev("SPELL_AURA_APPLIED", T - 500, {
        src: OWNER,
        dest: OWNER,
        spellId: "774",
        auraType: "BUFF",
      }),
    );
    o.healIn.push(
      ev("SPELL_PERIODIC_HEAL", T + 800, {
        src: OWNER,
        dest: OWNER,
        spellId: "774",
        effectiveAmount: 20_000,
        amount: 20_000,
      }),
    );
    const e = evidence(r);
    expect(e.items.some((i) => i.kind === "hot")).toBe(false);
    expect(e.unclassifiedAuraIds).toContain("774");
  });
});

describe("crisisAnswerEvidence: round 2 — enemy offensive state and line of sight (amendment 2)", () => {
  const OFF = [...OFFENSIVE_CD_SPELL_IDS][0]!;

  it("an offensive aura on an attacker at t is evidence, with no remaining duration, and a removal after t does not change it", () => {
    const withRemoval = (removeMs: number) => {
      const r = baseRound();
      r.units[FOE].auraEvents.push(
        ev("SPELL_AURA_APPLIED", T - 1000, {
          src: FOE,
          dest: FOE,
          spellId: OFF,
          auraType: "BUFF",
        }),
        ev("SPELL_AURA_REMOVED", removeMs, {
          src: FOE,
          dest: FOE,
          spellId: OFF,
          auraType: "BUFF",
        }),
      );
      return r;
    };
    const early = evidence(withRemoval(T + 500));
    const active = early.items.find((i) => i.kind === "enemy-offensive-active");
    expect(active).toBeDefined();
    expect(active!.phase).toBe("at-t");
    expect(active!.detail?.remaining).toBeNull();
    expect(active!.text).toContain("remaining duration not rendered");
    expect(atT(withRemoval(T + 9000))).toEqual(atT(withRemoval(T + 500)));
  });

  it("our own team's offensive debuff on an attacker is NOT enemy burst", () => {
    const r = baseRound();
    r.units[FOE].auraEvents.push(
      ev("SPELL_AURA_APPLIED", T - 1000, {
        src: MATE,
        dest: FOE,
        spellId: OFF,
        auraType: "DEBUFF",
      }),
    );
    expect(
      evidence(r).items.some((i) => i.kind === "enemy-offensive-active"),
    ).toBe(false);
  });

  it("an offensive debuff on the owner from an identified attacker counts", () => {
    const r = baseRound();
    r.units[OWNER].auraEvents.push(
      ev("SPELL_AURA_APPLIED", T - 1000, {
        src: FOE,
        dest: OWNER,
        spellId: OFF,
        auraType: "DEBUFF",
      }),
    );
    const item = evidence(r).items.find(
      (i) => i.kind === "enemy-offensive-active",
    );
    expect(item?.detail?.recipient).toBe(OWNER);
  });

  it("an offensive cast before t is an at-t cast (not proof it is running); one after t is window activity only", () => {
    const r = baseRound();
    r.units[FOE].spellCastEvents.push(
      ev("SPELL_CAST_SUCCESS", T - 5000, { src: FOE, dest: FOE, spellId: OFF }),
      ev("SPELL_CAST_SUCCESS", T + 1000, { src: FOE, dest: FOE, spellId: OFF }),
    );
    const e = evidence(r);
    const casts = e.items.filter((i) => i.kind === "enemy-offensive-cast");
    expect(casts.map((c) => c.phase).sort()).toEqual(["at-t", "window"]);
    expect(casts.find((c) => c.phase === "at-t")!.text).toContain(
      "not proof the effect is still running",
    );
    expect(cutoffViolations(e)).toEqual([]);
  });

  it("line of sight is shown for every attacker; with no zone geometry it is unknown, never open", () => {
    const los = evidence(baseRound()).items.filter((i) => i.kind === "los");
    expect(los.map((l) => l.phase).sort()).toEqual(["at-t", "window"]);
    for (const l of los) {
      expect(l.detail?.los).toBeNull();
      expect(l.text).toContain("line of sight unknown");
    }
    expect(los.find((l) => l.phase === "at-t")!.detail?.distance).toBe(5);
  });
});

describe("crisisAnswerEvidence: an Aura Mastery press's wall (pipeline T213, 80-PIPE-170b-B156 #2)", () => {
  const AM = "31821";
  const IMMUNITY = "317929";
  const CONCENTRATION = "317920";
  const DEVOTION = "465";
  const self = (event: string, ts: number, spellId: string) =>
    ev(event, ts, { spellId, src: OWNER, dest: OWNER });
  // pressed 4 s before t under Concentration Aura; `switchAt` = the switch
  // to Devotion Aura (undefined = never)
  const withPress = (switchAt?: number) => {
    const r = baseRound();
    r.units[OWNER].auraEvents = [
      self("SPELL_AURA_APPLIED", START + 1000, CONCENTRATION),
      self("SPELL_AURA_APPLIED", T - 4000, AM),
      self("SPELL_AURA_APPLIED", T - 4000, IMMUNITY),
      ...(switchAt === undefined
        ? []
        : [
            self("SPELL_AURA_REMOVED", switchAt, IMMUNITY),
            self("SPELL_AURA_REMOVED", switchAt, CONCENTRATION),
            self("SPELL_AURA_APPLIED", switchAt, DEVOTION),
          ]),
      self("SPELL_AURA_REMOVED", T + 4000, AM),
      ...(switchAt === undefined
        ? [self("SPELL_AURA_REMOVED", T + 4000, IMMUNITY)]
        : []),
    ].sort((a, b) => a.timestamp - b.timestamp);
    return atT(r).filter((i) => i.spellId === AM && i.kind === "mitigation");
  };
  it("the immunity throughout prices nothing", () => {
    expect(withPress()).toEqual([]);
  });
  it("switched before t: the wall is evidence at t, quoted from the switch", () => {
    const items = withPress(T - 2000);
    expect(items).toHaveLength(1);
    expect(items[0]!.atMs).toEqual([T - 2000]);
  });
  it("switched after t: no wall at t yet", () => {
    expect(withPress(T + 1000)).toEqual([]);
  });
});
