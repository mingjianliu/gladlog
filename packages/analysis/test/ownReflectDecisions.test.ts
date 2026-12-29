/**
 * User ruling 2026-12-27 (advice repair 01b, "C"): the owner's own cd-hoarded
 * candidate stays as it is, and beside it the log's facts about the owner's
 * reflect press — when, what was turned back while its aura was up, and the
 * HP before, at and after it — so the reader can judge whether another
 * defensive was still owed.
 */
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  ownReflectDecisions,
  parseOwnReflectNote,
} from "../src/analysis/ownReflectDecisions";
import type { CandidateEvent } from "../src/analysis/types";
import { ensureAnalysisData } from "../src/data/ensure";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
/** explicit log order inside a millisecond; unset rows keep the helper's */
const lined = <T extends { logLine: object }>(row: T, line?: number): T =>
  line === undefined ? row : { ...row, logLine: { ...row.logLine, lineIndex: line } };
const hp = (s: number, pct: number, line?: number, id = "War") =>
  lined(
    {
      ...makeAdvancedAction(at(s), 0, 0, 100_000, pct * 1000),
      advancedActorId: id,
      srcUnitId: id,
    } as unknown as { logLine: object },
    line,
  );
const press = (s: number, line?: number, id = "War", spellId = "23920") =>
  lined(
    {
      ...makeSpellCastEvent(spellId, at(s), LogEvent.SPELL_CAST_SUCCESS),
      srcUnitId: id,
      destUnitId: id,
      spellName: "Spell Reflection",
    } as unknown as { logLine: object },
    line,
  );
const SPELL_IDS: Record<string, string> = { "Stellar Flare": "202347", Starsurge: "78674", Wrath: "190984" };
const reflected = (
  s: number,
  spellName: string,
  o: { src?: string; dest?: string; line?: number } = {},
) => ({
  // a real id reads its English name from the data; an invented name keeps its own words
  spellId: SPELL_IDS[spellName] ?? `99990${spellName.length}`,
  spellName,
  missType: "REFLECT",
  srcUnitId: o.src ?? "Druid",
  destUnitId: o.dest ?? "War",
  timestamp: at(s),
  logLine: { timestamp: at(s), ...(o.line === undefined ? {} : { lineIndex: o.line }) },
});
/** the reflect's own aura on the owner, applied by `src` */
const aura = (fromS: number, toS: number, src = "War") => [
  makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "23920", at(fromS), src, "War", "BUFF"),
  makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "23920", at(toS), src, "War", "BUFF"),
];
const combat = (units: ICombatUnit[], end = 150): AtomicArenaCombat =>
  ({
    startTime: T0,
    endTime: at(end),
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  }) as AtomicArenaCombat;
const hoard = (t: number, facts: Record<string, string> = {}): CandidateEvent => ({
  id: `cd-hoarded:War:War:${t}`,
  type: "cd-hoarded",
  t,
  unitNames: [],
  facts: { crisisUnit: "War", own: "yes", ...facts },
});
const enemy = () => makeUnit("Druid", { info: {}, reaction: 2 } as never);
const unit = (o: Record<string, unknown>, name?: string): ICombatUnit =>
  Object.assign(makeUnit("War", { info: {}, ...(name ? { name } : {}), ...o } as never), {
    missesIn: (o.missesIn as object[] | undefined) ?? [],
  }) as ICombatUnit;
const note = (owner: ICombatUnit, event = hoard(65)) =>
  ownReflectDecisions(combat([owner, enemy()]), owner, [event])[0]?.note;

beforeAll(() => ensureAnalysisData());

// 4474203d r2 shape: the low is BEFORE the press
const war = (extra: Record<string, unknown> = {}) =>
  unit({
    spellCastEvents: [press(66.725)],
    auraEvents: aura(66.725, 71.725),
    missesIn: [reflected(66.831, "Stellar Flare")],
    advancedActions: [hp(63.9, 40), hp(64.739, 2), hp(65.674, 38), hp(67.5, 30), hp(69.0, 55)],
    ...extra,
  });

