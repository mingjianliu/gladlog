/**
 * What the rehearsal leaves outside itself: the standalone stack, the counts,
 * the evidence a round is read on, and a ledger read before and after it
 * (round-2 review, part A 13 and part B 8–11). None of these is a question of
 * later rows or of unknowns, so the two rulers in `packages/eval` cannot see
 * them. `it.fails` = red today.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import { ensureAnalysisData } from "../src/data/ensure";
import { prepareAnalysedRound } from "../src/utils/arenaLeave";
import {
  cdAvailableAt,
  cdEverReady,
  unitCooldownDownThrough,
} from "../src/utils/cooldowns";
import { withPetPresses } from "../src/utils/petPresses";
import type { RawStreams } from "../src/utils/rawStreams";
import {
  asAccusation,
  attachStackRound,
  stackCounts,
} from "../src/utils/stackReadiness";
import {
  CALL,
  cast,
  entryOf,
  HERO,
  lines,
  PET,
  rogue,
  round,
  START,
  VIAL,
  witnessed,
} from "./support/stackRounds";

let restore = () => {};
const use = (...args: Parameters<typeof setActionStack>) => {
  restore();
  restore = setActionStack(...args);
};
beforeAll(() => ensureAnalysisData());
beforeEach(() => {
  for (const m of Object.values(stackCounts)) if (m instanceof Map) m.clear();
});
afterEach(() => {
  restore();
  restore = () => {};
});
const full = () => witnessed(lines().join("\n"), START);
const ready = (combat: AtomicArenaCombat) =>
  asAccusation(() => cdAvailableAt(entryOf(combat), 3), "drop");
const total = (m: Map<string, number>) =>
  [...m.values()].reduce((a, b) => a + b, 0);

describe("预演之外不留痕迹", () => {
  it("A13 栈本体的宠物归一:主人那一行的时刻不变", () => {
    const combat = round({
      spec: CombatUnitSpec.Hunter_BeastMastery,
      class: CombatUnitClass.Hunter,
      info: { talents: [{ id1: 102397, id2: 126461, count: 1 }] },
      spellCastEvents: [cast(CALL, 16.65)],
      petSpellCastEvents: [cast("53271", 16.535, PET, HERO)],
    });
    const presses = withPetPresses(combat).units[HERO]!.spellCastEvents;
    expect(presses.map((c) => (c.timestamp - START) / 1000)).toEqual([16.65]);
  });

  it("B8 问 5–6 s 一直没好,不多记整回合的未知时长", () => {
    use("A");
    const combat = round(rogue, { streams: undefined });
    unitCooldownDownThrough(combat.units[HERO]!, combat, VIAL, 5, 6);
    expect(total(stackCounts.spanMs)).toBeLessThanOrEqual(1000);
  });

  it("B8 一段的抛错和点查抛错是同一种未知", () => {
    use("A", { unknown: "drop" });
    // the evidence itself throws, under the provider's own guards
    const combat = round(rogue);
    const streams = { ...full() };
    Object.defineProperty(streams, "roundLines", {
      enumerable: true,
      get() {
        throw new Error("evidence");
      },
    });
    attachStackRound(combat, streams);
    const said = asAccusation(() => {
      const cd = entryOf(combat);
      return {
        point: cdAvailableAt(cd, 3),
        // the reverse: "it stayed down" is what gets said of somebody
        down: unitCooldownDownThrough(combat.units[HERO]!, combat, VIAL, 5, 6),
        ever: cdEverReady(cd),
      };
    });
    expect(said).toEqual({ point: false, down: false, ever: false });
    // every place asked threw: the point, both ends of the stretch, and one in
    // ten seconds of the round; each question is on the books once
    expect([...stackCounts.errors]).toEqual([["evidence", 1 + 2 + 6]]);
    expect([...stackCounts.unknown]).toEqual([["cooldown|stack-error", 3]]);
    expect([...stackCounts.spanMs]).toEqual([]);
  });

  it("P2-9 同一份证据对象删掉开场行再进来:答案跟着变", () => {
    use("A", { unknown: "drop" });
    const combat = round(rogue);
    const streams = full() as { -readonly [K in keyof RawStreams]: RawStreams[K] };
    prepareAnalysedRound(combat as never, streams);
    expect(ready(combat)).toBe(true);
    delete streams.roundLines;
    prepareAnalysedRound(combat as never, streams);
    expect(ready(combat)).toBe(false);
  });

  it("P2-10 单位表里有空项:懒绑定不抛错,答案和没有空项时一样", () => {
    // entered with the switches off: nothing is bound yet
    const [whole, holed] = [round(rogue), round(rogue)];
    use("A", { unknown: "drop" });
    const entries = [whole, holed].map((combat) => entryOf(combat));
    (holed.units as Record<string, unknown>).x = null;
    const [plain, hole] = entries.map((entry) => {
      stackCounts.unknown.clear();
      const said = asAccusation(() => cdAvailableAt(entry!, 3));
      return { said, unknown: [...stackCounts.unknown] };
    });
    expect(plain!.unknown).toHaveLength(1);
    expect(hole).toEqual(plain);
    expect([...stackCounts.errors]).toEqual([]);
  });

  it.fails("P2-11 开过栈的台账对象,关栈后和从没开过一样", () => {
    const combat = round(rogue);
    const before = entryOf(combat);
    const shape = () => [
      Object.getOwnPropertySymbols(before).length,
      Object.values(Object.getOwnPropertyDescriptors(before)).some((d) => d.get),
    ];
    expect(shape()).toEqual([0, false]);
    use("A");
    void entryOf(combat);
    use("off");
    expect(shape()).toEqual([0, false]);
  });
});
