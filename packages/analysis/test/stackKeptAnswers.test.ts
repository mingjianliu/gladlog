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
import { ensureAnalysisData } from "../src/data/ensure";
import { combatMemo, roundFingerprint } from "../src/utils/combatMemo";
import { extractMajorCooldowns } from "../src/utils/cooldowns";
import { ACTION_STACK_FLAGS } from "../src/utils/stackReadiness";
import {
  attachStackRound,
  type StackCut,
  stackProvider,
  type StackRound,
  stackRoundOf,
  stackRoundOfUnit,
} from "../src/utils/stackReadiness";
import { findHeroTalent } from "../src/utils/talents";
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

describe("两个回合不共用答案,也不互相弄脏", () => {
  type Copy = ReturnType<typeof written>;
  // (the fixture numbers its rows on: one made, the others copies of it)
  const made = written();
  made.units[FOE]!.info = { ...made.units[FOE]!.info!, teamId: "1" };
  const evidence = (toS = 60) => witnessed(lines(0, toS).join("\n"), START);
  const bound = (streams = evidence()) => {
    const combat: Copy = structuredClone(made);
    attachStackRound(combat, streams);
    return { combat, streams };
  };
  const say = (combat: Copy, spell: string, s: number, who = MATE) => {
    const said = stackProvider().cooldown(
      stackRoundOf(combat),
      who,
      spell,
      START + s * 1000,
      who,
    );
    return `${said?.state}/${said?.code}`;
  };
  beforeEach(() => use("D", { unknown: "drop" }));

  it("两份拷贝各有各的回合,一字不差也一样;每份自己的单位都绑在自己那份上", () => {
    const [one, other] = [bound().combat, bound().combat];
    expect(stackRoundOf(one)).not.toBe(stackRoundOf(other));
    for (const c of [one, other])
      for (const unit of Object.values(c.units))
        expect(stackRoundOfUnit(unit)).toBe(stackRoundOf(c));
  });

  it("复审 1:只有一个名字不同的两个回合(等长、同一个字符串哈希)各答各的", () => {
    const [A, B] = ["Player-1-1C0F80FA", "Player-1-F10CFFC0"];
    const on = (target: string) => {
      const combat: Copy = structuredClone(made);
      combat.units[HERO]!.spellCastEvents = [];
      combat.units[HERO]!.auraEvents = [];
      combat.units[HERO]!.info = {
        ...combat.units[HERO]!.info!,
        talents: [{ id1: 81616, id2: 102604, count: 1 }],
      };
      for (const id of [A, B])
        combat.units[id] = { ...structuredClone(made.units[MATE]!), id, spellCastEvents: [] };
      combat.units[MATE] = {
        ...structuredClone(made.units[HERO]!),
        id: MATE,
        auraEvents: [],
        spellCastEvents: [cast(PROTECTION, 5, MATE, target) as never],
      };
      for (const id of [A, B])
        combat.units[id]!.auraEvents =
          id === target ? [aura("25771", 5, true, id, MATE) as never] : [];
      attachStackRound(combat, evidence());
      return stackProvider().cooldown(stackRoundOf(combat), HERO, PROTECTION, START + 8000, A);
    };
    expect(on(A)?.code).toMatch(/^forbearance/);
    expect(on(B)?.code).not.toMatch(/^forbearance/);
  });

  it("复审 2:一份的证据、按键被改掉再绑,没动过的那份照旧", () => {
    const [mine, theirs] = [bound(), bound()];
    const before = say(theirs.combat, VIAL, 9);
    expect(before).toBe("ready/opening-roster");
    mine.streams.roundLines!.rows.length = 0;
    attachStackRound(mine.combat, mine.streams);
    mine.combat.units[MATE]!.spellCastEvents[0] = cast(KICK, 12, MATE, FOE) as never;
    expect(say(theirs.combat, VIAL, 9)).toBe(before);
    expect(say(bound().combat, VIAL, 9)).toBe(before);
    expect(say(theirs.combat, VIAL, 14)).toMatch(/^down/);
  });

  it("绑过以后添了行的回合,重新绑就重读", () => {
    const { combat, streams } = bound();
    const first = stackRoundOf(combat);
    expect(say(combat, VIAL, 9)).toBe("ready/opening-roster");
    combat.units[MATE]!.spellCastEvents.unshift(cast(VIAL, 3, MATE) as never);
    attachStackRound(combat, streams);
    expect(stackRoundOf(combat)).not.toBe(first);
    expect(say(combat, VIAL, 9)).toMatch(/^down/);
  });

  it("证据差一行、没有证据:不是同一个", () => {
    const combat: Copy = structuredClone(made);
    const as = (streams: ReturnType<typeof evidence> | undefined) => {
      attachStackRound(combat, streams);
      return stackRoundOf(combat);
    };
    const all = evidence();
    const first = as(all);
    expect(as(all)).toBe(first);
    expect(as(evidence(50))).not.toBe(first);
    expect(as(undefined)).not.toBe(first);
    expect(as(all)).toBe(first);
  });
});

