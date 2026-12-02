import { describe, expect, it } from "vitest";

import { expectFactPartsRenderFacts } from "../../../test/support/factParts";
import { buildFindingsPrompt } from "../buildFindingsPrompt";
import {
  healCastsPaired,
  type IKickPriorityPoint,
  isOwnerMissedKick,
  KICK_MELEE_BASE_YD,
  KICK_MELEE_REACH_YD,
  type KickPriorityFriend,
  kickPriorityMissedEvents,
  kickPriorityTeamEvents,
  meleeKickReachYd,
} from "./kickPriority";

const owner = { id: "P1", name: "Rogue" };
const friend = (over: Partial<KickPriorityFriend> = {}): KickPriorityFriend => ({
  id: owner.id,
  name: owner.name,
  kickSpellId: "1766",
  kickSpellName: "Kick",
  cdRemainingS: 0,
  neverObserved: false,
  locked: false,
  distanceYd: 4,
  inRange: true,
  feasible: true,
  reachableBeforeLanding: true,
  rootedThroughCast: false,
  rangeYd: 5,
  reachYd: 12,
  kickReadyForS: 20.4,
  ...over,
});
const point = (over: Partial<IKickPriorityPoint> = {}): IKickPriorityPoint => ({
  healerId: "E3",
  healerName: "Priest",
  spellId: "2061",
  spellName: "Flash Heal",
  castStartS: 100,
  castEndS: 101.6,
  durationS: 1.6,
  outcome: "completed",
  interruptedById: null,
  interruptedByName: null,
  targetId: "E1",
  targetName: "Mage",
  targetHpPct: 32,
  healAmount: 900_000,
  healOtherName: null,
  healOtherAmount: 0,
  healCasts: 1,
  windowFromS: 95,
  windowToS: 110,
  friends: [friend()],
  ...over,
});
const ref = { nCompleted: 1000, nInterrupted: 400, deathCompletedPct: 12, deathInterruptedPct: 31 };
const probes = { lookup: () => ref };

describe("isOwnerMissedKick", () => {
  it("completed heal, owner feasible (ready, free, in official range)", () => {
    expect(isOwnerMissedKick(point(), owner.id)).toBe(true);
  });
  it("interrupted casts, an owner without a kick, on cooldown, locked, out of range or unknown range are never accused", () => {
    expect(isOwnerMissedKick(point({ outcome: "interrupted" }), owner.id)).toBe(false);
    expect(isOwnerMissedKick(point({ friends: [] }), owner.id)).toBe(false);
    expect(isOwnerMissedKick(point({ friends: [friend({ cdRemainingS: 4, feasible: false })] }), owner.id)).toBe(false);
    expect(isOwnerMissedKick(point({ friends: [friend({ locked: true, feasible: false })] }), owner.id)).toBe(false);
    expect(isOwnerMissedKick(point({ friends: [friend({ inRange: false, feasible: false })] }), owner.id)).toBe(false);
    expect(isOwnerMissedKick(point({ friends: [friend({ inRange: null, feasible: false })] }), owner.id)).toBe(false);
  });
});

describe("kick-priority-missed for a pet's kick (codex review of batch B10 #4)", () => {
  it("names the pet and gives its distance as kickerYd, never as the player's distanceYd", () => {
    const f = kickPriorityMissedEvents(
      [point({ friends: [friend({ kickSpellId: "19647", kickSpellName: "Spell Lock", kickerPet: "Felhunter", distanceYd: 19, rangeYd: 40, reachYd: null })] })],
      owner,
      probes,
    )[0]!.facts;
    expect(f).toMatchObject({ kicker: "Rogue's Felhunter", kickerYd: "19" });
    expect(f.distanceYd).toBeUndefined();
    const own = kickPriorityMissedEvents([point()], owner, probes)[0]!.facts;
    expect(own.distanceYd).toBe("4");
    expect(own.kicker).toBeUndefined();
  });
});

