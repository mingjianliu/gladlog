/**
 * What the action stack keeps, and what it keeps it by. An answer served under
 * a key that lacks a dimension is the answer to another question, so every
 * kept one is held here to the same question put to a round nobody asked
 * before; and every object the readings are kept by, to each thing that must
 * make them be read again.
 */
import {
  CombatUnitClass,
  CombatUnitSpec,
  CombatUnitType,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import { cutStackRound } from "../src/actionWindows/roundPrefix";
import { ensureAnalysisData } from "../src/data/ensure";
import { combatMemo, roundFingerprint } from "../src/utils/combatMemo";
import { roundDigest } from "../src/utils/roundDigest";
import { ACTION_STACK_FLAGS } from "../src/utils/stackReadiness";
import {
  attachStackRound,
  forgetRoundsForTest,
  type StackCut,
  stackProvider,
  type StackRound,
  stackRoundOf,
  stackRoundOfUnit,
} from "../src/utils/stackReadiness";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeDamageEvent,
  makeUnit,
} from "./ported/testHelpers";
import {
  cast,
  FOE,
  HERO,
  KICK,
  lines,
  MATE,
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
afterEach(() => {
  restore();
  restore = () => {};
  forgetRoundsForTest();
});

const SACRIFICE = "6940";
const PROTECTION = "1022";
const paladin = {
  spec: CombatUnitSpec.Paladin_Holy,
  class: CombatUnitClass.Paladin,
  info: { teamId: "0", talents: [] },
};
const aura = (id: string, s: number, on: boolean, dest: string, src: string) =>
  makeAuraEvent(
    on ? LogEvent.SPELL_AURA_APPLIED : LogEvent.SPELL_AURA_REMOVED,
    id,
    START + s * 1000,
    src,
    dest,
  );
/** A paladin whose Forbearance stops one target and not another, a rogue who
 * spends two buttons — one is back only after the round's last row — and a stun
 * between. */
const written = (endS = 60) =>
  round(
    {
      ...paladin,
      spellCastEvents: [cast(PROTECTION, 10), cast(SACRIFICE, 20, HERO, MATE)],
      auraEvents: [
        aura("25771", 10, true, HERO, HERO),
        aura("25771", 40, false, HERO, HERO),
        aura("408", 24, true, HERO, FOE),
        aura("408", 28, false, HERO, FOE),
      ],
    } as never,
    {
      endS,
      mate: {
        ...rogue,
        spellCastEvents: [cast(VIAL, 12, MATE), cast(KICK, 20, MATE, FOE), cast(KICK, 50, MATE, FOE)],
      } as never,
    },
  );

type Question = {
  ask: "cooldown" | "control" | "gcd" | "life";
  unit: string;
  spell: string;
  target?: string;
  ms: number;
  cut: StackCut;
  foe: boolean;
};
const QUESTIONS: Question[] = [];
for (const s of [0, 9.999, 10, 12, 20, 20.0005, 24, 27, 28, 41, 59, 60, 61, 70])
  for (const cut of ["before", "after"] as const)
    for (const foe of [false, true])
      for (const [unit, spells] of [
        [HERO, [PROTECTION, SACRIFICE]],
        [MATE, [VIAL, KICK]],
        [FOE, [VIAL, KICK]],
      ] as const)
        for (const spell of spells) {
          const q = { unit, spell, ms: START + s * 1000, cut, foe };
          for (const target of [undefined, HERO, MATE])
            QUESTIONS.push({ ask: "cooldown", target, ...q });
          for (const ask of ["control", "gcd", "life"] as const)
            QUESTIONS.push({ ask, ...q });
        }

const put = (to: StackRound, q: Question) => {
  const p = stackProvider();
  const was = ACTION_STACK_FLAGS.foeOpening;
  ACTION_STACK_FLAGS.foeOpening = q.foe;
  try {
    return q.ask === "cooldown"
      ? p.cooldown(to, q.unit, q.spell, q.ms, q.target, q.cut)
      : q.ask === "control"
        ? p.control(to, q.unit, q.spell, true, q.ms, q.cut)
        : q.ask === "gcd"
          ? p.gcd(to, q.unit, q.spell, q.ms, q.cut)
          : p.life(to, q.unit, q.ms, q.cut);
  } finally {
    ACTION_STACK_FLAGS.foeOpening = was;
  }
};
/** the same numbers in the same order every run */
function shuffled<T>(list: readonly T[], seed: number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    const j = seed % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

describe("问过别的问题以后,答案和头一次问一样", () => {
  const show = (q: Question) => JSON.stringify(q);
  let cold: Map<string, unknown>;
  beforeAll(() => {
    use("D", { unknown: "drop" });
    cold = new Map(
      QUESTIONS.map((q) => {
        forgetRoundsForTest();
        return [show(q), put(stackRoundOf(written()), q)];
      }),
    );
  }, 120_000);

  it("题目里每个维度单独换一下,都有答案跟着变(不然这把尺子量不出漏了它)", () => {
    const differ = (vary: (q: Question) => object) => {
      const by = new Map<string, Set<string>>();
      for (const q of QUESTIONS) {
        const key = JSON.stringify({ ...q, ...vary(q) });
        const said = by.get(key) ?? new Set();
        by.set(key, said.add(JSON.stringify(cold.get(show(q)) ?? null)));
      }
      return [...by.values()].some((said) => said.size > 1);
    };
    const dims = {
      ask: () => ({ ask: 0 }),
      unit: () => ({ unit: 0 }),
      spell: () => ({ spell: 0 }),
      target: () => ({ target: 0 }),
      ms: () => ({ ms: 0 }),
      cut: () => ({ cut: 0 }),
    };
    expect(
      Object.entries(dims).flatMap(([d, vary]) => (differ(vary) ? [] : [d])),
    ).toEqual([]);
  });

  it.each([1, 2, 3])("同一个回合按乱序全部问一遍(第 %i 种次序)", (seed) => {
    use("D", { unknown: "drop" });
    const one = stackRoundOf(written());
    stackProvider().together?.(one, [
      [HERO, PROTECTION],
      [HERO, SACRIFICE],
      [MATE, VIAL],
      [MATE, KICK],
      [FOE, VIAL],
    ]);
    const wrong = shuffled(QUESTIONS, seed).filter(
      (q) =>
        JSON.stringify(put(one, q)) !== JSON.stringify(cold.get(show(q))),
    );
    expect(wrong.slice(0, 5).map(show)).toEqual([]);
  });
});

describe("同一个回合的另一份拷贝", () => {
  type Copy = ReturnType<typeof written>;
  // (the fixture numbers its rows on: one made, the others copies of it)
  const made = written();
  made.units[FOE]!.info = { ...made.units[FOE]!.info!, teamId: "1" };
  const full = () => witnessed(lines().join("\n"), START);
  const bound = (
    change: (c: Copy) => void = () => {},
    streams: ReturnType<typeof full> | undefined = full(),
  ) => {
    const combat = structuredClone(made);
    change(combat);
    attachStackRound(combat, streams);
    return stackRoundOf(combat);
  };
  beforeEach(() => use("D", { unknown: "drop" }));

  it("一字不差:接着用头一份的答案;差一个字段就是另一个回合", () => {
    const first = bound();
    expect(bound()).toBe(first);
    expect(bound((c) => (c.endTime -= 1))).not.toBe(first);
    // who recorded it: the recorder's own rows are read otherwise
    expect(bound((c) => (c.playerId = MATE))).not.toBe(first);
    expect(
      bound((c) => (c.units[HERO]!.auraEvents[0]!.destUnitName += "x")),
    ).not.toBe(first);
    expect(bound()).toBe(first);
  });

  it("第二份拷贝自己的单位都绑上了:拿着单位来问的读者不退回旧台账", () => {
    const first = bound();
    const copy = structuredClone(made);
    attachStackRound(copy, full());
    for (const unit of Object.values(copy.units))
      expect(stackRoundOfUnit(unit)).toBe(first);
  });

  it("证据差一行,或没有证据,或带着自己的行:不是同一个", () => {
    const first = bound();
    expect(bound(() => {}, witnessed(lines(0, 50).join("\n"), START))).not.toBe(first);
    const bare = structuredClone(made);
    expect(stackRoundOf(bare)).not.toBe(first);
    expect(stackRoundOf(structuredClone(made))).not.toBe(stackRoundOf(bare));
    const own = (c: Copy) => (c.rawLines = lines());
    expect(bound(own)).not.toBe(bound(own));
  });

  it("绑过以后被改动的回合,不冒充改动以前的那个", () => {
    const first = bound();
    first.combat.units[HERO]!.spellCastEvents.push(cast(PROTECTION, 30) as never);
    expect(bound()).not.toBe(first);
  });

  it("换一个队友当录制者:冷却、控制、死活共用一份,公共冷却各问各的;问出来的和单独问一样", () => {
    const as = (who: string) => bound((c) => (c.playerId = who));
    const [hero, mate] = [as(HERO), as(MATE)];
    expect(mate).not.toBe(hero);
    expect(hero.unsaid).toBeDefined();
    expect(mate.unsaid).toBe(hero.unsaid);
    // the other team reads the sides the other way round
    expect(as(FOE).unsaid).not.toBe(hero.unsaid);

    for (const q of shuffled(QUESTIONS, 4)) put(hero, q);
    const wrong = QUESTIONS.filter((q) => {
      forgetRoundsForTest();
      const alone = { ...as(MATE), unsaid: undefined };
      return JSON.stringify(put(mate, q)) !== JSON.stringify(put(alone, q));
    });
    expect(wrong.slice(0, 5).map((q) => JSON.stringify(q))).toEqual([]);
  }, 120_000);

  it("公共冷却不碰共用的那份,冷却碰", () => {
    const own = bound((c) => (c.playerId = HERO));
    const spoilt = {
      ...own,
      unsaid: {
        ...own.unsaid!,
        get combat(): never {
          throw new Error("asked");
        },
      },
    } as StackRound;
    const code = (q: Partial<Question>) =>
      put(spoilt, { ...QUESTIONS[0]!, ms: START + 33_000, ...q })?.code;
    expect(code({ ask: "gcd" })).not.toBe("stack-error");
    expect(code({ ask: "cooldown" })).toBe("stack-error");
  });

  it("共用的那份里没有录制者:读到就抛错,不会悄悄按某一个人答", () => {
    const { unsaid } = bound((c) => (c.playerId = HERO));
    const cut = (r: StackRound) =>
      cutStackRound(r, { ms: START + 30_000, cut: "after" }).combat;
    expect(() => cut(unsaid!).playerId).toThrow("round.playerId is not known");
    expect(cut(bound((c) => (c.playerId = HERO))).playerId).toBe(HERO);
  });

  it("摘要:改动任何一处叶子都变;说不清的东西不给摘要", () => {
    const value = () => ({
      a: [1, 2.5, -0, { b: "x", c: null, d: undefined }],
      e: { f: true, g: [] as unknown[] },
    });
    const base = roundDigest(value());
    expect(roundDigest(value())).toBe(base);
    const changes: Array<(v: ReturnType<typeof value>) => void> = [
      (v) => (v.a[0] = 3),
      (v) => (v.a[1] = 2.5000000001),
      (v) => (v.a[2] = 0),
      (v) => Object.assign(v.a[3] as object, { b: "y" }),
      (v) => Object.assign(v.a[3] as object, { c: 0 }),
      (v) => Object.assign(v.a[3] as object, { d: null }),
      (v) => Object.assign(v.a[3] as object, { new: undefined }),
      (v) => v.a.push(1),
      (v) => (v.e.f = false),
      (v) => v.e.g.push([]),
      (v) => void delete (v as { e?: object }).e,
    ];
    for (const [i, change] of changes.entries()) {
      const v = value();
      change(v);
      expect(roundDigest(v), `${i}`).not.toBe(base);
    }
    expect(roundDigest({ f: () => 1 })).toBeUndefined();
    expect(roundDigest({ m: new Map() })).toBeUndefined();
  });
});

describe("切面上不知道的事", () => {
  it("给宠物上的技能:不去读宠物那一刻的血量,答案照有", () => {
    use("D", { unknown: "drop" });
    const combat = written();
    const hp = (ms: number, max: number, now: number) => ({
      ...makeAdvancedAction(ms, 0, 0, max, now),
      advancedActorId: PET,
    });
    combat.units[PET] = makeUnit(PET, {
      type: CombatUnitType.Pet,
      ownerId: MATE,
      // its maximum goes up with a hit between: the reading sums the hits
      advancedActions: [
        hp(START + 19_800, 1000, 900),
        hp(START + 19_900, 1000, 950),
        hp(START + 20_000, 1100, 1000),
      ],
      damageIn: [makeDamageEvent(START + 19_850, 50, PET)],
    } as never);
    combat.units[HERO]!.spellCastEvents[1] = cast(SACRIFICE, 20, HERO, PET) as never;
    attachStackRound(combat, witnessed(lines().join("\n"), START));
    const said = stackProvider().cooldown(
      stackRoundOf(combat),
      HERO,
      SACRIFICE,
      START + 30_000,
      undefined,
      "after",
    );
    expect(said?.code).not.toBe("stack-error");
    expect(said?.state).toBe("down");
  });
});

describe("别处留着的读数,什么变了就要重读", () => {
  /** how often a kept reading of the round is made again */
  const reader = (combat: ReturnType<typeof written>) => {
    let made = 0;
    return () => {
      combatMemo(
        combat,
        "test",
        roundFingerprint(combat, Object.values(combat.units)),
        () => [++made],
      );
      return made;
    };
  };
  const full = () => witnessed(lines().join("\n"), START);

  it("同样的问法不重读;换开关、换未知的处理、换证据都重读", () => {
    use("D", { unknown: "drop" });
    const combat = written();
    const read = reader(combat);
    expect([read(), read()]).toEqual([1, 1]);
    use("D", { unknown: "accuse" });
    expect([read(), read()]).toEqual([2, 2]);
    use("off");
    expect([read(), read()]).toEqual([3, 3]);
    use("A", { unknown: "accuse" });
    expect([read(), read()]).toEqual([4, 4]);
    attachStackRound(combat, witnessed(lines(0, 40).join("\n"), START));
    expect([read(), read()]).toEqual([5, 5]);
  });

  it("换成内容一样的证据:不必重读;别的回合绑了什么,与它无关", () => {
    use("D", { unknown: "drop" });
    const combat = written();
    attachStackRound(combat, full());
    const read = reader(combat);
    expect(read()).toBe(1);
    attachStackRound(combat, full());
    attachStackRound(written(50), full());
    expect(read()).toBe(1);
  });

  it("只有一个单位换了绑定,也重读", () => {
    use("D", { unknown: "drop" });
    const combat = written();
    const read = reader(combat);
    expect(read()).toBe(1);
    attachStackRound(
      { ...combat, units: { [MATE]: combat.units[MATE] } },
      witnessed(lines(0, 40).join("\n"), START),
    );
    expect(read()).toBe(2);
  });
});
