/**
 * Pipeline T635 (user ruling R189, 2026-12-08): the readers that read line
 * of sight on the raw sample pair alone read both readings of R70 / R72 —
 * the nearest raw samples and the interpolated points — and whichever side
 * is the assertion needs both in support. Fixture: zone 1505, the north
 * pillar between D and MID (`rawLosSweepT38.test`).
 */
import {
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { ccReachAt } from "../src/utils/ccTargetState";
import { analyzeHealerExposureAtBurst } from "../src/utils/healerExposureAnalysis";
import {
  createKillWindowFactsComputer,
  killWindowAcquittal,
  killWindowFactsSuffix,
} from "../src/utils/killWindowFacts";
import {
  getUnitPositionAtTime,
  losBlockedOnBothReadings,
  losBlockedOnEitherReading,
  losSweepInSight,
} from "../src/utils/losAnalysis";
import { LOS_SWEEP_GAP_MS } from "../src/utils/positionSampling";
import { canReachTargetAt } from "../src/utils/rootReachability";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_700_000_000_000;
const ZONE = "1505";
const D = { x: -2054.5, y: 6623.5 };
const A = { x: -2044.5, y: 6615.5 };
const B = { x: -2044.5, y: 6631.5 };
const MID = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };

const unit = (id: string, rows: Array<[number, { x: number; y: number }]>) =>
  makeUnit(id, {
    advancedActions: rows.map(([ms, p]) =>
      makeAdvancedAction(T0 + ms, p.x, p.y),
    ),
  });
const still = (at: { x: number; y: number }, id = "d1") =>
  unit(
    id,
    [0, 1000, 2000, 3000, 4000].map((ms) => [ms, at]),
  );
/** in sight on both samples (A at 1 s, B at 3 s), behind the pillar on the
 * point interpolated at 2 s */
const crossing = () =>
  unit("t1", [
    [1000, A],
    [3000, B],
  ]);
/** every whole second: the nearest sample (A, 0.3 s after) is in sight, the
 * point interpolated from B (0.3 s before) to A is behind the pillar */
const weaving = () =>
  unit(
    "t3",
    [-3, -2, -1, 0, 1, 2, 3, 4, 5, 6].flatMap(
      (k): Array<[number, { x: number; y: number }]> => [
        [k * 1000 - 300, B],
        [k * 1000 + 300 - 1, A],
      ],
    ),
  );

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T635 两种读法不一致的那一瞬", () => {
  const t = T0 + 2000;
  it("夹具:原始采样看得见、插值点被挡", () => {
    expect(losBlockedOnEitherReading(ZONE, still(D), crossing(), t, 3000)).toBe(
      true,
    );
    expect(
      losBlockedOnBothReadings(ZONE, still(D), crossing(), t, 3000),
    ).not.toBe(true);
  });

  it("canReachTargetAt:两边都不成立,默认答未知;只断言「够得着」的读者答够不着", () => {
    const from = still(D);
    const p = getUnitPositionAtTime(from, t, LOS_SWEEP_GAP_MS)!;
    expect(canReachTargetAt(p, crossing(), t, ZONE, 40, true, from)).toBe(null);
    expect(
      canReachTargetAt(p, crossing(), t, ZONE, 40, true, from, "unreachable"),
    ).toBe(false);
    // melee reach still has no LoS test
    expect(canReachTargetAt(p, crossing(), t, ZONE, 40, false, from)).toBe(
      true,
    );
  });

  it("canReachTargetAt:两种读法都说挡住才是够不着,都没说挡住才是够得着", () => {
    const from = still(D);
    const p = getUnitPositionAtTime(from, t, LOS_SWEEP_GAP_MS)!;
    expect(canReachTargetAt(p, still(MID, "t2"), t, ZONE, 40, true, from)).toBe(
      false,
    );
    expect(canReachTargetAt(p, still(A, "t4"), t, ZONE, 40, true, from)).toBe(
      true,
    );
  });

  it("ccReachAt:「这个控制能落地」在任一读法说挡住时不成立", () => {
    expect(ccReachAt(still(D), crossing(), 40, ZONE, t)).toEqual({
      ok: false,
      reason: "los",
    });
    expect(ccReachAt(still(D), still(A, "t4"), 40, ZONE, t).ok).toBe(true);
  });
});

