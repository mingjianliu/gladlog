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
