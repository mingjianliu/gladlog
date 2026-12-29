/**
 * Advice repair 03 (C7b): kick-eaten's cast-control counts are round-wide —
 * the first kick of a round carried `baitedKicks=5` for five baits that all
 * came later, and the legend said a kick had "already" gone out into a
 * stopped cast (a2c9a089 r0: the kick at 29.4 s listed baits at 172.7,
 * 284.5 and 299.2 s). The row now also says how many had happened before
 * this kick, and the legend keeps "already" for those.
 */
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { CHAIN_LEGENDS } from "../src/analysis/buildFindingsPrompt";
import { castCancelFacts } from "../src/analysis/candidateFindings";
import type { OwnerCastCancels } from "../src/utils/castCancels";
import { ownerCastCancels } from "../src/utils/castCancels";
import { isPetCommandKickId } from "../src/utils/enemyInterrupts";
import type { RawStreams } from "../src/utils/rawStreams";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const cancel = (cancelS: number, over: object = {}) => ({
  spellId: "116858",
  spellName: "Chaos Bolt",
  startS: cancelS - 1,
  cancelS,
  progressPct: 50,
  ...over,
});
const bait = (atSeconds: number, kickerId = "k1") => ({
  atSeconds,
  kickerId,
  kickerName: "Kicker",
  kickSpellId: "57994",
  kickSpellName: "Wind Shear",
});
const round = {
  cancels: [cancel(20), cancel(100), cancel(172.7), cancel(284.5)],
  baitedKicks: [bait(172.7), bait(228.2, "pet"), bait(284.5)],
} as unknown as OwnerCastCancels;
const kick = (atSeconds: number) => ({
  sourceName: "Kicker",
  sourceId: "k1",
  atSeconds,
});

describe("kick-eaten:整回合的停读条/骗断计数旁写明本次被断之前有几次", () => {
  it("回合第一次被断:之前 1 次停读条、0 次骗断,整回合数字不变", () => {
    expect(castCancelFacts(round, kick(29.4))).toMatchObject({
      yourCancels: "4",
      baitedKicks: "3",
      cancelsBeforeThisKick: "1",
      baitedBeforeThisKick: "0",
      baitedThisKickerT: "172.7 + 284.5",
    });
  });

  it("回合后段被断:之前的都计入,同一刻的不算之前", () => {
    expect(castCancelFacts(round, kick(284.5))).toMatchObject({
      cancelsBeforeThisKick: "3",
      baitedBeforeThisKick: "2",
    });
    expect(castCancelFacts(round, kick(300))).toMatchObject({
      cancelsBeforeThisKick: "4",
      baitedBeforeThisKick: "3",
    });
  });

  it("没有记录行的停读条:最晚可能时刻早于本次被断才算之前", () => {
    // the bar begun 28 s and replaced at 30 s: the stop happened somewhere
    // in between — a kick at 29 s cannot call it earlier
    const c = {
      cancels: [cancel(30, { startS: 28, unlogged: true })],
      baitedKicks: [],
    } as unknown as OwnerCastCancels;
    expect(castCancelFacts(c, kick(29)).cancelsBeforeThisKick).toBe("0");
    expect(castCancelFacts(c, kick(30)).cancelsBeforeThisKick).toBe("0");
    expect(castCancelFacts(c, kick(30.5)).cancelsBeforeThisKick).toBe("1");
  });

  it("宠物的断按宠物执行的时刻算:命令在前、执行在后的不算之前", () => {
    const c = {
      cancels: [cancel(28.6)],
      baitedKicks: [{ ...bait(28.7, "pet"), executedAtSeconds: 29.15 }],
    } as unknown as OwnerCastCancels;
    expect(castCancelFacts(c, kick(29)).baitedBeforeThisKick).toBe("0");
    expect(castCancelFacts(c, kick(29.2)).baitedBeforeThisKick).toBe("1");
  });

  it("整回合为 0 时不加之前的计数", () => {
    const c = { cancels: [], baitedKicks: [] } as unknown as OwnerCastCancels;
    const f = castCancelFacts(c, kick(29));
    expect(f).toEqual({ yourCancels: "0", baitedKicks: "0" });
  });

  it("没有被断时刻(手工构造的行)不加之前的计数", () => {
    const f = castCancelFacts(round, { sourceName: "Kicker", sourceId: "k1" });
    expect(f.cancelsBeforeThisKick).toBeUndefined();
    expect(f.baitedBeforeThisKick).toBeUndefined();
  });

  it("图例:already 只给之前的计数,整回合计数写明含本次之后", () => {
    const legend = CHAIN_LEGENDS["kick-eaten"]!;
    expect(legend).not.toContain(
      "a kick already went out into one of the player's stopped casts this round",
    );
    expect(legend).toContain("facts.cancelsBeforeThisKick");
    expect(legend).toContain("facts.baitedBeforeThisKick");
    expect(legend).toContain("before or after this kick");
  });
});

