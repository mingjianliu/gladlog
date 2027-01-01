/**
 * The reproductions of the stage-2 review (2026-12-31), one per finding, asked
 * through the readers' own entries. No ruler is used: a check that cuts the
 * round with the code under test agrees with it (P1-1, P1-4).
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  CombatUnitType,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import { cutStackRound } from "../src/actionWindows/roundPrefix";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  cdEverReady,
  cdReadiness,
  unitCooldownThroughout,
} from "../src/utils/cooldowns";
import { openingHistory } from "../src/utils/openingHistory";
import type { RawStreams } from "../src/utils/rawStreams";
import {
  linesAsSource,
  roundLinesOf,
  type RoundLineSource,
  withLineSource,
} from "../src/utils/roundLines";
import {
  attachStackRound,
  backAtMs,
  forgetRoundsForTest,
  PROVEN,
  registerStackProvider,
  stackCounts,
  type StackCut,
  stackHolds,
  stackProvider,
  stackRoundOfUnit,
  STANDING,
} from "../src/utils/stackReadiness";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";
import {
  CALL,
  entryOf,
  FOE,
  HERO,
  KICK,
  lines,
  MATE,
  ownedRow,
  PET,
  rogue,
  round,
  stamp,
  START,
  VIAL,
  witnessed,
} from "./support/stackRounds";

let restore = () => {};
beforeAll(() => ensureAnalysisData());
afterEach(() => {
  restore();
  restore = () => {};
  stackCounts.asked.clear();
});
const use = (...args: Parameters<typeof setActionStack>) => {
  restore();
  restore = setActionStack(...args);
};
const ms = (s: number) => START + s * 1000;
const at = (row: ReturnType<typeof makeSpellCastEvent>, line: number) => {
  row.logLine.lineIndex = line;
  return row;
};
const press = (id: string, s: number, line: number, src = HERO, dest = src) =>
  at(makeSpellCastEvent(id, ms(s), dest, dest, src, src), line);
const aura = (event: LogEvent, id: string, s: number, line: number, src: string, dest: string) =>
  at(makeAuraEvent(event, id, ms(s), src, dest, "DEBUFF"), line);
const APPLIED = LogEvent.SPELL_AURA_APPLIED;
const REMOVED = LogEvent.SPELL_AURA_REMOVED;
/** a pet as the parser has it once the whole round is read */
const petUnit = (ownerId: string, casts: unknown[]) => {
  const { info: _none, ...pet } = makeUnit(PET, { ownerId, spellCastEvents: casts as never });
  return { ...pet, type: CombatUnitType.Pet } as unknown as ReturnType<typeof makeUnit>;
};
const point = (
  combat: AtomicArenaCombat,
  id: string,
  atMs: number,
  cut: StackCut = "after",
) => {
  const a = stackProvider().cooldown(
    stackRoundOfUnit(combat.units[HERO]!)!,
    HERO,
    id,
    atMs,
    HERO,
    cut,
  )!;
  return `${a.state}/${a.code}`;
};

const hunter = {
  spec: CombatUnitSpec.Hunter_BeastMastery,
  class: CombatUnitClass.Hunter,
  info: { talents: [{ id1: 102397, id2: 126461, count: 1 }] },
};
const paladin = {
  spec: CombatUnitSpec.Paladin_Holy,
  class: CombatUnitClass.Paladin,
  info: { teamId: "0", talents: [{ id1: 81616, id2: 102604, count: 1 }] },
};
const BOP = "1022";
const FORBEARANCE = "25771";

