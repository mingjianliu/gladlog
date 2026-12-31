/**
 * The reproductions of the stage-3 review (2026-12-31): what a card still says
 * once a button nothing proves is off it, and the readings that decide a card
 * without being on it. One block per finding.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { applyUnknownPolicy } from "@gladlog/analysis/src/analysis/accusedButtons";
import {
  extractCandidateFindings,
  kickEatenEvents,
  missedCleanseEvents,
  missedPurgeEvents,
  positionMistakeEvents,
} from "@gladlog/analysis/src/analysis/candidateFindings";
import {
  backlashDispelDecisionPoints,
  backlashDispelEvents,
} from "@gladlog/analysis/src/analysis/candidates/backlashDispel";
import { missedSyncWindowEvents } from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";
import {
  kickPriorityDecisionPoints,
  kickPriorityMissedEvents,
  kickPriorityTeamEvents,
} from "@gladlog/analysis/src/analysis/candidates/kickPriority";
import { kickPressureFor } from "@gladlog/analysis/src/analysis/kickPressure";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { annotateMissedPurgesWithKillWindows } from "@gladlog/analysis/src/utils/dispelAnalysis";
import {
  analyzeKillWindowTargetSelection,
} from "@gladlog/analysis/src/utils/killWindowTargetSelection";
import { computeOffensiveWindowsUncached } from "@gladlog/analysis/src/utils/offensiveWindows";
import { computeOwnerPositionEvents } from "@gladlog/analysis/src/utils/positionAnalysis";
import {
  attachStackRound,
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

import {
  makeAdvancedAction,
  makeAuraEvent,
  makeDispelAction,
  makeSpellCastEvent,
} from "../../analysis/test/ported/testHelpers";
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
      return (
        state && {
          state,
          code: "forced",
          ...(state === "down" && { readyMs: ms + 10_000 }),
        }
      );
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
    // a round is bound while the stack is on: a reader handed a unit and no
    // round asks the ledger otherwise
    if (combat) attachStackRound(combat, undefined);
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

const placed = (id: string, x: number, y: number, hpPct = 100, toS = 120) =>
  Array.from({ length: toS + 1 }, (_, s) => ({
    ...makeAdvancedAction(START + s * 1000, x, y, 100, hpPct),
    advancedActorId: id,
  }));
const press = (id: string, s: number, src = HERO, dest = src) =>
  makeSpellCastEvent(id, START + s * 1000, dest, dest, src, src);

describe("P1-3 该压没压:进攻技能在手里问新栈", () => {
  const FURY = "20572";
  const push = (combat: AtomicArenaCombat) => () =>
    positionMistakeEvents(
      computeOwnerPositionEvents({
        owner: combat.units[HERO]!,
        enemies: [combat.units[FOE]!],
        combat,
        burstWindows: [],
        ownerCooldowns: [
          { ...entryOf(combat, FURY), tag: "Offensive", availableWindows: [{ fromSeconds: 0, toSeconds: 60, durationSeconds: 60 }] },
        ] as never,
        isHealer: false,
        ownerIsMelee: true,
      } as never),
      combat.units[HERO]!,
    );
  const far = () => {
    const combat = round({ ...priestOf, advancedActions: placed(HERO, 0, 0) as never });
    Object.assign(combat.units[FOE]!, { advancedActions: placed(FOE, 0, 40) });
    return combat;
  };
  const says = (state: StackAnswer["state"]): Force => (id) =>
    id === FURY ? state : undefined;

  it("没好:不开卡;不明:照旧开,点名是它,撤卡整张撤;好:三种都一样", () => {
    const combat = far();
    const down = underAll(says("down"), push(combat), combat);
    expect(down.accuse).toEqual([]);
    const open = underAll(says("unknown"), push(combat), combat);
    expect(open.accuse).toHaveLength(1);
    expect(open.accuse[0]!.facts.kind).toBe("missed-push");
    expect(open.demote[0]!.unverified).toEqual({ buttons: ["Blood Fury"] });
    expect(open.drop).toEqual([]);
    expect(open.violations).toEqual([]);
    const ready = underAll(says("ready"), push(combat), combat);
    expect(ready.drop).toEqual(ready.accuse);
    expect(ready.demote).toEqual(ready.accuse);
  });
});

/** An enemy druid whose Barkskin (pressed at 50 s) has faded, healed at 70 s
 * by the enemy priest beside our rogue. */