describe("本人危机候选旁的本人反射事实", () => {
  it("按键、光环、光环期间的反射行、按键前后血线各带时刻；低点在按键之前就写在之前", () => {
    const owner = war();
    const [out] = ownReflectDecisions(combat([owner, enemy()]), owner, [hoard(65)]);
    expect(out!.eventId).toBe("cd-hoarded:War:War:65");
    expect(out!.note).toBe(
      "Own reflect — `War` pressed `Spell Reflection` at 66.725s (1.725s after facts.t); its aura on `War` is logged from 66.725s to 71.725s; REFLECT rows on `War` while that aura was up: `Stellar Flare` from `Druid` at 66.831s; HP of `War`: lowest from 63.5s to the press 2% at 64.739s; 38% at the press; lowest from the press to 71.725s 30% at 67.5s (read to the end of the reflect's own aura)",
    );
    expect(out!.evidence).toEqual([
      {
        kind: "ownReflect", spellId: "23920", unit: "War", atS: 66.725, fromCrisisMs: 1725,
        aura: { fromS: 66.725, toS: 71.725 },
        rows: [{ spell: "Stellar Flare", caster: "Druid", atS: 66.831 }], otherRows: [],
        before: { pct: 2, atS: 64.739 }, atPress: 38, after: { pct: 30, atS: 67.5 },
        fromS: 63.5, readToS: 71.725, readEnd: "reflectEnd",
      },
    ]);
  });
  it("按了但光环期间没有反射行：写没有，不写成功", () => {
    expect(note(war({ missesIn: [] }))).toContain("while that aura was up: none logged; HP of");
  });
  it("按键之前的反射行、别人身上的反射行不算这次按键的", () => {
    const owner = war({
      missesIn: [reflected(66.0, "Stellar Flare"), reflected(66.9, "Stellar Flare", { dest: "Mate" })],
    });
    expect(note(owner)).toContain("while that aura was up: none logged; HP of");
  });
  it("同一法术多段：合并写次数", () => {
    const owner = war({ missesIn: [reflected(66.831, "Starsurge"), reflected(68.2, "Starsurge")] });
    expect(note(owner)).toContain("`Starsurge` from `Druid` at 66.831s, 68.2s (2 rows); HP of");
  });
  it("窗口外的按键、队友的危机、别的候选类型：不出说明", () => {
    const owner = war();
    const c = combat([owner, enemy()]);
    expect(ownReflectDecisions(c, owner, [hoard(40)])).toEqual([]);
    expect(ownReflectDecisions(c, owner, [hoard(65, { crisisUnit: "Mate", own: "no" })])).toEqual([]);
    expect(ownReflectDecisions(c, owner, [{ ...hoard(65), type: "death" }])).toEqual([]);
  });
  it("没有血量读数：各段写没有读数", () => {
    expect(note(war({ advancedActions: [] }))).toContain(
      "HP of `War`: no reading from 63.5s to the press; no reading at the press; no reading from the press to 71.725s",
    );
  });
  it("本人在窗口内死亡：读到死亡为止", () => {
    expect(note(war({ deathRecords: [{ timestamp: at(68) }] }))).toContain(
      "lowest from the press to 68s 30% at 67.5s (read to `War`'s death)",
    );
  });
});

describe("codex round 1", () => {
  it("#1 按键那一毫秒按行序分：之前的低点和反射行不写到按键之后", () => {
    const owner = unit({
      spellCastEvents: [press(66, 92)],
      // the APPLIED row sits right after the cast row, in its millisecond
      auraEvents: aura(66, 71).map((e, i) => lined(e as { logLine: object }, i === 0 ? 93 : 500)),
      missesIn: [reflected(66, "Starsurge", { line: 89 }), reflected(66, "Wrath", { line: 95 })],
      advancedActions: [hp(64, 60, 10), hp(66, 2, 90), hp(66, 42, 91), hp(66, 46, 94), hp(68, 50, 120)],
    });
    const text = note(owner)!;
    expect(text).toContain("lowest from 63.5s to the press 2% at 66s; 42% at the press; lowest from the press to 71s 46% at 66s");
    expect(text).toContain("while that aura was up: `Wrath` from `Druid` at 66s; HP of");
    expect(text).not.toContain("Starsurge");
  });
  it("#2 窗口按真实死亡时刻截，不按取整后的 windowS：死前的反射行、低点和按键都在", () => {
    const base = {
      auraEvents: aura(66, 71),
      missesIn: [reflected(68.02, "Starsurge")],
      advancedActions: [hp(64, 60), hp(66.5, 39), hp(68.03, 3)],
      deathRecords: [{ timestamp: at(68.04) }],
    };
    const text = note(unit({ ...base, spellCastEvents: [press(66)] }), hoard(65, { windowS: "3.0" }))!;
    expect(text).toContain("`Starsurge` from `Druid` at 68.02s");
    expect(text).toContain("lowest from the press to 68.04s 3% at 68.03s (read to `War`'s death)");
    const late = unit({ ...base, spellCastEvents: [press(68.01)], auraEvents: aura(68.01, 73) });
    expect(note(late, hoard(65, { windowS: "3.0" }))).toContain("pressed `Spell Reflection` at 68.01s");
  });
  it("#4 光环结束后的反射行不归给这次按键", () => {
    const owner = unit({
      spellCastEvents: [press(66)],
      auraEvents: aura(66, 66.3),
      missesIn: [reflected(68.2, "Starsurge")],
    });
    expect(note(owner)).toContain(
      "its aura on `War` is logged from 66s to 66.3s; REFLECT rows on `War` while that aura was up: none logged; other REFLECT rows on `War` from the press to 70s, not attributed to this press: `Starsurge` from `Druid` at 68.2s; HP of",
    );
  });
  it("#4 读不到按键自己的光环：反射行照列，不归给按键", () => {
    const owner = unit({ spellCastEvents: [press(66)], missesIn: [reflected(68.2, "Starsurge")] });
    expect(note(owner)).toContain(
      "(1s after facts.t); its aura is not read in the log; other REFLECT rows on `War` from the press to 70s, not attributed to this press: `Starsurge` from `Druid` at 68.2s; HP of",
    );
  });
  it("#4 别人放的同名光环不当成本人这次按键的光环", () => {
    const owner = unit({
      spellCastEvents: [press(68.1)],
      auraEvents: [...aura(68, 73, "Other"), ...aura(68.1, 68.5)].sort(
        (a, b) => a.timestamp - b.timestamp,
      ),
    });
    expect(note(owner)).toContain("its aura on `War` is logged from 68.1s to 68.5s;");
  });
  it("#5 名字相同的队友候选（own=no）不挂本人的反射说明", () => {
    const owner = war();
    const mate: CandidateEvent = { ...hoard(65, { own: "no" }), id: "cd-hoarded:War:Mate:65" };
    expect(ownReflectDecisions(combat([owner, enemy()]), owner, [mate])).toEqual([]);
  });
  it("#5 两个名册上认不出的施法者各列一条", () => {
    const owner = war({
      missesIn: [reflected(66.9, "Wrath", { src: "x1" }), reflected(67.2, "Wrath", { src: "x2" })],
    });
    expect(note(owner)).toContain("`Wrath` from `unknown` at 66.9s, `Wrath` from `unknown` at 67.2s; HP of");
  });
  it("#6 名字里带空格、竖线、像时刻的字样：回读不当成结构", () => {
    const owner = unit(
      {
        spellCastEvents: [press(66.725)],
        auraEvents: aura(66.725, 71.725),
        missesIn: [reflected(66.9, "Chaos Bolt at 3s"), reflected(67.2, "Chaos | Bolt")],
        advancedActions: [hp(64.739, 2), hp(67.5, 30)],
      },
      "War-Area 52",
    );
    const text = ownReflectDecisions(combat([owner, enemy()]), owner, [
      hoard(65, { crisisUnit: "War-Area 52" }),
    ])[0]!.note;
    expect(parseOwnReflectNote(text)).toEqual([
      {
        unit: "War-Area 52", spell: "Spell Reflection", pressS: 66.725, fromCrisisS: 1.725,
        aura: { fromS: 66.725, toS: 71.725 }, rowTimesS: [66.9, 67.2],
        fromS: 63.5, readToS: 71.725,
        before: { pct: 2, atS: 64.739 }, atPress: 2, after: { pct: 30, atS: 67.5 },
        readEnd: "the end of the reflect's own aura",
      },
    ]);
  });
  it("说明能被自己的回读函数读回（含未归属的反射行和缺读数）", () => {
    const owner = unit({
      spellCastEvents: [press(66)],
      auraEvents: aura(66, 66.3),
      missesIn: [reflected(68.2, "Starsurge"), reflected(69, "Starsurge")],
    });
    expect(parseOwnReflectNote(note(owner)!)).toEqual([
      {
        unit: "War", spell: "Spell Reflection", pressS: 66, fromCrisisS: 1,
        aura: { fromS: 66, toS: 66.3 }, rowTimesS: [],
        other: { toS: 70, timesS: [68.2, 69] },
        fromS: 63.5, readToS: 70, readEnd: "this response window's end",
      },
    ]);
    expect(parseOwnReflectNote("Observed responses — x")).toBeUndefined();
  });
});