describe("P1-1 宠物归谁,只认问的那一刻以前写出来的", () => {
  /** 宠物 2 s 施法、3 s 留下一条踢的光环;归属由 `owned` 行写出(没有就从没写)。
   * 解析器整回合归好的字段照最终归属填。 */
  const petRound = (owner: string | undefined, saidAtS?: number) => {
    const more =
      owner && saidAtS !== undefined
        ? [[saidAtS, ownedRow(PET, owner, saidAtS)] as const]
        : [];
    const combat = round(rogue, {
      streams: witnessed(lines(0, 60, more).join("\n"), START),
      mate: owner === MATE ? { petSpellCastEvents: [press("17253", 2, 40, PET, FOE)] } : {},
    });
    combat.units[PET] = petUnit(owner ?? "", [press("17253", 2, 40, PET, FOE)]);
    combat.units[FOE]!.auraEvents.push(aura(APPLIED, KICK, 3, 41, PET, FOE) as never);
    attachStackRound(combat, stackRoundOfUnit(combat.units[HERO]!)?.streams);
    return combat;
  };

  it("后来才写出归队友:5 s 那一问和从没写过一样,仍是未知", () => {
    use("A", { foeOpening: true });
    expect(point(petRound(undefined), KICK, ms(5))).toBe("unknown/unseen");
    expect(point(petRound(MATE, 30), KICK, ms(5))).toBe("unknown/unseen");
  });
  it("那一刻以前写了归队友:不是自己的痕迹", () => {
    use("A", { foeOpening: true });
    expect(point(petRound(MATE, 2), KICK, ms(5))).toBe("ready/foe-opening");
  });
  it("归属没写出来时,宠物代按过的按钮不答「能按」", () => {
    use("A");
    const cast = press("53271", 4, 40, PET, HERO);
    const asked = (saidAtS: number) => {
      const combat = round(
        { ...hunter, petSpellCastEvents: [cast] },
        {
          streams: witnessed(
            lines(0, 60, [[saidAtS, ownedRow(PET, HERO, saidAtS)]]).join("\n"),
            START,
          ),
        },
      );
      combat.units[PET] = petUnit(HERO, [cast]);
      attachStackRound(combat, stackRoundOfUnit(combat.units[HERO]!)?.streams);
      return point(combat, CALL, ms(6)).split("/")[0];
    };
    expect([asked(4), asked(30)]).toEqual(["down", "unknown"]);
  });
});

/** evidence whose refused presses throw when read */
const broken = () =>
  Object.defineProperty(
    { ...witnessed(lines().join("\n"), START) } as RawStreams,
    "castFailed",
    {
      enumerable: true,
      get() {
        throw new Error("evidence");
      },
    },
  );

// The first review had the ledger read at the refused row where the stack did
// not know. An unknown is today's answer and nothing else since 2026-12-31
// (acceptance of the readers' switch: a stack that knows nothing changes no
// field of any card), whatever is wrong with the rows.
describe("P1-2 被拒的按键:行动栈不知道时,就是关栈的答案", () => {
  const cases = [
    ["没有后来的按键", []],
    ["0.3 秒后成功", [[10.9, 60]]],
    ["同毫秒后一行成功", [[10.6, 60]]],
    ["那一行以前就成功", [[10.6, 40]]],
  ] as Array<[string, Array<[number, number]>]>;
  it.each(cases)("%s", (_, later) => {
    const says = (streams: RawStreams | undefined, arm: "A" | "off") => {
      (arm === "A" ? use : setActionStack)(arm);
      const combat = round(
        { ...rogue, spellCastEvents: later.map(([s, line]) => press(VIAL, s, line)) },
        { streams },
      );
      const r = cdReadiness(entryOf(combat), 10.6, { exact: true, row: { lineIndex: 50 } });
      return [r.said, STANDING.ready(r), STANDING.down(r)];
    };
    const [, ...today] = says(undefined, "off");
    expect(says(undefined, "A")).toEqual(["unknown", ...today]);
    expect(says(broken(), "A")).toEqual(["unknown", ...today]);
  });
});

