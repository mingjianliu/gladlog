/**
 * The reproductions of the stage-3 review (2026-12-31): what a card still says
 * once a button nothing proves is off it, and the readings that decide a card
 * without being on it. One block per finding.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { applyUnknownPolicy } from "@gladlog/analysis/src/analysis/accusedButtons";
import { missedCleanseEvents } from "@gladlog/analysis/src/analysis/candidateFindings";
import { missedSyncWindowEvents } from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import {
  registerStackProvider,
  type StackAnswer,
  stackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { makeAuraEvent } from "../../analysis/test/ported/testHelpers";
import {
  entryOf,
  FOE,
  HERO,
  MATE,
  round,
  START,
} from "../../analysis/test/support/stackRounds";
import { policyViolations } from "../src/actionStack/policyMenus";

let restore: (() => void)[] = [];
beforeAll(() => ensureAnalysisData());
afterEach(() => {
  for (const undo of restore) undo();
  restore = [];
});

type Force = (
  spellId: string,
  unitId: string,
  ms: number,
) => StackAnswer["state"] | undefined;
/** The stack with these answers in place of its own; what `force` leaves out
 * it has no word on. */
function forced(force: Force, unknown: "accuse" | "demote" | "drop") {
  const real = stackProvider();
  const asked: string[] = [];
  registerStackProvider({
    ...real,
    cooldown: (_r, unitId, id, ms) => {
      asked.push(id);
      const state = force(id, unitId, ms);
      return state && { state, code: "forced" };
    },
  });
  const back = setActionStack("A", { unknown });
  restore.push(() => {
    back();
    registerStackProvider(real);
  });
  return asked;
}
/** one reader's cards under the three policies, and what the ruler says */
function underAll(
  force: Force,
  read: () => CandidateEvent[],
  combat?: AtomicArenaCombat,
) {
  const under = (unknown: "accuse" | "demote" | "drop") => {
    forced(force, unknown);
    try {
      return applyUnknownPolicy(read());
    } finally {
      restore.pop()!();
    }
  };
  const [accuse, demote, drop] = [under("accuse"), under("demote"), under("drop")];
  return {
    accuse,
    demote,
    drop,
    violations: policyViolations(accuse, demote, drop, {
      ownerId: HERO,
      nameOf: (id) => combat?.units[id]?.name,
    }).violations,
  };
}

const aura = (id: string, event: string, s: number) => ({
  spellId: "1291791",
  spellName: "Drink",
  srcUnitId: id,
  destUnitId: id,
  timestamp: START + s * 1000,
  logLine: { event, timestamp: START + s * 1000 },
});
const drinking = (id: string, fromS: number, toS: number) => [
  aura(id, LogEvent.SPELL_AURA_APPLIED, fromS),
  aura(id, LogEvent.SPELL_AURA_REMOVED, toS),
];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const unit = (id: string, spec: string, cls: number, auras: unknown[] = []): any => ({
  id,
  name: `${id}-R-US`,
  spec,
  class: cls,
  reaction: CombatUnitReaction.Friendly,
  info: { specId: spec },
  castStartEvents: [],
  spellCastEvents: [],
  auraEvents: auras,
  deathRecords: [],
});

describe("P1-1 漏驱散:撤掉一位驱散者,他当时在忙什么也跟着走", () => {
  const owner = unit("O", CombatUnitSpec.Warrior_Arms, CombatUnitClass.Warrior);
  const priest = (auras: unknown[]) =>
    unit("P", CombatUnitSpec.Priest_Discipline, CombatUnitClass.Priest, auras);
  const paladin = (auras: unknown[]) =>
    unit("F", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, auras);
  const cleanse = (
    friends: unknown[],
    more: { freedomUnproven?: string[]; outOfReachIds?: string[] },
  ) =>
    underAll(
      () => undefined,
      () =>
        missedCleanseEvents(
          [
            {
              timeSeconds: 10,
              durationSeconds: 4,
              targetName: "O-R-US",
              spellName: "Polymorph",
              spellId: "118",
              priority: "Critical",
              postCcDamage: 10_000,
              cleanseWasOnCD: false,
              dispellersLockedOut: false,
              losReachable: true,
              drChainRisk: false,
              dispelType: "Magic",
              ...more,
            } as never,
          ],
          owner,
          friends as never,
          false,
          { enemyIds: new Set<string>(), matchStartMs: START },
        ),
    );

  it("撤掉的是最不忙的那位:留下的写留下那位自己的", () => {
    const friends = [
      owner,
      priest(drinking("P", 9, 20)),
      paladin(drinking("F", 12, 30)),
    ];
    const { accuse, drop, violations } = cleanse(friends, {
      freedomUnproven: ["F"],
    });
    expect(accuse[0]!.facts).toMatchObject({
      dispellerCastingS: "2.0",
      dispellerCastingPreCommitted: "no",
    });
    expect(drop[0]!.accused!.map((b) => b.holderId)).toEqual(["P"]);
    expect(drop[0]!.facts).toMatchObject({
      dispellerCastingS: "4.0",
      dispellerCastingPreCommitted: "yes",
    });
    expect(violations).toEqual([]);
  });
  it("撤掉的不是他:一字不动;两张卡上都不带内部的键", () => {
    const friends = [
      owner,
      priest(drinking("P", 9, 20)),
      paladin(drinking("F", 12, 30)),
    ];
    const { accuse, drop, violations } = cleanse(friends, {
      freedomUnproven: ["P"],
    });
    expect(drop[0]!.facts).toEqual({
      ...accuse[0]!.facts,
      eligibleDispellers: "Holy Paladin",
    });
    for (const c of [...accuse, ...drop])
      expect(Object.getOwnPropertySymbols(c)).toEqual([]);
    expect(violations).toEqual([]);
  });
  it("留下的那位自己够不到:整张撤", () => {
    const friends = [owner, priest([]), paladin([])];
    const both = { freedomUnproven: ["F"], outOfReachIds: ["P"] };
    const { accuse, drop, violations } = cleanse(friends, both);
    expect(accuse).toHaveLength(1);
    expect(drop).toEqual([]);
    expect(violations).toEqual([]);
    expect(cleanse(friends, { outOfReachIds: ["P"] }).drop).toHaveLength(1);
  });
});