describe("healedWhom (the log has no cast target; where the heal landed is a rendered fact)", () => {
  it("target / another unit with amount / none", () => {
    const f = (over: Partial<IKickPriorityPoint>) =>
      kickPriorityMissedEvents([point(over)], owner, probes)[0]!.facts;
    expect(f({}).healedWhom).toBe("target");
    expect(f({ healAmount: 0, healOtherName: "Warrior", healOtherAmount: 640_000 }).healedWhom).toBe("Warrior (640k)");
    expect(f({ healAmount: 0, healOtherName: "Warrior", healOtherAmount: 640_000 }).healK).toBe("0");
    expect(f({ healAmount: 0 }).healedWhom).toBe("none");
    // a completed heal that went elsewhere is still an owner accusation (symmetric arms)
    expect(isOwnerMissedKick(point({ healAmount: 0, healOtherName: "Warrior", healOtherAmount: 1 }), owner.id)).toBe(true);
  });
});

describe("kickPriorityMissedEvents", () => {
  it("emits the round's facts plus the corpus contrast; no reference → nothing", () => {
    const ev = kickPriorityMissedEvents([point({ friends: [friend(), friend({ id: "P2", name: "Mage2", kickSpellName: "Counterspell", distanceYd: 30 })] })], owner, probes);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.type).toBe("kick-priority-missed");
    expect(ev[0]!.facts).toMatchObject({
      healer: "Priest",
      heal: "Flash Heal",
      castS: "1.6",
      target: "Mage",
      targetHpPct: "32",
      healK: "900",
      kick: "Kick",
      kickNeverUsed: "no",
      distanceYd: "4",
      othersFeasible: "Mage2",
      refNCompleted: "1000",
      refDeathCompleted: "12",
      refDeathInterrupted: "31",
    });
    expect(kickPriorityMissedEvents([point()], owner, { lookup: () => null })).toHaveLength(0);
  });
  it("cap keeps the biggest heals, output in time order", () => {
    const pts = [1, 2, 3].map((i) => point({ castStartS: 100 + i * 10, healAmount: i * 100_000 }));
    const ev = kickPriorityMissedEvents(pts, owner, probes);
    expect(ev.map((e) => e.facts.healK)).toEqual(["200", "300"]);
  });
});

describe("kickPriorityTeamEvents (user ruling 3: teammate form, distance included)", () => {
  it("fires only when the owner could NOT kick and a teammate was feasible; names the teammate with kick and distance", () => {
    const mate = friend({ id: "P2", name: "Mage2", kickSpellId: "2139", kickSpellName: "Counterspell", distanceYd: 31 });
    const pts = [point({ friends: [friend({ cdRemainingS: 6, feasible: false }), mate] })];
    const ev = kickPriorityTeamEvents(pts, owner, probes);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.type).toBe("kick-priority-team");
    expect(ev[0]!.facts).toMatchObject({ ownerWhy: "on cooldown (6s)", teammates: "Mage2 31 yd", refDeathInterrupted: "31" });
    // owner feasible → the owner form owns it, no team card
    expect(kickPriorityTeamEvents([point({ friends: [friend(), mate] })], owner, probes)).toHaveLength(0);
    // teammate out of range → nothing (range is part of the predicate)
    expect(kickPriorityTeamEvents([point({ friends: [friend({ cdRemainingS: 6, feasible: false }), { ...mate, inRange: false, feasible: false }] })], owner, probes)).toHaveLength(0);
    // owner has no interrupt at all
    expect(kickPriorityTeamEvents([point({ friends: [mate] })], owner, probes)[0]!.facts.ownerWhy).toBe("no interrupt");
  });

  it("a pet's kick names the pet with the pet's distance, not the owner's name over it (T26 ruling R04)", () => {
    const lock = friend({ id: "P3", name: "Lock3", kickSpellId: "19647", kickSpellName: "Spell Lock", distanceYd: 19, kickerPet: "Felhunter" });
    const ev = kickPriorityTeamEvents([point({ friends: [friend({ cdRemainingS: 6, feasible: false }), lock] })], owner, probes);
    expect(ev[0]!.facts.teammates).toBe("Lock3's Felhunter 19 yd");
  });

  it("the owner's own pet kick: ownerWhy says the lock or the distance is the pet's (codex B10 #4)", () => {
    const pet = { kickSpellId: "19647", kickSpellName: "Spell Lock", kickerPet: "Felhunter", distanceYd: 44, inRange: false, feasible: false };
    const mate = friend({ id: "P2", name: "Mage", distanceYd: 20 });
    const why = (over: Partial<KickPriorityFriend>) =>
      kickPriorityTeamEvents([point({ friends: [friend({ ...pet, ...over }), mate] })], owner, probes)[0]!.facts.ownerWhy;
    expect(why({})).toBe("out of range (44 yd, Rogue's Felhunter)");
    expect(why({ locked: true, inRange: true })).toBe("locked (Rogue's Felhunter)");
  });
});

