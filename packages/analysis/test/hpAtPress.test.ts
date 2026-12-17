import {
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "../src/utils/castRowLag";
import {
  annotateDefensiveTimings,
  extractMajorCooldowns,
  getUnitHpAtTimestamp,
  HP_SAMPLE_RADIUS_MS,
  hpAtPress,
  PRESS_EFFECT_LEAD_MS,
  PRESS_HP_LINE_TAGS,
} from "../src/utils/cooldowns";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

/**
 * Triage 2026-09-29, pair G7-P8 (hp-state F-R8 + enemy-def F-E11; user ruling
 * 2026-09-30, A21): HP on a press line is the HP at the press, just before
 * the press's own heal — the one signed exception to the whole-second grid.
 * The eval gate cannot re-derive it from text (the press ms is not rendered),
 * so this is the analysis-side guarantee.
 */

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const sample = (id: string, s: number, cur: number, max = 1000) => ({
  logLine: { timestamp: T0 + Math.round(s * 1000), parameters: [] },
  timestamp: T0 + Math.round(s * 1000),
  advancedActorId: id,
  advancedActorCurrentHp: cur,
  advancedActorMaxHp: max,
});
const heal = (spellId: string, srcUnitId: string, s: number) => ({
  spellId,
  srcUnitId,
  logLine: { timestamp: T0 + Math.round(s * 1000), parameters: [] },
});
/** `makeUnit` stamps every advanced action with the unit's id and has no
 * healIn override, so the two arrays are set on the built unit. */
const unit = (advancedActions: unknown[], healIn: unknown[] = []) => ({
  ...makeUnit("P"),
  advancedActions: advancedActions as never,
  healIn: healIn as never,
});
const LOH = "633";
const press = { spellId: LOH, srcUnitId: "P" };

describe("hpAtPress", () => {
  it("reads the last sample before the press's own heal, not the healed one (06bb9860 Lay on Hands)", () => {
    // SPELL_HEAL 18.487 (the healed sample, 89.2 %), SUCCESS 18.488; the last
    // sample before the effect is 18.464 = 32.2 %
    const u = unit(
      [
        sample("P", 18.464, 322),
        sample("P", 18.487, 892),
        sample("P", 18.6, 900),
      ],
      [heal(LOH, "P", 18.487)],
    );
    const pressMs = T0 + 18_488;
    expect(hpAtPress(u, pressMs, press)).toBe(32);
    // the nearest-sample reader the grid uses reads the press's own effect
    expect(getUnitHpAtTimestamp(u, pressMs)).toBe(89);
  });

  it("fact2: a HoT's first tick right after its own fresh APPLIED is the press's heal (0457a45e Frenzied Regeneration)", () => {
    const FR = "22842";
    const tick = {
      ...heal(FR, "P", 49.805),
      logLine: {
        timestamp: T0 + 49_805,
        parameters: [],
        event: LogEvent.SPELL_PERIODIC_HEAL,
      },
    };
    const applied = {
      spellId: FR,
      srcUnitId: "P",
      logLine: { timestamp: T0 + 49_804, event: LogEvent.SPELL_AURA_APPLIED },
    };
    const mk = (withApplied: boolean) => ({
      ...unit([sample("P", 49.7, 587), sample("P", 49.805, 620)], [tick]),
      auraEvents: (withApplied ? [applied] : []) as never,
    });
    expect(
      hpAtPress(mk(true), T0 + 49_806, { spellId: FR, srcUnitId: "P" }),
    ).toBe(59);
    // control: a tick of an earlier application is not this press
    expect(
      hpAtPress(mk(false), T0 + 49_806, { spellId: FR, srcUnitId: "P" }),
    ).toBe(62);
  });

  it("fact2-retest idx 6: the first tick rides its aura up to the aura-before-cast lag ahead of the cast row (Frenzied Regeneration 55 ms)", () => {
    const FR = "22842";
    const at = (ms: number, event: LogEvent) => ({
      timestamp: T0 + ms,
      parameters: [],
      event,
    });
    const tick = {
      ...heal(FR, "P", 31.49),
      logLine: at(31_490, LogEvent.SPELL_PERIODIC_HEAL),
    };
    const applied = {
      spellId: FR,
      srcUnitId: "P",
      logLine: at(31_490, LogEvent.SPELL_AURA_APPLIED),
    };
    const u = {
      ...unit([sample("P", 31.3, 337), sample("P", 31.49, 424)], [tick]),
      auraEvents: [applied] as never,
    };
    const fr = { spellId: FR, srcUnitId: "P" };
    // cast row 55 ms after the tick: the press read before its own heal
    expect(hpAtPress(u, T0 + 31_545, fr)).toBe(34);
    // past the lag the tick is no longer this press's
    expect(
      hpAtPress(u, T0 + 31_490 + AURA_BEFORE_CAST_ROW_MAX_MS + 1, fr),
    ).toBe(42);
  });

  it("fact2: a second charge refreshes the HoT — the REFRESH and its tick in the press's lead are the press's (7-2 1:56)", () => {
    const FR = "22842";
    const u = {
      ...unit(
        [sample("P", 57.5, 204), sample("P", 57.644, 243)],
        [
          {
            ...heal(FR, "P", 57.644),
            logLine: {
              timestamp: T0 + 57_644,
              parameters: [],
              event: LogEvent.SPELL_PERIODIC_HEAL,
            },
          },
        ],
      ),
      auraEvents: [
        {
          spellId: FR,
          srcUnitId: "P",
          logLine: {
            timestamp: T0 + 57_644,
            event: LogEvent.SPELL_AURA_REFRESH,
          },
        },
      ] as never,
    };
    expect(hpAtPress(u, T0 + 57_647, { spellId: FR, srcUnitId: "P" })).toBe(20);
  });

  it("fact2: a direct heal of the press's own name (Holy Prism 114165 heals as 114871)", () => {
    const u = unit(
      [sample("P", 21.9, 731), sample("P", 22.0, 800)],
      [heal("114871", "P", 22.0)],
    );
    expect(
      hpAtPress(u, T0 + 22_001, { spellId: "114165", srcUnitId: "P" }),
    ).toBe(73);
  });

  it("fact2 C10: the press's heal under its effect id (Dream Breath 355936 heals as 355941)", () => {
    const u = unit(
      [sample("P", 10.9, 860), sample("P", 11.0, 910)],
      [heal("355941", "P", 11.0)],
    );
    expect(
      hpAtPress(u, T0 + 11_001, { spellId: "355936", srcUnitId: "P" }),
    ).toBe(86);
  });

  describe("用户裁决 2026-10-23（fact4 D31）：按键那一毫秒、日志写在施法行之前的读数", () => {
    const at = (s: number, line: number, cur: number) => ({
      ...sample("P", s, cur),
      logLine: {
        timestamp: T0 + Math.round(s * 1000),
        lineIndex: line,
        parameters: [],
      },
    });
    const withCast = (u: ReturnType<typeof unit>, line: number) => ({
      ...u,
      spellCastEvents: [
        {
          spellId: SPIRIT_WALK,
          srcUnitId: "P",
          logLine: {
            event: "SPELL_CAST_SUCCESS",
            timestamp: T0 + 8_000,
            lineIndex: line,
            parameters: [],
          },
        },
      ] as never,
    });
    const SPIRIT_WALK = "58875";
    const sw = { spellId: SPIRIT_WALK, srcUnitId: "P" };

    it("没人治疗：同毫秒、写在施法行之前的读数就是按键 HP（4accb068 0:07.98：Shadow Word: Pain 一跳 94.9 %）", () => {
      const u = withCast(
        unit([at(7.27, 10, 960), at(8.0, 20, 949), at(8.0, 21, 949)]),
        21,
      );
      expect(hpAtPress(u, T0 + 8_000, sw)).toBe(95);
    });

    it("施法行自己和它之后的读数不算——施法行带着按键自己的代价（Dark Pact 100 % → 88 %）", () => {
      const u = withCast(
        unit([at(7.5, 10, 1000), at(8.0, 21, 880), at(8.0, 22, 870)]),
        21,
      );
      expect(hpAtPress(u, T0 + 8_000, sw)).toBe(100);
    });

    it("前置窗口里有按键者自己的治疗：仍取严格早于按键的样本", () => {
      const u = withCast(
        unit([at(7.27, 10, 960), at(8.0, 20, 949)], [heal("2061", "P", 7.99)]),
        21,
      );
      expect(hpAtPress(u, T0 + 8_000, sw)).toBe(96);
    });

    // 用户裁决 R217（2026-12-09，pipeline T617，GH #225 E18）：按键血量偏向
    // 更低的那个读数——前置窗口里只有别人的治疗时，按键那一毫秒、写在施法行
    // 之前的读数更低就取它，更高（可能已含同毫秒的治疗）不取
    describe("R217：前置窗口里只有别人的治疗", () => {
      it("同毫秒、施法行之前的读数更低：取它（1f7baf49 r0 1:11.586：Healing Surge 之后 62 %，同毫秒 Garrote 一跳 58 %）", () => {
        const u = withCast(
          unit(
            [at(7.951, 10, 620), at(8.0, 20, 580)],
            [heal("447415", "Q", 7.951)],
          ),
          21,
        );
        expect(hpAtPress(u, T0 + 8_000, sw)).toBe(58);
      });
      it("同毫秒、施法行之前的读数更高：不取（06865b18 r0 2:50.167：目标自己的 Crimson Vial 一跳 28 %，按键 24 %）", () => {
        const u = withCast(
          unit([at(7.9, 10, 240), at(8.0, 20, 280)], [healAt(8.0, 20)]),
          21,
        );
        expect(hpAtPress(u, T0 + 8_000, sw)).toBe(24);
      });
      it("别人的治疗写在同毫秒、施法行之前，它之后的读数更低：也取（R130 的后半句让位）", () => {
        const u = withCast(
          unit([at(7.95, 10, 780), at(8.0, 20, 760)], [healAt(8.0, 19)]),
          21,
        );
        expect(hpAtPress(u, T0 + 8_000, sw)).toBe(76);
      });
      it("同毫秒两条读数在数组里倒序：按行号取施法行之前最后一条，不取数组里先遇到的", () => {
        const u = withCast(
          unit(
            [at(7.95, 10, 820), at(8.0, 20, 850), at(8.0, 19, 400)],
            [heal("447415", "Q", 7.951)],
          ),
          25,
        );
        expect(hpAtPress(u, T0 + 8_000, sw)).toBe(82);
      });
      it("施法行和它之后的读数照旧不算", () => {
        const u = withCast(
          unit(
            [at(7.95, 10, 780), at(8.0, 21, 700), at(8.0, 22, 690)],
            [healAt(7.99, 15)],
          ),
          21,
        );
        expect(hpAtPress(u, T0 + 8_000, sw)).toBe(78);
      });
      it("读数没有行号（旧文档）：照旧", () => {
        const u = withCast(
          unit(
            [sample("P", 7.95, 780), sample("P", 8.0, 760)],
            [healAt(7.99, undefined)],
          ),
          21,
        );
        expect(hpAtPress(u, T0 + 8_000, sw)).toBe(78);
      });
      it("按到别人身上：按键者没治疗过目标，目标同毫秒、施法行之前更低的读数算", () => {
        const target = unit(
          [at(7.951, 10, 620), at(8.0, 20, 580)],
          [heal("447415", "Q", 7.951)],
        );
        const presser = {
          id: "E",
          spellCastEvents: [
            {
              spellId: "363916",
              srcUnitId: "E",
              logLine: {
                event: "SPELL_CAST_SUCCESS",
                timestamp: T0 + 8_000,
                lineIndex: 21,
                parameters: [],
              },
            },
          ] as never,
        };
        expect(
          hpAtPress(target, T0 + 8_000, {
            spellId: "363916",
            srcUnitId: "E",
            presser,
          }),
        ).toBe(58);
        // …按键者自己在前置窗口里治疗过目标：照旧
        const healed = {
          ...target,
          healIn: [heal("2061", "E", 7.96)] as never,
        };
        expect(
          hpAtPress(healed, T0 + 8_000, {
            spellId: "363916",
            srcUnitId: "E",
            presser,
          }),
        ).toBe(62);
      });
    });

    // 用户裁决 R130（pipeline T495，GH #258 C4，fdae7aac r1 1:29 Crimson
    // Vial：Rapid Fire 打到 76 %、施法行、同毫秒一个无关的 Rune 自疗 +284
    // ——印了 50 ms 前的 78 %）
    const healAt = (s: number, line: number | undefined) => ({
      spellId: "2061",
      srcUnitId: "Q",
      logLine: {
        timestamp: T0 + Math.round(s * 1000),
        ...(line === undefined ? {} : { lineIndex: line }),
        parameters: [],
      },
    });
    it("R130：同毫秒、写在施法行之后的治疗不否决施法行之前的读数（76 % 不是 78 %）", () => {
      const u = withCast(
        unit([at(7.95, 10, 780), at(8.0, 20, 760)], [healAt(8.0, 22)]),
        21,
      );
      expect(hpAtPress(u, T0 + 8_000, sw)).toBe(76);
    });
    it("R130：同毫秒、写在施法行之前的治疗照旧否决更高的读数；治疗没有行号也一样（更低的读数见 R217）", () => {
      const before = withCast(
        unit([at(7.95, 10, 780), at(8.0, 20, 800)], [healAt(8.0, 19)]),
        21,
      );
      expect(hpAtPress(before, T0 + 8_000, sw)).toBe(78);
      const noLine = withCast(
        unit([at(7.95, 10, 780), at(8.0, 20, 800)], [healAt(8.0, undefined)]),
        21,
      );
      expect(hpAtPress(noLine, T0 + 8_000, sw)).toBe(78);
    });

    it("样本没有行号（旧文档）：照旧取严格早于按键的样本", () => {
      const u = withCast(
        unit([sample("P", 7.27, 960), sample("P", 8.0, 949)]),
        21,
      );
      expect(hpAtPress(u, T0 + 8_000, sw)).toBe(96);
    });
  });

  it("T495（GH #257 第 1 类）：治疗之后同毫秒的按键光环行不把一次自己按下的治疗认成按键触发的（1b0cc43f r0 1:47 Healthstone → Crimson Vial，44 % 不是 26 %）", () => {
    const VIAL = "185311";
    const HS = "6262";
    const row = (ms: number, lineIndex: number, cur: number) => ({
      ...sample("P", 0, cur),
      timestamp: T0 + ms,
      logLine: { timestamp: T0 + ms, parameters: [], lineIndex },
    });
    const success = (spellId: string, ms: number, lineIndex: number) => ({
      spellId,
      srcUnitId: "P",
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: T0 + ms,
        parameters: [],
        lineIndex,
      },
    });
    const build = (healthstonePressed: boolean) => ({
      ...unit(
        [row(107_099, 56, 261), row(107_132, 59, 439), row(107_132, 60, 439)],
        [
          {
            spellId: HS,
            spellName: "Healthstone",
            srcUnitId: "P",
            logLine: {
              event: LogEvent.SPELL_HEAL,
              timestamp: T0 + 107_132,
              parameters: [],
              lineIndex: 59,
            },
          },
        ],
      ),
      auraEvents: [
        {
          spellId: VIAL,
          srcUnitId: "P",
          destUnitId: "P",
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 107_132,
            parameters: [],
            lineIndex: 61,
          },
        },
      ],
      spellCastEvents: [
        ...(healthstonePressed ? [success(HS, 107_132, 60)] : []),
        success(VIAL, 107_133, 62),
      ],
    });
    const vial = { spellId: VIAL, srcUnitId: "P" };
    // the Healthstone was pressed: its heal is its own, a heal in the lead —
    // the last sample before the vial's ms, 43.9 %
    expect(hpAtPress(build(true) as never, T0 + 107_133, vial)).toBe(44);
    // no press of it there: the aura row after it names it the vial's (fact4
    // D59), the sample before it stands
    expect(hpAtPress(build(false) as never, T0 + 107_133, vial)).toBe(26);
  });

  describe("T495 codex 85-tk-L6-T495-1：自己按出的治疗——按治疗者的施法行认、不认按键本身、不认伴随行", () => {
    const sampleAt = (
      id: string,
      ms: number,
      lineIndex: number,
      cur: number,
    ) => ({
      ...sample(id, 0, cur),
      timestamp: T0 + ms,
      logLine: { timestamp: T0 + ms, parameters: [], lineIndex },
    });
    const success = (
      spellId: string,
      src: string,
      dest: string,
      ms: number,
      lineIndex: number,
      spellName?: string,
    ) => ({
      spellId,
      ...(spellName ? { spellName } : {}),
      srcUnitId: src,
      destUnitId: dest,
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: T0 + ms,
        parameters: [],
        lineIndex,
      },
    });
    const healRow = (
      spellId: string,
      src: string,
      ms: number,
      lineIndex: number,
      spellName?: string,
    ) => ({
      spellId,
      ...(spellName ? { spellName } : {}),
      srcUnitId: src,
      logLine: {
        event: LogEvent.SPELL_HEAL,
        timestamp: T0 + ms,
        parameters: [],
        lineIndex,
      },
    });
    const applied = (
      spellId: string,
      src: string,
      dest: string,
      ms: number,
      lineIndex: number,
    ) => ({
      spellId,
      srcUnitId: src,
      destUnitId: dest,
      logLine: {
        event: LogEvent.SPELL_AURA_APPLIED,
        timestamp: T0 + ms,
        parameters: [],
        lineIndex,
      },
    });

    it("#1：Evangelism 带出的 Radiance 是伴随行，它的治疗就是 Evangelism 自己的（7e27f9aa r1 5:05，47 % 不是 50 %）", () => {
      const EVANGELISM = "472433";
      const RADIANCE = "194509";
      const u = {
        ...unit(
          [sampleAt("P", 304_800, 5, 470), sampleAt("P", 305_000, 11, 700)],
          [healRow(RADIANCE, "P", 305_000, 11)],
        ),
        auraEvents: [applied(EVANGELISM, "P", "P", 305_000, 13)],
        spellCastEvents: [
          success(RADIANCE, "P", "P", 305_000, 12),
          success(EVANGELISM, "P", "P", 305_001, 20),
        ],
      };
      expect(
        hpAtPress(u as never, T0 + 305_001, {
          spellId: EVANGELISM,
          srcUnitId: "P",
        }),
      ).toBe(47);
    });

    it("#2：给队友的按键，治疗者自己按的 Healing Wave 按治疗者的施法行认（ca7948a3 r6 1:06，87 % 不是 59 %）", () => {
      const RIPTIDE = "61295";
      const HW = "77472";
      const shaman = {
        ...makeUnit("S"),
        spellCastEvents: [
          success(HW, "S", "A", 66_124, 16),
          success(RIPTIDE, "S", "A", 66_126, 20),
        ],
      };
      const ally = {
        ...unit(
          [
            sampleAt("A", 66_000, 5, 590),
            sampleAt("A", 66_125, 17, 870),
            sampleAt("A", 66_125, 18, 980),
          ],
          [healRow(HW, "S", 66_125, 17), healRow(RIPTIDE, "S", 66_125, 18)],
        ),
        id: "A",
        auraEvents: [applied(RIPTIDE, "S", "A", 66_125, 19)],
        spellCastEvents: [],
      };
      expect(
        hpAtPress(ally as never, T0 + 66_126, {
          spellId: RIPTIDE,
          srcUnitId: "S",
          presser: shaman as never,
        }),
      ).toBe(87);
    });

    it("codex -1b #1：伴随行只对它跟着的那次按键豁免——Evangelism 的 Radiance 之后同毫秒的 Pain Suppression 读 Radiance 之后（构造，70 %）", () => {
      const EVANGELISM = "472433";
      const RADIANCE = "194509";
      const PS = "33206";
      const u = {
        ...unit(
          [sampleAt("P", 9_800, 5, 470), sampleAt("P", 10_000, 11, 700)],
          [healRow(RADIANCE, "P", 10_000, 11)],
        ),
        auraEvents: [applied(PS, "P", "P", 10_000, 14)],
        spellCastEvents: [
          success(RADIANCE, "P", "P", 10_000, 12),
          success(EVANGELISM, "P", "P", 10_000, 13),
          success(PS, "P", "P", 10_001, 20),
        ],
      };
      expect(
        hpAtPress(u as never, T0 + 10_001, { spellId: PS, srcUnitId: "P" }),
      ).toBe(70);
    });

    it("codex -1b #2：治疗者自己按的治疗之后、同毫秒的同源治疗跟着那次按键，不算这次按键的（fb198a1a r2 2:24 Leap of Faith，27 % 不是 36 %）", () => {
      const LEAP = "73325";
      const BENEDICTION = "1262763";
      const RIPPLE = "243241";
      const priest = {
        ...makeUnit("Pr"),
        spellCastEvents: [
          success(BENEDICTION, "Pr", "A", 144_709, 70),
          success(LEAP, "Pr", "A", 144_709, 72),
        ],
      };
      const ally = {
        ...unit(
          [
            sampleAt("A", 144_605, 38, 273),
            sampleAt("A", 144_709, 74, 358),
            sampleAt("A", 144_709, 77, 364),
          ],
          [
            healRow(BENEDICTION, "Pr", 144_709, 74),
            healRow(RIPPLE, "Pr", 144_709, 77),
          ],
        ),
        id: "A",
        auraEvents: [applied(LEAP, "Pr", "A", 144_709, 80)],
        spellCastEvents: [],
      };
      expect(
        hpAtPress(ally as never, T0 + 144_709, {
          spellId: LEAP,
          srcUnitId: "Pr",
          presser: priest as never,
        }),
      ).toBe(27);
    });

    it("#3：按键自己同名、未登记 id 的治疗不因按键自己的施法行被排除（构造）", () => {
      const DP = "19236";
      const u = {
        ...unit(
          [sampleAt("P", 9_800, 5, 400), sampleAt("P", 10_000, 10, 700)],
          [healRow("999999", "P", 10_000, 10, "Desperate Prayer")],
        ),
        auraEvents: [applied(DP, "P", "P", 10_000, 11)],
        spellCastEvents: [
          success(DP, "P", "P", 10_001, 12, "Desperate Prayer"),
        ],
      };
      expect(
        hpAtPress(u as never, T0 + 10_001, { spellId: DP, srcUnitId: "P" }),
      ).toBe(40);
    });
  });

  it("T495（用户裁决 R146）：按键那一毫秒、施法行之前、自己按出的治疗是切点——它之前写的读数算（73296efc r6 0:45，35 % 不是 24 %）", () => {
    const SOTF = "264735";
    const EXH = "109304";
    const row = (ms: number, lineIndex: number, cur: number) => ({
      ...sample("P", 0, cur),
      timestamp: T0 + ms,
      logLine: { timestamp: T0 + ms, parameters: [], lineIndex },
    });
    const success = (spellId: string, lineIndex: number) => ({
      spellId,
      srcUnitId: "P",
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: T0 + 45_000,
        parameters: [],
        lineIndex,
      },
    });
    const healRow = (spellId: string, src: string, lineIndex: number) => ({
      spellId,
      srcUnitId: src,
      logLine: {
        event: LogEvent.SPELL_HEAL,
        timestamp: T0 + 45_000,
        parameters: [],
        lineIndex,
      },
    });
    const build = (exhilarationPressed: boolean) => ({
      ...unit(
        [row(44_912, 43, 243), row(45_000, 69, 346), row(45_000, 70, 551)],
        [healRow("1", "Q", 69), healRow(EXH, "P", 70)],
      ),
      auraEvents: [
        {
          spellId: SOTF,
          srcUnitId: "P",
          destUnitId: "P",
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 45_000,
            parameters: [],
            lineIndex: 72,
          },
        },
      ],
      spellCastEvents: [
        ...(exhilarationPressed ? [success(EXH, 71)] : []),
        success(SOTF, 73),
      ],
    });
    const sotf = { spellId: SOTF, srcUnitId: "P" };
    // the hunter's own Exhilaration, pressed: its row is the cut — the
    // reading logged before it (after another's heal) is the press's HP
    expect(hpAtPress(build(true) as never, T0 + 45_000, sotf)).toBe(35);
  });

  it("T495（global2 裁决 a2）：按键自己有治疗时，它那一行才是切点（D14）——同一毫秒先按的自奶不再切（5490dd17 r6 0:43 Desperate Prayer → Healthstone，100 % 不是 81 %）", () => {
    const DP = "19236";
    const HS = "6262";
    const row = (ms: number, lineIndex: number, cur: number) => ({
      ...sample("P", 0, cur),
      timestamp: T0 + ms,
      logLine: { timestamp: T0 + ms, parameters: [], lineIndex },
    });
    const success = (spellId: string, lineIndex: number) => ({
      spellId,
      srcUnitId: "P",
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: T0 + 43_000,
        parameters: [],
        lineIndex,
      },
    });
    const healRow = (spellId: string, lineIndex: number) => ({
      spellId,
      srcUnitId: "P",
      logLine: {
        event: LogEvent.SPELL_HEAL,
        timestamp: T0 + 43_000,
        parameters: [],
        lineIndex,
      },
    });
    const u = {
      ...unit(
        [row(42_933, 68, 812), row(43_000, 81, 1000), row(43_000, 83, 1000)],
        [healRow(DP, 81), healRow(HS, 83)],
      ),
      spellCastEvents: [success(DP, 82), success(HS, 84)],
    };
    expect(
      hpAtPress(u as never, T0 + 43_000, { spellId: HS, srcUnitId: "P" }),
    ).toBe(100);
    // the Desperate Prayer itself: its own heal is the cut, as before
    expect(
      hpAtPress(u as never, T0 + 43_000, { spellId: DP, srcUnitId: "P" }),
    ).toBe(81);
  });

  it("T552（GH #268 F2）：光环行与它带的治疗领先施法行 74 ms，仍按光环行锚定，读治疗前（b7f63b92 2:38 Survival of the Fittest → Exhilaration）", () => {
    const SOTF = "264735";
    const EXH = "109304";
    const row = (s: number, lineIndex: number, cur: number) => ({
      ...sample("P", s, cur, 1_163_478),
      logLine: {
        timestamp: T0 + Math.round(s * 1000),
        parameters: [],
        lineIndex,
      },
    });
    // two earlier presses log aura + heal + cast in one ms (1:05, 2:26)
    const ACTS = [
      { aura: 65_000, cast: 65_000 },
      { aura: 146_000, cast: 146_000 },
      { aura: 158_144, cast: 158_218 },
    ];
    const u = {
      ...unit(
        // the heal's own row (line 91) carries the healed reading
        [row(158.143, 85, 836_967), row(158.144, 92, 994_036)],
        ACTS.map((a, i) => ({
          spellId: EXH,
          srcUnitId: "P",
          logLine: {
            timestamp: T0 + a.aura,
            parameters: [],
            lineIndex: 11 + 40 * i,
          },
        })),
      ),
      auraEvents: ACTS.map((a, i) => ({
        spellId: SOTF,
        srcUnitId: "P",
        destUnitId: "P",
        logLine: {
          event: LogEvent.SPELL_AURA_APPLIED,
          timestamp: T0 + a.aura,
          parameters: [],
          lineIndex: 10 + 40 * i,
        },
      })),
      spellCastEvents: ACTS.map((a, i) => ({
        spellId: SOTF,
        srcUnitId: "P",
        logLine: {
          event: LogEvent.SPELL_CAST_SUCCESS,
          timestamp: T0 + a.cast,
          parameters: [],
          lineIndex: 13 + 40 * i,
        },
      })),
    };
    const press = { spellId: SOTF, srcUnitId: "P" };
    // 836,967 / 1,163,478 = 71.9 %, not the post-heal 85 %
    expect(hpAtPress(u as never, T0 + 158_218, press)).toBe(72);
    // one activation alone is no rule: the heal stays (a coincidence)
    const alone = {
      ...u,
      healIn: [u.healIn[2]],
      auraEvents: [u.auraEvents[2]],
      spellCastEvents: [u.spellCastEvents[2]],
    };
    expect(hpAtPress(alone as never, T0 + 158_218, press)).toBe(85);
    // …nor when the heal is logged before the aura row in its ms: only the
    // aura row's lag lets it in, so only the rule names it (T552 check,
    // 718a8c44 r1 3:43: Fueled by Violence before Avatar's APPLIED)
    const h0 = alone.healIn[0] as { logLine: object };
    const before = {
      ...alone,
      healIn: [{ ...h0, logLine: { ...h0.logLine, lineIndex: 89 } }],
    };
    expect(hpAtPress(before as never, T0 + 158_218, press)).toBe(85);
  });

  it("区分独立意气风发和墙的触发治疗，花路只取开墙那跳（#271 C）", () => {
    const makeCase = (wall: string, heal: string, isFlower: boolean) => {
      const t = 60_000;
      const healAt = (offset: number, lineIndex: number) => ({
        spellId: heal,
        srcUnitId: "P",
        logLine: { timestamp: T0 + offset, lineIndex, event: LogEvent.SPELL_HEAL },
      });
      const activation = (offset: number, lineIndex: number, event: LogEvent) => ({
        spellId: wall,
        srcUnitId: "P",
        destUnitId: "P",
        logLine: { timestamp: T0 + offset, lineIndex, event },
      });
      const base = unit(
        [
          { ...sample("P", 59.7, 540, 1000), logLine: { timestamp: T0 + 59_700, lineIndex: 89 } },
          { ...sample("P", 60, 520, 1000), logLine: { timestamp: T0 + t, lineIndex: 90 } },
          { ...sample("P", 60, 550, 1000), logLine: { timestamp: T0 + t, lineIndex: 92 } },
        ],
        [healAt(10_000, 11), healAt(15_000, 30), healAt(t, 92)],
      );
      return {
        ...base,
        auraEvents: [10_000, t].map((offset, i) =>
          activation(offset, i === 0 ? 10 : 91, LogEvent.SPELL_AURA_APPLIED),
        ),
        spellCastEvents: [
          ...[10_000, t].map((offset, i) =>
            activation(offset + (isFlower ? 0 : 1), i === 0 ? 12 : 93, LogEvent.SPELL_CAST_SUCCESS),
          ),
          ...(isFlower ? [] : [{
            ...activation(15_000, 31, LogEvent.SPELL_CAST_SUCCESS),
            spellId: heal,
          }]),
        ],
      };
    };
    for (const [wall, heal, isFlower] of [
      ["264735", "109304", false],
      ["22812", "439902", true],
    ] as const) {
      const target = makeCase(wall, heal, isFlower);
      expect(
        hpAtPress(target as never, T0 + (isFlower ? 60_000 : 60_001), {
          spellId: wall,
          srcUnitId: "P",
        }),
      ).toBe(52);
    }
    const barkskin = makeCase("22812", "439902", true);
    const single = {
      ...barkskin,
      auraEvents: [barkskin.auraEvents[1]!],
      spellCastEvents: [barkskin.spellCastEvents[1]!],
    };
    const press = { spellId: "22812", srcUnitId: "P" };
    expect(hpAtPress(single as never, T0 + 60_000, press)).toBe(52);
    const ambiguous = {
      ...single,
      auraEvents: [],
    };
    expect(hpAtPress(ambiguous as never, T0 + 60_000, press)).toBe(54);
  });

  it("fact9 D18：按键光环行与它触发的治疗同毫秒、光环行在前，也认这次治疗（4e8cabf7 1:10 Survival of the Fittest → Exhilaration）", () => {
    const SOTF = "264735";
    const row = (s: number, lineIndex: number, cur: number) => ({
      ...sample("P", s, cur, 1_163_492),
      logLine: {
        timestamp: T0 + Math.round(s * 1000),
        parameters: [],
        lineIndex,
      },
    });
    const u = {
      ...unit(
        [row(70.0, 5, 889_854), row(70.95, 11, 1_028_077)],
        [
          {
            spellId: "109304",
            srcUnitId: "P",
            logLine: { timestamp: T0 + 70_950, parameters: [], lineIndex: 11 },
          },
          // the second press carries it too (2:14) — the pairing is the rule
          {
            spellId: "109304",
            srcUnitId: "P",
            logLine: { timestamp: T0 + 134_163, parameters: [], lineIndex: 51 },
          },
        ],
      ),
      auraEvents: [70_950, 134_163].map((ms, i) => ({
        spellId: SOTF,
        srcUnitId: "P",
        destUnitId: "P",
        logLine: {
          event: LogEvent.SPELL_AURA_APPLIED,
          timestamp: T0 + ms,
          parameters: [],
          lineIndex: 10 + 40 * i,
        },
      })),
      // the press's own cast rows, 1 ms after the heal at 1:10 (as logged)
      spellCastEvents: [70_951, 134_163].map((ms, i) => ({
        spellId: SOTF,
        srcUnitId: "P",
        logLine: {
          event: LogEvent.SPELL_CAST_SUCCESS,
          timestamp: T0 + ms,
          parameters: [],
          lineIndex: 13 + 40 * i,
        },
      })),
    };
    const press = { spellId: SOTF, srcUnitId: "P" };
    expect(hpAtPress(u as never, T0 + 70_951, press)).toBe(76); // 889,854 / 1,163,492 = 76.5 %, not the post-heal 88 %
    // an activation with no press row (a proc: Ascendance by Deeply Rooted
    // Elements carries Restorative Mists too — codex 20-F24-12, 3435d009 r3
    // 12.35 / 73.97) still carries the heal: the pressed 1:10 keeps 76 %. A
    // talent COPY is told apart by the press of the heal's own spell
    // (`healPressed` below, codex 20-F24-11 #1)
    const procAt214 = {
      ...u,
      spellCastEvents: [u.spellCastEvents[0]],
    };
    expect(hpAtPress(procAt214 as never, T0 + 70_951, press)).toBe(76);
    // …nor a heal whose own spell was pressed there (an Exhilaration press
    // whose heal is its own, beside a Survival of the Fittest press)
    const healPressed = {
      ...u,
      spellCastEvents: [
        ...u.spellCastEvents,
        {
          spellId: "109304",
          srcUnitId: "P",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: T0 + 70_950,
            parameters: [],
            lineIndex: 12,
          },
        },
      ],
    };
    expect(hpAtPress(healPressed as never, T0 + 70_951, press)).toBe(88);
    // one coincidence is no rule (codex 20-F24-09 #1: a Nature's Guardian
    // proc in an Astral Shift's ms): with the 2:14 heal gone the 1:10 heal
    // is not the press's, and the cut stays at the cast row
    const once = { ...u, healIn: [u.healIn[0]] };
    expect(hpAtPress(once as never, T0 + 70_951, press)).toBe(88);
  });
  it("T286：触发的治疗比按键光环行早 1 毫秒（不同毫秒），按规律成对时也认（dac75479 r5 0:13 Enraged Regeneration → Invigorating Fury，81 % 不是 91 %）", () => {
    const ER = "184364";
    const IF = "385174";
    const row = (ms: number, lineIndex: number, cur: number) => ({
      ...sample("P", ms / 1000, cur, 1_269_820),
      logLine: { timestamp: T0 + ms, parameters: [], lineIndex },
    });
    // as logged at 0:13: Lifebloom tick .595 (1,028,016), Invigorating Fury
    // .623 (1,157,157), the 184364 APPLIED .624, the cast row .625; the same
    // pairing at 2:17 (heal .283, aura .284, cast .285)
    const presses = [
      { heal: 13_623, aura: 13_624, cast: 13_625, line: 10 },
      { heal: 137_283, aura: 137_284, cast: 137_285, line: 50 },
    ];
    const u = {
      ...unit(
        [
          row(13_595, 8, 1_028_016),
          row(13_623, 10, 1_157_157),
          row(137_200, 48, 1_168_234),
          row(137_283, 50, 1_257_122),
        ],
        presses.map((p) => ({
          spellId: IF,
          srcUnitId: "P",
          logLine: {
            event: "SPELL_HEAL",
            timestamp: T0 + p.heal,
            parameters: [],
            lineIndex: p.line,
          },
        })),
      ),
      auraEvents: presses.map((p) => ({
        spellId: ER,
        srcUnitId: "P",
        destUnitId: "P",
        logLine: {
          event: LogEvent.SPELL_AURA_APPLIED,
          timestamp: T0 + p.aura,
          parameters: [],
          lineIndex: p.line + 1,
        },
      })),
      spellCastEvents: presses.map((p) => ({
        spellId: ER,
        srcUnitId: "P",
        logLine: {
          event: LogEvent.SPELL_CAST_SUCCESS,
          timestamp: T0 + p.cast,
          parameters: [],
          lineIndex: p.line + 2,
        },
      })),
    };
    const press = { spellId: ER, srcUnitId: "P" };
    expect(hpAtPress(u as never, T0 + 13_625, press)).toBe(81);
    expect(hpAtPress(u as never, T0 + 137_285, press)).toBe(92);
    // the same two presses with a heal the table does not know: the log's
    // pairing, two activations, carries it (codex 85-tk-L1-T286-1b #2 — the
    // later-ms aura row's own path, not the table's)
    const unknownHeal = (hs: unknown) =>
      (hs as Array<Record<string, unknown>>).map((h) => ({
        ...h,
        spellId: "999001",
      }));
    const unlisted = { ...u, healIn: unknownHeal(u.healIn) };
    expect(hpAtPress(unlisted as never, T0 + 13_625, press)).toBe(81);
    expect(hpAtPress(unlisted as never, T0 + 137_285, press)).toBe(92);
    // one press in the round: Invigorating Fury is Enraged Regeneration's
    // known heal (`PRESS_TRIGGERED_HEAL_IDS`; codex 85-tk-L1-T286-1 #2,
    // dac75479 r2 0:36), so it is cut there too…
    const once = {
      ...u,
      healIn: [u.healIn[0]],
      auraEvents: [u.auraEvents[0]],
      spellCastEvents: [u.spellCastEvents[0]],
    };
    expect(hpAtPress(once as never, T0 + 13_625, press)).toBe(81);
    // …while a heal the table does not know is one coincidence, no rule: the
    // cut stays at the cast row, as before
    const onceUnknown = { ...once, healIn: unknownHeal(once.healIn) };
    expect(hpAtPress(onceUnknown as never, T0 + 13_625, press)).toBe(91);
    // an aura row past the cast row is not this pairing's
    const auraLate = {
      ...u,
      auraEvents: u.auraEvents.map((a) => ({
        ...a,
        logLine: { ...a.logLine, timestamp: a.logLine.timestamp + 5 },
      })),
    };
    expect(
      hpAtPress(
        {
          ...auraLate,
          healIn: unknownHeal(auraLate.healIn),
        } as never,
        T0 + 13_625,
        press,
      ),
    ).toBe(91);
  });
  it("T286 审查 1b：同一次按键的光环重播（REMOVED + APPLIED 隔 1 毫秒）不算第二次激活（352b7bd2 r5 0:18 Ancient of Lore，56 % 不是 46 %）", () => {
    const AOL = "473909";
    const REGROWTH = "8936";
    const row = (ms: number, lineIndex: number, cur: number) => ({
      ...sample("P", ms / 1000, cur, 1_000_000),
      logLine: { timestamp: T0 + ms, parameters: [], lineIndex },
    });
    const aura = (event: LogEvent, ms: number, lineIndex: number) => ({
      spellId: AOL,
      srcUnitId: "P",
      destUnitId: "P",
      logLine: { event, timestamp: T0 + ms, parameters: [], lineIndex },
    });
    // a Regrowth lands 1 ms before the form's aura row, and again 1 ms
    // before the game re-announces the same form 6.6 s later
    const heal = (ms: number, lineIndex: number) => ({
      spellId: REGROWTH,
      srcUnitId: "P",
      logLine: {
        event: "SPELL_HEAL",
        timestamp: T0 + ms,
        parameters: [],
        lineIndex,
      },
    });
    const u = {
      ...unit(
        [
          row(18_000, 1, 460_000),
          row(18_353, 3, 560_000),
          row(24_936, 9, 600_000),
        ],
        [heal(18_353, 3), heal(24_936, 9)],
      ),
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 18_354, 4),
        aura(LogEvent.SPELL_AURA_REMOVED, 24_936, 10),
        aura(LogEvent.SPELL_AURA_APPLIED, 24_937, 11),
      ],
      spellCastEvents: [],
    };
    const press = { spellId: AOL, srcUnitId: "P" };
    expect(hpAtPress(u as never, T0 + 18_354, press)).toBe(56);
    // two real activations (the second one opened by its own cast row) are
    // the rule, and the Regrowth would be read as the form's
    const twice = {
      ...u,
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 18_354, 4),
        aura(LogEvent.SPELL_AURA_REMOVED, 20_000, 6),
        aura(LogEvent.SPELL_AURA_APPLIED, 24_937, 11),
      ],
    };
    expect(hpAtPress(twice as never, T0 + 18_354, press)).toBe(46);
    // codex 85-tk-L1-T286-1c #2: a run whose APPLIED is unlogged starts at
    // its first REFRESH, and the next REFRESH continues it
    const refreshOnly = {
      ...u,
      auraEvents: [
        aura(LogEvent.SPELL_AURA_REFRESH, 18_354, 4),
        aura(LogEvent.SPELL_AURA_REFRESH, 24_937, 11),
      ],
    };
    expect(hpAtPress(refreshOnly as never, T0 + 18_354, press)).toBe(56);
  });

  it("T286 审查 1c：另一个施法 id 按出的同一光环刷新是第二次激活（8c449c7d r3 Reversion 366155 刷新回响 367364）", () => {
    const ECHO_REVERSION = "367364";
    const REVERSION = "366155";
    // a heal no table knows: only the log's pairing can carry it
    const GOLDEN_HOUR = "999001";
    const row = (ms: number, lineIndex: number, cur: number) => ({
      ...sample("P", ms / 1000, cur, 1_000_000),
      logLine: { timestamp: T0 + ms, parameters: [], lineIndex },
    });
    const aura = (event: LogEvent, ms: number, lineIndex: number) => ({
      spellId: ECHO_REVERSION,
      srcUnitId: "P",
      destUnitId: "P",
      logLine: { event, timestamp: T0 + ms, parameters: [], lineIndex },
    });
    const heal = (ms: number, lineIndex: number) => ({
      spellId: GOLDEN_HOUR,
      srcUnitId: "P",
      logLine: {
        event: "SPELL_HEAL",
        timestamp: T0 + ms,
        parameters: [],
        lineIndex,
      },
    });
    const u = {
      ...unit(
        [
          row(20_000, 1, 440_000),
          row(20_065, 3, 540_000),
          row(27_895, 9, 600_000),
        ],
        [heal(20_065, 3), heal(27_895, 9)],
      ),
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 20_066, 4),
        aura(LogEvent.SPELL_AURA_REFRESH, 27_896, 11),
      ],
      spellCastEvents: [
        {
          spellId: REVERSION,
          srcUnitId: "P",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: T0 + 27_895,
            parameters: [],
            lineIndex: 8,
          },
        },
      ],
    };
    const press = { spellId: ECHO_REVERSION, srcUnitId: "P" };
    // two activations carry the heal: the reading is before it
    expect(hpAtPress(u as never, T0 + 20_066, press)).toBe(44);
    // …one activation does not: the heal 1 ms before the aura row is
    // nobody's, and the press reads after it
    const once = { ...u, healIn: [heal(20_065, 3)] };
    expect(hpAtPress(once as never, T0 + 20_066, press)).toBe(54);
    const success = (spellId: string, ms: number, lineIndex: number) => ({
      spellId,
      srcUnitId: "P",
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: T0 + ms,
        parameters: [],
        lineIndex,
      },
    });
    // codex 85-tk-L1-T286-1d #1 (2e512b3e r0): a third heal led by a later
    // Reversion cast row is that press's — it does not veto the pairing
    const third = {
      ...u,
      healIn: [...u.healIn, heal(40_000, 20)],
      spellCastEvents: [...u.spellCastEvents, success(REVERSION, 40_001, 21)],
    };
    expect(hpAtPress(third as never, T0 + 20_066, press)).toBe(44);
    // 1d #3: a second press 1 s after the first, each before its own
    // REFRESH and heal, is a second activation
    const charges = {
      ...u,
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 20_066, 4),
        aura(LogEvent.SPELL_AURA_REFRESH, 21_066, 11),
      ],
      healIn: [heal(20_065, 3), heal(21_065, 9)],
      spellCastEvents: [success(REVERSION, 21_064, 8)],
    };
    expect(hpAtPress(charges as never, T0 + 20_066, press)).toBe(44);
    // 1d #2 (2202981c r1): a heal whose own spell was pressed there under
    // another id of its name is that press's, no activation of ours
    const named = {
      ...u,
      healIn: [heal(20_065, 3), heal(27_895, 9)].map((x) => ({
        ...x,
        spellName: "Golden Hour",
      })),
      spellCastEvents: [
        ...u.spellCastEvents,
        { ...success("999002", 20_066, 5), spellName: "Golden Hour" },
      ],
    };
    expect(hpAtPress(named as never, T0 + 20_066, press)).toBe(54);
  });
  it("T286 审查：同一次激活的多条治疗只算一次，不能凭一次触发成「规律」（edbc1d19 r2 0:19 Blood Draw ×4 + Anti-Magic Shell，28 % 不是 30 %）", () => {
    const AMS = "410358";
    const BD = "374606";
    const row = (ms: number, lineIndex: number, cur: number) => ({
      ...sample("P", ms / 1000, cur, 1_000_000),
      logLine: { timestamp: T0 + ms, parameters: [], lineIndex },
    });
    // Blood Draw's four self-heals at .254, the strike at .263 (28 %), the
    // shell's APPLIED at .262 (before the strike) and its cast row at .287
    const heals = [0, 1, 2, 3].map((i) => ({
      spellId: BD,
      srcUnitId: "P",
      logLine: {
        event: "SPELL_HEAL",
        timestamp: T0 + 19_254,
        parameters: [],
        lineIndex: 10 + i,
      },
    }));
    const u = {
      ...unit(
        [
          row(19_200, 8, 250_000),
          row(19_254, 13, 300_000),
          row(19_263, 16, 280_000),
        ],
        heals,
      ),
      auraEvents: [
        {
          spellId: AMS,
          srcUnitId: "P",
          destUnitId: "P",
          logLine: {
            event: LogEvent.SPELL_AURA_APPLIED,
            timestamp: T0 + 19_262,
            parameters: [],
            lineIndex: 15,
          },
        },
      ],
      spellCastEvents: [
        {
          spellId: AMS,
          srcUnitId: "P",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: T0 + 19_287,
            parameters: [],
            lineIndex: 18,
          },
        },
      ],
    };
    const press = { spellId: AMS, srcUnitId: "P" };
    expect(hpAtPress(u as never, T0 + 19_287, press)).toBe(28);
  });
  it("without an own heal: the last sample strictly before the press", () => {
    const u = unit([
      sample("P", 10.0, 500),
      sample("P", 10.9, 80),
      sample("P", 11.0, 700), // logged in the press millisecond
    ]);
    expect(hpAtPress(u, T0 + 11_000, press)).toBe(8);
  });

  it("another spell's heal, another caster's heal, or one outside the lead does not move the cut", () => {
    const base = [sample("P", 10.0, 500), sample("P", 10.97, 950)];
    const at = T0 + 11_000;
    const withHeal = (h: unknown) => hpAtPress(unit(base, [h]), at, press);
    expect(withHeal(heal("2061", "P", 10.97))).toBe(95);
    expect(withHeal(heal(LOH, "Q", 10.97))).toBe(95);
    expect(
      withHeal(heal(LOH, "P", 11 - PRESS_EFFECT_LEAD_MS / 1000 - 0.01)),
    ).toBe(95);
    // the press's own heal: the sample logged with it is skipped
    expect(withHeal(heal(LOH, "P", 10.97))).toBe(50);
  });

  it("a periodic tick of an earlier application of the same spell does not move the cut", () => {
    // a HoT tick 30 ms before a refresh raises 40 % → 60 %; the refresh's own
    // heal is not logged in the lead here, so the press reads the last sample
    const tick = {
      ...heal(LOH, "P", 9.97),
      logLine: {
        event: LogEvent.SPELL_PERIODIC_HEAL,
        timestamp: T0 + 9_970,
        parameters: [],
      },
    };
    const u = unit([sample("P", 9.0, 400), sample("P", 9.97, 600)], [tick]);
    expect(hpAtPress(u, T0 + 10_000, press)).toBe(60);
  });

  it("freshness is measured from the press, not from the heal cut", () => {
    // press 10.000, its heal 9.950, last pre-heal sample 6.975 = 3,025 ms
    // before the press — older than the radius
    const u = unit([sample("P", 6.975, 300)], [heal(LOH, "P", 9.95)]);
    expect(hpAtPress(u, T0 + 10_000, press)).toBeNull();
  });

  it("skips samples of other actors, clamps to 0–100, and is bounded by the HP sampling radius", () => {
    const u = unit([sample("P", 5.0, 1200), sample("other", 5.5, 10)]);
    expect(hpAtPress(u, T0 + 6_000, press)).toBe(100);
    expect(
      hpAtPress(u, T0 + 5_000 + HP_SAMPLE_RADIUS_MS + 600, press),
    ).toBeNull();
    expect(hpAtPress(unit([]), T0 + 6_000, press)).toBeNull();
  });
});

