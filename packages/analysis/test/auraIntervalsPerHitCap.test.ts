import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervalsUncached } from "../src/utils/auraIntervals";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

// Pipeline T290 (coordinator 2026-11-28): the builder's cap for an aura whose
// REMOVED the log lost prices the application on the unit it is on, so a
// per-hit talent (Painful Punishment: +1.5 s per Penance bolt on that target)
// reaches every reader of `buildAuraIntervals`, not only the press lines.

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const SWP = "589"; // Shadow Word: Pain, 16 s
const PAINFUL_PUNISHMENT = { id1: 82597, id2: 103726, count: 1 };
const OTHER = { id1: 82092, id2: 103152, count: 1 };

function round(talent: typeof OTHER, boltsAt: [number, string][]) {
  const priest = makeUnit("priest", {
    name: "Priest",
    spec: CombatUnitSpec.Priest_Discipline,
    info: { talents: [talent], pvpTalents: [] },
    damageOut: boltsAt.map(([s, dest]) => ({
      spellId: "47666",
      destUnitId: dest,
      logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: at(s) },
    })),
  } as unknown as Parameters<typeof makeUnit>[1]);
  const target = makeUnit("enemy-1", {
    name: "Target",
    // APPLIED at 10 s; the REMOVED is lost
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        SWP,
        at(10),
        "priest",
        "enemy-1",
      ),
    ],
  });
  return {
    target,
    combat: {
      startTime: T0,
      endTime: at(120),
      units: { priest, "enemy-1": target },
    },
  };
}

const swp = (r: { spellId: string; fromS: number; toS: number }[]) =>
  r.filter((i) => i.spellId === SWP).map((i) => [i.fromS, i.toS]);

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("buildAuraIntervals 封顶按目标身上的这次施加算(T290)", () => {
  it("苦修打在这个目标上:每发 +1.5s,16 + 3 = 19s;打在别人身上的不算", () => {
    const { target, combat } = round(PAINFUL_PUNISHMENT, [
      [11, "enemy-1"],
      [12, "enemy-1"],
      [13, "enemy-2"],
    ]);
    expect(swp(buildAuraIntervalsUncached(target, combat))).toEqual([[10, 29]]);
  });

  it("刷新过的一份:苦修落在 16s 之外、刷新带过来的那段之内也算(codex 85-tk-L8-T290-1b #2)", () => {
    // APPLIED at 1 s, REFRESH at 10 s, a bolt at 29 s: 19 s into the
    // refreshed copy, inside 16 + 30 % (4.8 s) carried over
    const { target, combat } = round(PAINFUL_PUNISHMENT, [[29, "enemy-1"]]);
    target.auraEvents = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        SWP,
        at(1),
        "priest",
        "enemy-1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REFRESH,
        SWP,
        at(10),
        "priest",
        "enemy-1",
      ),
    ] as typeof target.auraEvents;
    expect(swp(buildAuraIntervalsUncached(target, combat))).toEqual([
      [1, 27.5],
    ]);
  });

  it("构建器认作重述的单独 APPLIED 不截断逐跳遍历(codex 85-tk-L8-T290-1c #1)", () => {
    // APPLIED at 10 s, an unpressed APPLIED at 20 s kept as the same run,
    // bolts at 22 and 23 s: 16 + 3 = 19 s from 10 s
    const { target, combat } = round(PAINFUL_PUNISHMENT, [
      [22, "enemy-1"],
      [23, "enemy-1"],
    ]);
    target.auraEvents = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        SWP,
        at(10),
        "priest",
        "enemy-1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        SWP,
        at(20),
        "priest",
        "enemy-1",
      ),
    ] as typeof target.auraEvents;
    expect(swp(buildAuraIntervalsUncached(target, combat))).toEqual([[10, 29]]);
  });

  it("没点痛苦惩罚:官方 16s", () => {
    const { target, combat } = round(OTHER, [
      [11, "enemy-1"],
      [12, "enemy-1"],
    ]);
    expect(swp(buildAuraIntervalsUncached(target, combat))).toEqual([[10, 26]]);
  });
});