const BARK = "22812";
const FLASH = "2061";
const KICK_ID = "1766";
const healedDruid = (hero: Record<string, unknown> = {}) => {
  const healer = MATE;
  const started = makeSpellCastEvent(FLASH, START + 70_000, FOE, FOE, healer, healer);
  Object.assign(started.logLine, { event: LogEvent.SPELL_CAST_START });
  const combat = round(
    {
      spec: CombatUnitSpec.Rogue_Assassination,
      class: CombatUnitClass.Rogue,
      info: { teamId: "0", talents: [] },
      advancedActions: placed(HERO, 0, 0) as never,
      ...hero,
    },
    {
      endS: 120,
      mate: {
        spec: CombatUnitSpec.Priest_Holy,
        class: CombatUnitClass.Priest,
        reaction: CombatUnitReaction.Hostile,
        info: { teamId: "1", talents: [] },
        advancedActions: placed(MATE, 0, 3) as never,
        castStartEvents: [started],
        spellCastEvents: [press(FLASH, 71.5, healer, FOE)],
      },
    },
  );
  Object.assign(combat.units[FOE]!, {
    spec: CombatUnitSpec.Druid_Feral,
    class: CombatUnitClass.Druid,
    info: { teamId: "1", talents: [] },
    advancedActions: placed(FOE, 0, 5, 40),
    spellCastEvents: [press(BARK, 50, FOE)],
  });
  return combat;
};
const REF = { nCompleted: 9, nInterrupted: 9, deathCompletedPct: 10, deathInterruptedPct: 30 };
const kicksOn = (combat: AtomicArenaCombat, friends: string[]) =>
  kickPriorityDecisionPoints(
    friends.map((id) => combat.units[id]),
    Object.values(combat.units).filter((u) => !friends.includes(u.id)),
    combat as never,
  );

describe("P1-4 易伤窗:「目标防御用光」问新栈", () => {
  const read = (combat: AtomicArenaCombat) => () =>
    kickPriorityMissedEvents(kicksOn(combat, [HERO]), { id: HERO, name: "H" }, { lookup: () => REF });
  const wall = (state: StackAnswer["state"]): Force => (id, unitId) =>
    id === KICK_ID ? "ready" : id === BARK && unitId === FOE ? state : undefined;

  it("树皮术没好:开卡;好了:没有窗;不明:照旧开,点名是它,撤卡整张撤", () => {
    const combat = healedDruid();
    const down = underAll(wall("down"), read(combat), combat);
    expect(down.accuse).toHaveLength(1);
    expect(down.drop).toEqual(down.accuse);
    expect(underAll(wall("ready"), read(combat), combat).accuse).toEqual([]);
    const open = underAll(wall("unknown"), read(combat), combat);
    expect(open.accuse).toHaveLength(1);
    expect(open.demote[0]!.unverified).toEqual({ buttons: ["Barkskin"] });
    expect(open.drop).toEqual([]);
    expect(open.violations).toEqual([]);
  });

  it("窗口自己说得出靠哪个技能没好,关栈时没有这一项", () => {
    const combat = healedDruid();
    const windows = () =>
      computeOffensiveWindowsUncached(
        [combat.units[FOE]!, combat.units[MATE]!],
        [combat.units[HERO]!],
        combat,
      ).filter((w) => w.targetUnitId === FOE);
    expect(windows().every((w) => !("defensesDown" in w))).toBe(true);
    forced(wall("unknown"), "accuse");
    expect(
      windows().map((w) => w.defensesDown!.map((b) => [b.name, b.proven])),
    ).toEqual([[["Barkskin", false]]]);
  });

  it("漏驱增益:只靠击杀窗才算数的那条,随窗口的前提走", () => {
    const miss = (priority: string) => {
      const row = {
        timeSeconds: 10,
        durationSeconds: 5,
        enemyName: "F",
        spellName: "Buff",
        spellId: "1",
        priority,
        purgeWasOnCD: false,
        heldBy: [{ holderId: HERO, spellId: "528", name: "Dispel Magic", proven: true }],
      };
      annotateMissedPurgesWithKillWindows([row as never], [
        { fromSeconds: 5, toSeconds: 20, defensesDown: [{ holderId: FOE, spellId: BARK, name: "Barkskin", atS: 5, proven: false, premise: true }] },
      ]);
      return () => missedPurgeEvents([row as never]);
    };
    expect(underAll(() => undefined, miss("Medium")).drop).toEqual([]);
    expect(underAll(() => undefined, miss("High")).drop).toHaveLength(1);
  });
});