describe("meleeKickReachYd (reliability round 3 W1a, 6954)", () => {
  it("a kicker who could not run at all reaches only the kick's own range + hitbox slack, not the 8 yd run envelope", () => {
    expect(meleeKickReachYd(0, 5, 5)).toBe(7);
    expect(meleeKickReachYd(0, 5, 5)).toBeLessThan(KICK_MELEE_BASE_YD);
  });

  it("a kicker who could run keeps the envelope, capped, plus range talents", () => {
    expect(meleeKickReachYd(1, 5, 5)).toBe(KICK_MELEE_BASE_YD + 7);
    expect(meleeKickReachYd(10, 5, 5)).toBe(KICK_MELEE_REACH_YD);
    expect(meleeKickReachYd(10, 10, 5)).toBe(KICK_MELEE_REACH_YD + 5);
  });
});

describe("the chance must come before the heal landed", () => {
  it("feasible on the nominal cast but not reachable before the actual landing → no accusation, no team call-out", () => {
    const late = friend({ reachableBeforeLanding: false });
    expect(isOwnerMissedKick(point({ friends: [late] }), owner.id)).toBe(false);
  });
});

describe("owner card: othersFeasible needs the landing predicate too (codex review)", () => {
  it("a teammate feasible on the nominal cast but not before the landing is not named", () => {
    const late = friend({ id: "P2", name: "Mate", reachableBeforeLanding: false });
    const ev = kickPriorityMissedEvents([point({ friends: [friend(), late] })], owner, probes);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.facts.othersFeasible).toBe("none");
  });
});

describe("the detector's span, the kick's range and reach, how long it had been back (triage kick-priority F-P1 / F-P3 / F-P5)", () => {
  it("owner form: windowFrom / windowTo on the render grid, kickRangeYd, reachYd for a melee kick, kickReadyForS", () => {
    const f = kickPriorityMissedEvents([point({ windowFromS: 187.95, windowToS: 360.4 })], owner, probes)[0]!.facts;
    expect(f).toMatchObject({ windowFrom: "3:07", windowTo: "6:00", kickRangeYd: "5", reachYd: "12", kickReadyForS: "20.4" });
  });
  it("a ranged kick has no reachYd; a never-used kick has no kickReadyForS", () => {
    const f = kickPriorityMissedEvents(
      [point({ friends: [friend({ kickSpellName: "Counter Shot", rangeYd: 40, reachYd: null, kickReadyForS: null, neverObserved: true })] })],
      owner,
      probes,
    )[0]!.facts;
    expect(f.kickRangeYd).toBe("40");
    expect(f.kickNeverUsed).toBe("yes");
    expect("reachYd" in f).toBe(false);
    expect("kickReadyForS" in f).toBe(false);
  });
  it("no fact value carries the facts separator", () => {
    const f = kickPriorityMissedEvents([point()], owner, probes)[0]!.facts;
    for (const v of Object.values(f)) expect(v).not.toContain(", ");
  });
  it("team form carries the same span", () => {
    const mate = friend({ id: "P2", name: "Mage2", distanceYd: 31 });
    const f = kickPriorityTeamEvents([point({ windowFromS: 107.46, windowToS: 171.25, friends: [friend({ cdRemainingS: 6, feasible: false }), mate] })], owner, probes)[0]!.facts;
    expect(f).toMatchObject({ windowFrom: "1:47", windowTo: "2:51" });
  });
});

