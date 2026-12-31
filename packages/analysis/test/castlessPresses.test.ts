/**
 * Buttons whose press may leave no cast row. The ones that never write one are
 * spent at their evidence; of the rest the evidence is a doubt to the action
 * stack, whatever the ledger makes of it, and nothing to anybody else.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { readFileSync } from "fs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import {
  CASTLESS_DOUBTS,
  CASTLESS_LEDGER_ONLY,
  CASTLESS_PRESSES,
} from "../src/data/auraActivation";
import { ensureAnalysisData } from "../src/data/ensure";
import { standingFlips, unitCooldownEntry } from "../src/utils/cooldowns";
import { LEDGER_PRESS_SOURCES } from "../src/utils/ledgerPressSources";
import {
  ASCENDANCE_ENH_ID,
  AURA_EVIDENCE_WINDOW_S,
} from "../src/utils/offensiveAuraOccurrences";
import { makeReplayCooldown, type ReplayEvidence, STACK_EVIDENCE } from "../src/utils/replayCooldown";
import {
  stackProvider,
  stackRoundOf,
  stackStretches,
} from "../src/utils/stackReadiness";
import { PATCH_1215_GOLIVE_EPOCH_MS } from "../src/utils/talents";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const NOW = Date.UTC(2026, 11, 28);
const HERO = "Player-hero";
const SACRIFICE = "6940";
const QUEEN = "228049";
const WINDS = "384352";
// the talent nodes of Blessing of Sacrifice and of Doom Winds
const NODES = {
  [SACRIFICE]: [{ id1: 81614, id2: 102602, count: 1 }],
  [WINDS]: [{ id1: 80959, id2: 101824, count: 1 }],
  [QUEEN]: [],
};

beforeAll(ensureAnalysisData);
afterEach(() => setActionStack("off"));

type Row = [event: "on" | "off" | "cast", id: string, atS: number];
const KIT = {
  [SACRIFICE]: [CombatUnitClass.Paladin, CombatUnitSpec.Paladin_Holy],
  [QUEEN]: [CombatUnitClass.Paladin, CombatUnitSpec.Paladin_Protection],
  [WINDS]: [CombatUnitClass.Shaman, CombatUnitSpec.Shaman_Enhancement],
} as const;

function roundOf(button: keyof typeof KIT, rows: Row[], start = NOW) {
  // (the rows' order here is the log's)
  const numbered = <T>(e: T, i: number) => {
    Object.assign((e as { logLine: object }).logLine, { lineIndex: i + 1 });
    return e;
  };
  const at = (s: number) => Math.round(start + s * 1000);
  const [unitClass, spec] = KIT[button];
  const hero = makeUnit(HERO, {
    name: "Hero-Time",
    class: unitClass,
    spec,
    info: { teamId: "0", talents: NODES[button], pvpTalents: button === QUEEN ? [QUEEN] : [] },
    spellCastEvents: rows.flatMap(([event, id, s], i) =>
      event === "cast" ? [numbered(makeSpellCastEvent(id, at(s), HERO, HERO, HERO), i)] : [],
    ),
    auraEvents: rows.flatMap(([event, id, s], i) =>
      event === "cast"
        ? []
        : [
            numbered(
              makeAuraEvent(
                event === "on" ? LogEvent.SPELL_AURA_APPLIED : LogEvent.SPELL_AURA_REMOVED,
                id,
                at(s),
                HERO,
                HERO,
                "BUFF",
              ),
              i,
            ),
          ],
    ),
  } as Parameters<typeof makeUnit>[1]);
  const combat = {
    startTime: start,
    endTime: start + 400_000,
    units: { [HERO]: hero },
    startInfo: {},
    rawLines: [],
  } as unknown as AtomicArenaCombat;
  return { hero, combat, at };
}

/** the live replay as the action stack reads it, and as every page does */
const live = (r: ReturnType<typeof roundOf>, id: string, evidence?: ReplayEvidence) => {
  const read = makeReplayCooldown(r.combat, r.hero, undefined, undefined, undefined, evidence);
  return (s: number) => {
    const x = read(r.at(s), "live").find((b) => b.id === id);
    return x ? `${x.state}@${x.pressMs === null ? "-" : (x.pressMs - r.combat.startTime) / 1000}` : "unlisted";
  };
};
const stack = (r: ReturnType<typeof roundOf>, id: string) => {
  setActionStack("D");
  const round = stackRoundOf(r.combat);
  // (asked just past the instant: with the rows of its own millisecond)
  return (s: number) =>
    stackProvider().cooldown(round, HERO, id, r.at(s), undefined, "after")!;
};
/** What the stack says of the button on the rows given, second by second and
 * just around each row, against the same round without its evidence. */