describe("PRESS_HP_LINE_TAGS", () => {
  it("is the one list of press-line tags the gate exempts", () => {
    expect([...PRESS_HP_LINE_TAGS]).toEqual([
      "[YOU] [CD]",
      "[YOU] [CC]",
      "[YOU] [PROC]",
      "[YOU] [CAST]",
      "[ENEMY DEF]",
      "[ENEMY TRINKET]",
    ]);
  });
});

// A21 extension (user ruling 2026-10-01, RULINGS P-R8b): the ledger's
// `cast.targetHpPct` — the [UNNECESSARY] threshold and the
// questionable-external facts read it — is the same press reading.
describe("cast.targetHpPct is the target's HP at the press (A21 extension)", () => {
  const PAIN_SUPPRESSION = "33206";
  const ledgerCast = (targetSamples: unknown[]) => {
    const target = {
      ...makeUnit("mate"),
      name: "Mate-R",
      advancedActions: targetSamples as never,
    };
    const priest = makeUnit("priest", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Discipline,
      spellCastEvents: [
        makeSpellCastEvent(
          PAIN_SUPPRESSION,
          T0 + 20_400,
          "mate",
          "Mate-R",
          "priest",
        ),
      ] as never,
    });
    const combat = {
      startTime: T0,
      endTime: T0 + 120_000,
      units: { priest, mate: target },
    } as never;
    return extractMajorCooldowns(priest, combat).find(
      (c) => c.spellId === PAIN_SUPPRESSION,
    )!.casts[0]!;
  };

  it("a target dropping inside the second: the press reading, not the grid's", () => {
    // 20.0 s 92 % (what the 0:20 [STATE] tick prints), 20.35 s 61 % — the
    // last reading before the 20.4 s press
    const cast = ledgerCast([
      sample("mate", 19.9, 920),
      sample("mate", 20.0, 920),
      sample("mate", 20.35, 610),
      sample("mate", 20.8, 580),
    ]);
    expect(cast.targetHpPct).toBe(61);
  });

  it("no reading near the press → undefined (the readers print n/a and do not accuse)", () => {
    expect(ledgerCast([sample("mate", 5, 900)]).targetHpPct).toBeUndefined();
  });

  // the accusation layer reads that field: the [UNNECESSARY] tier flips with
  // the press reading, not with what the [STATE] tick of the second shows
  const timingOf = (targetSamples: unknown[]) => {
    const target = {
      ...makeUnit("mate"),
      name: "Mate-R",
      advancedActions: targetSamples as never,
    };
    const priest = makeUnit("priest", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Discipline,
      spellCastEvents: [
        makeSpellCastEvent(
          PAIN_SUPPRESSION,
          T0 + 20_400,
          "mate",
          "Mate-R",
          "priest",
        ),
      ] as never,
    });
    const combat = {
      startTime: T0,
      endTime: T0 + 120_000,
      units: { priest, mate: target },
    } as never;
    const cds = annotateDefensiveTimings(
      extractMajorCooldowns(priest, combat),
      priest,
      combat,
      { players: [], alignedBurstWindows: [] } as never,
    );
    return cds.find((c) => c.spellId === PAIN_SUPPRESSION)!.casts[0]!;
  };

  it("grid 92 % but 78 % at the press → not [UNNECESSARY] (threshold 80)", () => {
    const cast = timingOf([
      sample("mate", 20.0, 920),
      sample("mate", 20.35, 780),
    ]);
    expect(cast.targetHpPct).toBe(78);
    expect(cast.timingLabel).not.toBe("Unnecessary");
  });

  it("92 % at the press and no pressure → [UNNECESSARY], and the note prints that number", () => {
    const cast = timingOf([
      sample("mate", 20.0, 950),
      sample("mate", 20.35, 920),
    ]);
    expect(cast.timingLabel).toBe("Unnecessary");
    expect(cast.timingContext).toContain("at 92% HP");
  });
});

