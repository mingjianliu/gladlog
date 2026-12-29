/**
 * User ruling 2026-12-27 (advice repair, question 9, "C"): where a teammate's
 * cd-hoarded row has the owner's Lay on Hands going to the owner, the row
 * stays and a note beside it lists what the allocation can be judged on —
 * both units' HP, the saves each had, whom it went to, what followed.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  parseSaveAllocationNote,
  saveAllocationDecisions,
} from "../src/analysis/saveAllocationDecisions";
import type { CandidateEvent } from "../src/analysis/types";
import { ensureAnalysisData } from "../src/data/ensure";
import { extractMajorCooldowns } from "../src/utils/cooldowns";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const hp = (s: number, pct: number, id: string, line: number) => {
  const e = {
    ...makeAdvancedAction(at(s), 0, 0, 100_000, pct * 1000),
    advancedActorId: id,
    srcUnitId: id,
  } as unknown as { logLine: object };
  return { ...e, logLine: { ...e.logLine, lineIndex: line } };
};
const press = (s: number, line: number, dest = "Pal", spellId = "633") => {
  const e = {
    ...makeSpellCastEvent(spellId, at(s), LogEvent.SPELL_CAST_SUCCESS),
    srcUnitId: "Pal",
    destUnitId: dest,
  } as unknown as { logLine: object };
  return { ...e, logLine: { ...e.logLine, lineIndex: line } };
};
const combat = (units: ICombatUnit[], end = 150): AtomicArenaCombat =>
  ({
    startTime: T0,
    endTime: at(end),
    playerId: "Pal",
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  }) as AtomicArenaCombat;
const hoard = (t: number, crisis = "Mate", own = "no"): CandidateEvent => ({
  id: `cd-hoarded:Pal:${crisis}:${t}`,
  type: "cd-hoarded",
  t,
  unitNames: [],
  facts: { crisisUnit: crisis, own },
});
const unit = (id: string, o: Record<string, unknown> = {}): ICombatUnit =>
  makeUnit(id, { info: {}, ...o } as never) as ICombatUnit;
const owner = (o: Record<string, unknown> = {}) =>
  unit("Pal", {
    spellCastEvents: [press(67, 100)],
    advancedActions: [hp(64, 60, "Pal", 10), hp(66.5, 33, "Pal", 90), hp(68, 80, "Pal", 150)],
    ...o,
  });
const mate = (o: Record<string, unknown> = {}) =>
  unit("Mate", {
    advancedActions: [hp(64.2, 50, "Mate", 12), hp(66, 24, "Mate", 80), hp(67.5, 6, "Mate", 140)],
    ...o,
  });
const run = (o: ICombatUnit, m: ICombatUnit, events = [hoard(65)]) =>
  saveAllocationDecisions(combat([o, m]), o, events);

beforeAll(() => ensureAnalysisData());

describe("队友危机候选旁的圣疗分配事实", () => {
  it("队友危机、圣疗给了自己：写按键、对象、双方按键前血量、自保、之后的结果", () => {
    const out = run(owner(), mate());
    expect(out).toHaveLength(1);
    const text = out[0]!.note;
    expect(text).toBe(
      "Save allocation — `Pal` pressed `Lay on Hands` on `Pal` at 67s (2s after facts.t), not on `Mate`" +
        "; HP up to the press — `Pal`: lowest from 63.5s to the press 33% at 66.5s, 33% at the press; `Mate`: lowest from 63.5s to the press 24% at 66s" +
        "; self-saves just before the press, by the cooldown ledger — other than this one, `Pal`: the cooldown ledger lists none; `Mate`: the cooldown ledger lists none" +
        "; Forbearance on `Mate` just before the press: none read" +
        "; after the press, not known at the press — `Pal`: lowest from the press to 70s 80% at 68s; `Mate`: lowest from the press to 70s 6% at 67.5s (read to this response window's end)",
    );
    expect(parseSaveAllocationNote(text)).toEqual([
      {
        presser: "Pal", crisisUnit: "Mate", spell: "Lay on Hands", pressS: 67, fromCrisisS: 2,
        fromS: 63.5, readToS: 70,
        presserBefore: { pct: 33, atS: 66.5 }, presserAtPress: 33, crisisBefore: { pct: 24, atS: 66 },
        presserAfter: { pct: 80, atS: 68 }, crisisAfter: { pct: 6, atS: 67.5 },
        presserSaves: [], crisisSaves: [], refused: [], readEnd: "this response window's end",
      },
    ]);
    expect(out[0]!.evidence[0]).toMatchObject({
      kind: "saveAllocation", presser: "Pal", crisisUnit: "Mate", atS: 67, fromCrisisMs: 2000,
      presserHp: { before: { pct: 33, atS: 66.5 }, atPress: 33, after: { pct: 80, atS: 68 } },
      crisisHp: { before: { pct: 24, atS: 66 }, after: { pct: 6, atS: 67.5 } },
      readEnd: "window",
    });
  });

  it("对照一：圣疗给了危机队友——不写", () => {
    expect(run(owner({ spellCastEvents: [press(67, 100, "Mate")] }), mate())).toEqual([]);
  });
  it("对照二：本人自己的危机（own=yes）——不写", () => {
    const o = owner();
    expect(saveAllocationDecisions(combat([o, mate()]), o, [hoard(65, "Pal", "yes")])).toEqual([]);
  });
  it("对照三：应对窗里没有圣疗（窗外才按）——不写", () => {
    expect(run(owner({ spellCastEvents: [press(71, 100)] }), mate())).toEqual([]);
    expect(run(owner({ spellCastEvents: [press(63, 5)] }), mate())).toEqual([]);
  });
  it("对照四：给自己按的是别的技能——不写", () => {
    expect(run(owner({ spellCastEvents: [press(67, 100, "Pal", "642")] }), mate())).toEqual([]);
  });
  it("别的候选类型、别的队友的危机行不受影响", () => {
    const o = owner();
    const other: CandidateEvent = { id: "death:Mate:70", type: "death", t: 70, unitNames: [], facts: {} };
    expect(saveAllocationDecisions(combat([o, mate()]), o, [other])).toEqual([]);
    expect(saveAllocationDecisions(combat([o, mate()]), o, [hoard(65, "Third")])).toEqual([]);
  });

  it("按键那一毫秒按行序分：按键行之前的读数算按键之前", () => {
    const o = owner({
      advancedActions: [hp(64, 60, "Pal", 10), hp(67, 20, "Pal", 99), hp(67, 95, "Pal", 101), hp(68, 80, "Pal", 150)],
    });
    const p = parseSaveAllocationNote(run(o, mate())[0]!.note)![0]!;
    expect(p.presserBefore).toEqual({ pct: 20, atS: 67 });
    expect(p.presserAfter).toEqual({ pct: 80, atS: 68 });
  });
  it("没有读数就写没有读数；窗口内死亡写出时刻", () => {
    const o = owner({ advancedActions: [] });
    const m = mate({ deathRecords: [{ timestamp: at(68.2) }] });
    const text = run(o, m)[0]!.note;
    expect(text).toContain("`Pal`: no reading from 63.5s to the press, no reading at the press;");
    expect(text).toContain("`Pal`: no reading from the press to 70s; `Mate`: lowest from the press to 70s 6% at 67.5s, died at 68.2s");
    expect(parseSaveAllocationNote(text)![0]!.crisisDiedS).toBe(68.2);
  });
  it("回合在窗口内结束：读到回合结束", () => {
    const o = owner();
    const out = saveAllocationDecisions(combat([o, mate()], 69), o, [hoard(65)]);
    expect(out[0]!.note).toContain("lowest from the press to 69s");
    expect(out[0]!.note).toContain("(read to the round's end)");
  });
  it("名字里的反引号、分隔符读回不变；换了单位或技能的句子读不出", () => {
    const o = unit("Pal", { name: "Pa`l | x; y", spellCastEvents: [press(67, 100)], advancedActions: [hp(66.5, 33, "Pal", 90)] });
    const text = run(o, mate())[0]!.note;
    expect(parseSaveAllocationNote(text)![0]!.presser).toBe("Pa`l | x; y");
    const plain = run(owner(), mate())[0]!.note;
    expect(parseSaveAllocationNote(plain.replace("on `Pal` at 67s", "on `Mate` at 67s"))).toEqual([null]);
    expect(parseSaveAllocationNote(plain.replace("; `Mate`: lowest from 63.5s", "; `Third`: lowest from 63.5s"))).toEqual([null]);
    expect(parseSaveAllocationNote("Own reflect — x")).toBeUndefined();
  });
});

describe("codex round 1", () => {
  const cast = (id: string, src: string, s: number, line: number, dest = src) => {
    const e = {
      ...makeSpellCastEvent(id, at(s), LogEvent.SPELL_CAST_SUCCESS),
      srcUnitId: src,
      destUnitId: dest,
    } as unknown as { logLine: object };
    return { ...e, logLine: { ...e.logLine, lineIndex: line } };
  };
  const forbearance = (unitId: string, s: number, line: number, ev = LogEvent.SPELL_AURA_APPLIED) => {
    const e = makeAuraEvent(ev, "25771", at(s), unitId, unitId, "DEBUFF") as { logLine: object };
    return { ...e, logLine: { ...e.logLine, lineIndex: line } };
  };
  const paladin = (id: string, o: Record<string, unknown> = {}) =>
    makeUnit(id, {
      spec: CombatUnitSpec.Paladin_Holy,
      class: CombatUnitClass.Paladin,
      info: { talents: [], pvpTalents: [] },
      ...o,
    } as never) as ICombatUnit;
  const HP_PAL = [hp(64, 60, "Pal", 10), hp(66.5, 33, "Pal", 90)];
  const HP_MATE = [hp(64.2, 50, "Mate", 12), hp(66, 24, "Mate", 80)];
  const part = (o: ICombatUnit, m: ICombatUnit, t = 65, end = 150) => {
    const out = saveAllocationDecisions(combat([o, m], end), o, [hoard(t)]);
    return { note: out[0]?.note, parsed: out[0] ? parseSaveAllocationNote(out[0].note)![0]! : undefined };
  };

  it("#1 队友 0.1 秒前按了无敌：无敌不就绪、有上一次按键、自律挡住圣疗", () => {
    const o = paladin("Pal", { spellCastEvents: [cast("633", "Pal", 67, 100)], advancedActions: HP_PAL });
    const m = paladin("Mate", {
      spellCastEvents: [cast("642", "Mate", 66.9, 95)],
      auraEvents: [forbearance("Mate", 66.9, 94)],
      advancedActions: HP_MATE,
    });
    const { parsed } = part(o, m);
    expect(parsed!.crisisSaves.find((s) => s.spell === "Divine Shield")).toEqual({
      spell: "Divine Shield", state: "notReady", lastPressS: 66.9,
    });
    expect(parsed!.forbearanceUntilS).toBeGreaterThan(67);
  });
  it("#1 队友的自律在按键前 0.2 秒结束：不写挡住", () => {
    const o = paladin("Pal", { spellCastEvents: [cast("633", "Pal", 67, 100)], advancedActions: HP_PAL });
    const m = paladin("Mate", {
      auraEvents: [forbearance("Mate", 40, 20), forbearance("Mate", 66.8, 93, LogEvent.SPELL_AURA_REMOVED)],
      advancedActions: HP_MATE,
    });
    expect(part(o, m).note).toContain("Forbearance on `Mate` just before the press: none read");
  });
  it("#1 本人这次圣疗自己写下的自律不算进本人其他自保的读数", () => {
    const o = paladin("Pal", {
      spellCastEvents: [cast("633", "Pal", 67, 100)],
      auraEvents: [forbearance("Pal", 67, 99)],
      advancedActions: HP_PAL,
    });
    const { parsed } = part(o, paladin("Mate", { advancedActions: HP_MATE }));
    expect(parsed!.presserSaves.filter((s) => s.state === "refused")).toEqual([]);
    expect(parsed!.presserSaves.some((s) => s.spell === "Lay on Hands")).toBe(false);
  });
  /** Divine Protection's cooldown for this paladin, from the ledger itself */
  const dpCooldown = () => {
    const u = paladin("Pal", { spellCastEvents: [cast("498", "Pal", 1, 5)] });
    return extractMajorCooldowns(u, combat([u]), { withBaselineOnly: true }).find((c) => c.spellId === "498")!
      .cooldownSeconds;
  };
  it("#2 冷却还差 0.1 秒：不算就绪；刚好转好：就绪", () => {
    const cd = dpCooldown();
    const at97 = (pressedS: number) => {
      const o = paladin("Pal", {
        spellCastEvents: [cast("498", "Pal", pressedS, 5), cast("633", "Pal", 97, 100)],
        advancedActions: [hp(96, 40, "Pal", 90)],
      });
      return part(o, paladin("Mate", { advancedActions: [hp(96, 30, "Mate", 80)] }), 96).parsed!.presserSaves.find(
        (s) => s.spell === "Divine Protection",
      );
    };
    expect(at97(97 - cd + 0.1)).toMatchObject({ state: "notReady" });
    expect(at97(97 - cd - 0.1)).toMatchObject({ state: "ready" });
  });
  it("#3 没有生存战术的猎人：假死不列为自保", () => {
    const o = paladin("Pal", { spellCastEvents: [cast("633", "Pal", 67, 100)], advancedActions: HP_PAL });
    const hunter = makeUnit("Mate", {
      spec: CombatUnitSpec.Hunter_Marksmanship,
      class: CombatUnitClass.Hunter,
      info: { talents: [], pvpTalents: [] },
      advancedActions: HP_MATE,
    } as never) as ICombatUnit;
    // the hunter's other saves are listed, so the absence is not an empty ledger
    expect(part(o, hunter).parsed!.crisisSaves.length).toBeGreaterThan(0);
    expect(part(o, hunter).parsed!.crisisSaves.map((s) => s.spell)).not.toContain("Feign Death");
  });
  it("#4 队友在按键前已死：只写这一点，不列他的自保", () => {
    const o = paladin("Pal", { spellCastEvents: [cast("633", "Pal", 67, 100)], advancedActions: HP_PAL });
    const m = paladin("Mate", { advancedActions: HP_MATE, deathRecords: [{ timestamp: at(66), lineIndex: 85 }] });
    const out = saveAllocationDecisions(combat([o, m]), o, [hoard(65)]);
    expect(out[0]!.note).toBe(
      "Save allocation — `Pal` pressed `Lay on Hands` on `Pal` at 67s (2s after facts.t); `Mate` had died at 66s, before the press: there was no choice between the two at this press",
    );
    expect(parseSaveAllocationNote(out[0]!.note)).toEqual([
      { presser: "Pal", crisisUnit: "Mate", spell: "Lay on Hands", pressS: 67, fromCrisisS: 2, crisisDiedBeforeS: 66, presserSaves: [], crisisSaves: [], refused: [] },
    ]);
    expect(out[0]!.evidence[0]).toMatchObject({ kind: "saveAllocation", crisisDiedBeforeS: 66 });
  });
  it("#4 按键那一毫秒里、按键行之后的死亡：写成之后死亡；按键行之前的：按键前已死", () => {
    const o = paladin("Pal", { spellCastEvents: [cast("633", "Pal", 67, 100)], advancedActions: HP_PAL });
    const after = paladin("Mate", { advancedActions: HP_MATE, deathRecords: [{ timestamp: at(67), lineIndex: 110 }] });
    expect(part(o, after).parsed!.crisisDiedS).toBe(67);
    const before = paladin("Mate", { advancedActions: HP_MATE, deathRecords: [{ timestamp: at(67), lineIndex: 90 }] });
    expect(part(o, before).parsed!.crisisDiedBeforeS).toBe(67);
  });
  it("#5 之后才第一次按的技能：写「之前没有记录到按键」，不说整回合", () => {
    const o = paladin("Pal", { spellCastEvents: [cast("633", "Pal", 67, 100)], advancedActions: HP_PAL });
    const m = paladin("Mate", { spellCastEvents: [cast("498", "Mate", 68, 120)], advancedActions: HP_MATE });
    const { note } = part(o, m);
    expect(note).toContain("`Divine Protection` ready (no earlier press logged)");
    expect(note).not.toContain("this round");
  });
  it("#9 只写录制者自己的按键", () => {
    const o = paladin("Pal", { spellCastEvents: [cast("633", "Pal", 67, 100)], advancedActions: HP_PAL });
    const m = paladin("Mate", { advancedActions: HP_MATE });
    const c = { ...combat([o, m]), playerId: "Mate" } as AtomicArenaCombat;
    expect(saveAllocationDecisions(c, o, [hoard(65)])).toEqual([]);
    expect(saveAllocationDecisions({ ...c, playerId: "Pal" } as AtomicArenaCombat, o, [hoard(65)])).toHaveLength(1);
    // codex round 2 #4: no recorder in the log, no note
    expect(saveAllocationDecisions({ ...c, playerId: "" } as AtomicArenaCombat, o, [hoard(65)])).toEqual([]);
    expect(saveAllocationDecisions({ ...c, playerId: undefined } as unknown as AtomicArenaCombat, o, [hoard(65)])).toEqual([]);
  });
  it("记录项：同一毫秒里两个 id 的成功行是一次按键", () => {
    const o = paladin("Pal", {
      spellCastEvents: [cast("633", "Pal", 67, 100), cast("471195", "Pal", 67, 101)],
      advancedActions: HP_PAL,
    });
    const out = saveAllocationDecisions(combat([o, paladin("Mate", { advancedActions: HP_MATE })]), o, [hoard(65)]);
    expect(parseSaveAllocationNote(out[0]!.note)).toHaveLength(1);
  });
  it("回读：自保清单逐项读回；换了状态词的句子读不出", () => {
    const pressedS = 97 - dpCooldown() + 0.1;
    const o = paladin("Pal", { spellCastEvents: [cast("498", "Pal", pressedS, 5), cast("633", "Pal", 97, 100)], advancedActions: [hp(96, 40, "Pal", 90)] });
    const { note, parsed } = part(o, paladin("Mate", { advancedActions: [hp(96, 30, "Mate", 80)] }), 96);
    expect(parsed!.presserSaves).toContainEqual({ spell: "Divine Protection", state: "notReady", lastPressS: pressedS });
    expect(parseSaveAllocationNote(note!.replace("`Divine Protection` cooldown not ready", "`Divine Protection` sort of ready"))).toEqual([null]);
  });
});