describe("P1-5 反过来说的「没好」:未证时不许印", () => {
  const debuff = (event: string, id: string, s: number) =>
    makeAuraEvent(event as never, id, START + s * 1000, FOE, MATE, "DEBUFF");
  /** purify takes Vampiric Touch off at 20 s; a Howl of Terror lands at 22 s */
  const backlash = () =>
    round(
      {
        spec: CombatUnitSpec.Priest_Holy,
        class: CombatUnitClass.Priest,
        info: { teamId: "0", talents: [{ id1: 109890, id2: 136157, count: 1 }] },
        spellCastEvents: [press("32375", 10), press("527", 20, HERO, MATE)],
        // Sin and Punishment: the backlash landed
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "87204", START + 20_010, FOE, HERO, "DEBUFF"),
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "87204", START + 21_000, FOE, HERO, "DEBUFF"),
        ],
        actionOut: [
          makeDispelAction(
            START + 20_000,
            HERO,
            MATE,
            "527",
            "34914",
            "Vampiric Touch",
            MATE,
            HERO,
          ),
        ],
      },
      {
        mate: {
          advancedActions: placed(MATE, 0, 3, 95) as never,
          auraEvents: [
            debuff(LogEvent.SPELL_AURA_APPLIED, "34914", 15),
            debuff(LogEvent.SPELL_AURA_REMOVED, "34914", 20),
            debuff(LogEvent.SPELL_AURA_APPLIED, "5484", 22),
            debuff(LogEvent.SPELL_AURA_REMOVED, "5484", 25),
          ],
        },
      },
    );
  it("误驱反噬:控制来时群驱没好要有证据,否则撤掉这一段,卡留着", () => {
    const combat = backlash();
    const read = () =>
      backlashDispelEvents(
        backlashDispelDecisionPoints(
          [combat.units[HERO], combat.units[MATE]],
          [combat.units[FOE]],
          combat as never,
        ),
        { id: HERO, name: "H" },
        { lookup: () => ({ n: 9, netK: -200, ccExposureS: 1 }) as never },
      );
    const mass = (state: StackAnswer["state"]): Force => (id) =>
      id === "32375" ? state : id === "527" ? "down" : undefined;
    const open = underAll(mass("unknown"), read, combat);
    expect(open.accuse[0]!.facts).toHaveProperty("cdCcBlockedS");
    expect(Object.keys(open.drop[0]!.facts).filter((k) => k.startsWith("cdCc"))).toEqual([]);
    expect(open.demote[0]).toMatchObject({
      unverified: { buttons: [], facts: expect.arrayContaining(["cdCcBlockedS"]) },
    });
    expect(open.demote[0]!.readiness).toBeUndefined();
    expect(open.violations).toEqual([]);
    const shut = underAll(mass("down"), read, combat);
    expect(shut.drop).toEqual(shut.accuse);
  });

  it("本人为什么断不了:冷却未证,说「不明」,不说「在转」", () => {
    const combat = healedDruid({ spellCastEvents: [press(KICK_ID, 65, HERO, FOE)] });
    Object.assign(combat.units, {
      ["Player-1-00000009"]: {
        ...combat.units[HERO]!,
        id: "Player-1-00000009",
        name: "Mate-R-US",
        spellCastEvents: [press(KICK_ID, 20, "Player-1-00000009", FOE)],
        advancedActions: placed("Player-1-00000009", 0, 1),
      },
    });
    const read = () =>
      kickPriorityTeamEvents(
        kicksOn(combat, [HERO, "Player-1-00000009"]),
        { id: HERO, name: "H" },
        { lookup: () => REF },
      );
    const mine = (state: StackAnswer["state"]): Force => (id, unitId) =>
      id === BARK ? "down" : id !== KICK_ID ? undefined : unitId === HERO ? state : "ready";
    const open = underAll(mine("unknown"), read, combat);
    expect(open.accuse[0]!.facts.ownerWhy).toMatch(/^on cooldown/);
    expect(open.drop[0]!.facts.ownerWhy).toBe("unknown");
    expect(open.demote[0]!.unverified).toEqual({ buttons: [], facts: ["ownerWhy"] });
    expect(open.violations).toEqual([]);
    const shut = underAll(mine("down"), read, combat);
    expect(shut.drop[0]!.facts.ownerWhy).toMatch(/^on cooldown/);
  });
});

