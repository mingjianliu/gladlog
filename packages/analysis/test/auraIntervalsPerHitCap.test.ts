import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervalsUncached } from "../src/utils/auraIntervals";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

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
