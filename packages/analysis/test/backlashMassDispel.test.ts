/**
 * User ruling 37 (2027-01-01), the same basis as ruling 34: a ready Mass
 * Dispel makes nobody an available dispeller of a backlash debuff. What a Mass
 * Dispel did remove stays a decision point. "Every cleanse still on cooldown"
 * reads each expected button's own charges, as the missed / late cleanses do.
 * Synthetic round.
 */
import { CombatUnitReaction, type CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  backlashDispelDecisionPoints,
  backlashDispelEvents,
  backlashDispelWindowEvents,
} from "../src/analysis/candidates/backlashDispel";
import { ensureAnalysisData } from "../src/data/ensure";
import { getEnglishSpellName } from "../src/data/spellEffectData";
import { makeAdvancedAction, makeAuraEvent, makeDamageEvent, makeUnit } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);

const START = 1_000_000;
const VT = "34914";
const PURIFY = "527";
const MASS = "32375";
const PHANTASM = "114239";
const CHILLED = "204206";
const at = (s: number) => START + s * 1000;

/** Vampiric Touch on the mate at 30 s. `presses`: the priest's removals
 * [spell, second, removed debuff]; `sideEffects`: removals with no press row.
 * `fear`: a 5 s Fear (or `control`) on the mate at that second. */
function round({
  spec = "256",
  massTalent = true,
  presses = [] as Array<[string, number, string]>,
  sideEffects = [] as Array<[string, number, string]>,
  pvpTalents = [] as string[],
  fear = 0,
  control = "118699",
  hp = 90,
} = {}) {
  const row = (event: LogEvent, id: string, s: number, lineIndex: number) => ({
    timestamp: at(s),
    logLine: { timestamp: at(s), event, lineIndex, parameters: [] },
    srcUnitId: "p", destUnitId: "t", destUnitName: "t",
    spellId: id, spellName: getEnglishSpellName(id),
  });
  const priest = makeUnit("p", {
    spec: spec as CombatUnitSpec,
    info: {
      talents: massTalent ? [{ id1: 109890, id2: 136157, count: 1 }] : [],
      pvpTalents,
    },
    spellCastEvents: presses.map(([id, s], j) => row(LogEvent.SPELL_CAST_SUCCESS, id, s, j * 2)) as never,
    actionOut: [...presses, ...sideEffects].map(([id, s, removed], j) => ({
      ...row(LogEvent.SPELL_DISPEL, id, s, j * 2 + 1),
      extraSpellId: removed, extraSpellName: getEnglishSpellName(removed),
    })) as never,
  });
  const gone = presses.find(([, s, removed]) => removed === VT && s >= 30)?.[1] ?? 50;
  const took = presses.some(([, , removed]) => removed === VT);
  const grid = Array.from({ length: 61 }, (_, s) => s);
  Object.assign(priest, {
    advancedActions: grid.map((s) => makeAdvancedAction(at(s), 105, 100, 100, 100)),
    // the backlash on the dispeller
    auraEvents: took ? [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "87204", at(gone) + 20, "e", "p"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "87204", at(gone + 3), "e", "p"),
    ] : [],
  });
  const mate = makeUnit("t", {
    spec: "71" as CombatUnitSpec,
    info: { talents: [], pvpTalents: [] },
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, VT, at(30), "e", "t"),
      ...(fear ? [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, control, at(fear), "w", "t"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, control, at(fear + 5), "w", "t"),
      ] : []),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, VT, at(gone), "e", "t"),
    ].sort((a, b) => a.timestamp - b.timestamp),
    advancedActions: grid.map((s) => makeAdvancedAction(at(s), 100, 100, 100, hp)),
    damageIn: [VT, "589", "335467"].map((id) => ({
      ...makeDamageEvent(at(33), 1000, "t"),
      srcUnitId: "e", spellId: id,
      logLine: { event: LogEvent.SPELL_PERIODIC_DAMAGE, timestamp: at(33), parameters: [] },
    })) as never,
  });
  const enemies = [["e", "258"], ["w", "265"]].map(([id, s]) => makeUnit(id!, {
    spec: s as CombatUnitSpec, info: {}, reaction: CombatUnitReaction.Hostile,
  }));
  const friends = [priest, mate];
  const combat = {
    startTime: START, endTime: at(60),
    units: Object.fromEntries([...friends, ...enemies].map((u) => [u.id, u])),
    startInfo: { bracket: "3v3" },
  };
  const points = backlashDispelDecisionPoints(friends, enemies, combat as never);
  const ref = { spellId: VT, n: 1, removedK: 1, healLostK: 1, backlashDmgK: 1, ccExposureS: 1 };
  const worth = { nD: 1, nL: 1, deathDPct: 1, deathLPct: 1, netK: 1 };
  const probes = { lookup: () => ref as never, lookupWorth: () => worth as never };
  const owner = { id: "p", name: priest.name };
  return {
    points,
    cards: backlashDispelEvents(points, owner, probes),
    windows: backlashDispelWindowEvents(points, owner, probes),
  };
}