describe("P1-6 该换目标:徽章和没按过的墙也是前提", () => {
  const RESOLVE = "104773";
  const TRINKET = "336126";
  const PAIN = "33206";
  const switchRound = () => {
    const hit = (s: number) => ({
      ...makeAdvancedAction(START + s * 1000, 0, 0),
      effectiveAmount: -90_000,
      amount: 90_000,
      srcUnitId: HERO,
      destUnitId: FOE,
      destUnitName: FOE,
      spellId: "85256",
      spellName: "Templar's Verdict",
    });
    const combat = round(
      {
        spec: CombatUnitSpec.Paladin_Retribution,
        class: CombatUnitClass.Paladin,
        info: { teamId: "0", talents: [] },
        spellCastEvents: [press("31884", 70)],
        damageOut: [71, 72, 73, 74, 75, 76].map(hit) as never,
      },
      {
        endS: 120,
        mate: {
          spec: CombatUnitSpec.Shaman_Elemental,
          class: CombatUnitClass.Shaman,
          reaction: CombatUnitReaction.Hostile,
          info: { teamId: "1", talents: [] },
          advancedActions: placed(MATE, 0, 3, 60) as never,
          spellCastEvents: [press(TRINKET, 1, MATE)],
        },
      },
    );
    Object.assign(combat.units[FOE]!, {
      spec: CombatUnitSpec.Warlock_Demonology,
      class: CombatUnitClass.Warlock,
      info: { teamId: "1", talents: [] },
      advancedActions: placed(FOE, 0, 5, 90),
      spellCastEvents: [press(TRINKET, 2, FOE)],
      auraEvents: [LogEvent.SPELL_AURA_APPLIED, LogEvent.SPELL_AURA_REMOVED].map(
        (event, i) => makeAuraEvent(event as never, PAIN, START + (69 + 25 * i) * 1000, "x", FOE, "BUFF"),
      ),
    });
    return combat;
  };
  const read = (combat: AtomicArenaCombat) => () =>
    extractCandidateFindings(combat as never, HERO).filter(
      (c) => c.type === "burst-into-mitigation",
    );
  const says = (resolve: StackAnswer["state"], trinket: StackAnswer["state"] = "down"): Force =>
    (id) => (id === RESOLVE ? resolve : id === TRINKET ? trinket : undefined);

  it("没按过的不灭决心:没好就不是「更硬」;不明是未证前提", () => {
    const combat = switchRound();
    const ready = underAll(says("ready"), read(combat), combat);
    expect(ready.accuse).toHaveLength(1);
    expect(ready.drop).toEqual(ready.accuse);
    expect(underAll(says("down"), read(combat), combat).accuse).toEqual([]);
    const open = underAll(says("unknown"), read(combat), combat);
    expect(open.demote[0]!.unverified!.buttons).toEqual(["Unending Resolve"]);
    expect(open.drop).toEqual([]);
  });
  it("两人的徽章都用掉了要有证据,否则撤", () => {
    const combat = switchRound();
    const open = underAll(says("ready", "unknown"), read(combat), combat);
    expect(open.accuse).toHaveLength(1);
    expect(open.drop).toEqual([]);
    expect(open.violations).toEqual([]);
  });
  it("P2-9 关栈时输出里没有新字段", () => {
    const combat = switchRound();
    const enemies = [combat.units[FOE]!, combat.units[MATE]!];
    const picks = () =>
      analyzeKillWindowTargetSelection(
        [{ targetUnitId: FOE, fromSeconds: 70, toSeconds: 76, durationSeconds: 6 }],
        enemies,
        combat,
      );
    expect(picks()[0]!.betterTargetExists).toBe(true);
    expect(picks()[0]).not.toHaveProperty("betterTargetId");
  });
});

