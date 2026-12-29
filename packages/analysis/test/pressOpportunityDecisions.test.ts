/**
 * User rulings 2026-12-26 (advice repair, questions 10 C and 18 B): beside an
 * `external-unused` event, the 10 s before the lethal hit by whether the
 * owner could have pressed the external at each moment — an added press, an
 * exchange for a press they made, not feasible, or not known.
 */
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import type { ExternalStretch } from "../src/analysis/externalStretch";
import {
  pressOpportunityDecisions,
  readPressOpportunityNote,
  renderPressOpportunityNote,
} from "../src/analysis/pressOpportunities";
import type { CandidateEvent } from "../src/analysis/types";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const lined = <T extends { logLine: object }>(e: T, line: number | undefined) =>
  ({ ...e, logLine: { ...e.logLine, lineIndex: line } }) as T;
const hp = (s: number, pct: number, id: string, line: number) =>
  lined(
    { ...makeAdvancedAction(at(s), 0, 0, 100_000, pct * 1000), advancedActorId: id, srcUnitId: id } as unknown as {
      logLine: object;
    },
    line,
  );
const SPELLWARDING = "204018";
const HOJ = "853"; // Hammer of Justice: on the global cooldown
const FLASH = "19750"; // Flash of Light: a heal on the global cooldown
const cast = (s: number, line: number | undefined, spellId = HOJ, dest = "Foe") =>
  lined(
    { ...makeSpellCastEvent(spellId, at(s), LogEvent.SPELL_CAST_SUCCESS), srcUnitId: "Pal", destUnitId: dest } as unknown as {
      logLine: object;
    },
    line,
  );
const heal = (s: number, line: number | undefined, amount: unknown = 5000, spellId = FLASH, src = "Pal") =>
  ({
    srcUnitId: src,
    destUnitId: "Pal",
    spellId,
    effectiveAmount: amount,
    logLine: { event: LogEvent.SPELL_HEAL, timestamp: at(s), lineIndex: line, parameters: [] },
  }) as never;
const forb = (s: number, line: number | undefined, ev = LogEvent.SPELL_AURA_APPLIED) =>
  lined(makeAuraEvent(ev, "25771", at(s), "Pal", "Mate", "DEBUFF") as { logLine: object }, line);
const unit = (id: string, o: Record<string, unknown> = {}): ICombatUnit =>
  makeUnit(id, { info: {}, ...o } as never) as ICombatUnit;
const HP_MATE = [hp(89.9, 80, "Mate", 5), hp(92.9, 60, "Mate", 20), hp(95.5, 40, "Mate", 40), hp(98.9, 20, "Mate", 70)];
const HP_PAL = [hp(89.9, 90, "Pal", 6), hp(92.95, 85, "Pal", 21), hp(96.9, 70, "Pal", 50)];
const pal = (o: Record<string, unknown> = {}) => unit("Pal", { advancedActions: HP_PAL, spellCastEvents: [], ...o });
const mate = (o: Record<string, unknown> = {}) =>
  unit("Mate", { advancedActions: HP_MATE, deathRecords: [{ timestamp: at(100), lineIndex: 900 }], ...o });
const foe = () => unit("Foe", { reaction: 1 });
const combat = (units: ICombatUnit[]): AtomicArenaCombat =>
  ({ startTime: T0, endTime: at(150), playerId: "Pal", units: Object.fromEntries(units.map((u) => [u.id, u])) }) as AtomicArenaCombat;
const EVENT: CandidateEvent = {
  id: "external-unused:Pal:Mate:100",
  type: "external-unused",
  t: 100,
  unitNames: ["Pal", "Mate"],
  spellId: SPELLWARDING,
  facts: { victim: "Mate", owner: "Pal", external: "Blessing of Spellwarding", freeGapS: "5" },
};
const stretch = (wide: Partial<NonNullable<ExternalStretch["wide"]>> = {}): ExternalStretch => ({
  eventId: EVENT.id,
  spellId: SPELLWARDING,
  spellName: "Blessing of Spellwarding",
  deathT: 100,
  fromS: 95,
  toS: 100,
  wide: { ownerId: "Pal", victimId: "Mate", fromS: 90, covers: [], reachYd: 40, reachNotRead: [], ...wide },
});
const run = (o: ICombatUnit, m: ICombatUnit, s = stretch()) =>
  pressOpportunityDecisions(combat([o, m, foe()]), o, [EVENT], [s]);
const ev = (o: ICombatUnit, m: ICombatUnit, s = stretch()) => {
  const out = run(o, m, s);
  expect(out).toHaveLength(1);
  const e = out[0]!.evidence[0]!;
  if (e.kind !== "pressOpportunities") throw new Error("kind");
  return { e, note: out[0]!.note };
};
const states = (e: { segments: { fromS: number; toS: number; state: string; why?: string }[] }) =>
  e.segments.map((x) => `${x.fromS}-${x.toS} ${x.state}${x.why ? ":" + x.why : ""}`);

beforeAll(() => ensureAnalysisData());