describe("T635 losSweepInSight", () => {
  it("扫到的某一秒两种读法都没说挡住:看得见", () => {
    // at 1 s and 3 s the crossing unit stands on its samples
    expect(losSweepInSight(ZONE, still(D), crossing(), T0 + 2000)).toBe(true);
  });
  it("每一秒两种读法都说挡住:被挡", () => {
    expect(losSweepInSight(ZONE, still(D), still(MID, "t2"), T0 + 2000)).toBe(
      false,
    );
  });
  it("每一秒都只有一种读法说挡住:两边都不成立", () => {
    expect(
      losBlockedOnEitherReading(ZONE, still(D), weaving(), T0 + 2000, 3000),
    ).toBe(true);
    expect(losSweepInSight(ZONE, still(D), weaving(), T0 + 2000)).toBe(
      "disputed",
    );
  });
});

// codex 85-tk-L13-T635-1 #1: a disputed line of sight supports neither
// "reachable" nor the `target unreachable` the line prints
describe("T635 击杀窗口:两种读法不一致", () => {
  const facts = (target: ReturnType<typeof unit>) => {
    const friend = Object.assign(still(D, "P1"), {
      class: CombatUnitClass.Mage,
      spec: CombatUnitSpec.Mage_Frost,
    });
    return createKillWindowFactsComputer(
      {
        startTime: T0,
        endTime: T0 + 60_000,
        startInfo: { zoneId: ZONE },
        units: { P1: friend, [target.id]: target },
      } as never,
      [friend],
      [target],
    ).facts(target, 1, 3);
  };
  it("每一秒都只有一种读法说挡住:不说够得着,也不印 target unreachable", () => {
    const f = facts(weaving());
    expect(f.reachable).toBe(null);
    expect(f.reachDisputed).toBe(true);
    expect(f.accountable).toBe(false);
    expect(killWindowFactsSuffix(f)).not.toContain("unreachable");
    expect(killWindowAcquittal({ ...f, readyOffCds: ["X"] })).toBe(
      "line of sight to the target not established",
    );
  });
  it("两种读法都说挡住:照旧 target unreachable", () => {
    const f = facts(still(MID, "t2"));
    expect(f.reachable).toBe(false);
    expect(f.reachDisputed).toBeUndefined();
    expect(killWindowFactsSuffix(f)).toContain("target unreachable");
  });
  it("两种读法都没说挡住:够得着", () => {
    const f = facts(still(A, "t4"));
    expect(f.reachable).toBe(true);
    expect(f.reachDisputed).toBeUndefined();
  });
});

// codex 85-tk-L13-T635-1 #2: an enemy left off the line for a disputed
// sweep still keeps the window from reading `Safe`
describe("T635 治疗暴露:视线有争议的敌人", () => {
  const mage = (u: ReturnType<typeof unit>, name: string) =>
    Object.assign(u, { name, spec: CombatUnitSpec.Mage_Frost });
  const run = (
    enemies: ReturnType<typeof unit>[],
    healer: ReturnType<typeof unit> = still(D, "h"),
  ) =>
    analyzeHealerExposureAtBurst(
      [{ fromSeconds: 2, dangerLabel: "High" }] as never,
      enemies,
      healer,
      {
        trinketType: "Gladiator",
        trinketUseTimes: [0],
        trinketCooldownSeconds: 120,
        ccInstances: [],
      } as never,
      [],
      ZONE,
      T0,
    );
  it("只有一个两种读法都挡住的敌人:Safe,列在 Pillar-blocked", () => {
    const res = run([mage(still(MID, "t2"), "Blocked")]);
    expect(res.map((r) => r.exposureLabel)).toEqual(["Safe"]);
    expect(res[0]!.threats.every((t) => t.losBlocked)).toBe(true);
  });
  it("再加一个视线有争议的敌人:这个窗口不说 Safe,也不点它的名", () => {
    const res = run([
      mage(still(MID, "t2"), "Blocked"),
      mage(weaving(), "Disputed"),
    ]);
    expect(res).toHaveLength(0);
    expect(res.disputedWindows).toBe(1);
  });
  it("形态本来就挡得住的控制:视线有争议也照样算挡住(第二轮)", () => {
    const inCat = Object.assign(still(D, "h"), {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "768",
          T0 + 500,
          "h",
          "h",
          "BUFF",
        ),
      ],
    });
    const res = run([mage(weaving(), "Disputed")], inCat);
    expect(res).toHaveLength(0);
    expect(res.coveredWindows).toBe(1);
    expect(res.disputedWindows).toBeUndefined();
  });
  it("有争议的敌人不影响已经站得住的 Critical", () => {
    const res = run([
      mage(still(A, "t4"), "Seen"),
      mage(weaving(), "Disputed"),
    ]);
    expect(res.map((r) => r.exposureLabel)).toEqual(["Critical"]);
    expect(res[0]!.threats.map((t) => t.enemyName)).not.toContain("Disputed");
  });
});