describe("codex round 2", () => {
  const auraRows = (fromS: number, toS: number, removedLine?: number) => {
    const [applied, removed] = aura(fromS, toS);
    return [applied, lined(removed as { logLine: object }, removedLine)];
  };
  it("光环开始之前、结束那一毫秒里晚于移除行的反射行不归给按键", () => {
    const owner = unit({
      spellCastEvents: [press(66)],
      auraEvents: auraRows(66.2, 69, 170),
      missesIn: [
        reflected(66.1, "Wrath"),
        reflected(69, "Starsurge", { line: 169 }),
        reflected(69, "Stellar Flare", { line: 171 }),
      ],
    });
    expect(note(owner)).toContain(
      "while that aura was up: `Starsurge` from `Druid` at 69s; other REFLECT rows on `War` from the press to 70s, not attributed to this press: `Wrath` from `Druid` at 66.1s, `Stellar Flare` from `Druid` at 69s; HP of",
    );
  });
  it("两次按键都挨着同一条光环：谁也不配，反射行都不归属", () => {
    const owner = unit({
      spellCastEvents: [press(66), press(66.25)],
      auraEvents: aura(66, 69),
      missesIn: [reflected(66.1, "Wrath"), reflected(66.5, "Starsurge")],
    });
    const text = note(owner)!;
    expect(text).not.toContain("while that aura was up");
    expect(text.split(" | ")).toHaveLength(2);
    expect(text).toContain("its aura is not read in the log; other REFLECT rows on `War` from the press to 66.25s, not attributed to this press: `Wrath` from `Druid` at 66.1s; HP of");
  });
  it("别人或来源不明的光环不配给本人的按键", () => {
    const [applied, removed] = aura(66, 69);
    const owner = unit({
      spellCastEvents: [press(66)],
      auraEvents: [{ ...applied, srcUnitId: undefined }, { ...removed, srcUnitId: undefined }],
      missesIn: [reflected(66.5, "Wrath")],
    });
    expect(note(owner)).toContain("its aura is not read in the log;");
  });
  it("窗口外的下一次按键刷新了同一条光环：它之后的反射行不归给前一次按键", () => {
    const [applied, removed] = aura(69, 74);
    const refresh = makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, "23920", at(71), "War", "War", "BUFF");
    const owner = unit({
      spellCastEvents: [press(69), press(71)],
      auraEvents: [applied, refresh, removed],
      missesIn: [reflected(71.1, "Wrath")],
    });
    const text = note(owner)!;
    expect(text.split(" | ")).toHaveLength(1);
    expect(text).not.toContain("Wrath");
    // codex round 3: "none logged" is bounded by the next press, not said of the whole aura
    expect(text).toContain(
      "its aura on `War` is logged from 69s to 74s; REFLECT rows on `War` while that aura was up, before the next press of `Spell Reflection` at 71s: none logged; HP of",
    );
    expect(parseOwnReflectNote(text)![0]).toMatchObject({ nextPressS: 71, rowTimesS: [] });
  });
  it("名字里的反引号读回原样", () => {
    const owner = unit(
      { spellCastEvents: [press(66)], auraEvents: aura(66, 69), missesIn: [reflected(66.5, "Wrath")] },
      "Wa`r Area",
    );
    const text = ownReflectDecisions(combat([owner, enemy()]), owner, [
      hoard(65, { crisisUnit: "Wa`r Area" }),
    ])[0]!.note;
    expect(parseOwnReflectNote(text)![0]).toMatchObject({ unit: "Wa`r Area", rowTimesS: [66.5] });
  });
  it("回读：点了两个不同单位、或行数和时刻数对不上的片段读不回来", () => {
    const text = note(war({ missesIn: [reflected(66.831, "Starsurge"), reflected(68.2, "Starsurge")] }))!;
    expect(parseOwnReflectNote(text)![0]).not.toBeNull();
    expect(parseOwnReflectNote(text.replace("HP of `War`", "HP of `Mate`"))![0]).toBeNull();
    expect(parseOwnReflectNote(text.replace("(2 rows)", "(5 rows)"))![0]).toBeNull();
  });
});