describe("免检的几类卡里,印了「某按钮好了」的照样要交代", () => {
  const WINGS = "31884";
  const UA_LOCK = "853";
  it("读条被断:双方都平静、只因为我方爆发在手才列的,撤到没有就不列", () => {
    const wings = (id: string) => ({
      spec: CombatUnitSpec.Paladin_Retribution,
      class: CombatUnitClass.Paladin,
      info: { teamId: "0", talents: [] },
      advancedActions: placed(id, 0, 0) as never,
      spellCastEvents: [press(WINGS, 100, id)],
    });
    const combat = round(wings(HERO), { endS: 120, mate: wings(MATE) });
    Object.assign(combat.units[MATE]!, { name: "Mate-R-US" });
    const eaten = {
      atSeconds: 50,
      lockoutDurationSeconds: 3,
      kickSpellName: "Kick",
      interruptedSpellName: "Flash of Light",
      sourceName: "Rogue",
      postKick: "acted" as const,
      firstActionDelayS: 3.5,
      switchSpellName: null,
      switchDelayS: null,
      switchWasHardCast: null,
    };
    const read = () =>
      kickEatenEvents(
        [eaten as never],
        { id: HERO, name: "H" },
        undefined,
        undefined,
        kickPressureFor({
          combat,
          owner: combat.units[HERO]!,
          friends: [combat.units[HERO]!, combat.units[MATE]!],
          enemies: [combat.units[FOE]!],
        }),
      );
    const says = (mine: StackAnswer["state"], his: StackAnswer["state"]): Force =>
      (id, unitId) => (id !== WINGS ? undefined : unitId === HERO ? mine : his);
    const half = underAll(says("unknown", "ready"), read, combat);
    expect(half.accuse[0]!.facts.burstReady).toBe(
      "Avenging Wrath + Mate-R-US: Avenging Wrath",
    );
    expect(half.drop[0]!.facts.burstReady).toBe("Mate-R-US: Avenging Wrath");
    expect(half.violations).toEqual([]);
    const none = underAll(says("unknown", "unknown"), read, combat);
    expect(none.accuse).toHaveLength(1);
    expect(none.drop).toEqual([]);
    expect(none.violations).toEqual([]);
  });

  it("死亡铺垫:控制期间哪些技能能按,只留有证据的", () => {
    const at = (event: string, id: string, s: number) =>
      makeAuraEvent(event as never, id, START + s * 1000, FOE, HERO, "DEBUFF");
    const hurt = (s: number) => ({
      ...makeAdvancedAction(START + s * 1000, 0, 0, 100, 40),
      effectiveAmount: -40,
      amount: 40,
      srcUnitId: FOE,
      destUnitId: MATE,
    });
    const combat = round(
      {
        spec: CombatUnitSpec.Priest_Discipline,
        class: CombatUnitClass.Priest,
        info: { teamId: "0", talents: [{ id1: 82587, id2: 103713, count: 1 }], pvpTalents: [] },
        auraEvents: [
          at(LogEvent.SPELL_AURA_APPLIED, UA_LOCK, 40),
          at(LogEvent.SPELL_AURA_REMOVED, UA_LOCK, 46),
        ],
      },
      {
        mate: {
          damageIn: [41, 43, 45].map(hurt) as never,
          deathRecords: [{ timestamp: START + 46_000 }] as never,
        },
      },
    );
    const read = () =>
      extractCandidateFindings(combat as never, HERO).filter(
        (c) => c.type === "death-setup",
      );
    const says = (state: StackAnswer["state"]): Force => (id) =>
      id === "33206" ? state : undefined;
    const open = underAll(says("unknown"), read, combat);
    expect(open.accuse[0]!.facts.readyDuringControl).toContain("Pain Suppression");
    expect(open.drop[0]!.facts.readyDuringControl ?? "").not.toContain("Pain Suppression");
    expect(open.violations).toEqual([]);
    expect(underAll(says("ready"), read, combat).drop[0]!.facts.readyDuringControl).toContain(
      "Pain Suppression",
    );
  });
});