const says = (r: ReturnType<typeof roundOf>, id: string, at: readonly number[]) => {
  const ask = stack(r, id);
  return at.map((s) => {
    const { state, code } = ask(s);
    return state === "unknown" ? code : state;
  });
};

describe("不写施放行的按键:一张清单", () => {
  const ledger = readFileSync(
    new URL("../src/utils/cooldowns.ts", import.meta.url).pathname,
    "utf8",
  );
  const TABLES = [CASTLESS_PRESSES, CASTLESS_DOUBTS, CASTLESS_LEDGER_ONLY];
  /** what the ledger's code and its list of sources, or the list and the
   * three tables, disagree on */
  const gaps = (code: string, sources: typeof LEDGER_PRESS_SOURCES) => {
    const taken = /const rawCasts: ICooldownCast\[\] = \[([^\]]*)\]/
      .exec(code)![1]!
      .match(/\w+/g)!;
    const priced = Object.values(sources).flatMap((x) => x.buttons);
    const said = TABLES.flatMap((t) => Object.keys(t));
    const only = (a: readonly string[], b: readonly string[]) => a.filter((x) => !b.includes(x));
    // the recovery written into the ledger itself takes its buttons from the
    // table the list has, by nothing but the table
    const own = code.slice(
      code.indexOf("const cocoonRawCasts"),
      code.indexOf("const rawCasts: ICooldownCast[]"),
    );
    const doors = [...own.matchAll(/if \((.*spell\.spellId.*)\) \{/g)].map((m) => m[1]!);
    return [
      ...only(taken, Object.keys(sources)),
      ...only(Object.keys(sources), taken),
      ...only(priced, said),
      ...only(said, priced),
      ...only(doors, ["RECIPIENT_AURA_PRESS_IDS.has(spell.spellId)"]),
      ...(doors.length ? [] : ["no door"]),
    ];
  };
  it("台账认按键的每个来源、每个键,恰好在三张表之一", () => {
    expect(gaps(ledger, LEDGER_PRESS_SOURCES)).toEqual([]);
    const all = TABLES.flatMap((t) => Object.keys(t));
    expect(new Set(all).size).toBe(all.length);
  });
  it("只在台账里加一种恢复、给已有的来源加一个键、放宽专用恢复的条件,这条检查都红", () => {
    expect(gaps(ledger.replace("...cocoonRawCasts,", "...cocoonRawCasts, ...newRawCasts,"), LEDGER_PRESS_SOURCES)).toEqual(["newRawCasts"]);
    const { auraRawCasts } = LEDGER_PRESS_SOURCES;
    expect(
      gaps(ledger, {
        ...LEDGER_PRESS_SOURCES,
        auraRawCasts: { buttons: [...auraRawCasts!.buttons, "1"] },
      }),
    ).toEqual(["1"]);
    const door = "RECIPIENT_AURA_PRESS_IDS.has(spell.spellId)";
    expect(ledger.split(door)).toHaveLength(2);
    expect(
      gaps(ledger.replace(door, `${door} || spell.spellId === "33206"`), LEDGER_PRESS_SOURCES),
    ).toHaveLength(1);
    expect(
      gaps(ledger.replace(door, '["116849", "33206"].includes(spell.spellId)'), LEDGER_PRESS_SOURCES),
    ).toHaveLength(1);
  });
  it("升腾赠送的窗口就是进攻大招那边认赠送的窗口", () => {
    expect(CASTLESS_DOUBTS[WINDS]!.given).toEqual({
      by: "cast",
      id: ASCENDANCE_ENH_ID,
      withinMs: AURA_EVIDENCE_WINDOW_S * 1000,
    });
  });
});

