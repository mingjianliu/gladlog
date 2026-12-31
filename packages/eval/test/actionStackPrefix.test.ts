/**
 * The adapter's acceptance check on the reproductions of the round-2 review
 * (part A): each is a round whose answer moved when rows after the asked place
 * were added. `it.fails` = the check is red on it today; it turns into a
 * failure of its own as soon as the adapter is right, and is then an `it`.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import type { RawStreams } from "@gladlog/analysis/src/utils/rawStreams";
import {
  attachStackRound,
  stackRoundOfUnit,
} from "@gladlog/analysis/src/utils/stackReadiness";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
} from "../../analysis/test/ported/testHelpers";
import {
  CALL,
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
} from "../../analysis/test/support/stackRounds";
import {
  answer,
  type Cut,
  cutRound,
  pointIntervalMismatch,
  prefixMismatch,
  type Question,
} from "../src/actionStack/prefix";

const ms = (s: number) => Math.round(START + s * 1000);
/** a row at `s` seconds whose place in the log is `line` */
const at = (row: ReturnType<typeof makeSpellCastEvent>, line: number) => {
  row.logLine.lineIndex = line;
  return row;
};
const press = (id: string, s: number, line: number, src = HERO, dest = src) =>
  at(makeSpellCastEvent(id, ms(s), dest, dest, src, src), line);
const aura = (
  event: LogEvent,
  id: string,
  s: number,
  line: number,
  src: string,
  dest: string,
) => at(makeAuraEvent(event, id, ms(s), src, dest, "DEBUFF"), line);

let restore = () => {};
beforeAll(() => ensureAnalysisData());
afterEach(() => {
  restore();
  restore = () => {};
});
const use = (...args: Parameters<typeof setActionStack>) => {
  restore();
  restore = setActionStack(...args);
};
const streamsOf = (combat: AtomicArenaCombat): RawStreams =>
  stackRoundOfUnit(combat.units[HERO]!)!.streams!;
/** the mismatch at a question the hero is asked */
const moved = (
  combat: AtomicArenaCombat,
  q: Omit<Question, "unitId" | "ms"> & { s: number; toS?: number },
) => {
  const { s, toS, ...rest } = q;
  return prefixMismatch(combat, streamsOf(combat), {
    ...rest,
    unitId: HERO,
    ms: ms(s),
    ...(toS !== undefined && { toMs: ms(toS) }),
  });
};

const priest = {
  spec: CombatUnitSpec.Priest_Shadow,
  class: CombatUnitClass.Priest,
  info: { teamId: "0", talents: [{ id1: 82665, id2: 103808, count: 1 }] },
};
const paladin = {
  spec: CombatUnitSpec.Paladin_Holy,
  class: CombatUnitClass.Paladin,
  info: { teamId: "0", talents: [{ id1: 81616, id2: 102604, count: 1 }] },
};
const hunter = {
  spec: CombatUnitSpec.Hunter_BeastMastery,
  class: CombatUnitClass.Hunter,
  info: { talents: [{ id1: 102397, id2: 126461, count: 1 }] },
};
const SILENCE = "15487";
const BOP = "1022";
const FORBEARANCE = "25771";

describe("尺子自己", () => {
  it("按行切:同毫秒只留问的那一行之前写的;没有行号的不算", () => {
    const combat = round({
      ...rogue,
      spellCastEvents: [press(VIAL, 5, 10), press(KICK, 5, 12), press(VIAL, 6, 20)],
    });
    use("A");
    attachStackRound(combat, witnessed(lines().join("\n"), START));
    const kept = (s: number, cut: Cut) =>
      cutRound(combat, streamsOf(combat), ms(s), cut).round.units[HERO]!
        .spellCastEvents.map((e) => e.logLine.lineIndex);
    expect(kept(5, "before")).toEqual([]);
    expect(kept(5, { line: 12 })).toEqual([10]);
    expect(kept(5, "after")).toEqual([10, 12]);
  });
  it("切过的回合重问:普通按键前后都不变", () => {
    use("A", { foeOpening: true });
    const combat = round({ ...rogue, spellCastEvents: [press(VIAL, 11, 50)] });
    for (const s of [5, 10.9, 11.4, 30])
      for (const read of ["cooldown", "span"] as const)
        expect(
          moved(combat, { read, spellId: VIAL, s, cut: "after" }),
          `${read} ${s}`,
        ).toBeUndefined();
  });
});

describe("点与区间问的是同一个问题(阶段 1 复审 6)", () => {
  it("自律只在圣骑士自己身上:按钮还能给队友,点和区间都答「可用」", () => {
    use("A");
    const combat = round({
      ...paladin,
      auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, FORBEARANCE, 5, 40, FOE, HERO)],
    });
    const q = { unitId: HERO, spellId: BOP, ms: ms(10), cut: "after" as const };
    expect(answer(combat, { ...q, read: "span" }).state).toBe("ready");
    expect(answer(combat, { ...q, read: "cooldown" }).state).toBe("down");
    expect(pointIntervalMismatch(combat, { ...q, read: "span" })).toBeUndefined();
  });
});