describe("codex round 2", () => {
  const cast = (id: string, src: string, s: number, line: number) => {
    const e = { ...makeSpellCastEvent(id, at(s), LogEvent.SPELL_CAST_SUCCESS), srcUnitId: src, destUnitId: src } as unknown as { logLine: object };
    return { ...e, logLine: { ...e.logLine, lineIndex: line } };
  };
  const aura = (id: string, unitId: string, s: number, line: number, ev = LogEvent.SPELL_AURA_APPLIED) => {
    const e = makeAuraEvent(ev, id, at(s), unitId, unitId, "DEBUFF") as { logLine: object };
    return { ...e, logLine: { ...e.logLine, lineIndex: line } };
  };
  // no COMBATANT_INFO: the ledger lists the class's saves (Ice Block is a talent)
  const unit = (id: string, spec: CombatUnitSpec, cls: CombatUnitClass, o: Record<string, unknown> = {}) =>
    makeUnit(id, { spec, class: cls, info: undefined, ...o } as never) as ICombatUnit;
  const pal = (s: number, o: Record<string, unknown> = {}) =>
    unit("Pal", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, {
      spellCastEvents: [cast("633", "Pal", s, 100)],
      advancedActions: [hp(s - 0.5, 33, "Pal", 90)],
      ...o,
    });
  const read = (o: ICombatUnit, m: ICombatUnit, t: number, end = 150) => {
    const out = saveAllocationDecisions(combat([o, m], end), o, [hoard(t)]);
    return { note: out[0]!.note, parsed: parseSaveAllocationNote(out[0]!.note)![0]! };
  };

  it("#1 队友在按键之后、同一秒里才按寒冰屏障：按键当刻不算被低温症挡住", () => {
    const mage = (blockS: number) =>
      unit("Mate", CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage, {
        spellCastEvents: [cast("45438", "Mate", blockS, 120)],
        auraEvents: [aura("41425", "Mate", blockS, 121)],
        advancedActions: [hp(66, 24, "Mate", 80)],
      });
    const sameSecond = read(pal(67.2), mage(67.6), 65).parsed.crisisSaves.find((s) => s.spell === "Ice Block");
    const nextSecond = read(pal(67.2), mage(68.1), 65).parsed.crisisSaves.find((s) => s.spell === "Ice Block");
    expect(sameSecond).toEqual({ spell: "Ice Block", state: "ready" });
    expect(nextSecond).toEqual(sameSecond);
  });
  it("#1 按键前就有的低温症仍然挡住；按键前已结束的不挡", () => {
    // an Ice Block long off cooldown, so the lockout is the only thing in the way
    const mage = (auras: unknown[]) =>
      unit("Mate", CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage, {
        spellCastEvents: [cast("45438", "Mate", 5, 3)],
        auraEvents: auras,
        advancedActions: [hp(346, 24, "Mate", 80)],
      });
    const state = (auras: unknown[]) =>
      read(pal(347.2), mage(auras), 345, 400).parsed.crisisSaves.find((s) => s.spell === "Ice Block")!.state;
    expect(state([])).toBe("ready");
    expect(state([aura("41425", "Mate", 340, 50)])).toBe("refused");
    expect(state([aura("41425", "Mate", 330, 50), aura("41425", "Mate", 347.1, 95, LogEvent.SPELL_AURA_REMOVED)])).toBe("ready");
    // put on later in the press's own rendered second: not on at the press
    expect(state([aura("41425", "Mate", 347.6, 120)])).toBe("ready");
  });
  it("codex round 3：低温症结束后在按键前又被施加：挡住；在按键那一毫秒被移除：不挡", () => {
    const mage = (auras: unknown[]) =>
      unit("Mate", CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage, {
        spellCastEvents: [cast("45438", "Mate", 5, 3)],
        auraEvents: auras,
        advancedActions: [hp(346, 24, "Mate", 80)],
      });
    const state = (auras: unknown[]) =>
      read(pal(347.2), mage(auras), 345, 400).parsed.crisisSaves.find((s) => s.spell === "Ice Block")!.state;
    const off = LogEvent.SPELL_AURA_REMOVED;
    expect(
      state([aura("41425", "Mate", 317.1, 50), aura("41425", "Mate", 347.1, 95, off), aura("41425", "Mate", 347.15, 97)]),
    ).toBe("refused");
    expect(state([aura("41425", "Mate", 317.201, 50), aura("41425", "Mate", 347.2, 99, off)])).toBe("ready");
    // applied in the press's own millisecond: not shown on before the press
    expect(state([aura("41425", "Mate", 347.2, 101)])).toBe("ready");
  });
  it("#2 自律在按键那一毫秒结束：不写挡住，写出的说明能过回读", () => {
    const m = unit("Mate", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, {
      auraEvents: [aura("25771", "Mate", 36.002, 20), aura("25771", "Mate", 66.002, 93, LogEvent.SPELL_AURA_REMOVED)],
      advancedActions: [hp(65.5, 24, "Mate", 80)],
    });
    const { note, parsed } = read(pal(66.002), m, 65);
    expect(note).toContain("Forbearance on `Mate` just before the press: none read");
    expect(parsed.forbearanceUntilS).toBeUndefined();
    expect(parsed.crisisSaves.filter((s) => s.state === "refused")).toEqual([]);
  });
  it("#2 自律晚 1 毫秒结束：挡住，结束时刻晚于按键", () => {
    const m = unit("Mate", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, {
      auraEvents: [aura("25771", "Mate", 36.003, 20), aura("25771", "Mate", 66.003, 110, LogEvent.SPELL_AURA_REMOVED)],
      advancedActions: [hp(65.5, 24, "Mate", 80)],
    });
    expect(read(pal(66.002), m, 65).parsed.forbearanceUntilS).toBe(66.003);
  });
});