describe("行动栈:没有施放行的证据只产生「不知道」", () => {
  const BEFORE = PATCH_1215_GOLIVE_EPOCH_MS - 30 * 86_400_000;
  const EDGE = PATCH_1215_GOLIVE_EPOCH_MS - 3_600_000;
  const SELF = "no-cast-row:6940";
  const STORM = "no-cast-row:466772";
  const MARK = "no-cast-row:228049";

  it("牺牲祝福:从那一行起到「若真是按键也转好了」为止答不知道,从不答没好或好了", () => {
    const rows: Row[] = [["cast", SACRIFICE, 10], ["on", SACRIFICE, 10], ["off", SACRIFICE, 22]];
    const r = roundOf(SACRIFICE, [...rows, ["on", SACRIFICE, 200], ["off", SACRIFICE, 212]]);
    expect(says(r, SACRIFICE, [199.999, 200, 201.5, 201.501, 260, 319.999, 320])).toEqual([
      "ready", SELF, SELF, SELF, SELF, SELF, "ready",
    ]);
    // 问的是那一毫秒之前:还没有这一行
    expect(stackProvider().cooldown(stackRoundOf(r.combat), HERO, SACRIFICE, r.at(200), undefined, "before")!.state).toBe("ready");
  });
  it("施放行晚到、早到都按施放行:它之前不知道,它之后照常", () => {
    const late = roundOf(SACRIFICE, [
      ["cast", SACRIFICE, 10],
      ["on", SACRIFICE, 10],
      ["on", SACRIFICE, 300],
      ["cast", SACRIFICE, 301.4],
    ]);
    expect(says(late, SACRIFICE, [299.9, 300.001, 301.399, 301.4])).toEqual(["ready", SELF, SELF, "down"]);
    const early = roundOf(WINDS, [["cast", WINDS, 100], ["on", "466772", 101.4]], BEFORE);
    expect(says(early, WINDS, [100, 101.4, 150, 161])).toEqual(["down", "down", "down", "ready"]);
  });
  it("疑问还开着时又写了一次按键:从那一行起照常", () => {
    const r = roundOf(SACRIFICE, [["on", SACRIFICE, 100], ["cast", SACRIFICE, 150]]);
    expect(says(r, SACRIFICE, [149, 150, 200, 219, 269, 271])).toEqual([SELF, "down", "down", "down", "down", "ready"]);
  });
  // review 2026-12-31: 1.5 s after the buff the stack said "down until 160 s",
  // and took it back when Ascendance came
  it.each([0, 0.02, 2.5, 3])("升腾在增益之后 %s 秒才写:之前不知道,一写就恢复原状", (lag) => {
    const r = roundOf(WINDS, [["cast", WINDS, 10], ["on", "466772", 100], ["cast", "114051", 100 + lag]], BEFORE);
    const before = [100, 101.502].filter((s) => s < 100 + lag);
    expect(says(r, WINDS, before)).toEqual(before.map(() => STORM));
    expect(says(r, WINDS, [100 + lag, 104, 150, 161])).toEqual(["ready", "ready", "ready", "ready"]);
  });
  it("升腾早于增益也是赠送;超出窗口就不是", () => {
    const at = (s: number) => roundOf(WINDS, [["cast", WINDS, 10], ["cast", "114051", s], ["on", "466772", 100]], BEFORE);
    expect(says(at(97), WINDS, [100, 130])).toEqual(["ready", "ready"]);
    expect(says(at(96.9), WINDS, [100, 130])).toEqual([STORM, STORM]);
  });
  it.each([["旧版本", BEFORE], ["现行版本", NOW], ["说不清是哪边", EDGE]])("毁灭之风,%s的日志:一样", (_, start) => {
    const r = roundOf(WINDS, [["cast", WINDS, 10], ["on", "466772", 100], ["cast", WINDS, 101.4]], start);
    expect(says(r, WINDS, [99, 100.01, 101.399, 101.4, 155, 162])).toEqual(["ready", STORM, STORM, "down", "down", "ready"]);
    const alone = roundOf(WINDS, [["cast", WINDS, 10], ["on", "466772", 100]], start);
    expect(says(alone, WINDS, [101.502, 159.9, 160])).toEqual([STORM, STORM, "ready"]);
  });
  it("女王:礼物就在旁边(前后 50 毫秒)是触发,不留疑问;差 51 毫秒、什么都没有都不知道", () => {
    const at = (gift: number | undefined) => {
      const r = roundOf(QUEEN, [
        ["on", QUEEN, 100],
        ...(gift === undefined ? [] : [["on", "393879", 100 + gift] as Row]),
      ]);
      return says(r, QUEEN, [99, 102, 339, 341]);
    };
    const [clear] = [says(roundOf(QUEEN, []), QUEEN, [99, 102, 339, 341])];
    expect(clear).not.toContain(MARK);
    for (const gift of [0, 0.05, -0.05]) expect(at(gift), String(gift)).toEqual(clear);
    for (const gift of [undefined, 0.051, -0.051])
      expect(at(gift), String(gift)).toEqual([clear[0], MARK, MARK, clear[3]]);
  });
  it("女王:后来才写的施放行不回头替标记作证", () => {
    const rows: Row[] = [["cast", QUEEN, 5], ["on", QUEEN, 5.02], ["on", QUEEN, 390]];
    const cast: Row = ["cast", QUEEN, 391.4];
    const [without, withIt] = [rows, [...rows, cast]].map((x) => says(roundOf(QUEEN, x), QUEEN, [390.001, 391.399]));
    expect(withIt).toEqual(without);
    expect(withIt).toEqual([MARK, MARK]);
  });
  it("回放的读法不带这些证据,从不写行的两个键照旧当场就扣", () => {
    const r = roundOf(SACRIFICE, [["on", SACRIFICE, 100], ["off", SACRIFICE, 112]]);
    for (const evidence of [undefined, STACK_EVIDENCE])
      expect(live(r, SACRIFICE, evidence)(110)).toBe("unknown@-");
    expect(Object.keys(CASTLESS_PRESSES)).toEqual(["5384", "206803"]);
  });

  // Fourth review, 2026-12-31: Ascendance logged 0.7 s after the buff. The
  // question at 100.120 s stays unknown whatever comes later; so must every
  // reader that goes over a stretch, or asks both sides of a row.
  describe.each([["先前没按过(好了)", 10], ["先前刚按过(没好)", 75]])("%s", (_, first) => {
    const rows = (...more: Row[]): Row[] => [["cast", WINDS, first], ...more];
    const doubt: Row = ["on", "466772", 100.1];
    const gift: Row = ["cast", "114051", 100.8];
    const at = (r: ReturnType<typeof roundOf>, s: number) => {
      setActionStack("D");
      return stackStretches(stackRoundOf(r.combat), HERO, WINDS, r.at(200))!
        .filter((x) => x.fromMs <= r.at(s))
        .at(-1)!.state;
    };
    it("后来的赠送抹不掉中间那段不知道", () => {
      const [without, withIt] = [rows(doubt), rows(doubt, gift)].map((x) => roundOf(WINDS, x, BEFORE));
      expect([at(without!, 100.12), at(withIt!, 100.12)]).toEqual(["unknown", "unknown"]);
      // 赠送一写,恢复原状
      expect(at(withIt!, 100.8)).toBe(first === 10 ? "ready" : "down");
      setActionStack("D");
      const entry = unitCooldownEntry(withIt!.hero, withIt!.combat, WINDS)!;
      expect(standingFlips(entry, 200)!.unproven).toContainEqual({ fromSeconds: 100.1, toSeconds: 100.8 });
      setActionStack("D");
      const ever = stackProvider().everPlaces(stackRoundOf(withIt!.combat), HERO)!;
      expect(ever).toEqual(expect.arrayContaining([withIt!.at(100.1), withIt!.at(100.8)]));
    });
    it("同一毫秒:行号不知道的一行,赠送写在后面也还是不知道", () => {
      // 行 2 光环、行 3 被拒、行 4 升腾,都在 100 秒
      const says = (more: Row[], cut: { line?: number }) => {
        const r = roundOf(WINDS, rows(["on", "466772", 100], ...more), BEFORE);
        setActionStack("D");
        return stackProvider().cooldown(stackRoundOf(r.combat), HERO, WINDS, r.at(100), undefined, cut)!.state;
      };
      const same: Row = ["cast", "114051", 100];
      expect(says([], {})).toBe("unknown");
      expect(says([same], { line: 3 })).toBe("unknown");
      expect(says([same], {})).toBe("unknown");
    });
  });
});