describe("codex round 3", () => {
  // A batch that re-states the holder: the interval builder backdates the
  // application to its cast (`restatedPressS`); the note reads the row.
  const restated = (pressS: number[], appliedS: number) => {
    const others = ["1", "2", "3", "4", "5"].map((n) =>
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, `99999${n}`, at(appliedS), "War", "War", "BUFF"),
    );
    return unit({
      spellCastEvents: pressS.map((s) => press(s, undefined, "War", "212295")),
      auraEvents: [
        ...others,
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "212295", at(appliedS), "War", "War", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "212295", at(69), "War", "War", "BUFF"),
      ],
      missesIn: [reflected(66.1, "Wrath"), reflected(67, "Starsurge")],
    });
  };
  it("重新列出的光环：起点取日志里的施加行，施加之前的反射行不归给按键", () => {
    const owner = restated([66], 66.2);
    // the fixture does exercise the backdating
    expect(
      buildAuraIntervals(owner, combat([owner, enemy()])).find((a) => a.spellId === "212295")?.fromS,
    ).toBe(66);
    const text = note(owner)!;
    expect(text).toContain(
      "its aura on `War` is logged from 66.2s to 69s; REFLECT rows on `War` while that aura was up: `Starsurge` from `Druid` at 67s; other REFLECT rows on `War` from the press to 70s, not attributed to this press: `Wrath` from `Druid` at 66.1s; HP of",
    );
  });
  it("重新列出的光环离两次按键都在配对范围内：谁也不配", () => {
    const text = note(restated([66, 66.4], 66.2))!;
    expect(text).not.toContain("while that aura was up");
  });
});