describe("team form: a rooted melee kicker (triage kick-priority F-P2)", () => {
  const mate = friend({ id: "P2", name: "Mage2", distanceYd: 31 });
  const why = (over: Partial<KickPriorityFriend>) =>
    kickPriorityTeamEvents([point({ friends: [friend({ feasible: false, ...over }), mate] })], owner, probes)[0]!.facts.ownerWhy;
  it("ready, castable, rooted for the whole cast → named as rooted, with the distance", () => {
    expect(why({ inRange: false, rootedThroughCast: true, distanceYd: 8.41 })).toBe("rooted through the cast (8 yd)");
  });
  it("out of range without the root stays out of range; cooldown and lock outrank the root", () => {
    expect(why({ inRange: false, distanceYd: 20 })).toBe("out of range (20 yd)");
    expect(why({ inRange: false, rootedThroughCast: true, cdRemainingS: 6 })).toBe("on cooldown (6s)");
    expect(why({ inRange: false, rootedThroughCast: true, locked: true })).toBe("locked");
  });
  it("a rooted owner whose range is unknown is not relabelled", () => {
    expect(why({ inRange: null, rootedThroughCast: true })).toBe("unknown");
  });
});


describe("healCasts: a healK that sums several casts says so (triage kick-priority F-P4)", () => {
  const ok = (spellId: string, timestamp: number) => ({ spellId, logLine: { timestamp } });
  it("healCastsPaired counts the hardcast plus same-spell successes inside the heal pairing window after it", () => {
    // b711d4ac's shape: the hardcast finishes at 245.700, an instant cast of the same heal at 246.025
    expect(healCastsPaired([ok("2061", 245_700), ok("2061", 246_025)], "2061", 245_700)).toBe(2);
    // the edge is inclusive at +500 ms, exclusive at the hardcast's own success
    expect(healCastsPaired([ok("2061", 245_700), ok("2061", 246_200)], "2061", 245_700)).toBe(2);
    expect(healCastsPaired([ok("2061", 245_700), ok("2061", 246_201)], "2061", 245_700)).toBe(1);
    // another spell, or an earlier cast of this one, is not part of the sum
    expect(healCastsPaired([ok("2061", 245_000), ok("2060", 245_900)], "2061", 245_700)).toBe(1);
  });
  it("absent at one cast, present from two — owner form and team form", () => {
    const one = kickPriorityMissedEvents([point()], owner, probes)[0]!.facts;
    expect("healCasts" in one).toBe(false);
    const two = kickPriorityMissedEvents([point({ healCasts: 2, healAmount: 292_000 })], owner, probes)[0]!.facts;
    expect(two).toMatchObject({ healK: "292", healCasts: "2" });
    const mate = friend({ id: "P2", name: "Mage2", distanceYd: 31 });
    const friends = [friend({ cdRemainingS: 6, feasible: false }), mate];
    expect("healCasts" in kickPriorityTeamEvents([point({ friends })], owner, probes)[0]!.facts).toBe(false);
    expect(kickPriorityTeamEvents([point({ friends, healCasts: 3 })], owner, probes)[0]!.facts.healCasts).toBe("3");
  });
  it("both legends say what the count means", () => {
    const mate = friend({ id: "P2", name: "Mage2", distanceYd: 31 });
    const missed = kickPriorityMissedEvents([point({ healCasts: 2 })], owner, probes);
    const team = kickPriorityTeamEvents([point({ friends: [friend({ cdRemainingS: 6, feasible: false }), mate], healCasts: 2 })], owner, probes);
    const legend = (evts: typeof missed, type: string) =>
      buildFindingsPrompt(evts, "", "Outlaw Rogue").split("\n").find((l) => l.startsWith(`- "${type}"`)) ?? "";
    expect(legend(missed, "kick-priority-missed")).toContain("when facts.healCasts is present, that many casts of facts.heal finished together");
    // the heal can have gone to another unit (healK 0): the sum is then the amount inside healedWhom
    expect(legend(missed, "kick-priority-missed")).toContain("facts.healK or the one inside facts.healedWhom when the heal went to another unit, is their sum");
    const elsewhere = kickPriorityMissedEvents([point({ healCasts: 2, healAmount: 0, healOtherName: "Warrior", healOtherAmount: 610_000 })], owner, probes)[0]!.facts;
    expect(elsewhere).toMatchObject({ healK: "0", healCasts: "2", healedWhom: "Warrior (610k)" });
    // I06: the team legend states it itself — a prompt with no
    // kick-priority-missed row has no such legend to be sent to
    expect(legend(team, "kick-priority-team")).toContain(
      "when facts.healCasts is present, that many casts of facts.heal finished together",
    );
    expect(legend(team, "kick-priority-team")).not.toContain("kick-priority-missed");
  });
});