describe("P1-3 问哪一刻就读到哪一刻", () => {
  const withPress = (s: number, line: number) =>
    round({ ...rogue, spellCastEvents: [press(VIAL, s, line)] });
  it("开门那一毫秒:下一毫秒的成功不算", () => {
    use("A");
    expect(point(withPress(0.001, 60), VIAL, START)).toBe(point(round(rogue), VIAL, START));
    expect(point(withPress(0, 55), VIAL, START, { line: 50 })).toBe(
      point(round(rogue), VIAL, START, { line: 50 }),
    );
  });
  it("5000.75 毫秒:5001 的成功不算,5000 的算", () => {
    use("A");
    expect(point(withPress(5.001, 60), VIAL, START + 5000.75)).toBe("ready/opening-roster");
    expect(point(withPress(5, 60), VIAL, START + 5000.75)).toMatch(/^down/);
    // seconds and back: the same instant, not the one before it
    expect(point(withPress(5, 60), VIAL, START + 5000.0002, "before")).toBe(
      "ready/opening-roster",
    );
  });
  it("开门以前没有回合可问;两毫秒之间没有哪一行", () => {
    use("A");
    const combat = round(rogue);
    expect(point(combat, VIAL, START - 1)).toBe("unknown/outside-round");
    expect(point(combat, VIAL, START + 5000.5, { line: 9 })).toBe("unknown/no-such-row");
  });
});

it("P1-4 按行问:行号在后的一行,时钟倒回去写也不算", () => {
  use("A");
  const asked = (s?: number) =>
    point(
      round({ ...rogue, spellCastEvents: s === undefined ? [] : [press(VIAL, s, 88)] }),
      VIAL,
      ms(5),
      { line: 80 },
    );
  expect([asked(), asked(4.999), asked(5)]).toEqual(Array(3).fill("ready/opening-roster"));
});

describe("P1-5 一直没好:中间变过就不是", () => {
  const combat = () =>
    round({
      ...paladin,
      auraEvents: [
        aura(APPLIED, FORBEARANCE, 4, 40, FOE, HERO),
        aura(REMOVED, FORBEARANCE, 5.2, 41, FOE, HERO),
        aura(APPLIED, FORBEARANCE, 5.6, 42, FOE, HERO),
      ],
    });
  it("自律下来又上去:点答能按,区间不能答一直没好", () => {
    use("A");
    const c = combat();
    expect([5, 5.3, 5.8].map((s) => point(c, BOP, ms(s)).split("/")[0])).toEqual([
      "down",
      "ready",
      "down",
    ]);
    const over = (a: number, b: number) =>
      unitCooldownThroughout(c.units[HERO]!, c, BOP, a, b)!.said;
    expect([over(5, 5.8), over(4.1, 5.1)]).toEqual(["ready", "down"]);
  });
});

it("P1-6 控制的一段读不出来:整段未知,不悄悄退回台账", () => {
  use("B");
  const combat = round({ ...paladin, auraEvents: [aura(APPLIED, "853", 3, 40, FOE, HERO)] });
  const streams = { ...witnessed(lines().join("\n"), START) } as RawStreams;
  Object.defineProperty(streams, "castFailed", {
    enumerable: true,
    get() {
      throw new Error("evidence");
    },
  });
  attachStackRound(combat, streams);
  const held = stackRoundOfUnit(combat.units[HERO]!)!;
  expect(stackProvider().control(held, HERO, BOP, true, ms(5))).toEqual({
    state: "unknown",
    code: "stack-error",
  });
  const holds = stackHolds(held, HERO, BOP, true);
  expect(holds?.map((h) => [h.fromMs, h.state, h.code])).toEqual([
    [combat.startTime, "unknown", "stack-error"],
    [combat.endTime, "unknown", "stack-error"],
  ]);
});