describe("hpAtPress — fact8 D14: the press's own heal is the cut", () => {
  const row = (t: number, line: number, event = LogEvent.SPELL_HEAL) => ({
    timestamp: T0 + t,
    parameters: [],
    event,
    lineIndex: line,
  });
  const DP = "19236";
  it("a reading of the press's ms before its own heal stands, past another heal in the lead", () => {
    const hp = (t: number, cur: number, line: number) => ({
      ...sample("P", t, cur),
      logLine: {
        ...sample("P", t, cur).logLine,
        lineIndex: line,
      },
    });
    const u = {
      ...unit(
        [
          hp(74.351, 605, 11361),
          hp(74.363, 667, 11366),
          hp(74.363, 553, 11368),
          hp(74.363, 850, 11370),
        ],
        [
          { ...heal("999", "P", 74.363), logLine: row(74_363, 11366) },
          // a proc in the press's ms, its aura row logged after it: no trigger
          { ...heal(DP, "P", 74.363), logLine: row(74_363, 11370) },
        ],
      ),
      auraEvents: [
        {
          spellId: DP,
          srcUnitId: "P",
          logLine: row(74_363, 11369, LogEvent.SPELL_AURA_APPLIED),
        },
      ] as never,
    };
    expect(hpAtPress(u, T0 + 74_363, { spellId: DP, srcUnitId: "P" })).toBe(55);
  });
  // 195-1 1:12: Frenzied Regeneration's first tick rides a same-ms burst of the
  // druid's other heals; the rows before the tick read 91 % for a 67 % press
  it("a first tick is no line to cut at: the sample before its ms", () => {
    const FR = "22842";
    const hp = (t: number, cur: number, line: number) => ({
      ...sample("P", t, cur),
      logLine: { ...sample("P", t, cur).logLine, lineIndex: line },
    });
    const u = {
      ...unit(
        [hp(71.9, 670, 4060), hp(72.0, 870, 4063), hp(72.0, 911, 4065)],
        [
          { ...heal("999", "P", 72.0), logLine: row(72_000, 4063) },
          {
            ...heal(FR, "P", 72.0),
            logLine: row(72_000, 4066, LogEvent.SPELL_PERIODIC_HEAL),
          },
        ],
      ),
      auraEvents: [
        {
          spellId: FR,
          srcUnitId: "P",
          logLine: row(72_000, 4062, LogEvent.SPELL_AURA_APPLIED),
        },
      ] as never,
    };
    expect(hpAtPress(u, T0 + 72_002, { spellId: FR, srcUnitId: "P" })).toBe(67);
  });
});