describe("尺子:旁边那句话", () => {
  const button = { holderId: HERO, spellId: "527", name: "Purify", atS: 22, proven: false };
  const card = (over: Partial<CandidateEvent> = {}): CandidateEvent => ({
    id: "b:1",
    type: "backlash-dispel",
    t: 20,
    unitNames: ["x"],
    facts: { t: "20", cdCcBlockedS: "3" },
    handClaims: [{ facts: ["cdCcBlockedS"], buttons: [button] }],
    ...over,
  });
  const bare = card({ facts: { t: "20" }, handClaims: [] });
  const doubted = card({ unverified: { buttons: [], facts: ["cdCcBlockedS"] } });
  const fields = (...menus: [CandidateEvent[], CandidateEvent[], CandidateEvent[]]) =>
    policyViolations(...menus, { ownerId: HERO, nameOf: () => undefined }).violations.map(
      (v) => v.field ?? v.what,
    );
  it("照做:过;没撤、没标、没交代、多撤一条:各报各的", () => {
    expect(fields([card()], [doubted], [bare])).toEqual([]);
    expect(fields([card()], [doubted], [card()])).toEqual(
      expect.arrayContaining(["cdCcBlockedS", ".handClaims"]),
    );
    expect(fields([card()], [card()], [bare])).toEqual([".unverified"]);
    const mute = card({ handClaims: undefined });
    expect(fields([mute], [mute], [mute])).toEqual([".handClaims"]);
    expect(fields([card()], [doubted], [{ ...bare, facts: {} }])).toContain("t");
  });
  it("免检按卡不按类:该压没压、写了谁能踢的读条被断,没带身份就是没评", () => {
    const unjudged = (type: string, facts: Record<string, string>) => {
      const c = card({ type, facts, handClaims: undefined });
      return policyViolations([c], [c], [c], { ownerId: HERO, nameOf: () => undefined }).unjudged;
    };
    expect(unjudged("position-mistake", { kind: "missed-push" })).toEqual({ "position-mistake": 1 });
    expect(unjudged("position-mistake", { kind: "stayed-in" })).toEqual({});
    expect(unjudged("kick-eaten", { kickersInRange: "1" })).toEqual({ "kick-eaten": 1 });
    expect(unjudged("kick-eaten", { enemyBurst: "Wings" })).toEqual({});
  });
});
