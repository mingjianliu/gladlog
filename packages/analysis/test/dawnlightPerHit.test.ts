import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import {
  buildAuraIntervals,
  buildAuraIntervalsUncached,
} from "../src/utils/auraIntervals";
import { auraRunCapOf } from "../src/utils/auraSurelyUp";
import {
  casterCopiesElsewhere,
  targetlessSpendPlacement,
} from "../src/utils/buffDuration";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

// Pipeline T345: Dawnlight 431380 (8 s) grows by Endless Gleam's +0.3 s per
// Final Verdict / Divine Storm strike, +0.5 s more when one Divine Storm
// strikes at least two of the caster's Dawnlights (both the tooltip's), and
// +8 s per Holy Power spender that spends a Dawnlight charge (431522) on a
// target already carrying it (user ruling 2026-11-30). A targetless spend
// (Divine Storm) extends a copy only when it is the caster's one open copy
// and the spend applied none elsewhere.

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const DAWNLIGHT = "431380";
const CHARGE = "431522";
const FINAL_VERDICT = "383328";
const DIVINE_STORM = "53385";
const ENDLESS_GLEAM = { id1: 109748, id2: 136006, count: 1 };
const DAWNLIGHT_TALENT = { id1: 95099, id2: 117696, count: 1 };
const NO_ID = "0000000000000000";

interface IScene {
  /** Dawnlight applications by the paladin: [unit, s, removedAt?] */
  copies: Array<[string, number, number?]>;
  /** strikes: [spell, unit, s] */
  strikes?: Array<[string, string, number]>;
  /** strikes a shield ate whole (SPELL_MISSED / ABSORB): [spell, unit, s] */
  absorbed?: Array<[string, string, number]>;
  /** spender casts that spend a charge: [spell, target or NO_ID, s] */
  spends?: Array<[string, string, number]>;
  talents?: Array<typeof ENDLESS_GLEAM>;
}