describe("codex round 4：锁定减益只按按键行之前可证明的行读", () => {
  const PRESS_S = 347.2;
  const PRESS_LINE = 100;
  const OFF = LogEvent.SPELL_AURA_REMOVED;
  const lined = <T extends { logLine: object }>(e: T, line: number | undefined) => ({
    ...e,
    logLine: { ...e.logLine, lineIndex: line },
  });
  const cast = (id: string, src: string, s: number, line: number | undefined) =>
    lined(
      { ...makeSpellCastEvent(id, at(s), LogEvent.SPELL_CAST_SUCCESS), srcUnitId: src, destUnitId: src } as unknown as {
        logLine: object;
      },
      line,
    );
  /** a debuff row on Mate; `line` undefined = the log kept no line number */
  const row = (id: string, s: number, line: number | undefined, ev = LogEvent.SPELL_AURA_APPLIED) =>
    lined(makeAuraEvent(ev, id, at(s), "Mate", "Mate", "DEBUFF") as { logLine: object }, line);
  const unit = (id: string, spec: CombatUnitSpec, cls: CombatUnitClass, o: Record<string, unknown> = {}) =>
    makeUnit(id, { spec, class: cls, info: undefined, ...o } as never) as ICombatUnit;
  const pal = () =>
    unit("Pal", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, {
      spellCastEvents: [cast("633", "Pal", PRESS_S, PRESS_LINE)],
      advancedActions: [hp(346.7, 33, "Pal", 90)],
    });
  const read = (mate: ICombatUnit) => {
    const o = pal();
    const out = saveAllocationDecisions(combat([o, mate], 400), o, [hoard(345)]);
    return { note: out[0]!.note, parsed: parseSaveAllocationNote(out[0]!.note)![0]!, evidence: out[0]!.evidence[0] };
  };
  /** a mage whose Ice Block is long off cooldown: the lockout alone decides */
  const mage = (auras: unknown[], deathS?: number) =>
    unit("Mate", CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage, {
      spellCastEvents: [cast("45438", "Mate", 5, 3)],
      auraEvents: auras,
      advancedActions: [hp(346, 24, "Mate", 80)],
      ...(deathS !== undefined ? { deathRecords: [{ timestamp: at(deathS), lineIndex: 900 }] } : {}),
    });
  const iceBlock = (auras: unknown[], deathS?: number) =>
    read(mage(auras, deathS)).parsed.crisisSaves.find((s) => s.spell === "Ice Block")!.state;
  /** a paladin teammate: Forbearance against Lay on Hands and their own Divine Shield */
  const paladin = (auras: unknown[], deathS?: number, casts: unknown[] = []) =>
    unit("Mate", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, {
      spellCastEvents: casts,
      auraEvents: auras,
      advancedActions: [hp(346, 24, "Mate", 80)],
      ...(deathS !== undefined ? { deathRecords: [{ timestamp: at(deathS), lineIndex: 900 }] } : {}),
    });
  const forbearance = (auras: unknown[], deathS?: number, casts: unknown[] = []) => {
    const { parsed } = read(paladin(auras, deathS, casts));
    return {
      loh: parsed.forbearanceNotRead ? "unknown" : parsed.forbearanceUntilS !== undefined ? "on" : "off",
      until: parsed.forbearanceUntilS,
      shield: parsed.crisisSaves.find((s) => s.spell === "Divine Shield")!.state,
    };
  };
  const H = "41425";
  const F = "25771";

  it("P2-1 低温症：移除行在按键同毫秒、按键之后 → 仍挡住；重新施加在同毫秒、按键之前 → 挡住", () => {
    expect(iceBlock([row(H, 317.201, 50), row(H, PRESS_S, 101, OFF)])).toBe("refused");
    expect(iceBlock([row(H, 317.15, 50), row(H, 347.15, 95, OFF), row(H, PRESS_S, 99)])).toBe("refused");
    // the removal provably before the press: off
    expect(iceBlock([row(H, 317.201, 50), row(H, PRESS_S, 99, OFF)])).toBe("ready");
  });
  it("P2-2 低温症：按键之后的死亡不改按键前的读数", () => {
    const reapplied = [row(H, 317.15, 50), row(H, 347.15, 95, OFF), row(H, 347.17, 97)];
    expect(iceBlock(reapplied)).toBe("refused");
    expect(iceBlock(reapplied, 347.22)).toBe("refused");
    const removed = [row(H, 317.201, 50), row(H, PRESS_S, 99, OFF)];
    expect(iceBlock(removed)).toBe("ready");
    expect(iceBlock(removed, 347.22)).toBe("ready");
  });
  it("同毫秒先后不明：未读出，不写就绪也不写挡住", () => {
    expect(iceBlock([row(H, 317.201, 50), row(H, PRESS_S, undefined, OFF)])).toBe("notRead");
    expect(iceBlock([row(H, PRESS_S, undefined)])).toBe("notRead");
    // the last millisecond before the press holds both rows, no line order between them
    expect(iceBlock([row(H, 320, 50), row(H, 347.1, undefined, OFF), row(H, 347.1, 96)])).toBe("notRead");
    // the same two rows with their lines: read
    expect(iceBlock([row(H, 320, 50), row(H, 347.1, 95, OFF), row(H, 347.1, 96)])).toBe("refused");
    expect(iceBlock([row(H, 320, 50), row(H, 347.1, 96, OFF), row(H, 347.1, 95)])).toBe("ready");
  });
  it("低温症：正常就绪、锁定和时长边界", () => {
    expect(iceBlock([])).toBe("ready");
    expect(iceBlock([row(H, 340, 50)])).toBe("refused");
    // 30 s from the run's first application, no removal logged
    expect(iceBlock([row(H, PRESS_S - 30 + 0.001, 50)])).toBe("refused");
    expect(iceBlock([row(H, PRESS_S - 30, 50)])).toBe("ready");
    // a re-written APPLIED inside the run is no new application
    expect(iceBlock([row(H, PRESS_S - 30, 50), row(H, 345, 60)])).toBe("ready");
  });
  it("自律：同毫秒按行序、未知、按键后的死亡，对圣疗和队友自己的无敌一致", () => {
    // removal after the press row: still on
    expect(forbearance([row(F, 320, 50), row(F, PRESS_S, 101, OFF)])).toMatchObject({ loh: "on", until: 350, shield: "refused" });
    // removal before the press row: off
    expect(forbearance([row(F, 320, 50), row(F, PRESS_S, 99, OFF)])).toEqual({ loh: "off", until: undefined, shield: "ready" });
    // order not shown: not read
    expect(forbearance([row(F, 320, 50), row(F, PRESS_S, undefined, OFF)])).toEqual({ loh: "unknown", until: undefined, shield: "notRead" });
    // re-applied before the press in its millisecond
    expect(forbearance([row(F, 310, 50), row(F, 340, 95, OFF), row(F, PRESS_S, 99)])).toMatchObject({ loh: "on", shield: "refused" });
    // a death after the press changes nothing
    expect(forbearance([row(F, 310, 50), row(F, 340, 95, OFF), row(F, 347.17, 97)], 347.22)).toMatchObject({ loh: "on", shield: "refused" });
    expect(forbearance([row(F, 317.201, 50), row(F, PRESS_S, 99, OFF)], 347.22)).toEqual({ loh: "off", until: undefined, shield: "ready" });
  });
  it("自律：正常就绪、时长边界、没有光环行的受限施放", () => {
    expect(forbearance([])).toEqual({ loh: "off", until: undefined, shield: "ready" });
    expect(forbearance([row(F, PRESS_S - 30 + 0.001, 50)])).toMatchObject({ loh: "on", shield: "refused" });
    expect(forbearance([row(F, PRESS_S - 30, 50)])).toEqual({ loh: "off", until: undefined, shield: "ready" });
    // Blessing of Protection taken on the teammate, its aura row missing
    expect(forbearance([], undefined, [cast("1022", "Mate", 330, 40)]).loh).toBe("on");
    // the same cast in the press's millisecond with no line: not read
    expect(forbearance([], undefined, [cast("1022", "Mate", PRESS_S, undefined)]).loh).toBe("unknown");
  });
  it("未读出的自律写进说明和证据，回读读得回", () => {
    const { note, parsed, evidence } = read(paladin([row(F, 320, 50), row(F, PRESS_S, undefined, OFF)]));
    expect(note).toContain(
      "Forbearance on `Mate` just before the press: not read — the log does not show the order of its rows up to the press",
    );
    expect(parsed.forbearanceNotRead).toBe(true);
    expect(evidence).toMatchObject({ crisisForbearanceNotRead: true });
  });
  it("性质：固定截至按键的记录后，增删改按键之后的移除、重上、死亡，判断不变", () => {
    // what the log had written before the press row
    const pasts: Record<string, (id: string) => unknown[]> = {
      none: () => [],
      on: (id) => [row(id, 330, 50)],
      onSameMsBefore: (id) => [row(id, PRESS_S, 98)],
      removed: (id) => [row(id, 320, 50), row(id, 346, 90, OFF)],
      removedSameMsBefore: (id) => [row(id, 320, 50), row(id, PRESS_S, 99, OFF)],
      reapplied: (id) => [row(id, 310, 50), row(id, 347.15, 95, OFF), row(id, 347.17, 97)],
      expired: (id) => [row(id, PRESS_S - 30, 50)],
      unknown: (id) => [row(id, 320, 50), row(id, PRESS_S, undefined, OFF)],
    };
    // what it wrote after it: same millisecond on later lines, and later
    const futureRows: ((id: string) => unknown)[] = [
      (id) => row(id, PRESS_S, 101, OFF),
      (id) => row(id, PRESS_S, 102),
      (id) => row(id, 347.201, 110, OFF),
      (id) => row(id, 347.25, 120),
      (id) => row(id, 349, 130, OFF),
    ];
    const deaths = [undefined, 347.2005, 347.22, 349.5];
    const seen: Record<string, Set<string>> = { hypothermia: new Set(), forbearance: new Set() };
    let compared = 0;
    for (const [name, past] of Object.entries(pasts)) {
      const baseH = iceBlock(past(H));
      const baseF = forbearance(past(F));
      seen.hypothermia!.add(baseH);
      seen.forbearance!.add(baseF.loh);
      // every subset of the future rows × every later death
      for (let mask = 0; mask < 1 << futureRows.length; mask++) {
        for (const deathS of deaths) {
          const extra = (id: string) => futureRows.filter((_, i) => mask & (1 << i)).map((f) => f(id));
          expect(iceBlock([...past(H), ...extra(H)], deathS), `hypothermia ${name} ${mask} ${deathS}`).toBe(baseH);
          expect(forbearance([...past(F), ...extra(F)], deathS), `forbearance ${name} ${mask} ${deathS}`).toEqual(baseF);
          compared += 2;
        }
      }
    }
    expect(compared).toBe(8 * 32 * 4 * 2);
    // not everything collapses to one answer
    expect([...seen.hypothermia!].sort()).toEqual(["notRead", "ready", "refused"]);
    expect([...seen.forbearance!].sort()).toEqual(["off", "on", "unknown"]);
  });
});

