import { CombatUnitReaction, CombatUnitSpec } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { computePressureWindows } from "../src/utils/cooldowns";
import {
  damageSentAmount,
  DEFERRAL_ROW_ONLY_SHIELD_IDS,
  DEFERRAL_SHIELD_DAMAGE_IDS,
  documentRecordsAttackSpell,
  incomingPressureBySchool,
  incomingPressureEvents,
  isDamageTakenRow,
  isDeferralAbsorb,
  isDeferralWall,
  isDeferredTickId,
  logSchoolMask,
  sentSharePct,
  sumAbsorbedPressure,
  sumIncomingPressure,
  sumLandedPressure,
} from "../src/utils/incomingPressure";
import { makeUnit } from "./ported/testHelpers";

const dmg = (t: number, amount: number) =>
  ({
    logLine: { event: "SPELL_DAMAGE", timestamp: t, parameters: [] },
    timestamp: t,
    amount: -amount,
    effectiveAmount: -amount,
    spellId: "50622",
    spellName: "Bladestorm",
    srcUnitId: "enemy-1",
  }) as never;

const abs = (t: number, amount: number) =>
  ({
    logLine: { event: "SPELL_ABSORBED", timestamp: t, parameters: [] },
    timestamp: t,
    absorbedAmount: amount,
    spellId: "17",
    spellName: "Power Word: Shield",
    srcUnitId: "healer-1",
    attackerId: "enemy-1",
  }) as never;

describe("incomingPressure — the single predicate for incoming pressure", () => {
  it("merges damage taken and damage absorbed into one time-ordered list", () => {
    const unit = makeUnit("victim", {
      damageIn: [dmg(3000, 500), dmg(1000, 100)],
      absorbsIn: [abs(2000, 300)],
    });
    const events = incomingPressureEvents(unit);
    expect(events.map((e) => e.timestamp)).toEqual([1000, 2000, 3000]);
    expect(events.map((e) => e.amount)).toEqual([100, 300, 500]);
    expect(events.map((e) => e.isAbsorb)).toEqual([false, true, false]);
  });

  it("reports positive magnitudes, unlike damageIn's negative effectiveAmount", () => {
    const unit = makeUnit("victim", { damageIn: [dmg(1000, 100)] });
    expect(unit.damageIn[0]!.effectiveAmount).toBe(-100);
    expect(incomingPressureEvents(unit)[0]!.amount).toBe(100);
  });

  it("attributes an absorb to the attacker, not to the shield's owner", () => {
    const unit = makeUnit("victim", { absorbsIn: [abs(1000, 300)] });
    expect(incomingPressureEvents(unit)[0]!.srcUnitId).toBe("enemy-1");
  });

  it("sums respect the window bounds, inclusive", () => {
    const unit = makeUnit("victim", {
      damageIn: [dmg(1000, 100), dmg(5000, 700)],
      absorbsIn: [abs(2000, 300)],
    });
    expect(sumIncomingPressure(unit, 1000, 2000)).toBe(400);
    expect(sumAbsorbedPressure(unit, 1000, 2000)).toBe(300);
    expect(sumIncomingPressure(unit, 0, 10_000)).toBe(1100);
  });

  it("sumLandedPressure is the landed part only, under the same redistribution rule (missed-cleanse F-C1)", () => {
    const leech = {
      ...(dmg(1500, 11_000) as object),
      spellId: "451963",
      srcUnitId: "mate",
      srcUnitFlags: 0x511,
    } as never;
    const unit = makeUnit("victim", {
      reaction: CombatUnitReaction.Friendly,
      damageIn: [dmg(1000, 100), leech, dmg(5000, 700)],
      absorbsIn: [abs(2000, 300)],
    });
    // landed + absorbed = the whole; the Void Leech from a teammate is in neither
    expect(sumLandedPressure(unit, 1000, 2000)).toBe(100);
    expect(sumLandedPressure(unit, 0, 10_000)).toBe(800);
    expect(
      sumLandedPressure(unit, 0, 10_000) + sumAbsorbedPressure(unit, 0, 10_000),
    ).toBe(sumIncomingPressure(unit, 0, 10_000));
    // the same id from the OTHER side is a hit
    const hostileLeech = {
      ...(leech as object),
      srcUnitId: "enemy-1",
      srcUnitFlags: 0x548,
    } as never;
    expect(
      sumLandedPressure(
        makeUnit("victim", { damageIn: [hostileLeech] }),
        0,
        10_000,
      ),
    ).toBe(11_000);
  });

  it("drops NaN and non-positive absorbs rather than poisoning the sum", () => {
    const unit = makeUnit("victim", {
      damageIn: [dmg(1000, NaN), dmg(2000, 100)],
      absorbsIn: [abs(3000, 0)],
    });
    expect(incomingPressureEvents(unit)).toHaveLength(1);
    expect(sumIncomingPressure(unit, 0, 10_000)).toBe(100);
  });

  it("computePressureWindows counts absorbs — a fully shielded burst is pressure", () => {
    // Nothing but absorbs: damageIn is empty, so the old damageIn-only
    // predicate produced no window at all.
    const shielded = makeUnit("victim", {
      name: "Victim",
      spec: CombatUnitSpec.Priest_Discipline,
      reaction: CombatUnitReaction.Friendly,
      absorbsIn: [abs(1000, 400_000), abs(2000, 400_000)],
    });
    const windows = computePressureWindows([shielded], {
      startTime: 0,
    } as never);
    expect(windows.length).toBeGreaterThan(0);
    expect(windows[0]!.totalDamage).toBe(800_000);
    expect(windows[0]!.targetName).toBe("Victim");
  });
  describe("incomingPressureBySchool — what was aimed at a unit, per school", () => {
    const hit = (t: number, amount: number, school: string) =>
      ({ ...(dmg(t, amount) as object), spellSchoolId: school }) as never;
    /** a spell-form SPELL_ABSORBED: the attack's school is parameters[10] */
    const eaten = (
      t: number,
      amount: number,
      attackSpellId: string | undefined,
      loggedSchool?: string,
    ) =>
      ({
        ...(abs(t, amount) as object),
        ...(attackSpellId !== undefined ? { attackSpellId } : {}),
        logLine: {
          event: "SPELL_ABSORBED",
          timestamp: t,
          parameters:
            loggedSchool !== undefined
              ? [0, 0, 0, 0, 0, 0, 0, 0, 0, "x", loggedSchool]
              : [],
        },
      }) as never;

    it("reads the log's school bits of a hit", () => {
      expect(logSchoolMask("0x20")).toBe(32);
      expect(logSchoolMask("0x1")).toBe(1);
      expect(logSchoolMask(undefined)).toBe(0);
    });

    it("sums landed and absorbed damage per school inside the window", () => {
      const unit = makeUnit("victim", {
        damageIn: [
          hit(1000, 100, "0x1"),
          hit(2000, 40, "0x20"),
          hit(9000, 999, "0x20"), // outside the window
        ],
        absorbsIn: [
          eaten(1500, 60, "686", "0x20"), // the line's own school
          eaten(1600, 10, "686"), // slimmed line → Shadow Bolt's DB2 school, 32
          eaten(1700, 5, undefined), // a swing absorb is physical
          eaten(1800, 7, "999999999"), // a spell nobody can place: left out
          eaten(9500, 999, "686", "0x20"), // outside the window
        ],
      });
      expect(incomingPressureBySchool(unit, 0, 5000)).toEqual({
        "1": 105,
        "32": 110,
      });
    });

    it("a unit whose only absorbs are swings, in a document that records attack spells: they are physical", () => {
      const unit = makeUnit("victim", {
        damageIn: [hit(1000, 60, "0x20"), hit(1100, 40, "0x1")],
        absorbsIn: [eaten(1500, 40, undefined)],
      });
      // decided from this unit alone, the swing is unknown and left out …
      expect(incomingPressureBySchool(unit, 0, 5000)).toEqual({
        "1": 40,
        "32": 60,
      });
      // … with the round's evidence it is the physical hit it was
      const other = makeUnit("other", {
        absorbsIn: [eaten(1, 1, "686", "0x20")],
      });
      expect(documentRecordsAttackSpell([unit, other])).toBe(true);
      expect(incomingPressureBySchool(unit, 0, 5000, undefined, true)).toEqual({
        "1": 80,
        "32": 60,
      });
    });

    it("a document that records no attack spell at all cannot call a bare absorb a swing", () => {
      const unit = makeUnit("victim", {
        damageIn: [hit(1000, 100, "0x1")],
        absorbsIn: [eaten(1500, 60, undefined)],
      });
      expect(incomingPressureBySchool(unit, 0, 5000)).toEqual({ "1": 100 });
    });
  });
});