function scene(x: IScene) {
  const pal = "paladin";
  const strike = (spell: string, unit: string, s: number) => ({
    ...makeDamageEvent(at(s), 10_000, unit),
    srcUnitId: pal,
    spellId: spell,
    spellName: spell,
  });
  const paladin = makeUnit(pal, {
    name: "Paladin",
    spec: CombatUnitSpec.Paladin_Retribution,
    info: {
      talents: x.talents ?? [ENDLESS_GLEAM, DAWNLIGHT_TALENT],
      pvpTalents: [],
    },
    damageOut: (x.strikes ?? []).map(([sp, u, s]) => strike(sp, u, s)),
    spellCastEvents: (x.spends ?? []).map(([sp, u, s]) =>
      makeSpellCastEvent(sp, at(s), u, "Target", pal),
    ),
    auraEvents: (x.spends ?? []).map(([, , s]) =>
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED_DOSE, CHARGE, at(s), pal, pal),
    ),
  } as unknown as Parameters<typeof makeUnit>[1]);
  paladin.missesOut = (x.absorbed ?? []).map(([sp, u, s]) => ({
    logLine: {
      event: LogEvent.SPELL_MISSED,
      timestamp: at(s),
      parameters: [],
    },
    timestamp: at(s),
    srcUnitId: pal,
    destUnitId: u,
    spellId: sp,
    spellName: sp,
    missType: "ABSORB",
  })) as unknown as typeof paladin.missesOut;
  const units: Record<string, ReturnType<typeof makeUnit>> = {
    [pal]: paladin,
  };
  for (const id of ["enemy-1", "enemy-2", "pet-1"]) {
    const rows = x.copies
      .filter(([u]) => u === id)
      .flatMap(([, s, end]) => [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, DAWNLIGHT, at(s), pal, id),
        ...(end === undefined
          ? []
          : [
              makeAuraEvent(
                LogEvent.SPELL_AURA_REMOVED,
                DAWNLIGHT,
                at(end),
                pal,
                id,
              ),
            ]),
      ]);
    units[id] = makeUnit(id, { name: id, auraEvents: rows });
  }
  const combat = { startTime: T0, endTime: at(120), units };
  // the timeline's shapes: a caster map of the players (the pet is not
  // one), with or without the round's units beside it
  const noUnits = { startTime: T0, endTime: at(120) };
  const casters = new Map(
    Object.values(units)
      .filter((u) => u.id !== "pet-1")
      .map((u) => [u.id, u]),
  );
  const build = {
    units: () => (id: string) => buildAuraIntervalsUncached(units[id]!, combat),
    casters: () => (id: string) =>
      buildAuraIntervalsUncached(units[id]!, noUnits, casters),
    "casters+units": () => (id: string) =>
      buildAuraIntervalsUncached(units[id]!, combat, casters),
    "cached casters": () => (id: string) =>
      buildAuraIntervals(units[id]!, noUnits, casters),
    "cached casters+units": () => (id: string) =>
      buildAuraIntervals(units[id]!, combat, casters),
  };
  return (id: string, shape: keyof typeof build = "units") =>
    build[shape]()(id)
      .filter((i) => i.spellId === DAWNLIGHT)
      .map((i) => [i.fromS, Math.round(i.toS * 10) / 10]);
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("黎明之光:无尽微光每击 +0.3s,花充能 +8s(T345)", () => {
  it("没有任何延长:8s", () => {
    expect(scene({ copies: [["enemy-1", 10]] })("enemy-1")).toEqual([[10, 18]]);
  });

  it("最终审判击中一次:8.3s", () => {
    const r = scene({
      copies: [["enemy-1", 10]],
      strikes: [[FINAL_VERDICT, "enemy-1", 12]],
    });
    expect(r("enemy-1")).toEqual([[10, 18.3]]);
  });

  it("对已挂着的目标花一次充能:+8s", () => {
    const r = scene({
      copies: [["enemy-1", 10]],
      spends: [[FINAL_VERDICT, "enemy-1", 14]],
    });
    expect(r("enemy-1")).toEqual([[10, 26]]);
  });

  it("施加后 0.5s 内的花费是施加它的那一下,不算", () => {
    const r = scene({
      copies: [["enemy-1", 10]],
      spends: [[FINAL_VERDICT, "enemy-1", 10.3]],
    });
    expect(r("enemy-1")).toEqual([[10, 18]]);
  });

  it("花在别的目标身上的充能不延长这一份", () => {
    const r = scene({
      copies: [["enemy-1", 10]],
      spends: [[FINAL_VERDICT, "enemy-2", 14]],
    });
    expect(r("enemy-1")).toEqual([[10, 18]]);
  });

  it("无目标的神圣风暴:只挂着这一份时延长", () => {
    const r = scene({
      copies: [["enemy-1", 10]],
      spends: [[DIVINE_STORM, NO_ID, 14]],
    });
    expect(r("enemy-1")).toEqual([[10, 26]]);
  });

  it("时间线那种只传施法者表的调用:读法和传了整局单位时一样", () => {
    const sole = scene({
      copies: [["enemy-1", 10]],
      spends: [[DIVINE_STORM, NO_ID, 14]],
    });
    expect(sole("enemy-1", "casters")).toEqual([[10, 26]]);
    const shared = scene({
      copies: [
        ["enemy-1", 10],
        ["enemy-2", 11],
      ],
      spends: [[DIVINE_STORM, NO_ID, 14]],
    });
    expect(shared("enemy-1", "casters")).toEqual([[10, 18]]);
  });

  it("另一份挂在宠物身上:施法者表只有玩家时，也按整局单位读出它", () => {
    const r = scene({
      copies: [
        ["enemy-1", 10],
        ["pet-1", 11],
      ],
      spends: [[DIVINE_STORM, NO_ID, 14]],
    });
    expect(r("enemy-1", "units")).toEqual([[10, 18]]);
    expect(r("enemy-1", "casters+units")).toEqual([[10, 18]]);
  });

  it("缓存:同一施法者表，带不带整局单位是两份读数", () => {
    const r = scene({
      copies: [
        ["enemy-1", 10],
        ["pet-1", 11],
      ],
      spends: [[DIVINE_STORM, NO_ID, 14]],
    });
    // without the units the pet's copy is unseen: the spend reads placed
    expect(r("enemy-1", "cached casters")).toEqual([[10, 26]]);
    expect(r("enemy-1", "cached casters+units")).toEqual([[10, 18]]);
  });

  it("无目标的神圣风暴:另一份同时挂着,无法确定落点,哪份都不延长", () => {
    const r = scene({
      copies: [
        ["enemy-1", 10],
        ["enemy-2", 11],
      ],
      spends: [[DIVINE_STORM, NO_ID, 14]],
    });
    expect(r("enemy-1")).toEqual([[10, 18]]);
    expect(r("enemy-2")).toEqual([[11, 19]]);
  });

  it("无目标的神圣风暴:另一份已经结束,仍算唯一一份", () => {
    const r = scene({
      copies: [
        ["enemy-1", 10],
        ["enemy-2", 5, 13],
      ],
      spends: [[DIVINE_STORM, NO_ID, 14]],
    });
    expect(r("enemy-1")).toEqual([[10, 26]]);
  });

  it("无目标的神圣风暴同时在别人身上新上了一份:充能落在那边", () => {
    const r = scene({
      copies: [
        ["enemy-1", 10],
        ["enemy-2", 14.01],
      ],
      spends: [[DIVINE_STORM, NO_ID, 14]],
    });
    expect(r("enemy-1")).toEqual([[10, 18]]);
  });

  it("一次神圣风暴击中两份黎明之光:各 +0.3 再 +0.5", () => {
    const r = scene({
      copies: [
        ["enemy-1", 10],
        ["enemy-2", 10],
      ],
      strikes: [
        [DIVINE_STORM, "enemy-1", 12],
        [DIVINE_STORM, "enemy-2", 12],
      ],
    });
    expect(r("enemy-1")).toEqual([[10, 18.8]]);
    expect(r("enemy-2")).toEqual([[10, 18.8]]);
  });

  it("一次神圣风暴被两边护盾整吞:照样算击中两份,各 +0.8", () => {
    const r = scene({
      copies: [
        ["enemy-1", 10],
        ["enemy-2", 10],
      ],
      absorbed: [
        [DIVINE_STORM, "enemy-1", 12],
        [DIVINE_STORM, "enemy-2", 12],
      ],
    });
    expect(r("enemy-1")).toEqual([[10, 18.8]]);
    expect(r("enemy-2")).toEqual([[10, 18.8]]);
  });

  it("落点判断:别人身上只有一对重播行，不算在那边新上了一份", () => {
    const pal = "paladin";
    const b = makeUnit("enemy-2", {
      name: "enemy-2",
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          DAWNLIGHT,
          at(13.999),
          pal,
          "enemy-2",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          DAWNLIGHT,
          at(14),
          pal,
          "enemy-2",
        ),
      ],
    });
    const o = casterCopiesElsewhere(DAWNLIGHT, pal, "enemy-1", [b]);
    expect(targetlessSpendPlacement(o, at(14))).toBe("sole");
    expect(targetlessSpendPlacement(null, at(14))).toBe("unknown");
  });

  it("神圣风暴击中的另一个人没挂黎明之光:只有 +0.3", () => {
    const r = scene({
      copies: [["enemy-1", 10]],
      strikes: [
        [DIVINE_STORM, "enemy-1", 12],
        [DIVINE_STORM, "enemy-2", 12],
      ],
    });
    expect(r("enemy-1")).toEqual([[10, 18.3]]);
  });

  it("没点无尽微光:击中不延长,花充能照样 +8s", () => {
    const r = scene({
      copies: [["enemy-1", 10]],
      strikes: [[FINAL_VERDICT, "enemy-1", 12]],
      spends: [[FINAL_VERDICT, "enemy-1", 14]],
      talents: [DAWNLIGHT_TALENT],
    });
    expect(r("enemy-1")).toEqual([[10, 26]]);
  });
});

