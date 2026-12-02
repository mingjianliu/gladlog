import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervalsUncached } from "../src/utils/auraIntervals";
import { buffFullDurationForCaster } from "../src/utils/buffDuration";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

// WSL bundle B review 80-WSL-BWB-2 #1 / #2: a re-broadcast pair its
// caster's cast of the aura led is a REFRESH (T331), for the per-hit walk
// (T290 / T344) and the caster's copies elsewhere (T345) as for the
// interval builder. Each construct is read with the pair and with the
// REFRESH it stands for; the two answers are one.

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
type Unit = ReturnType<typeof makeUnit>;
type Rows = Unit["auraEvents"];

/** the pair at `s` (REMOVED 1 ms before the APPLIED), or the REFRESH */
function pairOr(
  shape: "pair" | "refresh",
  spellId: string,
  s: number,
  src: string,
  dest: string,
): Rows {
  return (
    shape === "pair"
      ? [
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            spellId,
            at(s) - 1,
            src,
            dest,
          ),
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, spellId, at(s), src, dest),
        ]
      : [makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, spellId, at(s), src, dest)]
  ) as Rows;
}

const spans = (
  r: { spellId: string; fromS: number; toS: number }[],
  id: string,
) =>
  r
    .filter((i) => i.spellId === id)
    .map((i) => [i.fromS, Math.round(i.toS * 10) / 10]);

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("施法支撑的一对重播行在逐跳遍历里也是 REFRESH(80-WSL-BWB-2 #1 / #2)", () => {
  const SWP = "589";
  const PAINFUL_PUNISHMENT = { id1: 82597, id2: 103726, count: 1 };
  function swpRound(
    shape: "pair" | "refresh",
    boltsAt: number[],
    refreshedAt?: number,
  ) {
    const priest = makeUnit("priest", {
      name: "Priest",
      spec: CombatUnitSpec.Priest_Discipline,
      info: { talents: [PAINFUL_PUNISHMENT], pvpTalents: [] },
      damageOut: boltsAt.map((s) => ({
        spellId: "47666",
        destUnitId: "enemy-1",
        logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: at(s) },
      })),
      spellCastEvents: [
        makeSpellCastEvent(SWP, at(1), "enemy-1", "Target", "priest"),
        makeSpellCastEvent(SWP, at(9.8), "enemy-1", "Target", "priest"),
      ],
    } as unknown as Parameters<typeof makeUnit>[1]);
    const target = makeUnit("enemy-1", {
      name: "Target",
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          SWP,
          at(1),
          "priest",
          "enemy-1",
        ),
        ...(refreshedAt === undefined
          ? []
          : [
              makeAuraEvent(
                LogEvent.SPELL_AURA_REFRESH,
                SWP,
                at(refreshedAt),
                "priest",
                "enemy-1",
              ),
            ]),
        ...pairOr(shape, SWP, 10, "priest", "enemy-1"),
      ] as Rows,
    });
    const combat = {
      startTime: T0,
      endTime: at(120),
      units: { priest, "enemy-1": target },
    };
    return { priest, target, combat };
  }

  it("痛:重按之前落下的苦修不记到新的锚点上(9.5s 刷新、苦修 9.75s、施法 9.8s、配对 10s)", () => {
    const read = (shape: "pair" | "refresh") => {
      const { target, combat } = swpRound(shape, [9.75], 9.5);
      return spans(buildAuraIntervalsUncached(target, combat), SWP);
    };
    expect(read("pair")).toEqual(read("refresh"));
    // re-anchored at 10 s on base 16 s; the bolt before it is not this
    // copy's
    expect(read("pair")).toEqual([[1, 26]]);
  });

  it("痛:配对之前那个锚点的遍历停在配对处,之后的苦修不算它的(1s 与 10s 两个锚点、苦修 11s)", () => {
    const read = (shape: "pair" | "refresh") => {
      const { priest, target } = swpRound(shape, [11]);
      return buffFullDurationForCaster(SWP, priest, at(1), {
        onUnitId: target.id,
        onUnitAuras: target.auraEvents,
      });
    };
    expect(read("pair")).toBe(read("refresh"));
    expect(read("pair")).toBe(16);
  });

  it("灼甲:第二口吐息的余烬是一对施法支撑的重播行,照样算第二口(24s)", () => {
    const MELT = "441172";
    const CINDERS = "353759";
    const MELT_ARMOR = { id1: 94921, id2: 117518, count: 1 };
    const read = (shape: "pair" | "refresh") => {
      const evoker = makeUnit("evoker", {
        name: "Evoker",
        spec: CombatUnitSpec.Evoker_Devastation,
        info: { talents: [MELT_ARMOR], pvpTalents: [] },
        spellCastEvents: [
          makeSpellCastEvent(CINDERS, at(13.8), "enemy-1", "Target", "evoker"),
        ],
      } as unknown as Parameters<typeof makeUnit>[1]);
      const target = makeUnit("enemy-1", {
        name: "Target",
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            CINDERS,
            at(9.99),
            "evoker",
            "enemy-1",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            MELT,
            at(10),
            "evoker",
            "enemy-1",
          ),
          ...pairOr(shape, CINDERS, 14, "evoker", "enemy-1"),
        ] as Rows,
      });
      const combat = {
        startTime: T0,
        endTime: at(120),
        units: { evoker, "enemy-1": target },
      };
      return spans(buildAuraIntervalsUncached(target, combat), MELT);
    };
    expect(read("pair")).toEqual(read("refresh"));
    expect(read("pair")).toEqual([[10, 34]]);
  });

  it("黎明之光:别人身上施法支撑的一对重播行是那边的一份,无目标的神圣风暴不落在这份上(18s)", () => {
    const DAWNLIGHT = "431380";
    const CHARGE = "431522";
    const DIVINE_STORM = "53385";
    const ENDLESS_GLEAM = { id1: 109748, id2: 136006, count: 1 };
    const DAWNLIGHT_TALENT = { id1: 95099, id2: 117696, count: 1 };
    const NO_ID = "0000000000000000";
    const read = (shape: "pair" | "refresh") => {
      const pal = "paladin";
      const paladin = makeUnit(pal, {
        name: "Paladin",
        spec: CombatUnitSpec.Paladin_Retribution,
        info: { talents: [ENDLESS_GLEAM, DAWNLIGHT_TALENT], pvpTalents: [] },
        spellCastEvents: [
          makeSpellCastEvent(DAWNLIGHT, at(13.8), "enemy-2", "B", pal),
          makeSpellCastEvent(DIVINE_STORM, at(14), NO_ID, "Target", pal),
        ],
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED_DOSE,
            CHARGE,
            at(14),
            pal,
            pal,
          ),
        ],
      } as unknown as Parameters<typeof makeUnit>[1]);
      const a = makeUnit("enemy-1", {
        name: "A",
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            DAWNLIGHT,
            at(10),
            pal,
            "enemy-1",
          ),
        ] as Rows,
      });
      const b = makeUnit("enemy-2", {
        name: "B",
        auraEvents: pairOr(shape, DAWNLIGHT, 14, pal, "enemy-2"),
      });
      const combat = {
        startTime: T0,
        endTime: at(120),
        units: { [pal]: paladin, "enemy-1": a, "enemy-2": b },
      };
      return spans(buildAuraIntervalsUncached(a, combat), DAWNLIGHT);
    };
    expect(read("pair")).toEqual(read("refresh"));
    expect(read("pair")).toEqual([[10, 18]]);
  });

  it("同一毫秒先 REFRESH 再一对 REMOVED + APPLIED:锚在最后一行,之后的苦修照算(codex 85-tk-L8-T331-bwb2-1 #1)", () => {
    // re-press at 9.8 s; at 10 s the log writes REFRESH, then REMOVED +
    // APPLIED; a bolt at 11 s: 16 + 1.5 from 10 s
    const { target, combat } = swpRound("pair", [11]);
    target.auraEvents = [
      target.auraEvents[0]!,
      makeAuraEvent(
        LogEvent.SPELL_AURA_REFRESH,
        SWP,
        at(10),
        "priest",
        "enemy-1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        SWP,
        at(10),
        "priest",
        "enemy-1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        SWP,
        at(10),
        "priest",
        "enemy-1",
      ),
    ] as Rows;
    expect(spans(buildAuraIntervalsUncached(target, combat), SWP)).toEqual([
      [1, 27.5],
    ]);
  });

  it("没有施法支撑的一对照旧是重播:痛的遍历穿过它", () => {
    // no cast at 9.8 s: the pair stays a re-broadcast and the walk runs
    // from 1 s through it (a bolt at 11 s counts: 16 + 1.5)
    const { priest, target } = swpRound("pair", [11]);
    priest.spellCastEvents = priest.spellCastEvents.filter(
      (c) => c.logLine.timestamp !== at(9.8),
    );
    expect(
      buffFullDurationForCaster(SWP, priest, at(1), {
        onUnitId: target.id,
        onUnitAuras: target.auraEvents,
      }),
    ).toBe(17.5);
  });
});
