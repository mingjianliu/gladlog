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
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import { stackCooldownAt } from "../src/actionWindows/stackProvider";
import { ensureAnalysisData } from "../src/data/ensure";
import { cdAvailableAt, cdSecondsUntilReady } from "../src/utils/cooldowns";
import { makeReplayCooldown, STACK_EVIDENCE } from "../src/utils/replayCooldown";
import {
  backAtMs,
  stackRoundOfUnit,
} from "../src/utils/stackReadiness";
import { makeAuraEvent } from "./ported/testHelpers";
import { cast, entryOf, HERO, round, START } from "./support/stackRounds";

const STASIS = "370537"; // 90 s
const at = (s: number) => START + s * 1000;
const aura = (event: LogEvent, s: number) =>
  makeAuraEvent(event, STASIS, at(s), HERO, HERO, "BUFF");

let restore = () => {};
beforeAll(() => ensureAnalysisData());
afterEach(() => {
  restore();
  restore = () => {};
});

const evoker = (
  presses: Array<[number, number?]>,
  talents: Array<{ id1: number; id2: number; count: number }> = [],
) =>
  round(
    {
      spec: CombatUnitSpec.Evoker_Preservation,
      class: CombatUnitClass.Evoker,
      info: { teamId: "0", talents },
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

// Flow State speeds cooldowns up: the replay says "unknown" while one runs and
// the stack asks the ledger, which has read the whole round
describe("会变的冷却:追责的读者不知道之后的事", () => {
  const FLOW = [{ id1: 93256, id2: 115560, count: 2 }];
  const answers = (presses: Array<[number, number?]>) => {
    restore();
    restore = setActionStack("D", { unknown: "drop" });
    const combat = evoker(presses, FLOW);
    const unit = combat.units[HERO]!;
    return {
      unit,
      entry: entryOf(combat, STASIS),
      at: (s: number) =>
        stackCooldownAt(stackRoundOfUnit(unit)!, HERO, STASIS, at(s), HERO),
    };
  };
  it("增益 16 秒或 22 秒结束,结束之前问到的都一样:没好,没有时刻", () => {
    for (const s of [10.001, 10.05, 11, 15.9]) {
      const a = answers([[10, 16]]).at(s);
      expect(a).toEqual(answers([[10, 22]]).at(s));
      expect(a!.state).toBe("down");
      expect(a!.readyMs).toBeUndefined();
    }
  });
  it("结束之后:没好,从结束起算的时刻", () => {
    const { at: ask } = answers([[10, 22]]);
    expect(ask(50)!.state).toBe("down");
    expect(ask(111)).toMatchObject({ state: "down", readyMs: at(112) });
    expect(ask(113)!.state).toBe("ready");
  });
  it("没有结束的记录、之后又按了一次:与没有那次按键时相同", () => {
    for (const s of [50, 101, 124]) {
      const a = answers([[10], [125]]).at(s);
      expect(a).toEqual(answers([[10]]).at(s));
      expect(a!.state).toBe("down");
    }
  });
  it("印实际时刻的行仍是整回合的账", () => {
    const { unit } = answers([[10, 22]]);
    expect(
      backAtMs(at(112), unit, STASIS, at(10) + 1, undefined, undefined, "logged"),
    ).toBe(at(112));
  });
  // a270f726 r0 0:07: Ancestral Swiftness, a fixed 30 s read by another way
  it("固定冷却的萨满迅捷:增益还在时也是没好,没有时刻", () => {
    restore = setActionStack("D", { unknown: "drop" });
    const SWIFT = "443454";
    const row = (event: LogEvent, s: number) =>
      makeAuraEvent(event, SWIFT, at(s), HERO, HERO, "BUFF");
    const combat = round(
      {
        spec: CombatUnitSpec.Shaman_Elemental,
        class: CombatUnitClass.Shaman,
        info: { teamId: "0", talents: [{ id1: 103615, id2: 127892, count: 1 }] },
        spellCastEvents: [cast(SWIFT, 10)],
        auraEvents: [
          row(LogEvent.SPELL_AURA_APPLIED, 10),
          row(LogEvent.SPELL_AURA_REMOVED, 15),
        ],
      } as never,
      { endS: 100 },
    );
    const ask = (s: number) =>
      stackCooldownAt(
        stackRoundOfUnit(combat.units[HERO]!)!,
        HERO,
        SWIFT,
        at(s),
        HERO,
      )!;
    for (const s of [11, 14.5]) {
      expect(ask(s).state).toBe("down");
      expect(ask(s).readyMs).toBeUndefined();
    }
    expect(ask(41).state).toBe("down");
    expect(ask(46).state).toBe("ready");
  });
});