// T189 (fact14 D12, 65145d1c r0 1:51): Peaceweaver 353319 is put up by a
// Restoral press. Restoral's heal on the monk is logged 1 ms before its cast
// row and before the aura; asked with the aura alone, the line read the
// healed 100 % for a 94 % press.
describe("hpAtPress — T189: the press is a cast of another spell than the aura", () => {
  const PEACEWEAVER = "353319";
  const RESTORAL = "388615";
  const row = (t: number, line: number, event = LogEvent.SPELL_HEAL) => ({
    timestamp: T0 + t,
    parameters: [],
    event,
    lineIndex: line,
  });
  const hp = (id: string, t: number, cur: number, line: number) => ({
    ...sample(id, t, cur),
    logLine: { ...sample(id, t, cur).logLine, lineIndex: line },
  });
  const carrier = (id: string) => ({
    ...unit(
      [hp(id, 110.9, 937, 19855), hp(id, 110.983, 1000, 19866)],
      [{ ...heal(RESTORAL, "monk", 110.983), logLine: row(110_983, 19866) }],
    ),
    id,
    auraEvents: [
      {
        spellId: PEACEWEAVER,
        srcUnitId: "monk",
        logLine: row(110_984, 19872, LogEvent.SPELL_AURA_APPLIED),
      },
    ] as never,
  });
  it("the trigger's own heal before the cast row is the press's heal — on the presser", () => {
    expect(
      hpAtPress(carrier("monk"), T0 + 110_984, {
        spellId: PEACEWEAVER,
        srcUnitId: "monk",
        pressSpellId: RESTORAL,
      }),
    ).toBe(94);
  });
  it("…and on a carrier the monk's press covered", () => {
    expect(
      hpAtPress(carrier("ally"), T0 + 110_984, {
        spellId: PEACEWEAVER,
        srcUnitId: "monk",
        pressSpellId: RESTORAL,
      }),
    ).toBe(94);
  });
  it("control: asked with the aura alone, the healed reading stands", () => {
    expect(
      hpAtPress(carrier("monk"), T0 + 110_984, {
        spellId: PEACEWEAVER,
        srcUnitId: "monk",
      }),
    ).toBe(100);
  });
  // codex 85-tk-L1-T189-1 #1 (517810f2 r6 0:42): a Garrote tick leaves the
  // carrier at 85 % in the ms of the monk's Restoral, logged before its cast
  // row; the heal lands 1 ms later
  it("a carrier's reading of the press's ms logged before the presser's cast row counts", () => {
    const u = {
      ...unit(
        [
          hp("ally", 42.0, 870, 2900),
          hp("ally", 42.258, 850, 2966),
          hp("ally", 42.259, 1000, 2980),
        ],
        [{ ...heal(RESTORAL, "monk", 42.259), logLine: row(42_259, 2980) }],
      ),
      id: "ally",
    };
    const cast = {
      spellId: PEACEWEAVER,
      srcUnitId: "monk",
      pressSpellId: RESTORAL,
    };
    expect(hpAtPress(u, T0 + 42_258, { ...cast, pressLineIndex: 2977 })).toBe(
      85,
    );
    // a reading logged after the cast row carries the press: not counted
    expect(hpAtPress(u, T0 + 42_258, { ...cast, pressLineIndex: 2960 })).toBe(
      87,
    );
    expect(hpAtPress(u, T0 + 42_258, cast)).toBe(87);
  });
  // codex 85-tk-L1-T189-1 #2: the monk's Vivify just before the aura row is
  // not the press's heal
  it("another heal of the presser's before the aura row is no trigger guess on a carrier", () => {
    const u = {
      ...unit(
        [
          hp("ally", 110.9, 600, 100),
          hp("ally", 110.983, 700, 110),
          hp("ally", 110.985, 1000, 120),
        ],
        [
          { ...heal("116670", "monk", 110.983), logLine: row(110_983, 110) },
          { ...heal(RESTORAL, "monk", 110.985), logLine: row(110_985, 120) },
        ],
      ),
      id: "ally",
      auraEvents: [
        {
          spellId: PEACEWEAVER,
          srcUnitId: "monk",
          logLine: row(110_983, 111, LogEvent.SPELL_AURA_APPLIED),
        },
      ] as never,
    };
    expect(
      hpAtPress(u, T0 + 110_984, {
        spellId: PEACEWEAVER,
        srcUnitId: "monk",
        pressSpellId: RESTORAL,
        pressLineIndex: 115,
      }),
    ).toBe(70);
  });
  it("another unit's heal of the press's spell is not this press", () => {
    const u = carrier("ally");
    const other = {
      ...heal(RESTORAL, "other", 110.983),
      logLine: row(110_983, 19866),
    };
    expect(
      hpAtPress({ ...u, healIn: [other] as never }, T0 + 110_984, {
        spellId: PEACEWEAVER,
        srcUnitId: "monk",
        pressSpellId: RESTORAL,
      }),
    ).toBe(100);
  });
});