describe("kick-priority factParts render to the facts (GH #229, T383)", () => {
  it("ownerWhy and teammates of the team form, othersFeasible of the owner form", () => {
    const mate = friend({ id: "P2", name: "Mage2", kickSpellName: "Counterspell", distanceYd: 12 });
    const petMate = friend({ id: "P3", name: "Lock3", kickSpellName: "Spell Lock", kickerPet: "Felhunter", distanceYd: 19 });
    const team = [
      friend({ cdRemainingS: 6, feasible: false }),
      friend({ locked: true, feasible: false, kickerPet: "Felhunter" }),
      friend({ inRange: false, feasible: false, distanceYd: 31 }),
      friend({ inRange: false, feasible: false, rootedThroughCast: true, distanceYd: 8 }),
    ].flatMap((me, i) =>
      kickPriorityTeamEvents([point({ castStartS: 100 + i * 20, friends: [me, mate, petMate] })], owner, probes),
    );
    expect(team.map((e) => e.facts.ownerWhy)).toEqual([
      "on cooldown (6s)",
      "locked (Rogue's Felhunter)",
      "out of range (31 yd)",
      "rooted through the cast (8 yd)",
    ]);
    expect(team[0]!.facts.teammates).toBe("Mage2 12 yd; Lock3's Felhunter 19 yd");
    const missed = kickPriorityMissedEvents([point({ friends: [friend(), mate, petMate] })], owner, probes);
    expect(missed[0]!.facts.othersFeasible).toBe("Mage2; Lock3");
    expect(expectFactPartsRenderFacts([...team, ...missed])).toEqual([
      "kick-priority-missed.othersFeasible",
      "kick-priority-team.ownerWhy",
      "kick-priority-team.teammates",
    ]);
    // "none" is no phrase: no part
    const alone = kickPriorityMissedEvents([point()], owner, probes);
    expect(alone[0]!.facts.othersFeasible).toBe("none");
    expect(alone[0]!.factParts).toBeUndefined();
  });

  it("a pet's missed kick names its kicker through a part, alone or with others (codex T383-1 #1)", () => {
    const pet = friend({ kickSpellId: "19647", kickSpellName: "Spell Lock", kickerPet: "Felhunter", distanceYd: 19 });
    const mate = friend({ id: "P2", name: "Mage2", kickSpellName: "Counterspell", distanceYd: 12 });
    const alone = kickPriorityMissedEvents([point({ friends: [pet] })], owner, probes);
    const withMate = kickPriorityMissedEvents([point({ friends: [pet, mate] })], owner, probes);
    expect(alone[0]!.facts.kicker).toBe("Rogue's Felhunter");
    expect(alone[0]!.factParts).toEqual({ kicker: { kind: "pet", params: { owner: "Rogue", pet: "Felhunter" } } });
    expect(expectFactPartsRenderFacts([...alone, ...withMate])).toEqual([
      "kick-priority-missed.kicker",
      "kick-priority-missed.othersFeasible",
    ]);
  });
});
