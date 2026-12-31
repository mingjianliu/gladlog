/**
 * The rounds of the stage-3 reproductions (`actionStackReview3/4.test.ts`).
 */
import { kickPriorityDecisionPoints } from "@gladlog/analysis/src/analysis/candidates/kickPriority";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  makeAdvancedAction,
  makeAuraEvent,
  makeInterruptEvent,
  makeSpellCastEvent,
} from "../../../analysis/test/ported/testHelpers";
import {
  FOE,
  HERO,
  MATE,
  round,
  START,
} from "../../../analysis/test/support/stackRounds";

export const placed = (
  id: string,
  x: number,
  y: number,
  hpPct = 100,
  toS = 120,
) =>
  Array.from({ length: toS + 1 }, (_, s) => ({
    ...makeAdvancedAction(START + s * 1000, x, y, 100, hpPct),
    advancedActorId: id,
  }));
export const press = (id: string, s: number, src = HERO, dest = src) =>
  makeSpellCastEvent(id, START + s * 1000, dest, dest, src, src);

/** An enemy druid whose Barkskin (pressed at 50 s) has faded, healed at 70 s
 * by the enemy priest beside our rogue. */
export const BARK = "22812";
export const FLASH = "2061";
export const KICK_ID = "1766";
export const healedDruid = (hero: Record<string, unknown> = {}, barkS = 50) => {
  const healer = MATE;
  const started = makeSpellCastEvent(
    FLASH,
    START + 70_000,
    FOE,
    FOE,
    healer,
    healer,
  );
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
    spellCastEvents: [press(BARK, barkS, FOE)],
  });
  return combat;
};
export const REF = {
  nCompleted: 9,
  nInterrupted: 9,
  deathCompletedPct: 10,
  deathInterruptedPct: 30,
};
export const kicksOn = (combat: AtomicArenaCombat, friends: string[]) =>
  kickPriorityDecisionPoints(
    friends.map((id) => combat.units[id]),
    Object.values(combat.units).filter((u) => !friends.includes(u.id)),
    combat as never,
  );

export const RESOLVE = "104773";
export const TRINKET = "336126";
export const PAIN = "33206";
export const switchRound = () => {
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
      (event, i) =>
        makeAuraEvent(
          event as never,
          PAIN,
          START + (69 + 25 * i) * 1000,
          "x",
          FOE,
          "BUFF",
        ),
    ),
  });
  return combat;
};

/** Our mage's Polymorph at 50 s, kicked a second later by a warrior who
 * started 20 yd away; his gap-closers pressed at these seconds. */
export const eatenByWarrior = (at: { charge: number; leap: number }) => {
  const [CHARGE, LEAP, PUMMEL] = ["100", "6544", "6552"];
  const bar = press("118", 50, HERO, FOE);
  Object.assign(bar.logLine, { event: LogEvent.SPELL_CAST_START });
  const combat = round(
    {
      spec: CombatUnitSpec.Mage_Frost,
      class: CombatUnitClass.Mage,
      info: { teamId: "0", talents: [] },
      advancedActions: placed(HERO, 0, 0, 30) as never,
      castStartEvents: [bar],
      actionIn: [
        Object.assign(
          makeInterruptEvent(
            PUMMEL,
            "Pummel",
            "118",
            "Polymorph",
            START + 51_000,
            FOE,
            FOE,
          ),
          { destUnitId: HERO, destUnitName: HERO },
        ),
      ] as never,
    },
    { endS: 120 },
  );
  Object.assign(combat.units[FOE]!, {
    spec: CombatUnitSpec.Warrior_Arms,
    class: CombatUnitClass.Warrior,
    info: { teamId: "1", talents: [] },
    // 20 yd off as the bar starts, in reach a second later
    advancedActions: [
      ...placed(FOE, 0, 20).slice(0, 51),
      ...placed(FOE, 0, 3).slice(51),
    ],
    spellCastEvents: [
      press(CHARGE, at.charge, FOE),
      press(LEAP, at.leap, FOE),
      press(PUMMEL, 51, FOE, HERO),
    ],
  });
  return combat;
};