// Pipeline T473: the Unholy plagues. Death Coil / Epidemic (and what
// replaces them) add 1 s per hit, Blightburst's Putrefy explosion and
// Infliction of Sorrow's Vampiric Strike 3 s, on one walk.
describe("邪恶瘟疫按命中延长(T473)", () => {
  const VP = "191587"; // Virulent Plague, 24 s without Ebon Fever 207269
  const OUTBREAK = { id1: 76189, id2: 96326, count: 1 };
  const BLIGHTBURST = { id1: 108126, id2: 133515, count: 1 };
  const INFLICTION = { id1: 95033, id2: 117630, count: 1 };
  const plague = (
    talents: (typeof OUTBREAK)[],
    hits: [number, string, string][],
    absorbed: [number, string, string][] = [],
  ) => {
    const dk = makeUnit("dk", {
      name: "Knight",
      spec: CombatUnitSpec.DeathKnight_Unholy,
      info: { talents, pvpTalents: [] },
      damageOut: hits.map(([s, spellId, dest]) => ({
        spellId,
        destUnitId: dest,
        logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: at(s) },
      })),
      missesOut: absorbed.map(([s, spellId, dest]) => ({
        spellId,
        destUnitId: dest,
        missType: "ABSORB",
        logLine: { event: LogEvent.SPELL_MISSED, timestamp: at(s) },
      })),
    } as unknown as Parameters<typeof makeUnit>[1]);
    const target = makeUnit("enemy-1", {
      name: "Target",
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, VP, at(10), "dk", "enemy-1"),
      ],
    });
    const combat = {
      startTime: T0,
      endTime: at(120),
      units: { dk, "enemy-1": target },
    };
    return buildAuraIntervalsUncached(target, combat)
      .filter((i) => i.spellId === VP)
      .map((i) => [i.fromS, i.toS]);
  };

  it("凋零缠绕 / 坏死缠绕每次命中 +1s;打在别人身上的不算", () => {
    expect(
      plague(
        [OUTBREAK],
        [
          [12, "47632", "enemy-1"],
          [14, "1242172", "enemy-1"],
          [15, "47632", "enemy-2"],
        ],
      ),
    ).toEqual([[10, 36]]);
  });

  it("三种命中在同一次遍历上:1 + 3 + 3,后一次落在前一次延出来的那段里也算", () => {
    // 24 s from 10 s ends at 34 s; the coil makes it 35 s, the explosion at
    // 34.5 s 38 s, the strike at 37 s 41 s
    expect(
      plague(
        [OUTBREAK, BLIGHTBURST, INFLICTION],
        [
          [12, "47632", "enemy-1"],
          [34.5, "390220", "enemy-1"],
          [37, "433895", "enemy-1"],
        ],
      ),
    ).toEqual([[10, 41]]);
  });

  // branch review 85-tk-L3-T473-1 #1 #2 #3: each over-priced in the corpus
  it("坏死缠绕一次施法的两条伤害行只算一次;骑士的凋零缠绕不算;被完全吸收的爆炸不算", () => {
    // one Necrotic Coil logs 1242172 and 1242178 in one millisecond
    expect(
      plague(
        [OUTBREAK],
        [
          [12, "1242172", "enemy-1"],
          [12, "1242178", "enemy-1"],
          [14, "1242172", "enemy-1"],
          [14, "1242178", "enemy-1"],
        ],
      ),
    ).toEqual([[10, 36]]);
    // a summoned rider's Death Coil (445513) extends nothing
    expect(plague([OUTBREAK], [[10.5, "445513", "enemy-1"]])).toEqual([
      [10, 34],
    ]);
    // a fully absorbed Putrefy explosion adds no 3 s
    expect(
      plague([OUTBREAK, BLIGHTBURST], [], [[20, "390220", "enemy-1"]]),
    ).toEqual([[10, 34]]);
    // …a damaging one does
    expect(
      plague([OUTBREAK, BLIGHTBURST], [[20, "390220", "enemy-1"]]),
    ).toEqual([[10, 37]]);
  });

  it("没点的天赋不算:只有凋零缠绕的 1s", () => {
    expect(
      plague(
        [OUTBREAK],
        [
          [12, "47632", "enemy-1"],
          [13, "390220", "enemy-1"],
          [14, "433895", "enemy-1"],
        ],
      ),
    ).toEqual([[10, 35]]);
  });
});

