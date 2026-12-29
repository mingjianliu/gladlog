import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { burstProtectionDecisions } from "../src/analysis/burstProtection";
import type { BurstWindowDecisionPoint } from "../src/analysis/burstWindowDecisionPoints";
import { decisionReview } from "../src/analysis/decisionNotes";
import { ReviewDecisions } from "../src/analysis/reviewDecisions";
import { responseDecisions } from "../src/analysis/responseDecisions";
import type { CandidateEvent } from "../src/analysis/types";
import { ensureAnalysisData } from "../src/data/ensure";
import { makeAuraEvent, makeHealEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";
import { NEUTRAL_SHAPES } from "./support/logShapes";

// The opener is pressed at 266.099 s and printed at 4:26, so the answer
// window runs from 264.599 s (1.5 s before the press) to 274.099 s
// (8 s after the press itself).
const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const NETHER_WARD = "212295";
const UNENDING_RESOLVE = "104773";
const LIFE_COCOON = "116849";

const point = (over: Partial<BurstWindowDecisionPoint> = {}) =>
  ({
    tSec: 266, tMs: at(266), leadMs: at(266.099),
    pressured: { unitId: "Lock", name: "Lock" },
    responseCasts: [],
    ...over,
  }) as unknown as BurstWindowDecisionPoint;
const event = (over: Partial<CandidateEvent> = {}): CandidateEvent => ({
  id: "slow-defensive-response:Healer:266", type: "slow-defensive-response", t: 266,
  unitNames: ["Healer"], facts: { pressured: "Lock" }, ...over,
});
const lock = (over: Parameters<typeof makeUnit>[1] = {}) =>
  makeUnit("Lock", { info: {}, class: CombatUnitClass.Warlock, spec: CombatUnitSpec.Warlock_Affliction, ...over });
const healer = () => makeUnit("Healer", { info: {} });
const press = (id: string, s: number) => makeSpellCastEvent(id, at(s), "Lock", "Lock", "Lock", "Lock");
const heal = (s: number, src: string, hp: number) => ({ ...makeHealEvent(at(s), src, hp), destUnitId: "Lock", spellId: "77472" });
const absorb = (id: string, s: number, hp: number) => ({
  spellId: id, spellName: id, absorbedAmount: hp, destUnitId: "Lock", logLine: { timestamp: at(s) },
});
const run = (target: ICombatUnit, others: ICombatUnit[] = [], p = point(), e = event()) => {
  const owner = healer();
  const units = [owner, target, ...others];
  const combat = {
    startTime: T0, endTime: at(320),
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  } as unknown as AtomicArenaCombat;
  return burstProtectionDecisions(combat, owner, [e], [p], combat.endTime);
};

beforeAll(() => ensureAnalysisData());

describe("爆发应对窗口内实际发生的保护", () => {
  it("带入的盾、另类按键、反射、实收治疗和窗口结束前的按键分开列，哪一样都不算已计的应对", () => {
    // A reflected control always prints; a reflected damage spell needs the
    // damage that came back to reach the timeline's own floor.
    const druid = Object.assign(makeUnit("Druid", { info: {}, reaction: CombatUnitReaction.Hostile }), {
      missesOut: [{
        spellId: "33786", spellName: "Cyclone", missType: "REFLECT", destUnitId: "Lock",
        logLine: { timestamp: at(273.124) },
      }],
    }) as ICombatUnit;
    const target = lock({
      spellCastEvents: [press(NETHER_WARD, 272.506), press(UNENDING_RESOLVE, 274.083)],
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, LIFE_COCOON, at(254.429), "Healer", "Lock", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, LIFE_COCOON, at(266.425), "Healer", "Lock", "BUFF"),
      ],
      absorbsIn: [absorb(LIFE_COCOON, 264.0, 999), absorb(LIFE_COCOON, 265, 100_000), absorb(LIFE_COCOON, 266.4, 98_751)],
      healIn: [heal(264.598, "Healer", 5), heal(267.186, "Healer", 40_000), heal(271.911, "Healer", 21_398), heal(274.001, "Healer", 7)],
    });
    const [out] = run(target, [druid]);
    expect(out?.eventId).toBe("slow-defensive-response:Healer:266");
    expect(out?.note).toBe(
      "Observed in the answer window (264.599s to 274.099s) on Lock, none of it a counted answer — " +
      "Life Cocoon (from Healer, applied at 254.429s, before this window, gone at 266.425s) absorbed 198751 on Lock; " +
      "Lock pressed Nether Ward at 272.506s; " +
      "Lock pressed Unending Resolve at 274.083s; " +
      "Cyclone from Druid reflected by Lock at 273.124s; " +
      "3 heals landed on Lock for +61405 HP (Healer 3 for +61405)",
    );
    expect(out?.evidence).toEqual([
      { kind: "absorb", spellId: LIFE_COCOON, recipient: "Lock", hp: 198_751, source: "Healer", fromS: 254.429, toS: 266.425 },
      { kind: "ownPress", spellId: NETHER_WARD, unit: "Lock", atS: 272.506 },
      { kind: "ownPress", spellId: UNENDING_RESOLVE, unit: "Lock", atS: 274.083 },
      { kind: "reflect", spellNames: ["Cyclone"], caster: "Druid", reflector: "Lock", timesS: [273.124] },
      { kind: "healsLanded", recipient: "Lock", count: 3, hp: 61_405, sources: [{ source: "Healer", count: 3, hp: 61_405 }] },
    ]);
    const review = decisionReview([{ ...event(), decisionEvidence: out!.evidence }]).join("\n");
    expect(review).toContain("never write that nobody did anything or that there was no effective answer");
    expect(decisionReview([event()]).join("\n")).not.toContain("nobody did anything");
  });

  it("第 8 秒边界：从起手按键算，刚好 8 秒计入，多一毫秒排除", () => {
    const notes = (s: number) => run(lock({ spellCastEvents: [press(NETHER_WARD, s)] }))[0]?.note ?? "";
    expect(notes(274)).toMatch(/pressed Nether Ward at 274s$/);
    expect(notes(274.083)).toMatch(/at 274\.083s$/);
    expect(notes(274.099)).toMatch(/at 274\.099s$/);
    expect(notes(274.1)).toBe("");
    expect(notes(264.599)).toMatch(/pressed Nether Ward at 264.599s$/);
    expect(notes(264.598)).toBe("");
  });

  it("离场晚于首死时，保护证据只算到首死，保留同毫秒的治疗", () => {
    const owner = healer();
    const target = lock({ healIn: [heal(274, "Healer", 100), heal(274.083, "Healer", 700)] });
    const combat = {
      startTime: T0, endTime: at(276), units: { Healer: owner, Lock: target },
    } as unknown as AtomicArenaCombat;
    const reviews = new ReviewDecisions();
    reviews.burst = [point({ roundDamageEndAtMs: at(276) })];
    const candidate = event();
    reviews.attach(combat, owner, [candidate], at(274));
    expect(candidate.decisionEvidence).toContainEqual(expect.objectContaining({
      kind: "healsLanded", count: 1, hp: 100,
    }));
  });

  it("首死恰好落在旧整秒终点时，后面的按键不得借算到新窗口里", () => {
    const cut = point({ roundDamageEndAtMs: at(274) });
    expect(run(lock({ spellCastEvents: [press(NETHER_WARD, 274.083)] }), [], cut)).toEqual([]);
  });

  it("回合在窗口内结束时没有窗口之后那一段", () => {
    const cut = point({ roundDamageEndAtMs: at(270) });
    expect(run(lock({ spellCastEvents: [press(NETHER_WARD, 270.05)] }), [], cut)).toEqual([]);
    expect(run(lock({ spellCastEvents: [press(NETHER_WARD, 270)] }), [], cut)[0]?.note)
      .toContain("(264.599s to 270s)");
  });

  it("确实什么都没有时不生成说明", () => {
    expect(run(lock())).toEqual([]);
    expect(run(lock({ healIn: [{ ...makeHealEvent(at(270), "Healer", 500, 500), destUnitId: "Lock", spellId: "77472" }] }))).toEqual([]);
  });

  it("窗口内才上的盾不写「窗口之前」，窗口外吸收的量不计", () => {
    const [out] = run(lock({
      auraEvents: [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, LIFE_COCOON, at(268), "Healer", "Lock", "BUFF")],
      absorbsIn: [absorb(LIFE_COCOON, 269, 300), absorb(LIFE_COCOON, 275, 9_999)],
    }));
    expect(out?.note).toMatch(/— Life Cocoon \(from Healer\) absorbed 300 on Lock$/);
  });

  it("同一个盾有两段碰到窗口时，吸收量不挂到任何一段的施加时间上", () => {
    const aura = (event: LogEvent, s: number) => makeAuraEvent(event, LIFE_COCOON, at(s), "Healer", "Lock", "BUFF");
    const [out] = run(lock({
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 259), aura(LogEvent.SPELL_AURA_REMOVED, 265),
        aura(LogEvent.SPELL_AURA_APPLIED, 268), aura(LogEvent.SPELL_AURA_REMOVED, 272),
      ],
      absorbsIn: [absorb(LIFE_COCOON, 269, 40_000)],
    }));
    expect(out?.note).toMatch(/— Life Cocoon absorbed 40000 on Lock$/);
    expect(out?.evidence).toEqual([{ kind: "absorb", spellId: LIFE_COCOON, recipient: "Lock", hp: 40_000 }]);
  });

  it("窗口内有一笔吸收落在唯一那段盾的寿命之外时，不写来源和施加时间", () => {
    const [out] = run(lock({
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, LIFE_COCOON, at(259), "Healer", "Lock", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, LIFE_COCOON, at(265), "Healer", "Lock", "BUFF"),
      ],
      absorbsIn: [absorb(LIFE_COCOON, 264.8, 500), absorb(LIFE_COCOON, 269, 40_000)],
    }));
    expect(out?.note).toMatch(/— Life Cocoon absorbed 40500 on Lock$/);
  });

  it("盾移除的同一毫秒里、记在移除行之后的吸收不算这一段的", () => {
    const row = (event: LogEvent, s: number, lineIndex: number) => {
      const a = makeAuraEvent(event, LIFE_COCOON, at(s), "Healer", "Lock", "BUFF");
      return { ...a, logLine: { ...a.logLine, lineIndex } };
    };
    const hit = (s: number, hp: number, lineIndex: number) => {
      const a = absorb(LIFE_COCOON, s, hp);
      return { ...a, logLine: { ...a.logLine, lineIndex } };
    };
    const auraEvents = [row(LogEvent.SPELL_AURA_APPLIED, 259, 10), row(LogEvent.SPELL_AURA_REMOVED, 265, 100)];
    const after = run(lock({ auraEvents, absorbsIn: [hit(264.8, 500, 90), hit(265, 40_000, 101)] }))[0];
    expect(after?.note).toMatch(/— Life Cocoon absorbed 40500 on Lock$/);
    const before = run(lock({ auraEvents, absorbsIn: [hit(264.8, 500, 90), hit(265, 40_000, 99)] }))[0];
    expect(before?.note).toContain("Life Cocoon (from Healer, applied at 259s, before this window, gone at 265s) absorbed 40500");
  });

  it("复核 c4a4cf824 P2：吸收行自己写明的来源和那一段盾的施加者不一致时，不写来源和施加时间，总量照写", () => {
    for (const id of [LIFE_COCOON, "17"]) {
      const row = (event: LogEvent, s: number, lineIndex: number) => {
        const a = makeAuraEvent(event, id, at(s), "Healer", "Lock", "BUFF");
        return { ...a, logLine: { ...a.logLine, lineIndex } };
      };
      const hit = (s: number, hp: number, lineIndex: number, srcUnitId?: string) => {
        const a = absorb(id, s, hp);
        return { ...a, ...(srcUnitId ? { srcUnitId } : {}), logLine: { ...a.logLine, lineIndex } };
      };
      const auraEvents = [row(LogEvent.SPELL_AURA_APPLIED, 259, 10), row(LogEvent.SPELL_AURA_REMOVED, 265, 100)];
      const mixed = run(lock({ auraEvents, absorbsIn: [hit(264.8, 500, 90, "Healer"), hit(265, 40_000, 99, "Other")] }))[0];
      expect(mixed?.evidence, id).toEqual([{ kind: "absorb", spellId: id, recipient: "Lock", hp: 40_500 }]);
      expect(mixed?.note).toMatch(/ absorbed 40500 on Lock$/);
      expect(mixed?.note).not.toContain("from Healer");
      // control: every row names the applier, or names no one — attributed as before
      for (const src of ["Healer", undefined]) {
        const same = run(lock({ auraEvents, absorbsIn: [hit(264.8, 500, 90, src), hit(265, 40_000, 99, src)] }))[0];
        expect(same?.note, `${id} ${src}`).toContain("(from Healer, applied at 259s, before this window, gone at 265s) absorbed 40500");
      }
    }
  });

  it("复核 c4a4cf824 P2：没有移除行、按扣款推断恰好耗尽的复制盾，最后一笔吸收仍是这一段的", () => {
    for (const id of ["1300008", "1300009"]) {
      const gain = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, at(264), "Healer", "Lock", "BUFF");
      const hit = (s: number, hp: number, lineIndex: number) => ({
        ...absorb(id, s, hp), srcUnitId: "Healer", timestamp: at(s),
        logLine: { timestamp: at(s), lineIndex, event: LogEvent.SPELL_ABSORBED },
      });
      const [out] = run(lock({
        auraEvents: [{ ...gain, amount: 40_500, logLine: { ...gain.logLine, lineIndex: 10 } }] as never,
        absorbsIn: [hit(264.8, 500, 20), hit(265, 40_000, 30)],
      }));
      expect(out?.evidence, id).toEqual([{ kind: "absorb", spellId: id, recipient: "Lock", hp: 40_500, source: "Healer", fromS: 264 }]);
      // an end that is only the official-length cap proves nothing about a row at it (review of 76b26b1c5):
      // 500 applied at 250 s, a second debit of 40,000 at the 15 s cap overdraws it
      const early = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, at(250), "Healer", "Lock", "BUFF");
      const [capped] = run(lock({
        auraEvents: [{ ...early, amount: 500, logLine: { ...early.logLine, lineIndex: 10 } }] as never,
        absorbsIn: [hit(264.8, 500, 20), hit(265, 40_000, 30)],
      }));
      expect(capped?.evidence, id).toEqual([{ kind: "absorb", spellId: id, recipient: "Lock", hp: 40_500 }]);
      // the debits empty it, but after the 15 s cap the interval ends at (review of f84326906)
      const full = { ...early, amount: 40_500, logLine: { ...early.logLine, lineIndex: 10 } };
      for (const lastS of [265.001, 266]) {
        const [past] = run(lock({ auraEvents: [full] as never, absorbsIn: [hit(264.8, 500, 20), hit(lastS, 40_000, 30)] }));
        expect(past?.evidence, `${id} ${lastS}`).toEqual([{ kind: "absorb", spellId: id, recipient: "Lock", hp: 40_500 }]);
      }
      // re-applied with no removal between: the builder proves exhaustion from the later application
      const first = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, at(249.011), "Healer", "Lock", "BUFF");
      const second = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, at(264.011), "Healer", "Lock", "BUFF");
      const [joined] = run(lock({
        auraEvents: [
          { ...first, amount: 40_500, logLine: { ...first.logLine, lineIndex: 5 } },
          { ...second, amount: 40_500, logLine: { ...second.logLine, lineIndex: 10 } },
        ] as never,
        absorbsIn: [hit(264.8, 500, 20), hit(265, 40_000, 30)],
      }));
      expect(joined?.evidence[0], id).toMatchObject({ hp: 40_500, source: "Healer" });
    }
  });

  it("被计入的按键按不取整的秒比对：268.9996 秒归在 268 秒", () => {
    const own = point({ responseCasts: [{ spellId: UNENDING_RESOLVE, casterId: "Lock", tSec: 268 }] as never });
    const late = makeSpellCastEvent(UNENDING_RESOLVE, T0 + 268_999.6, "Lock", "Lock", "Lock", "Lock");
    expect(run(lock({ spellCastEvents: [late] }), [], own)).toEqual([]);
  });

  it("延迟结算的伤害（邪甲术）不是盾的吸收量，不列", () => {
    const FEL_ARMOR = "386124";
    expect(run(lock({ absorbsIn: [absorb(FEL_ARMOR, 269, -18_090), absorb(FEL_ARMOR, 270, 5_000)] }))).toEqual([]);
    const [out] = run(lock({ absorbsIn: [absorb(FEL_ARMOR, 269, -18_090), absorb(LIFE_COCOON, 269, 24_279)] }));
    expect(out?.note).toMatch(/— Life Cocoon absorbed 24279 on Lock$/);
  });

  it("队友按的同名技能不挡受压者自己的按键；自己被计入的那一次才不列", () => {
    const mate = { spellId: UNENDING_RESOLVE, casterId: "Mate", tSec: 268 };
    const p = point({ responseCasts: [mate] as never });
    const [out] = run(lock({ spellCastEvents: [press(UNENDING_RESOLVE, 274.083)] }), [], p);
    expect(out?.note).toContain("Lock pressed Unending Resolve at 274.083s");
    const [inside] = run(lock({ spellCastEvents: [press(UNENDING_RESOLVE, 268.4)] }), [], p);
    expect(inside?.note).toMatch(/pressed Unending Resolve at 268.4s$/);
    const own = point({ responseCasts: [{ spellId: UNENDING_RESOLVE, casterId: "Lock", tSec: 268 }] as never });
    expect(run(lock({ spellCastEvents: [press(UNENDING_RESOLVE, 268.4)] }), [], own)).toEqual([]);
  });

  it("对敌人放的技能不列为受压者的按键", () => {
    const foe = makeUnit("Foe", { info: {}, reaction: CombatUnitReaction.Hostile });
    const onFoe = makeSpellCastEvent(NETHER_WARD, at(270), "Foe", "Foe", "Lock", "Lock");
    expect(run(lock({ spellCastEvents: [onFoe] }), [foe])).toEqual([]);
  });

  it("反射行有一行落在窗口外时整行不列；多行写成行数而不是次数", () => {
    const reflect = (rows: number[]) => Object.assign(makeUnit("Druid", { info: {}, reaction: CombatUnitReaction.Hostile }), {
      missesOut: rows.map((s) => ({
        spellId: "33786", spellName: "Cyclone", missType: "REFLECT", destUnitId: "Lock", logLine: { timestamp: at(s) },
      })),
    }) as ICombatUnit;
    expect(run(lock(), [reflect([264.598])])).toEqual([]);
    const straddle = run(lock(), [reflect([264.598, 266.1])])[0];
    expect(straddle?.note).toMatch(/— Cyclone from Druid reflected by Lock at 266.1s$/);
    expect(straddle?.evidence).toEqual([{ kind: "reflect", spellNames: ["Cyclone"], caster: "Druid", reflector: "Lock", timesS: [266.1] }]);
    const note = run(lock(), [reflect([265, 265.4])])[0]?.note ?? "";
    if (note.includes("2 reflected rows")) expect(note).toMatch(/reflected by Lock at 265s, 265.4s \(2 reflected rows\)$/);
    else expect(note).toMatch(/reflected by Lock at 265s; Cyclone from Druid reflected by Lock at 265.4s$/);
    expect(note).not.toContain("×");
  });

  it("已被引擎计为应对的按键不重复列；别的候选类型和对不上的受压者不挂", () => {
    const counted = point({ responseCasts: [{ spellId: UNENDING_RESOLVE, casterId: "Lock", tSec: 270 }] as never });
    expect(run(lock({ spellCastEvents: [press(UNENDING_RESOLVE, 270)] }), [], counted)).toEqual([]);
    const target = lock({ spellCastEvents: [press(NETHER_WARD, 270)] });
    expect(run(target, [], point(), event({ type: "cd-hoarded" }))).toEqual([]);
    expect(run(target, [], point(), event({ facts: { pressured: "Someone else" } }))).toEqual([]);
    expect(run(target, [], point({ tSec: 300 }), event())).toEqual([]);
  });

  it("治疗按来源汇总：玩家记名，宠物记主人，其余不点名", () => {
    const totem = makeUnit("Totem", { ownerId: "Healer" });
    const [out] = run(
      lock({ healIn: [heal(270, "Healer", 100), heal(270.5, "Totem", 30), heal(271, "Lock", 50), heal(271.5, "Stray", 7)] }),
      [totem],
    );
    expect(out?.note).toMatch(/— 4 heals landed on Lock for \+187 HP \(Healer 1 for \+100, Lock 1 for \+50, Healer's pet 1 for \+30, another unit 1 for \+7\)$/);
  });

  // Log-shape matrix: a re-broadcast aura, 4-decimal stamps, pet damage,
  // DoT ticks, a lagging cast row and a reversed millisecond change no
  // landed heal, no absorbed amount and no carried-in shield.
  it("到账治疗、吸收量和带入的盾不随中性日志形态变化", () => {
    const units = () => [
      healer(),
      lock({
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, LIFE_COCOON, at(254.429), "Healer", "Lock", "BUFF"),
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, LIFE_COCOON, at(266.425), "Healer", "Lock", "BUFF"),
        ],
        absorbsIn: [absorb(LIFE_COCOON, 265, 100_000), absorb(LIFE_COCOON, 266.4, 98_751)],
        healIn: [heal(267.186, "Healer", 40_000), heal(267.186, "Lock", 9), heal(269, "Healer", 300), heal(271.911, "Healer", 21_398), heal(272.5, "Healer", 50)],
      }),
    ];
    const read = (list: ICombatUnit[]) => {
      const combat = {
        startTime: T0, endTime: at(320), units: Object.fromEntries(list.map((u) => [u.id, u])),
      } as unknown as AtomicArenaCombat;
      const owner = list[0]!;
      const protection = burstProtectionDecisions(combat, owner, [event()], [point()], combat.endTime)[0]!.evidence;
      const crisis: CandidateEvent = { id: "cd-hoarded:268", type: "cd-hoarded", t: 268, unitNames: [], facts: { crisisUnit: "Lock" } };
      const rows = responseDecisions(combat, owner, [crisis])[0]!.evidence
        .map((e) => JSON.stringify(e)).sort();
      return JSON.stringify({ protection, rows });
    };
    const plain = read(units());
    expect(plain).toContain('"kind":"healsLanded"');
    expect(plain).toContain("first");
    for (const shape of NEUTRAL_SHAPES) expect(read(shape.apply(units())), shape.name).toBe(plain);
  });
});