const INFUSION = "10060";
const priestOf = {
  spec: CombatUnitSpec.Priest_Shadow,
  class: CombatUnitClass.Priest,
  info: { teamId: "0", talents: [{ id1: 82665, id2: 103808, count: 1 }] },
};
const stun = (event: LogEvent, s: number, on: string) =>
  makeAuraEvent(event, "853", START + s * 1000, FOE, on, "DEBUFF");

describe("P1-2 漏配合:撤掉一个按钮之后", () => {
  const sync = (combat: AtomicArenaCombat, bracket: string) => () =>
    missedSyncWindowEvents(
      [
        {
          fromSeconds: 40,
          toSeconds: 44,
          spellName: "Fear",
          spellId: "5782",
          healerName: "H1",
          casterName: "Someone",
        },
      ] as never,
      [HERO, MATE].map((who) => ({
        ...entryOf(combat, INFUSION, who),
        owner: combat.units[who]!,
        ownerEnemyIds: new Set([FOE]),
        matchStartMs: combat.startTime,
        roundUnits: Object.values(combat.units),
      })) as never,
      {
        enemyMinHpPctAt: () => 50,
        enemyDeathS: [],
        ownerId: HERO,
        ownerName: combat.units[HERO]!.name,
        ref: {
          cellKey: bracket,
          nEntered: 174,
          killEnteredPct: 18,
          nUnentered: 174,
          killUnenteredPct: 8,
        },
      } as never,
    );
  const unknownOf = (who: string): Force => (id, unitId) =>
    id === INFUSION && unitId === who ? "unknown" : undefined;

  it("单排里本人那个不明:剩队友一个,整张撤;固定队留着", () => {
    const combat = round(priestOf, { mate: priestOf });
    for (const [bracket, left] of [
      ["Rated Solo Shuffle", 0],
      ["3v3", 1],
    ] as const) {
      const { accuse, demote, drop, violations } = underAll(
        unknownOf(HERO),
        sync(combat, bracket),
        combat,
      );
      expect(accuse).toHaveLength(1);
      expect(demote[0]!.unverified).toEqual({ buttons: ["Power Infusion"] });
      expect(drop).toHaveLength(left);
      expect(violations).toEqual([]);
    }
    expect(
      underAll(unknownOf(MATE), sync(combat, "Rated Solo Shuffle"), combat).drop,
    ).toHaveLength(1);
  });
  it("两个人同一个技能:撤掉的那个被晕的几秒不留给另一个", () => {
    const combat = round(
      {
        ...priestOf,
        auraEvents: [
          stun(LogEvent.SPELL_AURA_APPLIED, 40.5, HERO),
          stun(LogEvent.SPELL_AURA_REMOVED, 41, HERO),
        ],
      },
      { mate: priestOf },
    );
    combat.units[FOE]!.reaction = CombatUnitReaction.Hostile;
    const read = sync(combat, "3v3");
    const mine = underAll(unknownOf(HERO), read, combat);
    expect(mine.accuse[0]!.facts.holderCc).toContain("Power Infusion");
    expect(mine.drop).toHaveLength(1);
    expect(mine.drop[0]!.facts.holderCc).toBeUndefined();
    expect(mine.violations).toEqual([]);
    const his = underAll(unknownOf(MATE), read, combat);
    expect(his.drop[0]!.facts.holderCc).toBe(his.accuse[0]!.facts.holderCc);
  });
});