describe("Holy Fire extends an observed Empyreal Blaze copy (GH #251, T332)", () => {
  const HOLY_FIRE = "14914";
  const EMPYREAL_BLAZE = { id1: 82640, id2: 103777, count: 1 };
  const row = (ev: LogEvent, s: number, source = "priest") =>
    makeAuraEvent(ev, HOLY_FIRE, at(s), source, "enemy-1");
  const applied = (s: number) => row(LogEvent.SPELL_AURA_APPLIED, s);
  const refreshed = (s: number) => row(LogEvent.SPELL_AURA_REFRESH, s);
  const removed = (s: number) => row(LogEvent.SPELL_AURA_REMOVED, s);
  const cast = (s: number, target: string) =>
    makeSpellCastEvent(HOLY_FIRE, at(s), target, target, "priest");

  function replay({
    rows = [
      applied(62.723),
      refreshed(63.972),
      applied(73.569),
      removed(76.302),
    ],
    casts = [cast(62.723, "enemy-1"), cast(74.479, "enemy-2")],
    talent = true,
    aliveUntil,
  }: {
    rows?: ReturnType<typeof row>[];
    casts?: ReturnType<typeof cast>[];
    talent?: boolean;
    aliveUntil?: number;
  } = {}) {
    const priest = makeUnit("priest", {
      spec: CombatUnitSpec.Priest_Holy,
      info: { talents: talent ? [EMPYREAL_BLAZE] : [] },
      spellCastEvents: casts,
    });
    const target = makeUnit("enemy-1", {
      info: { talents: [] },
      auraEvents: rows,
      deathRecords:
        aliveUntil === undefined ? [] : [{ timestamp: at(aliveUntil) }],
    });
    const other = makeUnit("enemy-2", { info: { talents: [] } });
    return buildAuraIntervalsUncached(target, {
      startTime: T0,
      endTime: at(80),
      units: { priest, [target.id]: target, [other.id]: other },
    }).filter((iv) => iv.spellId === HOLY_FIRE);
  }

  it("does not split the original copy at a re-list beside a cast on someone else (beb7317a r1)", () => {
    const iv = replay();
    expect(iv.map(({ fromS, toS }) => [fromS, toS])).toEqual([
      [62.723, 76.302],
    ]);
    expect(iv[0]?.inferredEnd).toBe(false);
  });

  it("retains a new same-target cast, a targetless cast, and the ordinary loadout behavior", () => {
    for (const options of [
      { casts: [cast(62.723, "enemy-1"), cast(73.568, "enemy-1")] },
      { casts: [cast(62.723, "enemy-1"), cast(74.479, "")] },
      { talent: false },
    ]) {
      expect(replay(options).map(({ fromS }) => fromS)).toEqual([
        62.723, 73.569,
      ]);
    }
  });

  it("prices each native refresh from the previous cap when the close is missing", () => {
    const [iv] = replay({ rows: [applied(50), refreshed(55), refreshed(61)] });
    expect(iv).toMatchObject({ fromS: 50, toS: 71, inferredEnd: true });
    expect(iv?.anchorCapsS).toEqual([57, 64, 71]);
  });

  it("keeps a delayed application with a known same-target recast separate", () => {
    const iv = replay({
      rows: [applied(50), refreshed(51), applied(61), removed(64)],
      casts: [cast(59.2, "enemy-1")],
    });
    expect(iv.map(({ fromS, toS }) => [fromS, toS])).toEqual([
      [50, 61],
      [61, 64],
    ]);
  });

  it("does not add a full extension for a synthetic refresh from a close-and-apply pair", () => {
    const [iv] = replay({
      rows: [applied(50), removed(54.999), applied(55)],
      casts: [cast(54.998, "enemy-1")],
    });
    expect(iv).toMatchObject({ fromS: 50, toS: 62, inferredEnd: true });
  });

  it("does not split the copy at a re-list beside the cast its own refresh answered (codex 85-tk-L2-T539-1 #1, 4bba0c31)", () => {
    const iv = replay({
      rows: [applied(50), refreshed(51.302), applied(52.193), removed(64.002)],
      casts: [cast(50, "enemy-1"), cast(51.302, "enemy-1")],
    });
    expect(iv.map(({ fromS, toS }) => [fromS, toS])).toEqual([[50, 64.002]]);
  });

  it("extends from a late refresh's base cap on the next native refresh (codex 85-tk-L2-T539-1 #2, efc489ee)", () => {
    const [iv] = replay({ rows: [applied(50), refreshed(58), refreshed(60)] });
    expect(iv).toMatchObject({ fromS: 50, toS: 72, inferredEnd: true });
  });

  it("does not extend an orphan or expired refresh, or infer uptime after a death", () => {
    expect(replay({ rows: [refreshed(63.972)] })[0]?.toS).toBeCloseTo(70.972);
    expect(replay({ rows: [applied(50), refreshed(58)] })[0]?.toS).toBe(65);
    expect(
      replay({ rows: [applied(50), refreshed(55)], aliveUntil: 60 })[0]?.toS,
    ).toBe(60);
  });
});

