/**
 * No reader of the product writes to a round once it has entered the analysis:
 * every cache of the analysis and the action stack stands on that
 * (`asEntered`; `packages/analysis/test/keptReadings.test.ts`). Here a round, its units, their rows
 * and its evidence are frozen on the way in and every entry is read: one that
 * writes throws, and one whose `catch` hides it says something else.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { setRoundsFrozenForTest } from "@gladlog/analysis/src/utils/combatMemo";
import {
  attachStackRound,
  stackCounts,
} from "@gladlog/analysis/src/utils/stackReadiness";

import { productSurface, storedRounds } from "./support/productSurface";
import { AFTER_1215, writtenRound } from "./support/writtenRounds";

const rawText = writtenRound(AFTER_1215);
const { source } = storedRounds(rawText)[0]!;
let n = 0;
const read = async (stack: "off" | "drop") => {
  const back = setActionStack(
    stack === "off" ? "off" : "D",
    stack === "off" ? {} : { unknown: stack },
  );
  try {
    return await productSurface(
      { ...structuredClone(source), id: `${source.id}~${n++}` },
      { rawText, menus: true, bytes: true, stepS: 30 },
    );
  } finally {
    back();
  }
};

describe("进了分析的回合没有人改写", () => {
  afterEach(() => setRoundsFrozenForTest(false));

  it.each(["off", "drop"] as const)(
    "冻住再读一遍,每个入口逐字节一样:%s",
    async (stack) => {
      const plain = await read(stack);
      setRoundsFrozenForTest(true);
      const frozen = await read(stack);
      expect(
        Object.keys(plain).filter(
          (k) => JSON.stringify(plain[k]) !== JSON.stringify(frozen[k]),
        ),
      ).toEqual([]);
      expect(
        Object.entries(frozen).filter(([, v]) => String(v).startsWith("[threw]")),
      ).toEqual([]);
      expect([...stackCounts.errors]).toEqual([]);
    },
    60_000,
  );

  it("冻得住:改单位、改行、添行都抛错", () => {
    setRoundsFrozenForTest(true);
    const combat = {
      units: { a: { name: "A", spellCastEvents: [{ spellId: "1" }] } },
    };
    attachStackRound(combat, undefined);
    const { a } = combat.units;
    expect(() => (a.name = "B")).toThrow(TypeError);
    expect(() => (a.spellCastEvents[0]!.spellId = "2")).toThrow(TypeError);
    expect(() => a.spellCastEvents.push({ spellId: "3" })).toThrow(TypeError);
  });
});
