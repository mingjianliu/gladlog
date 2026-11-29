/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T346 (user ruling 2026-11-28): a major defensive pressed with no
 * threat on its recipient is no panic press when it was covering something —
 * a control on the presser, an enemy ability an immunity stopped, a teammate
 * under pressure — and an invisibility is never judged.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";

import { ensureAnalysisData } from "../src";
import {
  detectPanicDefensives,
  panicPressVerdicts,
} from "../src/utils/cooldowns";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const START = 1_000_000;
const combat = { startTime: START, endTime: START + 300_000 };
const at = (sec: number) => START + sec * 1000;
const DIVINE_SHIELD = "642";
const BARKSKIN = "22812";
const HAMMER_OF_JUSTICE = "853";
const GREATER_INVISIBILITY = "110959";

const enemy = () =>
  makeUnit("enemy-1", { reaction: CombatUnitReaction.Hostile });
const self = (id: string, sec: number) =>
  makeSpellCastEvent(id, at(sec), "player-1", "player-1", "player-1");
const stun = (from: number, to: number) => [
  makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    HAMMER_OF_JUSTICE,
    at(from),
    "enemy-1",
    "player-1",
  ),
  makeAuraEvent(
    LogEvent.SPELL_AURA_REMOVED,
    HAMMER_OF_JUSTICE,
    at(to),
    "enemy-1",
    "player-1",
  ),
];
const ownBuff = (id: string, from: number, to: number) => [
  makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    id,
    at(from),
    "player-1",
    "player-1",
    "BUFF",
  ),
  makeAuraEvent(
    LogEvent.SPELL_AURA_REMOVED,
    id,
    at(to),
    "player-1",
    "player-1",
    "BUFF",
  ),
];
const miss = (sec: number, missType: string, srcUnitId = "enemy-1") => ({
  spellId: "116",
  spellName: "Frostbolt",
  timestamp: at(sec),
  srcUnitId,
  destUnitId: "player-1",
  missType,
  amount: 0,
  logLine: { event: LogEvent.SPELL_MISSED, timestamp: at(sec), parameters: [] },
});
const presser = (o: {
  spec?: CombatUnitSpec;
  casts: any[];
  auras?: any[];
  misses?: any[];
}) => {
  const u = makeUnit("player-1", {
    spec: o.spec ?? CombatUnitSpec.Paladin_Holy,
    spellCastEvents: o.casts,
    auraEvents: o.auras ?? [],
  });
  (u as any).missesIn = o.misses ?? [];
  return u;
};
const run = (friends: any[]) => ({
  panics: detectPanicDefensives(friends, [enemy()], combat),
  verdicts: panicPressVerdicts(friends, [enemy()], combat),
});

describe("what a no-threat defensive press was covering (T346)", () => {
  it("nothing: still a panic press", () => {
    const r = run([presser({ casts: [self(BARKSKIN, 60)] })]);
    expect(r.panics).toHaveLength(1);
    expect(r.verdicts[0]!.cover).toBeUndefined();
  });

  it("pressed inside an enemy's stun: no panic press", () => {
    const r = run([
      presser({ casts: [self(BARKSKIN, 60)], auras: stun(58, 62) }),
    ]);
    expect(r.panics).toHaveLength(0);
    expect(r.verdicts[0]!.cover).toBe("control");
  });

  it("the press that ends the stun in its own millisecond: no panic press", () => {
    const r = run([
      presser({
        casts: [self(DIVINE_SHIELD, 60)],
        auras: [...stun(58, 60), ...ownBuff(DIVINE_SHIELD, 60, 68)],
      }),
    ]);
    expect(r.panics).toHaveLength(0);
    expect(r.verdicts[0]!.cover).toBe("control");
  });

  it("a stun whose removal is logged just before the cast row was broken by the press", () => {
    const r = run([
      presser({
        casts: [self(DIVINE_SHIELD, 60)],
        auras: [...stun(58, 59.94), ...ownBuff(DIVINE_SHIELD, 59.94, 68)],
      }),
    ]);
    expect(r.verdicts[0]!.cover).toBe("control");
  });

  it("a stun that ended before the press, or began after it, is no cover", () => {
    for (const [from, to] of [
      [50, 59],
      [60.5, 63],
    ] as const) {
      const r = run([
        presser({ casts: [self(BARKSKIN, 60)], auras: stun(from, to) }),
      ]);
      expect(r.panics).toHaveLength(1);
    }
  });

  it("an immunity that stopped an enemy ability while up: no panic press", () => {
    const r = run([
      presser({
        casts: [self(DIVINE_SHIELD, 60)],
        auras: ownBuff(DIVINE_SHIELD, 60, 68),
        misses: [miss(63, "IMMUNE")],
      }),
    ]);
    expect(r.panics).toHaveLength(0);
    expect(r.verdicts[0]!.cover).toBe("blocked");
  });

  it("an IMMUNE row after the immunity ended, from a friend, or of another kind is no cover", () => {
    for (const misses of [
      [miss(70, "IMMUNE")],
      [miss(63, "IMMUNE", "player-2")],
      [miss(63, "MISS")],
    ]) {
      const r = run([
        presser({
          casts: [self(DIVINE_SHIELD, 60)],
          auras: ownBuff(DIVINE_SHIELD, 60, 68),
          misses,
        }),
      ]);
      expect(r.panics).toHaveLength(1);
    }
  });

  it("a mitigation wall's IMMUNE row is not its doing: still a panic press", () => {
    const r = run([
      presser({
        spec: CombatUnitSpec.Druid_Balance,
        casts: [self(BARKSKIN, 60)],
        auras: ownBuff(BARKSKIN, 60, 68),
        misses: [miss(63, "IMMUNE")],
      }),
    ]);
    expect(r.panics).toHaveLength(1);
    expect(r.verdicts[0]!.cover).toBeUndefined();
  });

  it("a teammate over its pressure threshold around the press: no panic press", () => {
    const mate = makeUnit("player-2", {
      spec: CombatUnitSpec.Mage_Frost,
      damageIn: [makeDamageEvent(at(59), 500_000, "player-2")],
    });
    const r = run([presser({ casts: [self(BARKSKIN, 60)] }), mate]);
    expect(r.panics).toHaveLength(0);
    expect(r.verdicts[0]!.cover).toBe("teammate");
    // …and a teammate hit long before is not
    const calm = makeUnit("player-2", {
      spec: CombatUnitSpec.Mage_Frost,
      damageIn: [makeDamageEvent(at(40), 500_000, "player-2")],
    });
    expect(
      run([presser({ casts: [self(BARKSKIN, 60)] }), calm]).panics,
    ).toHaveLength(1);
  });

  it("an invisibility is never judged", () => {
    const r = run([
      presser({
        spec: CombatUnitSpec.Mage_Frost,
        casts: [self(GREATER_INVISIBILITY, 60)],
      }),
    ]);
    expect(r.verdicts).toHaveLength(0);
  });
});
