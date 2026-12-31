/**
 * The legend sentence that says which instant "the round ended" is
 * (`roundEndLegend`) is printed for a `[CONSEQ]` line too. The section is
 * built outside the timeline (`buildMatchContext`), and the timeline looked
 * only at its own entries: on a round where a kicked healer's lockout ran
 * past the round's end and nothing else said "the round ended", the words
 * stood in the prompt with no definition (CI run 52857832635, `real logs`,
 * round 027 at 1:19; the read-span note came with 0ee60d971).
 */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchContext, ensureAnalysisData } from "../src";
import {
  roundEndLegend,
  SOLO_SHUFFLE_BRACKET,
  statesRoundEnd,
} from "../src/utils/roundEnd";
import {
  makeAdvancedAction,
  makeInterruptEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const START = 1_700_000_000_000;
const hp = (t: number, pct: number) =>
  makeAdvancedAction(START + t, 0, 0, 100_000, pct * 1000);

/** A Wind Shear (2 s) on our healer at 1:18.0, the mate falling 90 → 70 %;
 * the round ends at `endAt`. */
function context(endAt: number, bracket: string): string {
  const kick = {
    ...makeInterruptEvent(
      "57994",
      "Wind Shear",
      "2061",
      "Flash Heal",
      START + 78_000,
      "Player-1-E",
      "Shaman-R",
    ),
    destUnitId: "Player-1-H",
    destUnitName: "Healer-R",
  };
  const healer = makeUnit("Player-1-H", {
    name: "Healer-R",
    class: CombatUnitClass.Priest,
    spec: CombatUnitSpec.Priest_Holy,
    reaction: CombatUnitReaction.Friendly,
    info: {},
    actionIn: [kick],
  } as never);
  const mate = makeUnit("Player-1-M", {
    name: "Mate-R",
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Arms,
    reaction: CombatUnitReaction.Friendly,
    info: {},
    advancedActions: [hp(77_900, 90), hp(78_600, 70)],
  } as never);
  const shaman = makeUnit("Player-1-E", {
    name: "Shaman-R",
    class: CombatUnitClass.Shaman,
    spec: CombatUnitSpec.Shaman_Elemental,
    reaction: CombatUnitReaction.Hostile,
    info: {},
    actionOut: [kick],
  } as never);
  const combat = {
    startTime: START,
    endTime: START + endAt,
    startInfo: { zoneId: "1505", bracket },
    units: { [healer.id]: healer, [mate.id]: mate, [shaman.id]: shaman },
  };
  return buildMatchContext(combat as never, [healer, mate], [shaman], {
    owner: healer,
  });
}

const stated = (text: string) => text.split("\n").filter(statesRoundEnd);
const legended = (text: string, bracket: string) =>
  roundEndLegend(bracket).every((l) => text.split("\n").includes(l));

describe("a [CONSEQ] line that says the round ended brings the legend of it", () => {
  for (const bracket of ["3v3", SOLO_SHUFFLE_BRACKET])
    it(`${bracket}: the only line that says it is the [CONSEQ] one`, () => {
      const text = context(78_900, bracket);
      expect(stated(text)).toHaveLength(1);
      expect(stated(text)[0]).toMatch(
        /^1:18 {2}\[CONSEQ\] .* — the round ended there$/,
      );
      expect(legended(text, bracket)).toBe(true);
      // said once, in the timeline's legend
      const head = roundEndLegend(bracket)[0]!;
      expect(text.split(head)).toHaveLength(2);
    });

  it("the lockout runs out inside the round: no line says it, no legend", () => {
    const text = context(120_000, "3v3");
    expect(text).toMatch(/^1:18 {2}\[CONSEQ\] /m);
    expect(stated(text)).toEqual([]);
    expect(text).not.toContain(roundEndLegend("3v3")[0]);
  });
});

describe("statesRoundEnd — a line that says it, never a legend that explains it", () => {
  it("event lines and [RES] rows state it; legend text does not", () => {
    expect(
      statesRoundEnd(
        "1:19  [CONSEQ]   friendly healer 2(HPriest) kicked (Heal; 4s school lockout) → inside the lockout: 1(X) 90% → low 70% at 1:19; read for 0.9s of the 4s lockout — the round ended there",
      ),
    ).toBe(true);
    expect(
      statesRoundEnd(
        "      [RES] rdy:Δ  cd:—  focus:2  cc:1/Cyclone-on when the round ended",
      ),
    ).toBe(true);
    for (const bracket of ["3v3", SOLO_SHUFFLE_BRACKET])
      expect(roundEndLegend(bracket).filter(statesRoundEnd)).toEqual([]);
  });
});
