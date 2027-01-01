/**
 * A finisher logged 0-2 ms before another button: its Restless Blades seconds
 * act on the cooldown that button starts, when the button was already back.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  cdAvailableAt,
  cdChargesReadyAt,
  pressReadyAgainAtSeconds,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { creditsForPress } from "../src/utils/sameInstantCredit";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const ROGUE = "player-1";
const SPRINT = "2983";
const DISPATCH = "2098";
const BTE = "315341";
const HOOK = "195457";
const PREPARATION = "1277933";
const ADRENALINE_RUSH = "13750";
const IMPROVED_SPRINT = { id1: 90687, id2: 112575, count: 1 };
const THRILL_SEEKING = { id1: 90695, id2: 112583, count: 1 };

beforeAll(async () => {
  await ensureAnalysisData();
});

type Cast = [id: string, atMs: number, points?: number];
/** the ledger of `spell` over `casts`, cut after `untilMs` */
function ledger(
  spell: string,
  casts: Cast[],
  {
    untilMs = Infinity,
    talents = [IMPROVED_SPRINT],
    jackpotFrom,
  }: {
    untilMs?: number;
    talents?: object[];
    jackpotFrom?: number;
  } = {},
) {
  const rogue = makeUnit(ROGUE, {
    class: CombatUnitClass.Rogue,
    spec: CombatUnitSpec.Rogue_Outlaw,
    info: { talents, pvpTalents: [] },
    spellCastEvents: casts
      .filter(([, at]) => at <= untilMs)
      .map(([id, at, points]) => ({
        ...makeSpellCastEvent(id, at, ROGUE, "", ROGUE),
        powerCosts: points ? [{ type: 4, cost: points }] : [],
      })),
    auraEvents:
      jackpotFrom === undefined
        ? []
        : [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "1214937",
              jackpotFrom,
              ROGUE,
              ROGUE,
              "BUFF",
            ),
          ],
  });
  return unitCooldownEntry(
    rogue,
    {
      startTime: 0,
      endTime: 300_000,
      units: { [ROGUE]: rogue },
    } as unknown as AtomicArenaCombat,
    spell,
  )!;
}
/** when the press at `atMs` is back, seconds */
const back = (spell: string, atMs: number, casts: Cast[], o = {}) =>
  pressReadyAgainAtSeconds(ledger(spell, casts, o), atMs / 1000);

describe("single charge: Sprint, 60 s, 0.8 s a point", () => {
  it.each([1, 2])("a 7-point Dispatch %i ms before it: the whole 5.6 s", (gap) => {
    expect(
      back(SPRINT, 30_000, [
        [DISPATCH, 30_000 - gap, 7],
        [SPRINT, 30_000],
      ]),
    ).toBeCloseTo(84.4, 6);
  });
  it("3 ms before it: nothing", () => {
    expect(
      back(SPRINT, 30_000, [
        [DISPATCH, 29_997, 7],
        [SPRINT, 30_000],
      ]),
    ).toBeCloseTo(90, 6);
  });
  it("in its own millisecond: counted once, as before", () => {
    expect(
      back(SPRINT, 30_000, [
        [DISPATCH, 30_000, 7],
        [SPRINT, 30_000],
      ]),
    ).toBeCloseTo(84.4, 6);
  });

  // pressed 0 s, back at 60 s; the second press is at 70 s
  const ready: Cast[] = [
    [SPRINT, 0],
    [DISPATCH, 69_999, 7],
    [SPRINT, 70_000],
  ];
  // back at 60 s less 5.6 = 54.4 only with the Dispatch at 54.399 s: the
  // press at 54.400 s needed it
  const needed: Cast[] = [
    [SPRINT, 0],
    [DISPATCH, 54_399, 7],
    [SPRINT, 54_400],
  ];
  it("the cooldown before was back: the press takes the whole credit", () => {
    expect(back(SPRINT, 70_000, ready)).toBeCloseTo(124.4, 6);
  });
  it("the cooldown before was not back: it keeps the credit", () => {
    expect(back(SPRINT, 0, needed.slice(0, 2))).toBeCloseTo(54.4, 6);
    expect(back(SPRINT, 54_400, needed)).toBeCloseTo(114.4, 6);
  });
  it("carried credits count toward the next press's own test", () => {
    // 10 s press takes 5.6 s and is back at 64.4 s, so the credit 1 ms
    // before 64.500 s lands on that press too
    const casts: Cast[] = [
      [DISPATCH, 9_999, 7],
      [SPRINT, 10_000],
      [DISPATCH, 64_499, 7],
      [SPRINT, 64_500],
    ];
    expect(back(SPRINT, 10_000, casts)).toBeCloseTo(64.4, 6);
    expect(back(SPRINT, 64_500, casts)).toBeCloseTo(118.9, 6);
  });
  it("the boosted amount moves whole", () => {
    // 7 points under Jackpot: 7 x 0.8 x 1.3
    expect(
      back(
        SPRINT,
        30_000,
        [
          [DISPATCH, 29_999, 7],
          [SPRINT, 30_000],
        ],
        { jackpotFrom: 20_000 },
      ),
    ).toBeCloseTo(90 - 7.28, 6);
  });

  // Green on the ledger before this rule too: asked 1 ms before the press
  // (the finisher's row is in, the press is not), "is it back" has the same
  // answer, and the rows that follow do not change it.
  it.each([
    ["the cooldown before was back", ready, 70_000, 60],
    ["it was not", needed, 54_400, 54.4],
  ] as const)(
    "the answer 1 ms before the press does not move: %s",
    (_, casts, pressMs, backAt) => {
      const cut = ledger(SPRINT, [...casts], { untilMs: pressMs - 1 });
      expect(cut.casts).toHaveLength(1);
      expect(pressReadyAgainAtSeconds(cut, 0)).toBeCloseTo(backAt, 6);
      expect(cdAvailableAt(cut, (pressMs - 1) / 1000)).toBe(true);
      const whole = ledger(SPRINT, [...casts]);
      expect(whole.casts).toHaveLength(2);
      // the older press alone carries the answer up to the next one
      const { cooldownSecondsOverride, reductions } = whole.casts[0]!;
      expect(cooldownSecondsOverride ?? whole.cooldownSeconds).toBeCloseTo(
        backAt,
        6,
      );
      expect(reductions).toEqual(cut.casts[0]!.reductions);
    },
  );
});