it("P1-7 转好的时刻:指控不拿后来才知道的日期", () => {
  use("A");
  const combat = round({ ...rogue, spellCastEvents: [press(VIAL, 4, 40)] });
  const hero = combat.units[HERO]!;
  const back = (ledgerS: number, say = PROVEN, date?: "logged") =>
    // a base without the last argument ignores it
    (backAtMs as (...a: unknown[]) => number)(ms(ledgerS), hero, VIAL, ms(5), undefined, say, date);
  expect([back(15), back(20)]).toEqual([Infinity, Infinity]);
  // a line that states when it did come back is told so by name
  expect([back(15, STANDING, "logged"), back(20, STANDING, "logged")]).toEqual([ms(15), ms(20)]);
});

it("P2-1 同一份证据改了一行的字、长度没变:按新的读", () => {
  use("A");
  const combat = round(rogue, { streams: undefined });
  const streams = witnessed(lines().join("\n"), START) as RawStreams;
  attachStackRound(combat, streams);
  expect(point(combat, VIAL, ms(3))).toBe("ready/opening-roster");
  const gate = streams.roundLines!.rows[0]!;
  gate[1] = gate[1].replace("ARENA_MATCH_START", "XXXXX_XXXXX_XXXXX");
  attachStackRound(combat, streams);
  expect(point(combat, VIAL, ms(3))).toBe("unknown/unseen");
});

it("P2-2 不到一秒的回合:没有证据是未知,不是「有过」", () => {
  use("A");
  const combat = round(rogue, { streams: undefined, endS: 0.9 });
  expect(cdEverReady(entryOf(combat))).toMatchObject({ said: "unknown" });
});

/** The second round of the same review (2026-12-31). */
describe("第 2 轮:问法", () => {
  /** a sample of the hero's at 10.600 s that names no line */
  const unplaced = {
    ...makeAdvancedAction(ms(10.6), 0, 0, 100, 100),
    advancedActorId: HERO,
  };

  it("同毫秒有一行没行号:别的行照旧只算行号在前的", () => {
    use("A");
    const asked = (more: Array<[number, number]>) =>
      point(
        round({
          ...rogue,
          advancedActions: [unplaced] as never,
          spellCastEvents: more.map(([s, line]) => press(VIAL, s, line)),
        }),
        VIAL,
        ms(10.6),
        { line: 50 },
      );
    // the clock ran back: line 60 is stamped a millisecond earlier
    expect([asked([]), asked([[10.599, 60]])]).toEqual(
      Array(2).fill("ready/opening-roster"),
    );
    expect(asked([[10.599, 40]])).toMatch(/^down/);
  });

  it("5000.994 毫秒:5001 的行不算", () => {
    use("A");
    const withPress = round({ ...rogue, spellCastEvents: [press(VIAL, 5.001, 60)] });
    expect(point(withPress, VIAL, START + 5000.994)).toBe("ready/opening-roster");
    expect(point(withPress, VIAL, START + 5001)).toMatch(/^down/);
  });

  it("新栈说没好、没给日期:指控不拿台账的日期,哪种读法都一样", () => {
    use("A");
    const combat = round({ ...rogue, spellCastEvents: [press(VIAL, 4, 40)] });
    const hero = combat.units[HERO]!;
    const back = (ledgerS: number, date?: "logged") =>
      backAtMs(ms(ledgerS), hero, VIAL, ms(5), undefined, STANDING, date);
    expect([back(15), back(20)]).toEqual([Infinity, Infinity]);
    expect([back(15, "logged"), back(20, "logged")]).toEqual([ms(15), ms(20)]);
  });

  it("有没有过「在手」:自律中间下来过两秒,算有过", () => {
    use("A");
    const DIVINE_SHIELD = "642";
    const combat = round(
      {
        ...paladin,
        auraEvents: [
          aura(APPLIED, FORBEARANCE, 0, 40, FOE, HERO),
          aura(REMOVED, FORBEARANCE, 2, 41, FOE, HERO),
          aura(APPLIED, FORBEARANCE, 4, 42, FOE, HERO),
        ],
      },
      { endS: 6 },
    );
    expect(point(combat, DIVINE_SHIELD, ms(3))).toBe("ready/opening-roster");
    expect(cdEverReady(entryOf(combat, DIVINE_SHIELD))).toMatchObject({ said: "ready" });
  });
});