// codex 80-WSL-BWB-1 #4: the cap history a reader reads (`auraRunCapOf`)
// is the builder's own pricing — 0284fcd9 r5, Dawnlight carried to 118.635 s
// by the builder and re-priced to 117.735 s by the cap reader
describe("T341 × T345:区间读法的封顶历史和区间本身同一个定价", () => {
  it("花一次充能延长到 26s 的一份:封顶读法也是 26s,不是光秃秃的 8s", () => {
    const pal = "paladin";
    const paladin = makeUnit(pal, {
      name: "Paladin",
      spec: CombatUnitSpec.Paladin_Retribution,
      info: { talents: [ENDLESS_GLEAM, DAWNLIGHT_TALENT], pvpTalents: [] },
      damageOut: [],
      spellCastEvents: [
        makeSpellCastEvent(FINAL_VERDICT, at(14), "enemy-1", "Target", pal),
      ],
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED_DOSE, CHARGE, at(14), pal, pal),
      ],
    } as unknown as Parameters<typeof makeUnit>[1]);
    const enemy = makeUnit("enemy-1", {
      name: "enemy-1",
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, DAWNLIGHT, at(10), pal, "enemy-1"),
      ],
    });
    const combat = {
      startTime: T0,
      endTime: at(120),
      units: { [pal]: paladin, "enemy-1": enemy },
    };
    const iv = buildAuraIntervalsUncached(enemy, combat).find(
      (i) => i.spellId === DAWNLIGHT,
    )!;
    expect(iv.toS).toBe(26);
    expect(iv.anchorCapsS).toEqual([26]);
    expect(auraRunCapOf(iv, T0)?.anchors).toEqual([
      { atMs: at(10), capMs: at(26) },
    ]);
    // an interval with no priced caps carries no history (no second pricing)
    expect(auraRunCapOf({ ...iv, anchorCapsS: undefined }, T0)).toBeUndefined();
  });
});