it("only Restless Blades: a Preparation 1 ms before Adrenaline Rush does not reset the press after it", () => {
  const casts: Cast[] = [
    [PREPARATION, 29_999],
    [ADRENALINE_RUSH, 30_000],
  ];
  expect(back(ADRENALINE_RUSH, 30_000, casts)).toBeCloseTo(210, 6);
});

it("a finisher that is the button itself counts once on its own cooldown", () => {
  // Between the Eyes, 45 s, 7 points: 45 - 5.6
  expect(back(BTE, 30_000, [[BTE, 30_000, 7]])).toBeCloseTo(69.4, 6);
});

describe("two charges: Grappling Hook, 45 s a charge", () => {
  const o = { talents: [THRILL_SEEKING] };
  const at = (casts: Cast[], s: number) =>
    cdChargesReadyAt(ledger(HOOK, casts, o), s);
  it("has two charges here", () => {
    expect(ledger(HOOK, [[HOOK, 10_000]], o).charges).toBe(2);
  });
  it("the pool was full: the credit acts on the recharge the press starts", () => {
    const casts: Cast[] = [
      [DISPATCH, 29_999, 7],
      [HOOK, 30_000],
    ];
    // 75 s without the credit, 69.4 s with it
    expect(at(casts, 68)).toBe(1);
    expect(at(casts, 70)).toBe(2);
  });
  it("3 ms before, pool full: lost, as before", () => {
    const casts: Cast[] = [
      [DISPATCH, 29_997, 7],
      [HOOK, 30_000],
    ];
    expect(at(casts, 74)).toBe(1);
    expect(at(casts, 76)).toBe(2);
  });
  it("a charge was recharging: the credit stays on it, once", () => {
    const casts: Cast[] = [
      [HOOK, 0],
      [DISPATCH, 29_999, 7],
      [HOOK, 30_000],
    ];
    // first charge back at 39.4 s, the second 45 s later
    expect(at(casts, 38)).toBe(0);
    expect(at(casts, 40)).toBe(1);
    expect(at(casts, 83)).toBe(1);
    expect(at(casts, 85)).toBe(2);
  });
});

describe("the rule itself", () => {
  const g = { atSeconds: 9.999, seconds: 5, landsOnPressAfter: true as const };
  it("needs the mark, a press after it within 2 ms, and a pool that was back", () => {
    expect(creditsForPress([g], 10, () => true)).toEqual([g]);
    expect(creditsForPress([g], 10.001, () => true)).toEqual([g]);
    expect(creditsForPress([g], 10.002, () => true)).toEqual([]);
    expect(creditsForPress([g], 9.999, () => true)).toEqual([]);
    expect(creditsForPress([g], 9.998, () => true)).toEqual([]);
    expect(creditsForPress([g], 10, () => false)).toEqual([]);
    expect(
      creditsForPress([{ atSeconds: 9.999, seconds: 5 }], 10, () => true),
    ).toEqual([]);
  });
});