describe("只取决于玩家配置的读数", () => {
  const info = () => ({
    teamId: "0",
    specId: 65,
    talents: [{ id1: 81616, id2: 102604, count: 1 }],
    pvpTalents: [] as string[],
    equipment: [] as unknown[],
  });
  const ids = (i: ReturnType<typeof info>) => {
    const unit = makeUnit("p", { ...paladin, info: i } as never);
    return extractMajorCooldowns(unit, {
      startTime: START,
      endTime: START + 60_000,
      units: { p: unit },
    } as never)
      .map((cd) => cd.spellId)
      .sort();
  };
  it("复审 4:同一个配置对象改了天赋、加了天赋、换了 PvP 天赋,都按现在的读", () => {
    const i = info();
    const had = ids(i);
    expect(had).toContain(PROTECTION);
    i.talents[0]!.count = 0;
    expect(ids(i)).toEqual(ids({ ...info(), talents: [{ ...info().talents[0]!, count: 0 }] }));
    expect(ids(i)).not.toContain(PROTECTION);
    i.talents.push({ id1: 81616, id2: 102604, count: 1 });
    expect(ids(i)).toContain(PROTECTION);
  });

  it("复审 5:留着的不借用配置里的条目:换成等值的一份,再改摘下来的那份,读数不变", () => {
    // (before 12.1.5: the entries go through the trade, which copies)
    const day = (i: ReturnType<typeof info>) => {
      const startTime = Date.UTC(2026, 7, 1);
      const unit = makeUnit("p", {
        ...paladin,
        info: i,
        spellCastEvents: [
          { ...cast("19750", 1), logLine: { ...cast("19750", 1).logLine, timestamp: startTime + 1000 } },
        ],
      } as never);
      return extractMajorCooldowns(unit, {
        startTime,
        endTime: startTime + 60_000,
        units: { p: unit },
      } as never)
        .map((cd) => cd.spellId)
        .sort();
    };
    const i = info();
    const had = day(i);
    expect(had).toContain(PROTECTION);
    const [taken] = i.talents;
    i.talents[0] = { ...taken! };
    taken!.count = 0;
    expect(day({ ...i })).toEqual(had);
  });

  it("复审 5:英雄天赋按数组现在的内容读", () => {
    const talents = [{ id2: 123362 }];
    const first = findHeroTalent(talents)?.name;
    talents[0]!.id2 = 123359;
    expect(findHeroTalent(talents)?.name).toBe(findHeroTalent([{ id2: 123359 }])?.name);
    expect(findHeroTalent(talents)?.name).not.toBe(first);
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

  it("同一份证据再绑一次:不必重读;别的回合绑了什么,与它无关", () => {
    use("D", { unknown: "drop" });
    const combat = written();
    const streams = full();
    attachStackRound(combat, streams);
    const read = reader(combat);
    expect(read()).toBe(1);
    attachStackRound(combat, streams);
    attachStackRound(written(50), full());
    expect(read()).toBe(1);
  });

  it("复审 5:证据改了一行,哈希撞上了也不是同一份", () => {
    use("A", { unknown: "drop" });
    const vial = (streams: ReturnType<typeof full>, combat = round(rogue)) => {
      attachStackRound(combat, streams);
      return stackProvider().cooldown(stackRoundOf(combat), HERO, VIAL, START + 3000, HERO);
    };
    const gate = "ARENA_MATCH_START,572,42,Rated Solo Shuffle,0";
    const streams = full();
    const first = streams.roundLines!.rows[0]!;
    expect(first[1]).toContain(gate);
    // the two lines an FNV-1a of 32 bits cannot tell apart
    first[1] = `${first[1].split("  ")[0]}  ${gate},234375108`;
    const combat = round(rogue);
    expect(vial(streams, combat)?.state).toBe("ready");
    first[1] = `${first[1].split("  ")[0]}  XXXXX_XXXXX_XXXXX,572,42,Rated Solo Shuffle,0,467909655`;
    const again = vial(streams, combat);
    expect(again).toEqual(vial(structuredClone(streams)));
    expect(again?.state).toBe("unknown");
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