// The ledger's side of the pet case: the owner's command row is the kick's
// press (`atSeconds`), the pet's own row is when it went out.
describe("骗断台账:命令宠物打断时同时记下宠物执行的时刻", () => {
  const T0 = 1_000_000;
  const at = (sec: number) => T0 + sec * 1000;
  const COMMAND = "119910"; // Command Demon: Spell Lock
  const owner = makeUnit("p1", {
    name: "Me",
    reaction: CombatUnitReaction.Friendly,
    info: {},
    castStartEvents: [
      {
        ...makeSpellCastEvent("118", at(27.5), "e2", "Sham", "p1", "Me"),
        logLine: {
          event: LogEvent.SPELL_CAST_START,
          timestamp: at(27.5),
          parameters: [],
        },
      },
    ],
  });
  const warlock = makeUnit("e1", {
    name: "Lock",
    reaction: CombatUnitReaction.Hostile,
    info: {},
    spellCastEvents: [
      makeSpellCastEvent(COMMAND, at(28.7), "p1", "Me", "e1", "Lock"),
    ],
  });
  const pet = makeUnit("pet1", {
    name: "Khuugrom",
    reaction: CombatUnitReaction.Hostile,
    ownerId: "e1",
    spellCastEvents: [
      makeSpellCastEvent("19647", at(29.15), "p1", "Me", "pet1", "Khuugrom"),
    ],
  });
  const streams: RawStreams = {
    available: true,
    manaSamples: [],
    castFailed: [
      {
        tSeconds: 28.6,
        unitGuid: "p1",
        spellId: 118,
        spellName: "Polymorph",
        reason: "Interrupted",
      },
    ],
  };

  it("命令 28.7 秒、宠物 29.15 秒执行:29.0 秒被别人断时这次骗断不算之前", () => {
    expect(isPetCommandKickId(COMMAND)).toBe(true);
    const ledger = ownerCastCancels({
      owner,
      friends: [owner],
      enemies: [warlock],

      combat: {
        startTime: T0,
        endTime: at(120),
        units: { p1: owner, e1: warlock, pet1: pet },
      } as never,
      rawStreams: streams,
    })!;
    expect(
      ledger.baitedKicks.map((b) => [b.atSeconds, b.executedAtSeconds]),
    ).toEqual([[28.7, 29.15]]);
    const shaman = { sourceName: "Sham", sourceId: "e2" };
    expect(
      castCancelFacts(ledger, { ...shaman, atSeconds: 29 })
        .baitedBeforeThisKick,
    ).toBe("0");
    expect(
      castCancelFacts(ledger, { ...shaman, atSeconds: 29.2 })
        .baitedBeforeThisKick,
    ).toBe("1");
  });

  it("术士自己按的法术封锁(不是命令宠物)旁边有宠物的行:不带执行时刻,按自己那一刻算", () => {
    const OWN = "132409"; // the warlock's own Spell Lock (pet sacrificed)
    expect(isPetCommandKickId(OWN)).toBe(false);
    const lock = makeUnit("e1", {
      name: "Lock",
      reaction: CombatUnitReaction.Hostile,
      info: {},
      spellCastEvents: [
        makeSpellCastEvent(OWN, at(28.7), "p1", "Me", "e1", "Lock"),
      ],
    });
    const otherPet = makeUnit("pet1", {
      name: "Khuugrom",
      reaction: CombatUnitReaction.Hostile,
      ownerId: "e1",
      spellCastEvents: [
        makeSpellCastEvent(
          "19647",
          at(29.15),
          "p9",
          "Other",
          "pet1",
          "Khuugrom",
        ),
      ],
    });
    const ledger = ownerCastCancels({
      owner,
      friends: [owner],
      enemies: [lock],
      combat: {
        startTime: T0,
        endTime: at(120),
        units: { p1: owner, e1: lock, pet1: otherPet },
      } as never,
      rawStreams: streams,
    })!;
    expect(
      ledger.baitedKicks.map((b) => [b.atSeconds, b.executedAtSeconds]),
    ).toEqual([[28.7, undefined]]);
    expect(
      castCancelFacts(ledger, {
        sourceName: "Sham",
        sourceId: "e2",
        atSeconds: 29,
      }).baitedBeforeThisKick,
    ).toBe("1");
  });
});
