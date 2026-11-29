/**
 * Pipeline T373 (GH #225 comment D, Fable deep audit 2026-11-28): a
 * SPELL_CAST_FAILED of the spell later than the bar can have run is a later,
 * separate press — not the bar's refusal. Shape of 2c47e3d5: a Polymorph bar
 * begun 112.48 s, Counterspell pressed 0.70 s in, no end row, a line-of-sight
 * refusal 2.0 s in, the next Polymorph bar 3.09 s in; the round's completed
 * Polymorph bars took 1.37 / 1.39 s and DB2 gives 1.7 s. The reader called
 * the bar `refused` by that row.
 */
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { officialCastTimeS } from "../src/data/spellCastTimes";
import {
  BAR_END_ROW_SLACK_S,
  castBarLastEndS,
  castBarOutcomesOf,
} from "../src/utils/castBarOutcomes";
import type { CastFailedEvent } from "../src/utils/rawStreams";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const POLYMORPH = "118";
const COUNTERSPELL = "2139";
const LOS = "Target not in line of sight";
const start = (spellId: string, s: number) => ({
  ...makeSpellCastEvent(spellId, at(s), "e1", "Enemy", "p1", "Me"),
  logLine: {
    event: LogEvent.SPELL_CAST_START,
    timestamp: at(s),
    parameters: [],
  },
});
const success = (spellId: string, s: number) =>
  makeSpellCastEvent(spellId, at(s), "e1", "Enemy", "p1", "Me");
const fail = (spellId: string, s: number, reason: string): CastFailedEvent => ({
  tSeconds: s,
  unitGuid: "p1",
  spellId: Number(spellId),
  spellName: spellId,
  reason,
});

/** two completed Polymorph bars (1.37 / 1.39 s), then the bar at 20 s */
function outcomesOf(opts: {
  barAt?: number;
  completed?: Array<[number, number]>;
  extraCasts?: ReturnType<typeof success>[];
  nextBarAt?: number;
  failed: CastFailedEvent[];
  spell?: string;
}) {
  const spell = opts.spell ?? POLYMORPH;
  const completed = opts.completed ?? [
    [0, 1.37],
    [10, 1.39],
  ];
  const barAt = opts.barAt ?? 20;
  const unit = makeUnit("p1", {
    name: "Me",
    reaction: CombatUnitReaction.Friendly,
    info: {},
    castStartEvents: [
      ...completed.map(([s]) => start(spell, s)),
      start(spell, barAt),
      ...(opts.nextBarAt !== undefined ? [start(spell, opts.nextBarAt)] : []),
    ],
    spellCastEvents: [
      ...completed.map(([s, d]) => success(spell, s + d)),
      ...(opts.extraCasts ?? []),
    ],
  });
  const r = castBarOutcomesOf({ unit, startMs: T0, failed: opts.failed });
  return r.find((o) => o.t === barAt)!;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T373: 读条的拒绝行不能晚于这条读条最长能读的时间", () => {
  it("DB2 读条时间就是表里的值(变形术 1.7 s);没有读条时间的技能是 null", () => {
    expect(officialCastTimeS(POLYMORPH)).toBe(1.7);
    expect(officialCastTimeS("999999999")).toBeNull();
  });

  it("2c47e3d5 的形状:2.0 s 后的视野拒绝是后来的另一次按键,读条记为被顶掉,不是被拒", () => {
    const o = outcomesOf({
      extraCasts: [success(COUNTERSPELL, 20.7)],
      nextBarAt: 23.09,
      failed: [fail(POLYMORPH, 22.0, LOS)],
    });
    expect(o.end.kind).toBe("none");
    expect(o.end.kind === "none" && o.end.superseded).toBeTruthy();
    expect(o.laterPress).toEqual({
      row: fail(POLYMORPH, 22.0, LOS),
      readAsRefusal: true,
    });
  });

  it("读条时间之内的拒绝照旧是这条读条的结局", () => {
    const o = outcomesOf({
      nextBarAt: 23.09,
      failed: [fail(POLYMORPH, 21.6, LOS)],
    });
    expect(o.end).toEqual({
      kind: "refused",
      atS: 21.6,
      row: fail(POLYMORPH, 21.6, LOS),
    });
    expect(o.laterPress).toBeUndefined();
  });

  it("边界:DB2 读条时间 + 余量之内算,超过就不算", () => {
    const edge = 20 + 1.7 + BAR_END_ROW_SLACK_S;
    expect(castBarLastEndS([], POLYMORPH, 20)).toBeCloseTo(edge, 9);
    const inside = outcomesOf({
      nextBarAt: 23.5,
      failed: [fail(POLYMORPH, edge - 0.001, LOS)],
    });
    expect(inside.end.kind).toBe("refused");
    const past = outcomesOf({
      nextBarAt: 23.5,
      failed: [fail(POLYMORPH, edge + 0.01, LOS)],
    });
    expect(past.end.kind).toBe("none");
  });

  it("本局读完的同技能读条比 DB2 长(被减速)时,上限取那条读条的长度", () => {
    const o = outcomesOf({
      completed: [[0, 2.2]],
      nextBarAt: 23.5,
      failed: [fail(POLYMORPH, 22.3, LOS)],
    });
    expect(o.end.kind).toBe("refused");
  });

  it("DB2 没有读条时间的技能不设上限,和以前一样", () => {
    const o = outcomesOf({
      spell: "999999999",
      completed: [],
      failed: [fail("999999999", 23.5, LOS)],
    });
    expect(o.end.kind).toBe("refused");
  });

  it("晚到的「尚未恢复」行也不挡被顶掉:记下来,readAsRefusal = false", () => {
    const o = outcomesOf({
      nextBarAt: 23.09,
      failed: [fail(POLYMORPH, 22.5, "Not yet recovered")],
    });
    expect(o.end.kind === "none" && o.end.superseded).toBeTruthy();
    expect(o.laterPress?.readAsRefusal).toBe(false);
  });
});