describe("backlash-dispel-window and a ready Mass Dispel (ruling 37)", () => {
  it("Purify spent, Mass Dispel ready: nobody is available, no window", () => {
    const { points, windows } = round({ presses: [[PURIFY, 28, "118"]], hp: 50 });
    expect(points).toHaveLength(1);
    expect(points[0]!.available).toBe(false);
    expect(points[0]!.availableDispellerIds).toEqual([]);
    expect(windows).toHaveLength(0);
  });

  it("Purify ready: the window stands, with Mass Dispel talented or not", () => {
    for (const massTalent of [true, false]) {
      const { points, windows } = round({ massTalent, hp: 50 });
      expect(points[0]!.availableDispellerIds).toEqual(["p"]);
      expect(windows.map((w) => w.facts.reason)).toEqual(["worth"]);
    }
  });

  it("a Shadow Priest holding only Mass Dispel has no opportunity", () => {
    const { points, windows } = round({ spec: "258", hp: 50 });
    expect(points).toHaveLength(0);
    expect(windows).toHaveLength(0);
  });
});

describe("backlash-dispel and a ready Mass Dispel (ruling 37)", () => {
  it("a Fear landing while Purify is down is unanswerable though Mass Dispel is up", () => {
    const { cards } = round({ presses: [[PURIFY, 32, VT]], fear: 35 });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.facts).toMatchObject({ cdCcSpell: "Fear", cdCcT: "35", cdCcBlockedS: "5" });
  });

  it.each(["256", "258"])("spec %s: a Vampiric Touch Mass Dispel removed is still a decision and a card", (spec) => {
    const { points, cards } = round({ spec, presses: [[MASS, 32, VT]] });
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ dispelled: true, dispellerId: "p", dispelSpellName: "Mass Dispel", backlashLanded: true });
    expect(cards).toHaveLength(1);
  });
});

describe("every cleanse still on cooldown: each expected button's own charges", () => {
  const TWO_CHARGES = ["196439"];
  const vtOff: [string, number, string] = [PURIFY, 32, VT];

  it("a Phantasm removal spends no Purify charge: one of two is ready, no fact", () => {
    const { cards } = round({
      spec: "257", pvpTalents: TWO_CHARGES, presses: [vtOff],
      sideEffects: [[PHANTASM, 31.8, CHILLED], [PHANTASM, 31.8, "3600"]], fear: 35,
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.facts.cdCcSpell).toBeUndefined();
  });

  it("both charges pressed: the fact stands", () => {
    const { cards } = round({
      spec: "257", pvpTalents: TWO_CHARGES, presses: [[PURIFY, 31, "118"], vtOff], fear: 35,
    });
    expect(cards[0]!.facts).toMatchObject({ cdCcSpell: "Fear", cdCcBlockedS: "4" });
  });

  it("the block ends when Purify returns, not 8 s after a later Phantasm", () => {
    const { cards } = round({
      spec: "257", presses: [[PURIFY, 30.5, VT]], sideEffects: [[PHANTASM, 33, CHILLED]], fear: 35,
    });
    expect(cards[0]!.facts).toMatchObject({ cdCcSpell: "Fear", cdCcBlockedS: "3.5" });
  });

  it("a Cleanse the Weak proc spends no Cleanse: the window stands", () => {
    const { points, windows } = round({
      spec: "65", massTalent: false, sideEffects: [["199427", 28, "118"]], hp: 50,
    });
    expect(points[0]!.availableDispellerIds).toEqual(["p"]);
    expect(windows).toHaveLength(1);
  });

  it("another button's press spends nothing: Naturalize down, Cauterizing Flame ready for a Hex", () => {
    const { cards } = round({
      spec: "1468", massTalent: false, presses: [["360823", 32, VT]], fear: 35, control: "51514",
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.facts.cdCcSpell).toBeUndefined();
  });
});