describe("阶段 3 复审 P2-8 区间的右端和「曾经好过」", () => {
  it("正好在回合终点转好、同一毫秒又按掉:算在手过", () => {
    use("A");
    const combat = round(rogue);
    const real = stackProvider();
    registerStackProvider({
      ...real,
      cooldown: (_r, _u, _id, at, _t, cut) =>
        at === ms(60) && cut === "before"
          ? { state: "ready", code: "forced" }
          : { state: "down", code: "forced", readyMs: ms(at < ms(60) ? 60 : 120) },
    });
    try {
      expect(cdEverReady(entryOf(combat))).toMatchObject({ said: "ready" });
    } finally {
      registerStackProvider(real);
    }
  });
  it("踢 19.9 s 转好、20 s 正好又按下:16–20 s 不能算一直没好", () => {
    use("A");
    const kick = (s: number, line: number) => press(KICK, s, line, HERO, FOE);
    const combat = round({ ...rogue, spellCastEvents: [kick(4.9, 40), kick(20, 90)] });
    const over = (a: number, b: number) =>
      unitCooldownThroughout(combat.units[HERO]!, combat, KICK, a, b)!.said;
    expect([over(6, 19), over(16, 20)]).toEqual(["down", "ready"]);
  });
  it("19 秒的回合,只在 12–13 s 能按:算好过", () => {
    use("A", { foeOpening: true });
    const combat = round(
      {
        ...paladin,
        auraEvents: [
          aura(APPLIED, FORBEARANCE, 0, 40, FOE, HERO),
          aura(REMOVED, FORBEARANCE, 12, 41, FOE, HERO),
          aura(APPLIED, FORBEARANCE, 13, 42, FOE, HERO),
        ],
      },
      { endS: 19 },
    );
    expect(cdEverReady(entryOf(combat, "642"))).toMatchObject({ said: "ready" });
  });
});

it("第 2 轮:开场记录整回合只读一遍,每个切面按行数取", () => {
  use("A", { foeOpening: true });
  const reads = (cuts: number) => {
    // (three copies of one round are read once between them)
    forgetRoundsForTest();
    const combat = round(rogue);
    const held = stackRoundOfUnit(combat.units[HERO]!)!;
    // the round's own lines, as every cut of it reads them
    const { firstOf } = roundLinesOf(
      cutStackRound(held, { ms: ms(1), cut: "after" }).combat,
    );
    let n = 0;
    const { textAt } = firstOf!;
    firstOf!.textAt = (i) => (n++, textAt(i));
    for (let i = 1; i <= cuts; i++)
      expect(point(combat, KICK, ms(2 * i - 1))).toBe("ready/foe-opening");
    return n;
  };
  // the opening rows are quoted at every cut; the walk over the lines is not
  const [eight, sixteen, thirty] = [8, 16, 30].map(reads);
  expect(eight).toBeGreaterThan(0);
  expect((thirty! - sixteen!) / 14).toBeLessThanOrEqual((sixteen! - eight!) / 8);
});

it("第 2 轮:切面的开场记录和从头读那几行的一样", () => {
  const raw = [
    ...lines(0, 20),
    `${stamp(20, 5)}  COMBATANT_INFO,${HERO},1`,
    ...lines(30, 40).slice(4),
  ];
  const whole = linesAsSource(raw);
  const base = { units: {}, startTime: START } as unknown as AtomicArenaCombat;
  for (let n = 0; n <= raw.length; n++) {
    const history = (rows: RoundLineSource) => {
      const h = openingHistory(withLineSource({ ...base }, rows));
      return { ...h, stamps: h.stamps.slice(0, h.seen) };
    };
    const cut = { ...whole, length: n, firstOf: whole };
    expect(history(cut), `${n}`).toEqual(history(linesAsSource(raw.slice(0, n))));
  }
});