describe("codex round 4", () => {
  // An earlier life of the aura closes in the press's own millisecond, with a
  // one-line life logged between; the press's own application is re-stated
  // 200 ms later. The earlier life's APPLIED row is not this life's.
  const boundary = (pressS: number[]) => {
    const row = (ev: LogEvent, s: number, line: number, id = "212295") =>
      lined(makeAuraEvent(ev, id, at(s), "War", "War", "BUFF") as { logLine: object }, line);
    return unit({
      spellCastEvents: pressS.map((s, i) => press(s, 10 + i * 30, "War", "212295")),
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 64, 4),
        row(LogEvent.SPELL_AURA_REMOVED, 66, 7),
        row(LogEvent.SPELL_AURA_APPLIED, 66, 8),
        row(LogEvent.SPELL_AURA_REMOVED, 66, 9),
        ...["1", "2", "3", "4", "5"].map((n, i) =>
          row(LogEvent.SPELL_AURA_APPLIED, 66.2, 25 + i, `99999${n}`),
        ),
        row(LogEvent.SPELL_AURA_APPLIED, 66.2, 30),
        row(LogEvent.SPELL_AURA_REMOVED, 69, 80),
      ] as never,
      missesIn: [reflected(66.1, "Wrath", { line: 20 })],
    });
  };
  it("前一条光环在按键那一毫秒结束：它的施加行不算这次按键的，施加之前的反射行不归属", () => {
    const text = note(boundary([66]))!;
    expect(text).toContain("its aura on `War` is logged from 66.2s to 69s; REFLECT rows on `War` while that aura was up: none logged; other REFLECT rows");
    expect(text).toContain("not attributed to this press: `Wrath` from `Druid` at 66.1s");
  });
  it("同样的边界上两次按键都挨着真实的施加行：谁也不配", () => {
    expect(note(boundary([66, 66.4]))!).not.toContain("while that aura was up");
  });
  it("旧光环在按键那一毫秒结束、新光环同刻由按键重上：新施加行配给按键，旧段的反射行不挂给它", () => {
    const row = (ev: LogEvent, s: number, line: number) =>
      lined(makeAuraEvent(ev, "23920", at(s), "War", "War", "BUFF") as { logLine: object }, line);
    const owner = unit({
      spellCastEvents: [press(61, 2), press(66, 10)],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 61, 3),
        row(LogEvent.SPELL_AURA_REMOVED, 66, 7),
        row(LogEvent.SPELL_AURA_APPLIED, 66, 11),
        row(LogEvent.SPELL_AURA_REMOVED, 69, 80),
      ] as never,
      missesIn: [reflected(65.9, "Wrath", { line: 5 }), reflected(67, "Starsurge", { line: 40 })],
    });
    const text = note(owner)!;
    expect(text).toContain(
      "its aura on `War` is logged from 66s to 69s; REFLECT rows on `War` while that aura was up: `Starsurge` from `Druid` at 67s; other REFLECT rows on `War` from the press to 70s, not attributed to this press: none logged; HP of",
    );
    expect(text).not.toContain("Wrath");
  });
  it("旧光环还在、按键没有带来新的施加行：不配光环，反射行都不归属", () => {
    const row = (ev: LogEvent, s: number, line: number) =>
      lined(makeAuraEvent(ev, "23920", at(s), "War", "War", "BUFF") as { logLine: object }, line);
    const owner = unit({
      spellCastEvents: [press(66, 10)],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 64, 3),
        row(LogEvent.SPELL_AURA_REMOVED, 69, 80),
      ] as never,
      missesIn: [reflected(67, "Starsurge", { line: 40 })],
    });
    const text = note(owner)!;
    expect(text).toContain("its aura is not read in the log; other REFLECT rows on `War` from the press to 70s, not attributed to this press: `Starsurge` from `Druid` at 67s");
  });
  it("被下一次按键截短时写下一次按键自己的技能名（记录项）", () => {
    const owner = unit({
      spellCastEvents: [press(66, 10), press(67, 40, "War", "212295")],
      auraEvents: aura(66, 69),
      missesIn: [],
    });
    expect(note(owner)!.split(" | ")[0]).toContain("before the next press of `Nether Ward` at 67s: none logged");
  });
});

describe("codex round 5", () => {
  const row = (ev: LogEvent, s: number, line?: number, src = "War") => {
    const e = makeAuraEvent(ev, "23920", at(s), src, "War", "BUFF") as {
      logLine: { lineIndex?: number };
    };
    return { ...e, logLine: { ...e.logLine, lineIndex: line } };
  };
  const bare = <T extends { logLine: object }>(e: T): T => ({
    ...e,
    logLine: { ...e.logLine, lineIndex: undefined },
  });
  it("施加那一毫秒里有一条没有行号的移除行：结束读不出，不顺延到后一条移除行", () => {
    const owner = unit({
      spellCastEvents: [press(66, 10)],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 66, 8),
        row(LogEvent.SPELL_AURA_REMOVED, 66),
        row(LogEvent.SPELL_AURA_REMOVED, 66.51, 80),
      ] as never,
      missesIn: [reflected(66.3, "Wrath", { line: 40 })],
    });
    const text = note(owner)!;
    expect(text).toContain("its aura is not read in the log");
    expect(text).toContain("not attributed to this press: `Wrath` from `Druid` at 66.3s");
  });
  it("整份日志没有行号时同样读不出结束", () => {
    const owner = unit({
      spellCastEvents: [bare(press(66))],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 66),
        row(LogEvent.SPELL_AURA_REMOVED, 66),
        row(LogEvent.SPELL_AURA_REMOVED, 66.51),
      ] as never,
      missesIn: [reflected(66.3, "Wrath")],
    });
    const text = note(owner)!;
    expect(text).not.toContain("while that aura was up: `Wrath`");
    expect(text).toContain("not attributed to this press: `Wrath` from `Druid` at 66.3s");
  });
  it("移除行没有来源：它就是结束，之后的反射行不归属", () => {
    const owner = unit({
      spellCastEvents: [press(66, 10)],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 66, 11),
        row(LogEvent.SPELL_AURA_REMOVED, 66.5, 50, "0000000000000000"),
        row(LogEvent.SPELL_AURA_REMOVED, 66.51, 60),
      ] as never,
      missesIn: [reflected(66.505, "Starsurge", { line: 55 })],
    });
    const text = note(owner)!;
    expect(text).toContain(
      "its aura on `War` is logged from 66s to 66.5s; REFLECT rows on `War` while that aura was up: none logged",
    );
    expect(text).toContain("not attributed to this press: `Starsurge` from `Druid` at 66.505s");
  });
  it("只有一条没有来源的移除行：光环期间的反射行照样归属", () => {
    const owner = unit({
      spellCastEvents: [press(66, 10)],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 66, 11),
        row(LogEvent.SPELL_AURA_REMOVED, 66.5, 50, "0000000000000000"),
      ] as never,
      missesIn: [reflected(66.3, "Starsurge", { line: 40 })],
    });
    expect(note(owner)!).toContain(
      "its aura on `War` is logged from 66s to 66.5s; REFLECT rows on `War` while that aura was up: `Starsurge` from `Druid` at 66.3s",
    );
  });
  it("别人施加在本人身上的同名光环不算本人按键的", () => {
    const owner = unit({
      spellCastEvents: [press(66, 10)],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 66, 11, "Mate"),
        row(LogEvent.SPELL_AURA_REMOVED, 69, 80, "Mate"),
      ] as never,
      missesIn: [reflected(67, "Starsurge", { line: 40 })],
    });
    expect(note(owner)!).toContain("its aura is not read in the log");
  });
});