describe("A 段复现:以后的行改了以前的答案", () => {
  it.fails("A1 光环先到、成功行后到:10.050 s 的消耗不见了", () => {
    use("A");
    const combat = round(
      { ...priest, spellCastEvents: [press(SILENCE, 10.1, 60, HERO, MATE)] },
      {
        mate: {
          reaction: CombatUnitReaction.Hostile,
          auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, SILENCE, 10, 50, HERO, MATE)],
        },
      },
    );
    expect(
      moved(combat, { read: "cooldown", spellId: SILENCE, s: 10.05, cut: "after" }),
    ).toBeUndefined();
  });

  it.fails("A2 被拒按键:0.3 s 以后的成功把它说成没好", () => {
    use("A");
    const combat = round({ ...rogue, spellCastEvents: [press(VIAL, 10.9, 60)] });
    expect(
      moved(combat, { read: "refused", spellId: VIAL, s: 10.6, cut: { line: 50 } }),
    ).toBeUndefined();
  });

  it.fails("A2 按键前:0.35 s 以后才挂上的自律", () => {
    use("A");
    const combat = round(paladin, {
      mate: {
        auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, FORBEARANCE, 6.35, 60, FOE, MATE)],
      },
    });
    expect(
      moved(combat, {
        read: "beforePress",
        spellId: BOP,
        s: 6,
        cut: "before",
        targetId: MATE,
      }),
    ).toBeUndefined();
  });

  it.fails("A3 同毫秒:后一行的宠物效果", () => {
    use("A");
    const combat = round({
      ...hunter,
      petSpellCastEvents: [
        press("53271", 16.535, 100, PET, HERO),
        press("54216", 16.535, 102, PET, HERO),
      ],
    });
    expect(
      moved(combat, { read: "cooldown", spellId: CALL, s: 16.535, cut: { line: 101 } }),
    ).toBeUndefined();
  });

  it.fails("A3 同毫秒:别人挂在队友身上的自律已经写了,行查询没看见", () => {
    use("A");
    const combat = round(paladin, {
      mate: {
        auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, FORBEARANCE, 6, 70, FOE, MATE)],
      },
    });
    expect(
      moved(combat, {
        read: "cooldown",
        spellId: BOP,
        s: 6,
        cut: { line: 80 },
        targetId: MATE,
      }),
    ).toBeUndefined();
  });

  it.fails("A3 公共冷却:同毫秒后几行的解控与施法", () => {
    use("D");
    const combat = round({
      ...paladin,
      advancedActions: [2, 4, 6, 8, 9.9].map((s, i) =>
        at(makeAdvancedAction(ms(s), 0, 0, 100, 100), 10 + i),
      ) as never,
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "853", 7, 20, FOE, HERO),
        aura(LogEvent.SPELL_AURA_REMOVED, "853", 10, 30, FOE, HERO),
      ],
      spellCastEvents: [press("20473", 2.5, 12), press("20473", 10, 31, HERO, FOE)],
    });
    expect(
      moved(combat, { read: "gcd", spellId: BOP, s: 10, cut: { line: 28 } }),
    ).toBeUndefined();
  });

  it.fails("A4 区间跳过显示宽限那半秒:点答未知、区间答没好", () => {
    use("A");
    const combat = round({
      ...priest,
      spellCastEvents: [press(SILENCE, 11, 50, HERO, FOE)],
    });
    const q = { unitId: HERO, spellId: SILENCE, cut: "after" as const };
    expect(
      pointIntervalMismatch(combat, { ...q, read: "span", ms: ms(40.7) }),
    ).toBeUndefined();
    expect(
      pointIntervalMismatch(combat, {
        ...q,
        read: "downThrough",
        ms: ms(40.6),
        toMs: ms(40.8),
      }),
    ).toBeUndefined();
  });

  it.fails("A4 证据断档的边界:后来的按键把 12.003 挪到 12.000", () => {
    use("A");
    const combat = round(
      { ...rogue, spellCastEvents: [press(VIAL, 14, 50)] },
      { streams: witnessed(lines(0, 6).join("\n"), START) },
    );
    const mismatched = [12, 12.001, 12.002].flatMap((s) => {
      const q = { unitId: HERO, spellId: VIAL, cut: "after" as const, ms: ms(s) };
      return [
        pointIntervalMismatch(combat, { ...q, read: "span" }),
        moved(combat, { read: "span", spellId: VIAL, s, cut: "after" }),
      ].filter(Boolean);
    });
    expect(mismatched).toEqual([]);
  });

  it.fails("A14 开场证明:30 s 的宠物施法倒过来作废 5 s 的证明", () => {
    use("A", { foeOpening: true });
    const trace = aura(LogEvent.SPELL_AURA_APPLIED, KICK, 3, 40, PET, FOE);
    const combat = round({
      ...rogue,
      petSpellCastEvents: [press("17253", 30, 90, PET, FOE)],
    });
    combat.units[FOE]!.auraEvents.push(trace as never);
    expect(
      moved(combat, { read: "cooldown", spellId: KICK, s: 5, cut: "after" }),
    ).toBeUndefined();
  });
});

describe("看清楚红在哪", () => {
  it("记下现在各条的两侧答案", () => {
    use("A");
    const combat = round(paladin);
    expect(
      answer(combat, { read: "cooldown", unitId: HERO, spellId: BOP, ms: ms(6), cut: "after" })
        .state,
    ).toBe("ready");
  });
});