describe("codex round 5：先后不明不靠数组顺序", () => {
  const PRESS_S = 347.2;
  const OFF = LogEvent.SPELL_AURA_REMOVED;
  const lined = <T extends { logLine: object }>(e: T, line: unknown) => ({ ...e, logLine: { ...e.logLine, lineIndex: line } });
  const cast = (id: string, src: string, s: number, line: unknown, dest = src) =>
    lined(
      { ...makeSpellCastEvent(id, at(s), LogEvent.SPELL_CAST_SUCCESS), srcUnitId: src, destUnitId: dest } as unknown as { logLine: object },
      line,
    );
  const row = (id: string, s: number, line: unknown, ev = LogEvent.SPELL_AURA_APPLIED, src = "Mate") =>
    lined(makeAuraEvent(ev, id, at(s), src, "Mate", "DEBUFF") as { logLine: object }, line);
  const unit = (id: string, spec: CombatUnitSpec, cls: CombatUnitClass, o: Record<string, unknown> = {}) =>
    makeUnit(id, { spec, class: cls, info: undefined, ...o } as never) as ICombatUnit;
  const pal = (pressCasts: unknown[] = [cast("633", "Pal", PRESS_S, 100)]) =>
    unit("Pal", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, {
      spellCastEvents: pressCasts,
      advancedActions: [hp(346.7, 33, "Pal", 90)],
    });
  const read = (mate: ICombatUnit, o = pal(), others: ICombatUnit[] = []) => {
    const out = saveAllocationDecisions(combat([o, mate, ...others], 400), o, [hoard(345)]);
    expect(out).toHaveLength(1);
    return parseSaveAllocationNote(out[0]!.note)![0]!;
  };
  const mage = (auras: unknown[], blockS = 5) =>
    unit("Mate", CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage, {
      spellCastEvents: [cast("45438", "Mate", blockS, 3)],
      auraEvents: auras,
      advancedActions: [hp(346, 24, "Mate", 80)],
    });
  const iceBlock = (auras: unknown[], o = pal(), blockS = 5) =>
    read(mage(auras, blockS), o).crisisSaves.find((s) => s.spell === "Ice Block")!.state;
  const paladin = (auras: unknown[], casts: unknown[] = []) =>
    unit("Mate", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, {
      spellCastEvents: casts,
      auraEvents: auras,
      advancedActions: [hp(346, 24, "Mate", 80)],
    });
  const forbearance = (auras: unknown[], o = pal(), others: ICombatUnit[] = [], casts: unknown[] = []) => {
    const parsed = read(paladin(auras, casts), o, others);
    return {
      loh: parsed.forbearanceNotRead ? "unknown" : parsed.forbearanceUntilS !== undefined ? `on ${parsed.forbearanceUntilS}` : "off",
      shield: parsed.crisisSaves.find((s) => s.spell === "Divine Shield")!.state,
    };
  };
  const H = "41425";
  const F = "25771";
  /** every order of a short list */
  const orders = <T,>(xs: T[]): T[][] =>
    xs.length <= 1 ? [xs] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r]));

  it("P2-1 低温症：更早一毫秒里没有行号的施加和移除，之后再施加 → 两种数组顺序同一结果（未读出）", () => {
    const a = [row(H, 317.2, undefined), row(H, 317.2, undefined, OFF), row(H, 345, 60)];
    const b = [a[1], a[0], a[2]];
    expect(iceBlock(a)).toBe("notRead");
    expect(iceBlock(b)).toBe("notRead");
  });
  it("P2-1 自律：同毫秒两次没有行号的施加，时长不同 → 两种数组顺序同一结果", () => {
    // one from a paladin whose Forbearance lasts 20 s, one from an ordinary one
    const reprieve = makeUnit("Rep", {
      spec: CombatUnitSpec.Paladin_Holy,
      class: CombatUnitClass.Paladin,
      info: { talents: [{ id1: 103860, id2: 128256, count: 1 }], pvpTalents: [] }, // Holy Reprieve
    } as never) as ICombatUnit;
    const plain = unit("Plain", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin);
    const a = [row(F, 322.2, undefined, LogEvent.SPELL_AURA_APPLIED, "Rep"), row(F, 322.2, undefined, LogEvent.SPELL_AURA_APPLIED, "Plain")];
    const x = forbearance(a, pal(), [reprieve, plain]);
    const y = forbearance([a[1], a[0]], pal(), [reprieve, plain]);
    // 20 s ends at 342.2 (off), 30 s at 352.2 (on): which applied last is not shown
    expect(x).toEqual({ loh: "unknown", shield: "notRead" });
    expect(y).toEqual(x);
    // each alone is read
    expect(forbearance([a[0]], pal(), [reprieve, plain]).loh).toBe("off");
    expect(forbearance([a[1]], pal(), [reprieve, plain]).loh).toBe("on 352.2");
  });
  it("之后有先后明确的记录时，早期歧义不留到按键", () => {
    const early = [row(H, 317.2, undefined), row(H, 317.2, undefined, OFF)];
    // a removal later, its place shown: off whatever the pair's order
    for (const o of orders([...early, row(H, 330, 60, OFF)])) expect(iceBlock(o)).toBe("ready");
    // removed and applied again later: on from that application
    for (const o of orders([...early, row(H, 330, 60, OFF), row(H, 340, 70)])) expect(iceBlock(o)).toBe("refused");
    // the pair long expired either way: ready
    for (const o of orders([row(H, 300, undefined), row(H, 300, undefined, OFF)])) expect(iceBlock(o)).toBe("ready");
    // same for Forbearance
    for (const o of orders([row(F, 317.2, undefined), row(F, 317.2, undefined, OFF), row(F, 340, 70)]))
      expect(forbearance(o)).toEqual({ loh: "on 370", shield: "refused" });
  });
  it("数组置换不变：行号齐全时任何数组顺序同一结果，且等于按行号的结果", () => {
    const rows = [row(H, 317.15, 50), row(H, 347.15, 95, OFF), row(H, 347.15, 96), row(H, PRESS_S, 99, OFF), row(H, PRESS_S, 101)];
    for (const o of orders(rows)) expect(iceBlock(o)).toBe("ready");
    const rows2 = [row(F, 320, 50), row(F, 346, 91, OFF), row(F, 346, 90), row(F, PRESS_S, 98)];
    for (const o of orders(rows2)) expect(forbearance(o)).toEqual({ loh: "on 377.2", shield: "refused" });
  });
  it("行号缺失、非法或相同都不能证明先后", () => {
    for (const bad of [undefined, -1, Number.NaN, 99.5, "99"]) {
      expect(iceBlock([row(H, 320, 50), row(H, PRESS_S, bad, OFF)]), String(bad)).toBe("notRead");
      expect(iceBlock([row(H, PRESS_S, bad)]), String(bad)).toBe("notRead");
    }
    // the press row's own line untrusted
    expect(iceBlock([row(H, PRESS_S, 99)], pal([cast("633", "Pal", PRESS_S, -1)]))).toBe("notRead");
    // the same line as the press
    expect(iceBlock([row(H, PRESS_S, 100)])).toBe("notRead");
    // two rows of an earlier millisecond on one line
    expect(iceBlock([row(H, 340, 60), row(H, 340, 60, OFF)])).toBe("notRead");
  });
  it("P2-2 圣疗两条别名行：夹在中间的行先后不明，数组顺序不改结果", () => {
    const alias = [cast("633", "Pal", PRESS_S, 100), cast("471195", "Pal", PRESS_S, 102)];
    for (const casts of [alias, [alias[1], alias[0]]]) {
      const o = () => pal(casts);
      // between the two rows: not shown
      expect(iceBlock([row(H, PRESS_S, 101)], o())).toBe("notRead");
      expect(forbearance([row(F, PRESS_S, 101)], o())).toEqual({ loh: "unknown", shield: "notRead" });
      // before the first, after the last: read
      expect(iceBlock([row(H, PRESS_S, 99)], o())).toBe("refused");
      expect(iceBlock([row(H, PRESS_S, 103)], o())).toBe("ready");
      expect(forbearance([row(F, PRESS_S, 99)], o())).toEqual({ loh: "on 377.2", shield: "refused" });
      expect(forbearance([row(F, PRESS_S, 103)], o())).toEqual({ loh: "off", shield: "ready" });
    }
    // one of the two rows without a line: the press has no lines
    expect(iceBlock([row(H, PRESS_S, 99)], pal([alias[0], cast("471195", "Pal", PRESS_S, undefined)]))).toBe("notRead");
  });
  it("复核 86b3f2781 P2-1：夹在圣疗两条别名行之间的血量不算按键时的血量，数组顺序不改结果", () => {
    const alias = [cast("633", "Pal", PRESS_S, 100), cast("471195", "Pal", PRESS_S, 102)];
    const withHp = (casts: unknown[], line: number) =>
      unit("Pal", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, {
        spellCastEvents: casts,
        advancedActions: [hp(346.7, 33, "Pal", 90), hp(PRESS_S, 4, "Pal", line)],
      });
    for (const casts of [alias, [alias[1], alias[0]]]) {
      // between the two rows: neither before the press nor at it
      const between = read(mage([]), withHp(casts, 101));
      expect(between.presserBefore).toEqual({ pct: 33, atS: 346.7 });
      expect(between.presserAtPress).toBe(33);
      // before the first row: the reading at the press
      const before = read(mage([]), withHp(casts, 99));
      expect(before.presserBefore).toEqual({ pct: 4, atS: PRESS_S });
      expect(before.presserAtPress).toBe(4);
      // after the last row: after the press
      const after = read(mage([]), withHp(casts, 103));
      expect(after.presserAtPress).toBe(33);
      expect(after.presserAfter).toEqual({ pct: 4, atS: PRESS_S });
    }
  });
  it("复核 207e3a310：圣疗自己的治疗行排在后面时，夹行血量仍不算按键时的血量；行号不可信的读数也不算", () => {
    const alias = [cast("633", "Pal", PRESS_S, 100), cast("471195", "Pal", PRESS_S, 102)];
    const heal = (line: number) => ({
      spellId: "633", srcUnitId: "Pal", destUnitId: "Pal", timestamp: at(PRESS_S), effectiveAmount: 80_000,
      logLine: { event: LogEvent.SPELL_HEAL, timestamp: at(PRESS_S), lineIndex: line },
    });
    const pal2 = (casts: unknown[], samples: unknown[], heals: unknown[] = []) =>
      unit("Pal", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, {
        spellCastEvents: casts,
        advancedActions: [hp(346.7, 33, "Pal", 90), ...samples],
        healIn: heals,
      });
    for (const casts of [alias, [alias[1], alias[0]], [cast("471195", "Pal", PRESS_S, 100), cast("633", "Pal", PRESS_S, 102)]]) {
      // the press's own heal after both rows: the reading between the rows is still not the press's
      const healed = read(mage([]), pal2(casts, [hp(PRESS_S, 4, "Pal", 101), hp(PRESS_S, 84, "Pal", 103)], [heal(103)]));
      expect(healed.presserBefore).toEqual({ pct: 33, atS: 346.7 });
      expect(healed.presserAtPress).toBe(33);
    }
    // a sample of the press's millisecond on a line that proves nothing
    for (const bad of [Number.NaN, -1, 101.5, undefined])
      expect(read(mage([]), pal2(alias, [hp(PRESS_S, 4, "Pal", bad as number)])).presserAtPress, String(bad)).toBe(33);
    // cast rows on lines that prove nothing: no sample of that millisecond is placed
    const loose = [cast("633", "Pal", PRESS_S, 101.5), cast("471195", "Pal", PRESS_S, 102)];
    expect(read(mage([]), pal2(loose, [hp(PRESS_S, 4, "Pal", 101)])).presserAtPress).toBe(33);
    // one trusted cast row keeps the shared reader's own answer: the reading after the row and
    // before the press's own heal is the press's HP (review of 83e68d19e; CLAUDE.md fact8 D14)
    for (const id of ["633", "471195"]) {
      const single = read(mage([]), pal2([cast(id, "Pal", PRESS_S, 100)], [hp(PRESS_S, 4, "Pal", 101), hp(PRESS_S, 84, "Pal", 103)], [{ ...heal(103), spellId: id }]));
      expect(single.presserAtPress, id).toBe(4);
    }
    // control: one trusted row, a trusted sample before it — read as before
    expect(read(mage([]), pal2([alias[0]], [hp(PRESS_S, 4, "Pal", 99)])).presserAtPress).toBe(4);
  });
  it("复核 86b3f2781 P2-2：按键那一毫秒里先后不明的队友死亡——只写不明，不写成按键后、不列分配", () => {
    const alias = [cast("633", "Pal", PRESS_S, 100), cast("471195", "Pal", PRESS_S, 102)];
    const dead = (line: unknown) =>
      unit("Mate", CombatUnitSpec.Mage_Frost, CombatUnitClass.Mage, {
        advancedActions: [hp(346, 24, "Mate", 80)],
        deathRecords: [{ timestamp: at(PRESS_S), lineIndex: line }],
      });
    for (const casts of [alias, [alias[1], alias[0]]]) {
      const o = pal(casts);
      const out = saveAllocationDecisions(combat([o, dead(101)], 400), o, [hoard(345)]);
      expect(out[0]!.note).toBe(
        "Save allocation — `Pal` pressed `Lay on Hands` on `Pal` at 347.2s (2.2s after facts.t); `Mate` died at 347.2s, the press's own millisecond, and the log does not show which came first: whether there was a choice between the two at this press is not shown",
      );
      expect(parseSaveAllocationNote(out[0]!.note)).toEqual([
        { presser: "Pal", crisisUnit: "Mate", spell: "Lay on Hands", pressS: 347.2, fromCrisisS: 2.2, crisisDiedAtPressS: 347.2, presserSaves: [], crisisSaves: [], refused: [] },
      ]);
      expect(out[0]!.evidence[0]).toMatchObject({ kind: "saveAllocation", crisisDiedAtPressS: 347.2 });
      expect(out[0]!.evidence[0]).not.toHaveProperty("crisisDiedBeforeS");
      // outside the press's lines the order is shown, as before
      expect(read(dead(99), pal(casts)).crisisDiedBeforeS).toBe(347.2);
      expect(read(dead(103), pal(casts)).crisisDiedS).toBe(347.2);
    }
    // one cast row: a death row of its millisecond with no usable line, or on the press's own line
    for (const bad of [undefined, -1, 99.5, 100]) expect(read(dead(bad)).crisisDiedAtPressS, String(bad)).toBe(347.2);
    // the press row itself without a line
    expect(read(dead(99), pal([cast("633", "Pal", PRESS_S, undefined)])).crisisDiedAtPressS).toBe(347.2);
  });
  it("复核 86b3f2781 P2-2：本人的死亡夹在两条别名行之间——写出时刻并注明先后不明", () => {
    const alias = [cast("633", "Pal", PRESS_S, 100), cast("471195", "Pal", PRESS_S, 102)];
    const o = (line: number) =>
      unit("Pal", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin, {
        spellCastEvents: alias,
        advancedActions: [hp(346.7, 33, "Pal", 90)],
        deathRecords: [{ timestamp: at(PRESS_S), lineIndex: line }],
      });
    const between = saveAllocationDecisions(combat([o(101), mage([])], 400), o(101), [hoard(345)])[0]!;
    expect(between.note).toContain("died at 347.2s (the press's own millisecond; the log does not show which came first)");
    expect(parseSaveAllocationNote(between.note)![0]).toMatchObject({ presserDiedS: 347.2, presserDeathOrderNotRead: true });
    expect(between.evidence[0]).toMatchObject({ presserHp: { diedS: 347.2, diedOrderNotRead: true } });
    const after = read(mage([]), o(103));
    expect(after.presserDiedS).toBe(347.2);
    expect(after.presserDeathOrderNotRead).toBeUndefined();
  });
  it("复核 86b3f2781 P3-2：自律确定在、只是结束时刻不明——仍写挡住，不编造结束时刻", () => {
    const reprieve = makeUnit("Rep", {
      spec: CombatUnitSpec.Paladin_Holy,
      class: CombatUnitClass.Paladin,
      info: { talents: [{ id1: 103860, id2: 128256, count: 1 }], pvpTalents: [] }, // Holy Reprieve
    } as never) as ICombatUnit;
    const plain = unit("Plain", CombatUnitSpec.Paladin_Holy, CombatUnitClass.Paladin);
    // two applications of one millisecond with no line: 20 s ends at 360, 30 s at 370 — on either way
    const a = [row(F, 340, undefined, LogEvent.SPELL_AURA_APPLIED, "Rep"), row(F, 340, undefined, LogEvent.SPELL_AURA_APPLIED, "Plain")];
    for (const auras of [a, [a[1], a[0]]]) {
      const o = pal();
      const out = saveAllocationDecisions(combat([o, paladin(auras), reprieve, plain], 400), o, [hoard(345)]);
      expect(out[0]!.note).toContain("; Forbearance on `Mate` just before the press: on, its end not read — `Lay on Hands` could not be cast on `Mate`;");
      const parsed = parseSaveAllocationNote(out[0]!.note)![0]!;
      expect(parsed.forbearanceEndNotRead).toBe(true);
      expect(parsed.forbearanceUntilS).toBeUndefined();
      expect(parsed.forbearanceNotRead).toBeUndefined();
      expect(parsed.crisisSaves.find((s) => s.spell === "Divine Shield")!.state).toBe("refused");
      expect(out[0]!.evidence[0]).toMatchObject({ crisisForbearanceEndNotRead: true });
    }
    // control (round 5's case): one of the two has run out by the press — still not read
    const b = [row(F, 322.2, undefined, LogEvent.SPELL_AURA_APPLIED, "Rep"), row(F, 322.2, undefined, LogEvent.SPELL_AURA_APPLIED, "Plain")];
    expect(forbearance(b, pal(), [reprieve, plain])).toEqual({ loh: "unknown", shield: "notRead" });
  });
  it("P3 冷却独立读出未好：写冷却未好，不借锁定判断；冷却已好而锁定未知：未读出", () => {
    const unknownLock = [row(H, 320, 50), row(H, PRESS_S, undefined, OFF)];
    // Ice Block pressed 7 s before: its cooldown alone is still running
    const o = pal();
    const out = saveAllocationDecisions(combat([o, mage(unknownLock, 340)], 400), o, [hoard(345)]);
    expect(out[0]!.note).toContain("`Ice Block` cooldown not ready (last pressed 340s)");
    expect(iceBlock(unknownLock, pal(), 340)).toBe("notReady");
    // off cooldown, lockout unknown: never ready, never refused
    expect(iceBlock(unknownLock)).toBe("notRead");
    // off cooldown, lockout on / off
    expect(iceBlock([row(H, 340, 50)])).toBe("refused");
    expect(iceBlock([])).toBe("ready");
  });
});
