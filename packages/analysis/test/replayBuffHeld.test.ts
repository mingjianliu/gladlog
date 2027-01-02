/**
 * The action stack's replayed timer of a button that waits for its own buff to
 * end (`COOLDOWN_FROM_AURA_END`): it runs from where the ledger's does. The
 * readers of the product ask without `STACK_EVIDENCE` and read as before.
 */
import {
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { cdAvailableAt, cdSecondsUntilReady } from "../src/utils/cooldowns";
import { makeReplayCooldown, STACK_EVIDENCE } from "../src/utils/replayCooldown";
import { makeAuraEvent } from "./ported/testHelpers";
import { cast, entryOf, HERO, round, START } from "./support/stackRounds";

const STASIS = "370537"; // 90 s
const at = (s: number) => START + s * 1000;
const aura = (event: LogEvent, s: number) =>
  makeAuraEvent(event, STASIS, at(s), HERO, HERO, "BUFF");

const evoker = (presses: Array<[number, number?]>) =>
  round(
    {
      spec: CombatUnitSpec.Evoker_Preservation,
      class: CombatUnitClass.Evoker,
      info: { teamId: "0", talents: [] },
      spellCastEvents: presses.map(([s]) => cast(STASIS, s)),
      auraEvents: presses.flatMap(([s, end]) => [
        aura(LogEvent.SPELL_AURA_APPLIED, s),
        ...(end === undefined ? [] : [aura(LogEvent.SPELL_AURA_REMOVED, end)]),
      ]),
    } as never,
    { endS: 300 },
  );
const reads = (presses: Array<[number, number?]>, evidence = STACK_EVIDENCE) => {
  const combat = evoker(presses);
  const read = makeReplayCooldown(
    combat,
    combat.units[HERO]!,
    (id) => id === STASIS,
    undefined,
    undefined,
    evidence,
  );
  return {
    entry: entryOf(combat, STASIS),
    of: (s: number, mode: "live" | "review" = "live") =>
      read(at(s), mode).find((r) => r.id === STASIS)!,
  };
};

describe("冷却从自己的增益结束才开始的按钮", () => {
  it("10 秒按下、22 秒结束:100–112 秒仍在转,112 秒才好", () => {
    const { of, entry } = reads([[10, 22]]);
    for (const mode of ["live", "review"] as const) {
      expect(of(101, mode).state).not.toBe("ready-modeled");
      expect(of(111, mode).state).not.toBe("ready-modeled");
      expect(of(112, mode).state).toBe("ready-modeled");
      expect(of(101, mode).pressMs).toBe(at(10)); // whose press it is stays
    }
    for (const s of [99, 101, 111, 112, 130])
      expect(of(s).state === "ready-modeled").toBe(cdAvailableAt(entry, s));
    expect(cdSecondsUntilReady(entry, 101)).toBe(11);
  });
  it("增益还在:没开始转,再久也不说好了", () => {
    const { of } = reads([[10]]);
    for (const s of [101, 150, 290])
      expect(of(s).state).not.toBe("ready-modeled");
  });
  it("第二次按下从自己的增益结束算", () => {
    const { of } = reads([[10, 22], [120, 126]]);
    expect(of(119).state).toBe("ready-modeled");
    expect(of(215).state).not.toBe("ready-modeled");
    expect(of(216).state).toBe("ready-modeled");
  });
  it("增益没有上身的记录:起点不明,不说好了", () => {
    const combat = evoker([[10, 22]]);
    const hero = combat.units[HERO]!;
    const bare = { ...hero, auraEvents: [] };
    const read = makeReplayCooldown(
      { ...combat, units: { ...combat.units, [HERO]: bare } } as never,
      bare as never,
      (id) => id === STASIS,
      undefined,
      undefined,
      STACK_EVIDENCE,
    );
    const state = (s: number) =>
      read(at(s), "live").find((r) => r.id === STASIS)!.state;
    for (const s of [99, 101, 200]) expect(state(s)).toBe("unknown");
  });
  it("产品的读者不带新栈证据:与原来相同", () => {
    expect(reads([[10, 22]], {}).of(101).state).toBe("ready-modeled");
  });
});