describe("漏用外援候选旁的按键机会清单", () => {
  it("没有放宽窗口的读数、不是这个人的候选：不写", () => {
    expect(run(pal(), mate(), { ...stretch(), wide: undefined })).toEqual([]);
    expect(run(pal(), mate(), stretch({ ownerId: "Other" }))).toEqual([]);
  });

  it("本人没按键、没有限制：整段一个推算空档，写起点前的整秒读数和段内最低点，说明能原样读回", () => {
    const { e, note } = ev(pal(), mate());
    expect(states(e)).toEqual(["90-100 gap"]);
    expect(e.segments[0]).toMatchObject({
      recipientTick: { pct: 80, tickS: 90 },
      unitTick: { pct: 90, tickS: 90 },
      recipientLow: { pct: 20, atS: 98.9 },
    });
    expect(note).toBe(renderPressOpportunityNote(e));
    expect(note).toContain(
      "90s–100s (10s) computed gap — [STATE] snapshots from before it, not the HP at its start: `Mate` 80% on the 1:30 tick, `Pal` 90% on the 1:30 tick, and inside the gap `Mate` read lowest 20% at 98.9s",
    );
    expect(note.endsWith("; 100s the lethal hit")).toBe(true);
    expect(readPressOpportunityNote(note)).toMatchObject({
      recipient: "Mate", fromS: 90, lethalS: 100, deathS: 100, tailS: 100, malformed: false,
      segments: [{ fromS: 90, toS: 100, lengthS: 10, state: "gap", recipientTick: { pct: 80, at: "1:30" }, unitTick: { pct: 90, at: "1:30" }, recipientLow: { pct: 20, atS: 98.9 } }],
      presses: [],
    });
  });

  // fresh127/5 at 90.726 s: the 1:30 tick was sampled 0.85 s before the gap
  // opened and the unit was healed in between
  it("空档旁的整秒读数是此前的快照：段内最低点高于它时两者分开写，不写成同一时刻", () => {
    const m = mate({
      advancedActions: [hp(89.876, 63, "Mate", 5), hp(90.72, 70, "Mate", 9), hp(91.761, 69, "Mate", 15), hp(98.9, 20, "Mate", 70)],
    });
    const { e, note } = ev(pal(), m, stretch({ covers: [{ fromS: 90, toS: 90.726, reason: "blocked" }, { fromS: 91.762, toS: 100, reason: "blocked" }] }));
    expect(e.segments[1]).toMatchObject({
      fromS: 90.726,
      toS: 91.762,
      state: "gap",
      recipientTick: { pct: 63, tickS: 90 },
      recipientLow: { pct: 69, atS: 91.761 },
    });
    expect(note).toContain(
      "90.726s–91.762s (1.036s) computed gap — [STATE] snapshots from before it, not the HP at its start: `Mate` 63% on the 1:30 tick, `Pal` 90% on the 1:30 tick, and inside the gap `Mate` read lowest 69% at 91.761s",
    );
    expect(readPressOpportunityNote(note)!.segments[1]).toMatchObject({
      recipientTick: { pct: 63, at: "1:30" },
      recipientLow: { pct: 69, atS: 91.761 },
    });
    expect(readPressOpportunityNote(note)!.malformed).toBe(false);
  });

  it("没有不晚于空档起点的整秒读数（三秒内）：写没有读数，不借之后的", () => {
    const m = mate({ advancedActions: [hp(91.5, 70, "Mate", 9), hp(98.9, 20, "Mate", 70)] });
    const { e, note } = ev(pal(), m);
    expect(e.segments[0]!.recipientTick).toBeUndefined();
    expect(note).toContain("`Mate` no tick read");
  });

  // Blessing of Sacrifice 6940: the candidate names one external, and this is
  // what the list says when that one does not share the global cooldown
  it("候选的外援不占公共冷却：本人的按键不挡它也不用换键，限制照样单独判", () => {
    const sac = { ...EVENT, spellId: "6940", facts: { ...EVENT.facts, external: "Blessing of Sacrifice" } };
    const out = pressOpportunityDecisions(
      combat([pal({ spellCastEvents: [cast(93, 22), cast(97, 55)] }), mate(), foe()]),
      pal({ spellCastEvents: [cast(93, 22), cast(97, 55)] }),
      [sac],
      [{ ...stretch({ covers: [{ fromS: 96, toS: 100, reason: "reach" }] }), spellId: "6940", spellName: "Blessing of Sacrifice" }],
    );
    const e = out[0]!.evidence[0]!;
    if (e.kind !== "pressOpportunities") throw new Error("kind");
    expect(e.gcd).toBe("off");
    expect(states(e)).toEqual(["90-96 gap", "96-100 notFeasible"]);
    expect(e.presses.map((p) => [p.atS, p.verdict, p.reasons])).toEqual([
      [93, "notNeeded", undefined],
      [97, "notFeasible", ["reach"]],
    ]);
    expect(out[0]!.note).toContain("no exchange needed for the global cooldown");
  });

  it("致命伤和死亡行分开：清单止于致命伤，之后的按键不进清单", () => {
    const m = mate({
      damageIn: [{ overkill: 500, logLine: { timestamp: at(99.6), lineIndex: 880, event: LogEvent.SPELL_DAMAGE, parameters: [] } }],
    });
    const { e, note } = ev(pal({ spellCastEvents: [cast(99.7, 890)] }), m);
    expect(e.lethalS).toBe(99.6);
    expect(e.deathS).toBe(100);
    expect(e.presses).toEqual([]);
    expect(states(e)).toEqual(["90-99.6 gap"]);
    expect(note).toContain("to the lethal hit at 99.6s (death row 100s)");
  });

  it("本人按了占公共冷却的技能：换键，写双方按键时的血量；之后是公共冷却和未知", () => {
    const { e, note } = ev(pal({ spellCastEvents: [cast(93, 22)] }), mate());
    expect(states(e)).toEqual(["90-93 gap", "93-93.75 noAddedPress:gcd", "93.75-94.5 unknown:gcd", "94.5-100 gap"]);
    expect(e.presses).toEqual([
      { atS: 93, spellId: HOJ, spell: "Hammer of Justice", target: "Foe", verdict: "exchange", recipientHp: 60, unitHp: 85 },
    ]);
    expect(note).toContain("93s `Pal` pressed Hammer of Justice on `Foe` — an exchange: `Blessing of Spellwarding` here would have been in its place (`Mate` 60% and `Pal` 85% at the press)");
    expect(readPressOpportunityNote(note)!.presses).toEqual([{ atS: 93, verdict: "exchange", recipientHp: 60, unitHp: 85 }]);
  });

  it("候选门的限制原样进清单；没有位置的时段写未读；外援没有射程记录时整段都不写成能追加", () => {
    const { e } = ev(
      pal(),
      mate(),
      stretch({ covers: [{ fromS: 91, toS: 93, reason: "blocked" }], reachNotRead: [{ fromS: 96, toS: 97 }] }),
    );
    expect(states(e)).toEqual(["90-91 gap", "91-93 notFeasible", "93-96 gap", "96-97 unknown:reach", "97-100 gap"]);
    const none = ev(pal(), mate(), stretch({ reachYd: null, reachNotRead: [{ fromS: 90, toS: 100 }] }));
    expect(states(none.e)).toEqual(["90-100 unknown:reach"]);
    expect(none.note).toContain("unknown — no reach is on record for `Blessing of Spellwarding`");
  });

  describe("目标身上的自律：每个时刻各读一次", () => {
    it("早有晚无：到期之前不可行，之后是空档", () => {
      // applied at 65 s, 30 s long: holds to 95 s
      const { e, note } = ev(pal(), mate({ auraEvents: [forb(65, 3)] }));
      expect(states(e)).toEqual(["90-95 notFeasible", "95-100 gap"]);
      expect(e.segments[0]!.reasons).toEqual(["targetLockout"]);
      expect(note).toContain("90s–95s (5s) not feasible — Forbearance on `Mate`");
    });
    it("早无晚有：上身之后不可行；那一刻之前的换键可行，之后的不可行", () => {
      const { e } = ev(
        pal({ spellCastEvents: [cast(93, 22), cast(97, 55)] }),
        mate({ auraEvents: [forb(96, 45)] }),
      );
      expect(states(e)).toEqual(["90-93 gap", "93-93.75 noAddedPress:gcd", "93.75-94.5 unknown:gcd", "94.5-96 gap", "96-100 notFeasible"]);
      expect(e.presses.map((p) => [p.atS, p.verdict, p.reasons])).toEqual([
        [93, "exchange", undefined],
        [97, "notFeasible", ["targetLockout"]],
      ]);
    });
    it("和按键同一毫秒上身：行号在按键之前算挡住，在之后不算，没有行号写未读", () => {
      const at93 = (auraLine: number | undefined, castLine: number | undefined) =>
        ev(pal({ spellCastEvents: [cast(93, castLine)] }), mate({ auraEvents: [forb(93, auraLine)] })).e.presses[0]!;
      expect(at93(20, 22)).toMatchObject({ verdict: "notFeasible", reasons: ["targetLockout"] });
      expect(at93(24, 22)).toMatchObject({ verdict: "exchange" });
      expect(at93(undefined, 22)).toMatchObject({ verdict: "unknown" });
      expect(at93(20, undefined)).toMatchObject({ verdict: "unknown" });
    });
    it("同一毫秒的上身和移除没有行号：那一毫秒之后读不出，写未知而不是可行", () => {
      const { e, note } = ev(
        pal(),
        mate({ auraEvents: [forb(95, undefined), forb(95, undefined, LogEvent.SPELL_AURA_REMOVED)] }),
      );
      expect(states(e)).toEqual(["90-95 gap", "95-100 unknown:target"]);
      expect(note).toContain("unknown — the log does not order the Forbearance rows on `Mate` here");
    });
  });

  describe("被换掉的自疗：只写能确定归属的那一笔", () => {
    const withHeal = (heals: unknown[], casts = [cast(93, 22, FLASH, "Pal")]) =>
      ev(pal({ spellCastEvents: casts, healIn: heals }), mate()).e.presses[0]!;
    it("治疗行记在施放行之前 1 毫秒：归这次按键", () => {
      expect(withHeal([heal(92.999, 21)]).heal).toEqual({ hp: 5000, atS: 92.999, recipient: "Pal" });
    });
    it("前置 50 毫秒是边界：50 毫秒算，51 毫秒不算", () => {
      expect(withHeal([heal(92.95, 21)]).heal).toEqual({ hp: 5000, atS: 92.95, recipient: "Pal" });
      expect(withHeal([heal(92.949, 21)]).heal).toBeUndefined();
    });
    it("同一毫秒：行号在施放行之前算，在之后不算，没有行号不写", () => {
      expect(withHeal([heal(93, 21)]).heal).toEqual({ hp: 5000, atS: 93, recipient: "Pal" });
      expect(withHeal([heal(93, 23)]).heal).toBeUndefined();
      expect(withHeal([heal(93, undefined)]).heal).toBeUndefined();
    });
    it("施放行之后的治疗、周期治疗、别人的治疗、别的技能的治疗：不算", () => {
      expect(withHeal([heal(93.01, 23)]).heal).toBeUndefined();
      expect(withHeal([{ ...(heal(92.999, 21) as object), logLine: { event: LogEvent.SPELL_PERIODIC_HEAL, timestamp: at(92.999), lineIndex: 21, parameters: [] } }]).heal).toBeUndefined();
      expect(withHeal([heal(92.999, 21, 5000, FLASH, "Mate")]).heal).toBeUndefined();
      expect(withHeal([heal(92.999, 21, 5000, "82326")]).heal).toBeUndefined();
    });
    it("50 毫秒内有同技能的另一次施放行（重复或别名）：两次都可能拥有这笔治疗，不写", () => {
      expect(withHeal([heal(92.999, 21)], [cast(93, 22, FLASH, "Pal"), cast(93.03, 25, FLASH, "Pal")]).heal).toBeUndefined();
    });
    it("金额缺失：不写，不当成零", () => {
      expect(withHeal([heal(92.999, 21, null)]).heal).toBeUndefined();
      expect(withHeal([heal(92.999, 21, 5000), heal(92.998, 20, Number.NaN)]).heal).toBeUndefined();
    });
    it("有归属时说明里写明是放弃的那笔自疗", () => {
      const { note } = ev(pal({ spellCastEvents: [cast(93, 22, FLASH, "Pal")], healIn: [heal(92.999, 21)] }), mate());
      expect(note).toContain("at the press, its own heal of +5000 HP on `Pal` given up)");
      expect(readPressOpportunityNote(note)!.presses[0]).toMatchObject({ healHp: 5000 });
    });
  });

  it("致命伤之后的任何行都不改变清单", () => {
    const before = ev(pal({ spellCastEvents: [cast(93, 22)] }), mate()).e;
    const after = ev(
      pal({ spellCastEvents: [cast(93, 22), cast(100.2, 910), cast(101, 920, FLASH, "Pal")], healIn: [heal(100.999, 919)] }),
      mate({ auraEvents: [forb(100.1, 905)] }),
    ).e;
    expect(after).toEqual(before);
  });

  it("同一技能按了两次：每次换键各写自己那一刻的血量", () => {
    const { e } = ev(pal({ spellCastEvents: [cast(93, 22), cast(97, 55)] }), mate());
    expect(e.presses.map((p) => [p.atS, p.recipientHp, p.unitHp])).toEqual([
      [93, 60, 85],
      [97, 40, 70],
    ]);
  });

  it("公共冷却段写明是哪一次按键的公共冷却", () => {
    const { e, note } = ev(pal({ spellCastEvents: [cast(93, 22)] }), mate());
    expect(e.segments[1]).toMatchObject({ state: "noAddedPress", why: "gcd", spell: "Hammer of Justice", pressS: 93 });
    expect(e.segments[2]).toMatchObject({ state: "unknown", why: "gcd", spell: "Hammer of Justice", pressS: 93 });
    expect(note).toContain("93s–93.75s (0.75s) no added press — global cooldown of Hammer of Justice;");
    expect(note).toContain(
      "93.75s–94.5s (0.75s) unknown — the global cooldown of Hammer of Justice runs 0.75 to 1.5 s and the log does not say when it ended",
    );
  });

  it("说明按时间排，同一时刻先写按键再写它之后的那一段", () => {
    const { note } = ev(pal({ spellCastEvents: [cast(93, 22)] }), mate());
    const order = ["90s–93s", "93s `Pal` pressed", "93s–93.75s", "93.75s–94.5s", "94.5s–100s", "100s the lethal hit"].map((x) =>
      note.indexOf(x),
    );
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("死亡行比撕除窗口记的死亡晚 1 毫秒：仍认作同一次死亡，清单止于致命伤", () => {
    const m = mate({
      deathRecords: [{ timestamp: at(100.001), lineIndex: 900 }],
      damageIn: [{ overkill: 500, logLine: { timestamp: at(99.6), lineIndex: 880, event: LogEvent.SPELL_DAMAGE, parameters: [] } }],
    });
    expect(ev(pal(), m).e.lethalS).toBe(99.6);
  });

  describe("行号可不可信", () => {
    const at93 = (auraLine: number | undefined, castLine: number | undefined) =>
      ev(pal({ spellCastEvents: [cast(93, castLine)] }), mate({ auraEvents: [forb(93, auraLine)] })).e.presses[0]!;
    it("第 0 行是可信的行号", () => {
      expect(at93(5, 0)).toMatchObject({ verdict: "exchange" });
    });
    it("负数行号不可信：同毫秒的先后写未读", () => {
      expect(at93(20, -1)).toMatchObject({ verdict: "unknown" });
    });
  });

  describe("目标限制逐时刻读", () => {
    it("中途上身又被移除：只有中间那一段不可行，前后都是空档", () => {
      const { e } = ev(pal(), mate({ auraEvents: [forb(92, 15), forb(94, 30, LogEvent.SPELL_AURA_REMOVED)] }));
      expect(states(e)).toEqual(["90-92 gap", "92-94 notFeasible", "94-100 gap"]);
    });
    it("窗口第一毫秒的按键也按它自己那一行读：同毫秒记在它之后的上身不算挡住", () => {
      const first = ev(pal({ spellCastEvents: [cast(90, 22)] }), mate({ auraEvents: [forb(90, 24)] })).e.presses[0]!;
      expect(first).toMatchObject({ atS: 90, verdict: "exchange" });
    });
  });

  describe("被换掉的自疗：归属的边界", () => {
    const withHeal = (heals: unknown[], casts = [cast(93, 22, FLASH, "Pal")], m = mate(), s = stretch()) =>
      ev(pal({ spellCastEvents: casts, healIn: heals }), m, s).e.presses[0]!;
    it("这一刻换键不可行：不写放弃了什么", () => {
      const p = withHeal([heal(92.999, 21)], undefined, undefined, stretch({ covers: [{ fromS: 92, toS: 94, reason: "blocked" }] }));
      expect(p.verdict).toBe("notFeasible");
      expect(p.heal).toBeUndefined();
    });
    it("施放行没有可信行号：不写", () => {
      expect(withHeal([heal(92.999, 21)], [cast(93, undefined, FLASH, "Pal")]).heal).toBeUndefined();
    });
    it("同技能的另一次施放行正好在 50 毫秒处：不写；隔得远的另一次不影响这一次", () => {
      expect(withHeal([heal(92.999, 21)], [cast(93, 22, FLASH, "Pal"), cast(93.05, 25, FLASH, "Pal")]).heal).toBeUndefined();
      expect(withHeal([heal(92.999, 21)], [cast(93, 22, FLASH, "Pal"), cast(97, 55, FLASH, "Pal")]).heal).toEqual({
        hp: 5000,
        atS: 92.999,
        recipient: "Pal",
      });
    });
    it("两行治疗落在两个人身上：归属不定，不写", () => {
      const onMate = { ...(heal(92.998, 20) as object), destUnitId: "Mate" };
      expect(withHeal([heal(92.999, 21)], undefined, mate({ healIn: [onMate] })).heal).toBeUndefined();
    });
    it("同一人身上的两行：金额相加，时刻取较早的一行", () => {
      expect(withHeal([heal(92.999, 21), heal(92.96, 19, 3000)]).heal).toEqual({ hp: 8000, atS: 92.96, recipient: "Pal" });
    });
  });

  describe("说明的措辞和读回", () => {
    const sample = () => ev(pal({ spellCastEvents: [cast(93, 22)] }), mate()).e;
    it("换键的四种结论各有各的写法", () => {
      const e = sample();
      const say = (verdict: (typeof e.presses)[number]["verdict"], reasons?: (typeof e.presses)[number]["reasons"]) =>
        renderPressOpportunityNote({ ...e, presses: [{ ...e.presses[0]!, verdict, ...(reasons ? { reasons } : {}) }] });
      expect(say("exchange")).toContain("— an exchange: `Blessing of Spellwarding` here would have been in its place (");
      expect(say("notNeeded")).toContain("— no exchange needed for the global cooldown (");
      expect(say("notFeasible", ["reach"])).toContain("— no exchange possible: out of its 40 yd reach by the position samples (");
      expect(say("unknown")).toContain("— exchange not read (");
      for (const v of ["exchange", "notNeeded", "notFeasible", "unknown"] as const)
        expect(readPressOpportunityNote(say(v, v === "notFeasible" ? ["reach"] : undefined))!.presses[0]!.verdict).toBe(v);
    });
    it("外援占不占公共冷却写在开头：占的不加话，不占和没有记录各有一句", () => {
      const e = sample();
      const head = (gcd: typeof e.gcd) => renderPressOpportunityNote({ ...e, gcd }).split("; ")[0]!;
      expect(head("on").endsWith("an exchange gives up the press it names")).toBe(true);
      expect(head("off").endsWith(", and `Blessing of Spellwarding` is off the global cooldown so no press has to be given up for it")).toBe(true);
      expect(head("unknown").endsWith(", and whether `Blessing of Spellwarding` shares the global cooldown is not on record")).toBe(true);
    });
    it("读条和公共冷却两种「不可追加」写法不同", () => {
      const e = sample();
      const seg = (why: "castBar" | "gcd") =>
        renderPressOpportunityNote({ ...e, segments: [{ ...e.segments[1]!, why }] });
      expect(seg("castBar")).toContain("no added press — `Pal` casting Hammer of Justice;");
      expect(seg("gcd")).toContain("no added press — global cooldown of Hammer of Justice;");
    });
    it("空档里缺哪个读数就读回哪个缺，不借别的", () => {
      const e = sample();
      const gap = e.segments[0]!;
      const back = (g: typeof gap) => readPressOpportunityNote(renderPressOpportunityNote({ ...e, segments: [g] }))!;
      const { recipientTick: _r, ...noRecipient } = gap;
      const { unitTick: _u, ...noUnit } = gap;
      const { recipientLow: _l, ...noLow } = gap;
      expect(back(noRecipient).segments[0]).toEqual({ fromS: 90, toS: 93, lengthS: 3, state: "gap", unitTick: { pct: 90, at: "1:30" }, recipientLow: gap.recipientLow });
      expect(back(noUnit).segments[0]).toEqual({ fromS: 90, toS: 93, lengthS: 3, state: "gap", recipientTick: { pct: 80, at: "1:30" }, recipientLow: gap.recipientLow });
      expect(back(noLow).segments[0]).toEqual({ fromS: 90, toS: 93, lengthS: 3, state: "gap", recipientTick: { pct: 80, at: "1:30" }, unitTick: { pct: 90, at: "1:30" } });
      expect(back(noLow).malformed).toBe(false);
    });
    it("按键句的结论不是这四种之一：读回标为格式不对，不当成某一种", () => {
      const note = renderPressOpportunityNote(sample()).replace("— an exchange: ", "— a swap: ");
      const back = readPressOpportunityNote(note)!;
      expect(back.malformed).toBe(true);
      expect(back.presses).toEqual([]);
    });
  });

  describe("本人的读条", () => {
    const start = (s: number, line: number) =>
      ({ ...makeSpellCastEvent(FLASH, at(s), "Pal"), srcUnitId: "Pal", logLine: { event: LogEvent.SPELL_CAST_START, timestamp: at(s), parameters: [], lineIndex: line } }) as never;
    it("读完的读条：起点是换键，读条期间不可追加；读完那一行是这次读条，不另算一次按键", () => {
      const { e, note } = ev(pal({ castStartEvents: [start(93, 22)], spellCastEvents: [cast(94.5, 30, FLASH, "Pal")] }), mate());
      expect(states(e)).toEqual(["90-93 gap", "93-94.5 noAddedPress:castBar", "94.5-100 gap"]);
      expect(e.presses).toEqual([
        { atS: 93, spellId: FLASH, spell: "Flash of Light", bar: true, verdict: "exchange", recipientHp: 60, unitHp: 85 },
      ]);
      expect(note).toContain("93s `Pal` began casting Flash of Light — an exchange:");
      expect(note).toContain("93s–94.5s (1.5s) no added press — `Pal` casting Flash of Light;");
    });
    it("没有结束记录的读条：未知到读条上限 4 秒为止，之后不再占着手", () => {
      const { e, note } = ev(pal({ castStartEvents: [start(91, 12)] }), mate());
      expect(states(e)).toEqual(["90-91 gap", "91-95 unknown:castBarEnd", "95-100 gap"]);
      expect(note).toContain("91s–95s (4s) unknown — a cast bar of Flash of Light began at 91s and no row says when it ended");
    });
  });

  describe("空档旁的整秒读数取哪一个", () => {
    it("采样正好落在空档起点那一毫秒：就是它", () => {
      const m = mate({ advancedActions: [hp(92.2, 60, "Mate", 5), hp(93, 55, "Mate", 9), hp(98.9, 20, "Mate", 70)] });
      const { e } = ev(pal(), m, stretch({ covers: [{ fromS: 90, toS: 93, reason: "blocked" }] }));
      expect(e.segments[1]!.recipientTick).toEqual({ pct: 55, tickS: 93 });
    });
    it("只往回找三个整秒：更早的读数不借", () => {
      const m = mate({ advancedActions: [hp(89.9, 80, "Mate", 5), hp(98.9, 20, "Mate", 70)] });
      const near = ev(pal(), m, stretch({ covers: [{ fromS: 90, toS: 93.5, reason: "blocked" }] })).e;
      expect(near.segments[1]!.recipientTick).toEqual({ pct: 80, tickS: 92 });
      const far = ev(pal(), m, stretch({ covers: [{ fromS: 90, toS: 95.6, reason: "blocked" }] })).e;
      expect(far.segments[1]!.recipientTick).toBeUndefined();
    });
  });

  describe("独立复核第 1 轮", () => {
    const start = (s: number, line: number | undefined) =>
      ({ ...makeSpellCastEvent(FLASH, at(s), "Pal"), srcUnitId: "Pal", logLine: { event: LogEvent.SPELL_CAST_START, timestamp: at(s), parameters: [], lineIndex: line } }) as never;
    const hit = (s: number, amount: number, school: string, line: number) =>
      ({
        srcUnitId: "Foe", destUnitId: "Mate", spellId: "1", effectiveAmount: -amount, amount: -amount, spellSchoolId: school,
        logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: at(s), lineIndex: line, parameters: [] },
      }) as never;

    it("#2 两次采样之间上身又移除的自律：照样切出那 60 毫秒", () => {
      const { e } = ev(pal(), mate({ auraEvents: [forb(92.02, 15), forb(92.08, 16, LogEvent.SPELL_AURA_REMOVED)] }));
      expect(states(e)).toEqual(["90-92.02 gap", "92.02-92.08 notFeasible", "92.08-100 gap"]);
    });
    it("#2 两次采样之间外援盖不住伤害类型的那一刻：这一刻的换键不可行", () => {
      // physical at 93.020, then twice as much fire at 93.080: at 93.050 the
      // 2 s before hold only physical, which Spellwarding does not cover
      const m = mate({ damageIn: [hit(93.02, 1000, "0x1", 21), hit(93.08, 2000, "0x4", 24)] });
      const { e } = ev(pal({ spellCastEvents: [cast(93.05, 22)] }), m);
      expect(e.presses[0]).toMatchObject({ atS: 93.05, verdict: "notFeasible", reasons: ["school"] });
      expect(states(e).slice(0, 3)).toEqual(["90-93.02 gap", "93.02-93.08 notFeasible", "93.08-93.8 noAddedPress:gcd"]);
    });
    it("#3 没有结束行的读条被后一次按键顶掉：到那次按键为止是未知，不写成一直在读条", () => {
      const { e } = ev(pal({ castStartEvents: [start(93, 22)], spellCastEvents: [cast(96, 40)] }), mate());
      expect(states(e)).toEqual(["90-93 gap", "93-96 unknown:castBarEnd", "96-96.75 noAddedPress:gcd", "96.75-97.5 unknown:gcd", "97.5-100 gap"]);
    });
    it("#3 读条在致命伤之后才读完：那一行仍是这次读条的结束，致命伤前写在读条（复核第 1 轮此项后半驳回）", () => {
      const open = ev(pal({ castStartEvents: [start(98.8, 80)] }), mate()).e;
      const done = ev(pal({ castStartEvents: [start(98.8, 80)], spellCastEvents: [cast(100.3, 910, FLASH, "Pal")] }), mate()).e;
      expect(states(open)).toEqual(["90-98.8 gap", "98.8-100 unknown:castBarEnd"]);
      expect(states(done)).toEqual(["90-98.8 gap", "98.8-100 noAddedPress:castBar"]);
    });
    it("#4 一次按键记了两行、自律上身夹在中间：只列一次，先后读不出写未读", () => {
      const { e } = ev(pal({ spellCastEvents: [cast(93, 20), cast(93, 22)] }), mate({ auraEvents: [forb(93, 21)] }));
      expect(e.presses.map((p) => [p.atS, p.verdict])).toEqual([[93, "unknown"]]);
    });
    it("#5 读条起点那一毫秒有记在它之前的读数：死者按起点行读，本人的不写", () => {
      const o = pal({ castStartEvents: [start(93, 22)], advancedActions: [...HP_PAL, hp(93, 33, "Pal", 20)] });
      const m = mate({ advancedActions: [...HP_MATE, hp(93, 15, "Mate", 21)] });
      const p = ev(o, m).e.presses[0]!;
      expect(p.recipientHp).toBe(15);
      expect(p.unitHp).toBeUndefined();
    });
    it("#5 读条起点没有行号、那一毫秒又有读数：两边都不写", () => {
      const o = pal({ castStartEvents: [start(93, undefined)], advancedActions: [...HP_PAL, hp(93, 33, "Pal", 20)] });
      const m = mate({ advancedActions: [...HP_MATE, hp(93, 15, "Mate", 21)] });
      const p = ev(o, m).e.presses[0]!;
      expect(p.recipientHp).toBeUndefined();
      expect(p.unitHp).toBeUndefined();
    });
    it("#5 那一毫秒的读数都记在起点行之后：读起点之前的血量，照写", () => {
      const o = pal({ castStartEvents: [start(93, 22)], advancedActions: [...HP_PAL, hp(93, 33, "Pal", 30)] });
      const m = mate({ advancedActions: [...HP_MATE, hp(93, 15, "Mate", 31)] });
      const base = ev(pal({ castStartEvents: [start(93, 22)] }), mate()).e.presses[0]!;
      const p = ev(o, m).e.presses[0]!;
      expect(base.unitHp).toBeDefined();
      expect(base.recipientHp).toBeDefined();
      expect(p.unitHp).toBe(base.unitHp);
      expect(p.recipientHp).toBe(base.recipientHp);
    });
    it("#6 时间线在这一秒印的是 dead：不引用这一秒的读数，往前取", () => {
      const m = mate({
        deathRecords: [{ timestamp: at(100.7), lineIndex: 900 }],
        advancedActions: [hp(98.2, 30, "Mate", 60), hp(99.95, 17, "Mate", 70)],
      });
      const s = { ...stretch({ fromS: 90.7, covers: [{ fromS: 90.7, toS: 100.2, reason: "blocked" }] }), deathT: 100.7 };
      const out = pressOpportunityDecisions(combat([pal(), m, foe()]), pal(), [{ ...EVENT, t: 100.7 }], [s]);
      const e = out[0]!.evidence[0]!;
      if (e.kind !== "pressOpportunities") throw new Error("kind");
      const gap = e.segments.find((x) => x.state === "gap")!;
      expect(gap.fromS).toBe(100.2);
      expect(gap.recipientTick?.tickS).not.toBe(100);
    });
    it("#7 治疗行和施放行是同一个行号：先后不成立，不写", () => {
      const p = ev(pal({ spellCastEvents: [cast(93, 22, FLASH, "Pal")], healIn: [heal(93, 22)] }), mate()).e.presses[0]!;
      expect(p.heal).toBeUndefined();
    });
  });

  describe("独立复核第 2 轮", () => {
    const start = (s: number, line: number | undefined) =>
      ({ ...makeSpellCastEvent(FLASH, at(s), "Pal"), srcUnitId: "Pal", logLine: { event: LogEvent.SPELL_CAST_START, timestamp: at(s), parameters: [], lineIndex: line } }) as never;
    /** a hit wholly absorbed: a spell-form SPELL_ABSORBED, the attack's school in parameters[10] */
    const eaten = (s: number, amount: number, school: string) =>
      ({
        logLine: { event: "SPELL_ABSORBED", timestamp: at(s), parameters: [0, 0, 0, 0, 0, 0, 0, 0, 0, "x", school] },
        timestamp: at(s), absorbedAmount: amount, spellId: "17", spellName: "Power Word: Shield",
        srcUnitId: "Healer", attackerId: "Foe", destUnitId: "Mate", attackSpellId: "1",
      }) as never;

    it("#1 被完全吸收的伤害也算在压力里：外援盖不住的那一刻换键不可行", () => {
      const m = mate({ absorbsIn: [eaten(93.02, 1000, "0x1"), eaten(93.08, 2000, "0x4")] });
      const { e } = ev(pal({ spellCastEvents: [cast(93.05, 22)] }), m);
      expect(e.presses[0]).toMatchObject({ atS: 93.05, verdict: "notFeasible", reasons: ["school"] });
    });
    it("#2 读条读完之后紧接着又瞬发同一个技能：后一次照样列出来", () => {
      const o = pal({
        castStartEvents: [start(94.1, 30)],
        spellCastEvents: [cast(96, 40, FLASH, "Pal"), cast(96.617, 45, FLASH, "Mate")],
      });
      const { e } = ev(o, mate());
      expect(e.presses.map((p) => p.atS)).toEqual([94.1, 96.617]);
      expect(states(e)).toContain("96.617-97.367 noAddedPress:gcd");
    });
    it("#3 没有结束行的读条被不占公共冷却的按键顶掉：未知到那次按键为止", () => {
      const { e } = ev(pal({ castStartEvents: [start(93, 22)], spellCastEvents: [cast(95, 40, "96231")] }), mate());
      expect(states(e)).toEqual(["90-93 gap", "93-95 unknown:castBarEnd", "95-100 gap"]);
    });
    it("#4 自律到时消失、两次采样之间又上身：中间那 60 毫秒是空档", () => {
      const m = mate({ auraEvents: [forb(63.02, 2), forb(93.08, 30), forb(96, 50, LogEvent.SPELL_AURA_REMOVED)] });
      const { e } = ev(pal(), m);
      expect(states(e)).toEqual(["90-93.02 notFeasible", "93.02-93.08 gap", "93.08-96 notFeasible", "96-100 gap"]);
    });
    it("#5 一次按键的两行隔了几十毫秒：仍是一次按键，不写被换掉的自疗", () => {
      const o = pal({
        spellCastEvents: [cast(93, 22, FLASH, "Pal"), cast(93.056, 25, FLASH, "Mate")],
        healIn: [heal(93, 21)],
      });
      const { e } = ev(o, mate());
      expect(e.presses).toHaveLength(1);
      expect(e.presses[0]!.heal).toBeUndefined();
    });
    it("#6 读回：分句里夹带另一个分句、不在词表里的限制、不存在的整秒、超过 100 的百分数都读不出", () => {
      const { note } = ev(pal({ spellCastEvents: [cast(93, 22)] }), mate({ auraEvents: [forb(95, 40), forb(96, 50, LogEvent.SPELL_AURA_REMOVED)] }));
      expect(readPressOpportunityNote(note)?.malformed).toBe(false);
      const bad = (from: string | RegExp, to: string) => {
        const changed = note.replace(from, to);
        expect(changed).not.toBe(note);
        return readPressOpportunityNote(changed)?.malformed;
      };
      expect(bad("global cooldown of Hammer of Justice;", "global cooldown of Hammer of Justice; -1s `Pal` pressed Flash of Light — exchange not read;")).toBe(true);
      expect(bad("Forbearance on `Mate`", "nonsense on `Mate`")).toBe(true);
      expect(bad(/on the 1:3\d tick/, "on the 0:84 tick")).toBe(true);
      expect(bad(/`Mate` \d+% and/, "`Mate` 4300% and")).toBe(true);
    });
    it("#7 名字里有反引号、分号、竖线：写出去再读回来一字不差", () => {
      const odd = "Pa`l | x; y";
      const { e, note } = ev(pal({ spellCastEvents: [cast(93, 22)] }), mate());
      const renamed = renderPressOpportunityNote({ ...e, unit: odd, recipient: "Ma`te" });
      const read = readPressOpportunityNote(renamed);
      expect(read).toMatchObject({ unit: odd, recipient: "Ma`te", malformed: false });
      expect(read?.presses).toEqual(readPressOpportunityNote(note)?.presses);
      expect(read?.segments).toEqual(readPressOpportunityNote(note)?.segments);
    });
  });

  describe("独立复核第 3 轮", () => {
    const start = (s: number, line: number | undefined, spellId = FLASH) =>
      ({ ...makeSpellCastEvent(spellId, at(s), "Pal"), srcUnitId: "Pal", logLine: { event: LogEvent.SPELL_CAST_START, timestamp: at(s), parameters: [], lineIndex: line } }) as never;

    it("#1 读条的完成行又写了一遍：不算另一次按键，其后的瞬发照样列出来", () => {
      const bar = { castStartEvents: [start(94.1, 30)] };
      const dup = ev(pal({ ...bar, spellCastEvents: [cast(96, 40, FLASH, "Pal"), cast(96.01, 41, FLASH, "Pal")] }), mate()).e;
      expect(dup.presses.map((p) => p.atS)).toEqual([94.1]);
      const both = ev(
        pal({ ...bar, spellCastEvents: [cast(96, 40, FLASH, "Pal"), cast(96.01, 41, FLASH, "Pal"), cast(96.617, 45, FLASH, "Mate")] }),
        mate(),
      ).e;
      expect(both.presses.map((p) => p.atS)).toEqual([94.1, 96.617]);
    });
    it("#2 没有结束行的读条 0.2 秒后被不占公共冷却的按键顶掉：公共冷却仍从读条起点算", () => {
      const { e } = ev(pal({ castStartEvents: [start(93, 22)], spellCastEvents: [cast(93.2, 40, "96231")] }), mate());
      expect(states(e)).toEqual([
        "90-93 gap",
        "93-93.2 unknown:castBarEnd",
        "93.2-93.75 noAddedPress:gcd",
        "93.75-94.5 unknown:gcd",
        "94.5-100 gap",
      ]);
    });
    it("#4 名字里有「 + 」：限制的读回不在名字里切", () => {
      const { e } = ev(pal({ spellCastEvents: [cast(93, 22)] }), mate({ auraEvents: [forb(92, 15)] }));
      const renamed = renderPressOpportunityNote({ ...e, recipient: "Ma + te", lockout: { debuff: "Forbearance", unit: "Ma + te" } });
      const read = readPressOpportunityNote(renamed);
      expect(read?.malformed).toBe(false);
      expect(read?.presses).toHaveLength(1);
      expect(read?.presses[0]!.verdict).toBe("notFeasible");
    });
  });
});