// GH #225 B4 (pipeline T375, 3c8cd2a3 r0 2:36.072): an enemy priest's Leap
// of Faith onto a druid. A Devour reading of the druid's 8.5 % is logged in
// the press's ms before the priest's cast row; the line read the 15 % of an
// earlier sample, because the same-ms rule (fact4 D31) found a press row only
// on a self-press.
describe("hpAtPress — a press onto another unit finds its row on the presser", () => {
  const LEAP = "73325";
  const hp = (t: number, cur: number, line: number) => ({
    ...sample("druid", t, cur),
    logLine: { ...sample("druid", t, cur).logLine, lineIndex: line },
  });
  const target = {
    ...unit([hp(135.9, 150, 15095), hp(136.072, 85, 15100)]),
    id: "druid",
  };
  const priest = {
    id: "priest",
    spellCastEvents: [
      {
        ...makeSpellCastEvent(LEAP, T0 + 136_072, "druid"),
        logLine: {
          event: LogEvent.SPELL_CAST_SUCCESS,
          timestamp: T0 + 136_072,
          parameters: [],
          lineIndex: 15101,
        },
      },
    ] as never,
  };
  const cast = { spellId: LEAP, srcUnitId: "priest" };
  it("the target's reading logged before the presser's cast row is the HP at the press", () => {
    expect(hpAtPress(target, T0 + 136_072, { ...cast, presser: priest })).toBe(
      9,
    );
  });
  it("without the presser, or with another unit as presser, the older sample stands", () => {
    expect(hpAtPress(target, T0 + 136_072, cast)).toBe(15);
    expect(
      hpAtPress(target, T0 + 136_072, {
        ...cast,
        presser: { ...priest, id: "someone-else" },
      }),
    ).toBe(15);
  });
  it("a reading logged after the cast row carries the press: not counted", () => {
    const late = {
      ...unit([hp(135.9, 150, 15095), hp(136.072, 85, 15102)]),
      id: "druid",
    };
    expect(hpAtPress(late, T0 + 136_072, { ...cast, presser: priest })).toBe(
      15,
    );
  });
});