describe("codex round 6：归属的四条不变式", () => {
  const SR = "23920";
  const NW = "212295";
  type Ev = { evidence: { kind: string; spellId: string; atS: number; aura?: { fromS: number; toS: number }; rows: { spell: string; atS: number }[]; otherRows: { spell: string; atS: number }[] }[] };
  const auraRow = (ev: LogEvent, id: string, s: number, line: number | undefined, src = "War") => {
    const e = makeAuraEvent(ev, id, at(s), src, "War", "BUFF") as { logLine: object };
    return { ...e, logLine: { ...e.logLine, lineIndex: line } };
  };
  const castRow = (id: string, s: number, line: number | undefined) => {
    const e = press(s, undefined, "War", id) as { logLine: object };
    return { ...e, logLine: { ...e.logLine, lineIndex: line } };
  };
  const run = (owner: ICombatUnit) =>
    (ownReflectDecisions(combat([owner, enemy()]), owner, [hoard(65)]) as unknown as Ev[]).flatMap((o) =>
      o.evidence.filter((e) => e.kind === "ownReflect"),
    );

  it("第 6 轮反例：没有行号、两种反射同毫秒按下，一条反射行不归给两次按键", () => {
    const owner = unit({
      spellCastEvents: [castRow(SR, 66, undefined), castRow(NW, 66, undefined)],
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, SR, 66.01, undefined),
        auraRow(LogEvent.SPELL_AURA_APPLIED, NW, 66.02, undefined),
        auraRow(LogEvent.SPELL_AURA_REMOVED, SR, 66.5, undefined, "0000000000000000"),
        auraRow(LogEvent.SPELL_AURA_REMOVED, NW, 66.6, undefined),
      ] as never,
      missesIn: [reflected(66.3, "Wrath")],
    });
    const ev = run(owner);
    expect(ev).toHaveLength(2);
    expect(ev.flatMap((e) => e.rows)).toEqual([]);
    // not credited is not "no reflect": the row stays listed with each press
    for (const e of ev) expect(e.otherRows.map((r) => r.spell)).toEqual(["Wrath"]);
    expect(note(owner)!).not.toContain("none logged; other REFLECT rows on `War` from the press to 70s, not attributed to this press: none logged");
  });

  it("复核 d167649bd P1：别人施加的同名光环被移除，不是本人光环的结束", () => {
    const rows = [
      auraRow(LogEvent.SPELL_AURA_APPLIED, SR, 66.01, 12),
      auraRow(LogEvent.SPELL_AURA_APPLIED, SR, 66.02, 16, "Mate"),
      auraRow(LogEvent.SPELL_AURA_REMOVED, SR, 66.5, 50, "Mate"),
    ];
    const misses = [reflected(66.3, "Wrath", { line: 40 }), reflected(67, "Starsurge", { line: 60 })];
    // no REMOVED row of the owner's own: its end is not read, nothing is credited
    const open = unit({ spellCastEvents: [castRow(SR, 66, 10)], auraEvents: rows as never, missesIn: misses });
    expect(run(open)[0]!.aura).toBeUndefined();
    expect(run(open)[0]!.rows).toEqual([]);
    expect(run(open)[0]!.otherRows.map((r) => r.spell)).toEqual(["Wrath", "Starsurge"]);
    // the owner's own REMOVED row later: that is the end, and both rows are under it
    const closed = unit({
      spellCastEvents: [castRow(SR, 66, 10)],
      auraEvents: [...rows, auraRow(LogEvent.SPELL_AURA_REMOVED, SR, 69, 80)] as never,
      missesIn: misses,
    });
    expect(run(closed)[0]!.aura).toEqual({ fromS: 66.01, toS: 69 });
    expect(run(closed)[0]!.rows.map((r) => r.spell)).toEqual(["Wrath", "Starsurge"]);
    // with another unit's aura of the name up, a removal that names no usable source ends neither: not read
    const unsourced = unit({
      spellCastEvents: [castRow(SR, 66, 10)],
      auraEvents: [...rows.slice(0, 2), auraRow(LogEvent.SPELL_AURA_REMOVED, SR, 66.5, 50, "0000000000000000"), auraRow(LogEvent.SPELL_AURA_REMOVED, SR, 69, 80)] as never,
      missesIn: misses,
    });
    expect(run(unsourced)[0]!.aura).toBeUndefined();
    expect(run(unsourced)[0]!.rows).toEqual([]);
    // control: no other unit's aura — a removal with no usable source still closes the owner's (round 5)
    const alone = unit({
      spellCastEvents: [castRow(SR, 66, 10)],
      auraEvents: [rows[0], auraRow(LogEvent.SPELL_AURA_REMOVED, SR, 66.5, 50, "0000000000000000")] as never,
      missesIn: misses,
    });
    expect(run(alone)[0]!.aura).toEqual({ fromS: 66.01, toS: 66.5 });
    expect(run(alone)[0]!.rows.map((r) => r.spell)).toEqual(["Wrath"]);
  });
  it("复核 2c1cdd313：别人的一次施加只抵一条移除；来源缺失的施加不当作点名；同毫秒无行号的移除不看数组顺序", () => {
    const NONE = "0000000000000000";
    const ap = (s: number, src = "War", line?: number) => auraRow(LogEvent.SPELL_AURA_APPLIED, SR, s, line, src);
    const rm = (s: number, src = "War", line?: number) => auraRow(LogEvent.SPELL_AURA_REMOVED, SR, s, line, src);
    const one = (auraEvents: unknown[], missesIn: unknown[], casts = [castRow(SR, 66, undefined)]) =>
      run(unit({ spellCastEvents: casts, auraEvents: auraEvents as never, missesIn }))[0]!;
    // one foreign application, two removals naming it: the second has nothing of its own left to close
    const twice = one([ap(66.01), ap(66.02, "Mate"), rm(66.5, "Mate"), rm(66.6, "Mate"), rm(69)], [reflected(67, "Starsurge")]);
    expect(twice.rows).toEqual([]);
    expect(twice.otherRows.map((r) => r.spell)).toEqual(["Starsurge"]);
    // an application that names no usable source is no match for a removal that names none
    const sentinel = one([ap(66.01), ap(66.02, "Mate"), ap(66.03, NONE), rm(66.5, NONE), rm(69)], [reflected(67, "Starsurge")]);
    expect(sentinel.aura).toBeUndefined();
    expect(sentinel.rows).toEqual([]);
    // an earlier life the log closes before the press does not hide the press's own
    const earlier = one(
      [ap(65.94, "Mate"), ap(65.95), rm(65.98, "Mate"), rm(65.99, NONE), ap(66.1), rm(69)],
      [reflected(67, "Starsurge")],
    );
    expect(earlier.aura).toEqual({ fromS: 66.1, toS: 69 });
    expect(earlier.rows.map((r) => r.spell)).toEqual(["Starsurge"]);
    // a foreign life over long before does not make a later unsourced removal ambiguous
    const longGone = one([ap(60, "Mate"), rm(61, "Mate"), ap(66.01), rm(66.5, NONE)], [reflected(66.3, "Wrath")]);
    expect(longGone.aura).toEqual({ fromS: 66.01, toS: 66.5 });
    // same millisecond, no line order: the same answer whichever row the array has first
    const pair = [rm(66.5), rm(66.5, NONE)];
    const seen = [pair, [...pair].reverse()].map((rms) =>
      one([ap(66.01), ap(66.02, "Mate"), ...rms], [reflected(66.3, "Wrath")]),
    );
    expect(seen[0]!.aura).toEqual({ fromS: 66.01, toS: 66.5 });
    expect(seen[1]).toEqual(seen[0]);
    // two removals of one unordered millisecond that both name another unit, one application
    // between them (review of a91bc3b01): the same answer in either order
    const named2 = [rm(66.5, "Mate"), rm(66.5, "Other")];
    const both = [named2, [...named2].reverse()].map((rms) =>
      one([ap(66.01), ap(66.02, "Mate"), ...rms], [reflected(66.3, "Wrath")]),
    );
    expect(both[1]).toEqual(both[0]);
    expect(both[0]!.aura).toEqual({ fromS: 66.01, toS: 66.5 });
    // …and one removal answers for one application: with two applications by Mate and one
    // removal naming it, the other removal (naming another unit, or none) leaves the end unread
    for (const src of ["Other", NONE]) {
      const pairs = [rm(66.5, "Mate"), rm(66.5, src)];
      const two = [pairs, [...pairs].reverse()].map((rms) =>
        one([ap(66.01), ap(66.02, "Mate"), ap(66.04, "Mate"), ...rms], [reflected(66.3, "Wrath")]),
      );
      expect(two[0]!.aura, src).toBeUndefined();
      expect(two[1], src).toEqual(two[0]);
    }
  });
  it("复核 d167649bd P2：光环期间有归属不明的反射行时不写「没有记录」", () => {
    const owner = unit({
      spellCastEvents: [castRow(SR, 66, undefined), castRow(NW, 66, undefined)],
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, SR, 66.01, undefined),
        auraRow(LogEvent.SPELL_AURA_APPLIED, NW, 66.02, undefined),
        auraRow(LogEvent.SPELL_AURA_REMOVED, SR, 66.5, undefined, "0000000000000000"),
        auraRow(LogEvent.SPELL_AURA_REMOVED, NW, 66.6, undefined),
      ] as never,
      missesIn: [reflected(66.3, "Wrath")],
    });
    const text = note(owner)!;
    expect(text).not.toContain("while that aura was up: none logged");
    expect(text.split("while that aura was up: none attributed to this press alone").length - 1).toBe(2);
    const parts = parseOwnReflectNote(text)!;
    expect(parts.every((p) => p !== null && p.rowTimesS.length === 0 && p.other!.timesS.length === 1)).toBe(true);
    // control: nothing reflected at all keeps "none logged"
    const quiet = unit({
      spellCastEvents: [castRow(SR, 66, 10)],
      auraEvents: [auraRow(LogEvent.SPELL_AURA_APPLIED, SR, 66.01, 12), auraRow(LogEvent.SPELL_AURA_REMOVED, SR, 69, 80)] as never,
    });
    expect(note(quiet)!).toContain("while that aura was up: none logged");
  });

  it("同一时刻两条独立的反射行各算一条，不并成一条", () => {
    const owner = unit({
      spellCastEvents: [castRow(SR, 66, 10)],
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, SR, 66, 11),
        auraRow(LogEvent.SPELL_AURA_REMOVED, SR, 69, 90),
      ] as never,
      missesIn: [reflected(67, "Wrath", { line: 40 }), reflected(67, "Wrath", { line: 41 })],
    });
    expect(run(owner)[0]!.rows).toHaveLength(2);
  });

  it("小型穷举：每条反射行至多归一次按键，归属行都在按键、施加之后和结束之前；明确的正例照常归属", () => {
    const secondPress: ([string, number] | undefined)[] = [undefined, [SR, 66], [NW, 66], [NW, 66.2], [SR, 67.5]];
    const removedAt = [66.5, 69];
    const removedSrc = ["War", "0000000000000000"];
    const rowTimes = [[66.3], [66.3, 66.3], [66.3, 68], [66.5]];
    let cases = 0;
    let credited = 0;
    let unordered = 0;
    for (const lines of [true, false])
      for (const second of secondPress)
        for (const remS of removedAt)
          for (const remSrc of removedSrc)
            for (const times of rowTimes)
              for (const flip of [false, true]) {
                let n = 0;
                const ln = () => (lines ? (n += 10) : undefined);
                // `flip` logs the second press's rows ahead of the first's
                const firstCast = castRow(SR, 66, undefined);
                const firstApplied = auraRow(LogEvent.SPELL_AURA_APPLIED, SR, 66.01, undefined);
                const more = second
                  ? [castRow(second[0], second[1], undefined), auraRow(LogEvent.SPELL_AURA_APPLIED, second[0], second[1] + 0.02, undefined)]
                  : [];
                const order = flip ? [...more, firstCast, firstApplied] : [firstCast, firstApplied, ...more];
                for (const e of order) (e.logLine as { lineIndex?: number }).lineIndex = ln();
                const misses = times.map((s, i) => reflected(s, i === 0 ? "Wrath" : "Starsurge", { line: ln() }));
                const closing = [
                  auraRow(LogEvent.SPELL_AURA_REMOVED, SR, remS, ln(), remSrc),
                  ...(second ? [auraRow(LogEvent.SPELL_AURA_REMOVED, second[0], 69.5, ln())] : []),
                ];
                const owner = unit({
                  spellCastEvents: [firstCast, ...(more[0] ? [more[0]] : [])],
                  auraEvents: [firstApplied, ...(more[1] ? [more[1]] : []), ...closing] as never,
                  missesIn: misses,
                });
                const ev = run(owner);
                const label = JSON.stringify({ lines, second, remS, remSrc, times, flip });
                cases += 1;
                // 1: one REFLECT row, one press at most
                const seen = new Map<string, number>();
                for (const e of ev)
                  for (const r of e.rows) seen.set(`${r.spell}@${r.atS}`, (seen.get(`${r.spell}@${r.atS}`) ?? 0) + 1);
                for (const [k, c] of seen) expect(c, `${k} ${label}`).toBe(1);
                for (const e of ev) {
                  // 4: no end read, nothing credited
                  if (!e.aura) expect(e.rows, label).toEqual([]);
                  // 2: credited rows lie after the press and the application, before the end
                  for (const r of e.rows) {
                    expect(r.atS, label).toBeGreaterThanOrEqual(Math.max(e.atS, e.aura!.fromS));
                    expect(r.atS, label).toBeLessThanOrEqual(e.aura!.toS);
                  }
                  // every REFLECT row after the press is listed with it, credited or not
                  credited += e.rows.length;
                  unordered += e.otherRows.length;
                }
                // 3: one application, one press — two presses never print the same aura start
                const starts = ev.filter((e) => e.aura).map((e) => `${e.spellId}@${e.aura!.fromS}`);
                expect(new Set(starts).size, label).toBe(starts.length);
                // the plain case credits: one press, strictly ordered times, with or without line numbers
                if (!second && remS === 69)
                  expect(ev[0]!.rows.length, label).toBe(times.length);
              }
    expect(cases).toBe(320);
    // pinned so that "credit nothing" cannot pass
    expect({ credited, unordered }).toMatchInlineSnapshot(`
      {
        "credited": 286,
        "unordered": 242,
      }
    `);
  });
});