describe("野性愈合的刷新只沿用上一段还剩的时间", () => {
  const spell = "8936";
  const row = (ev: LogEvent, s: number) =>
    makeAuraEvent(ev, spell, at(s), "cat", "ally");
  const applied = (s: number) => row(LogEvent.SPELL_AURA_APPLIED, s);
  const refresh = (s: number) => row(LogEvent.SPELL_AURA_REFRESH, s);
  const remove = (s: number) => row(LogEvent.SPELL_AURA_REMOVED, s);
  function replay(
    rows: ReturnType<typeof row>[],
    casts: number[],
    spec = CombatUnitSpec.Druid_Feral,
    death?: number,
  ) {
    const cat = makeUnit("cat", {
      spec,
      info: { talents: [{ id1: 82092, id2: 103152, count: 1 }] },
      spellCastEvents: casts.map((s) =>
        makeSpellCastEvent(spell, at(s), "ally", "ally", "cat"),
      ),
    });
    const ally = makeUnit("ally", {
      auraEvents: rows,
      deathRecords: death === undefined ? [] : [{ timestamp: at(death) }],
    });
    return buildAuraIntervalsUncached(ally, {
      startTime: T0,
      endTime: at(30),
      units: { cat, ally },
    }).filter((iv) => iv.spellId === spell);
  }

  it("连续刷新后重报不切断原光环，真实移除优先", () => {
    const iv = replay(
      [applied(1), refresh(2.103), refresh(4.265), applied(10.626), remove(10.889)],
      [1, 2.104, 4.265],
    );
    expect(iv.map((i) => [i.fromS, i.toS])).toEqual([[1, 10.889]]);
    expect(iv[0].inferredEnd).toBe(false);
  });

  it("早刷最多继承 30%，晚刷只取余额，耗尽后无结转", () => {
    const [iv] = replay([applied(1), refresh(2), refresh(8)], [1, 2, 8]);
    expect(iv.toS).toBeCloseTo(13.73);
    expect(iv.anchorCapsS).toEqual([
      expect.closeTo(6.1), expect.closeTo(8.63), expect.closeTo(13.73),
    ]);
    expect(replay([applied(1), refresh(7)], [1, 7])[0].toS).toBeCloseTo(12.1);
  });

  it("无原始施放、同毫秒重复行、其他专精不增时，死亡和移除截断", () => {
    const rows = [applied(1), refresh(2)];
    expect(replay(rows, [1])[0].toS).toBeCloseTo(7.1);
    expect(replay(rows, [1, 2, 2.001])[0].toS).toBeCloseTo(7.1);
    expect(replay(rows, [2])[0].toS).toBeCloseTo(7.1);
    expect(replay(rows, [1, 2], CombatUnitSpec.Druid_Balance)[0].toS).toBe(8);
    expect(replay([applied(1), refresh(1)], [1])[0].toS).toBeCloseTo(6.1);
    expect(replay(rows, [1, 2], undefined, 7.4)[0].toS).toBeCloseTo(7.4);
    expect(replay([...rows, remove(3)], [1, 2])[0].toS).toBe(3);
  });
});