describe("incomingPressure — a deferral shield delays damage, it does not absorb it (FT-T02b)", () => {
  /** Time Dilation's "absorb" of the half it delays (shield id 357170). */
  const deferral = (t: number, amount: number, attackSpellId = "133") =>
    ({
      logLine: {
        event: "SPELL_ABSORBED",
        timestamp: t,
        parameters: new Array(10).fill("").concat(["0x4"]),
      },
      timestamp: t,
      absorbedAmount: amount,
      spellId: "357170",
      spellName: "Time Dilation",
      srcUnitId: "evoker-1",
      attackerId: "enemy-1",
      attackSpellId,
    }) as never;
  /** The delayed half landing: self → self periodic damage 361029, logged 0x1. */
  const tick = (t: number, amount: number) =>
    ({
      logLine: { event: "SPELL_PERIODIC_DAMAGE", timestamp: t, parameters: [] },
      timestamp: t,
      amount: -amount,
      effectiveAmount: -amount,
      spellId: "361029",
      spellName: "Time Dilation",
      spellSchoolId: "0x1",
      srcUnitId: "victim",
    }) as never;
  const fire = (t: number, amount: number) =>
    ({
      logLine: { event: "SPELL_DAMAGE", timestamp: t, parameters: [] },
      timestamp: t,
      amount: -amount,
      effectiveAmount: -amount,
      spellId: "133",
      spellName: "Fireball",
      spellSchoolId: "0x4",
      srcUnitId: "enemy-1",
    }) as never;

  it("表:Time Dilation 357170 → 361029,Stretch Time 410355 → 413924,Fel Armor 386124 → 387846,Refractive Images 1309497 → 1309786,Stagger 115069 → 124255,Fortifying Brew 120954 → 124255", () => {
    expect(DEFERRAL_SHIELD_DAMAGE_IDS).toEqual({
      "357170": "361029",
      "410355": "413924",
      "386124": "387846",
      "1309497": "1309786",
      "115069": "124255",
      "120954": "124255",
    });
    expect(isDeferralAbsorb({ spellId: "1309497" })).toBe(true);
    expect(isDeferralAbsorb({ spellId: "115069" })).toBe(true);
    // a Mistweaver's Fortifying Brew (Mantra of Tenacity) staggers into
    // 124255 too (T303): its absorb rows are a deferral …
    expect(isDeferralAbsorb({ spellId: "120954" })).toBe(true);
    expect(isDeferralAbsorb({ spellId: "357170" })).toBe(true);
    expect(isDeferralAbsorb({ spellId: "17" })).toBe(false);
  });

  it("T303:Fortifying Brew 的吸收行是延后，墙本身仍按 20% 定价(isDeferralWall 只认纯延后的墙)", () => {
    expect(DEFERRAL_ROW_ONLY_SHIELD_IDS).toEqual(new Set(["120954"]));
    expect(isDeferralWall("120954")).toBe(false);
    expect(isDeferralWall("115203")).toBe(false); // the table's key
    expect(isDeferralWall("357170")).toBe(true);
    expect(isDeferralWall("410355")).toBe(true);
    expect(isDeferralWall("115069")).toBe(true);
    expect(isDeferralWall(undefined)).toBe(false);
    // the brew's absorb row is no damage the Mistweaver took; the tick is
    const brew = {
      spellId: "120954",
      effectiveAmount: 1467,
      logLine: { event: "SPELL_ABSORBED" },
    };
    expect(isDamageTakenRow(brew)).toBe(false);
    expect(damageSentAmount(brew)).toBe(1467);
    expect(isDeferredTickId("124255")).toBe(true);
  });

  it("一次 1000 的火球被推迟一半:受到的伤害 = 落地 500 + 之后落地的 500,不是 1500", () => {
    const unit = makeUnit("victim", {
      damageIn: [fire(1000, 500), tick(4000, 500)],
      absorbsIn: [deferral(1000, 500)],
    });
    expect(sumIncomingPressure(unit, 0, 10_000)).toBe(1000);
    expect(sumAbsorbedPressure(unit, 0, 10_000)).toBe(0);
    // counted when the health is lost: only the landed half is inside 0–2 s
    expect(sumIncomingPressure(unit, 0, 2000)).toBe(500);
  });

  it("延迟伤害被真盾吃掉时算吸收(那是真的挡掉了)", () => {
    const realShieldAteTheTick = {
      ...(abs(4000, 500) as object),
      attackSpellId: "361029",
      attackerId: "victim",
    } as never;
    const unit = makeUnit("victim", {
      damageIn: [fire(1000, 500)],
      absorbsIn: [deferral(1000, 500), realShieldAteTheTick],
    });
    expect(sumIncomingPressure(unit, 0, 10_000)).toBe(1000);
    expect(sumAbsorbedPressure(unit, 0, 10_000)).toBe(500);
  });

  it("fact5 D26:Fel Armor 的负数吸收行(把推迟的伤害交给别的盾)既不算吸收也不按绝对值加", () => {
    const felArmor = (t: number, amount: number) =>
      ({
        ...(deferral(t, amount) as object),
        spellId: "386124",
        spellName: "Fel Armor",
      }) as never;
    const darkPact = {
      ...(abs(1000, 24_279) as object),
      spellId: "108416",
    } as never;
    const unit = makeUnit("victim", {
      damageIn: [],
      // dfb06d44 0:48: Fel Armor −18,090 + Dark Pact 24,279 on one hit
      absorbsIn: [felArmor(1000, -18_090), darkPact, felArmor(2000, 5_000)],
    });
    expect(sumAbsorbedPressure(unit, 0, 10_000)).toBe(24_279);
  });

  it("按学派的读法例外:受击按原学派在受击时计,延迟跳数(日志记成物理 0x1)不计", () => {
    const unit = makeUnit("victim", {
      damageIn: [fire(1000, 500), tick(4000, 500)],
      absorbsIn: [deferral(1000, 500)],
    });
    expect(incomingPressureBySchool(unit, 0, 10_000, undefined, true)).toEqual({
      "4": 1000,
    });
  });
});

describe("sentSharePct (codex 85-tk-L1-T283-b263f/g)", () => {
  it("is the share of sent damage held to 0–100, 0 when nothing was sent", () => {
    expect(sentSharePct(30, 120)).toBe(25);
    expect(sentSharePct(-10_000, 10_000)).toBe(0);
    expect(sentSharePct(15_000, 10_000)).toBe(100);
    expect(sentSharePct(5, 0)).toBe(0);
    expect(sentSharePct(5, -3)).toBe(0);
  });
});
