/**
 * Pipeline T373 (GH #225 comment D, Fable deep audit 2026-11-28): a
 * SPELL_CAST_FAILED of the spell after the unit pressed something a cast bar
 * cannot outlive (T148's press) is a later, separate press — not the bar's
 * refusal. Shape of 2c47e3d5: a Polymorph bar begun 112.48 s, Counterspell
 * pressed 0.70 s in, no end row, a line-of-sight refusal 2.0 s in, the next
 * Polymorph bar 3.09 s in. The reader called the bar `refused` by that row.
 *
 * The ticket asked for a bound from the DB2 cast time; codex 85-tk-L4-T373-1
 * #1 found bars still running past it on real logs (a761a4b2: Benediction
 * interrupted 2.294 s in; 79df940a: Smite completed 1.828 s in under Curse of
 * Tongues, its unslowed bar 1.395 s), so a late refusal with no press before
 * it stays the bar's.
 */
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { castBarOutcomesOf } from "../src/utils/castBarOutcomes";
import type { CastFailedEvent } from "../src/utils/rawStreams";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const POLYMORPH = "118";
const COUNTERSPELL = "2139";
const LOS = "Target not in line of sight";
// makeSpellCastEvent(spell, ts, destId, destName, srcId, srcName)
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

/** two completed Polymorph bars (1.37 / 1.39 s), then the bar at 20 s and
 * the next one at 23.09 s */
function barAt20(opts: { pressAt?: number; failed: CastFailedEvent[] }) {
  const unit = makeUnit("p1", {
    name: "Me",
    reaction: CombatUnitReaction.Friendly,
    info: {},
    castStartEvents: [0, 10, 20, 23.09].map((s) => start(POLYMORPH, s)),
    spellCastEvents: [
      success(POLYMORPH, 1.37),
      success(POLYMORPH, 11.39),
      ...(opts.pressAt !== undefined
        ? [success(COUNTERSPELL, opts.pressAt)]
        : []),
    ],
  });
  return castBarOutcomesOf({ unit, startMs: T0, failed: opts.failed }).find(
    (o) => o.t === 20,
  )!;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T373: 读条中按了它活不过的键之后,同技能的失败行是后来那次按键的", () => {
  it("2c47e3d5 的形状:反制之后 2.0 s 的视野拒绝不是这条读条的结局,读条在反制那一刻被顶掉", () => {
    const o = barAt20({ pressAt: 20.7, failed: [fail(POLYMORPH, 22.0, LOS)] });
    expect(o.end).toEqual({
      kind: "none",
      superseded: { atS: 20.7, near: null },
    });
    expect(o.laterPress).toEqual({
      row: fail(POLYMORPH, 22.0, LOS),
      readAsRefusal: true,
      afterPressS: 20.7,
      rows: [fail(POLYMORPH, 22.0, LOS)],
    });
    // the row set aside is not a row inside the bar (codex 85-tk-L4-T373-2 #5)
    expect(o.earlierFailure).toBe(false);
  });

  it("两条被搁置的行都记下;按键前的「尚未恢复」行仍算 earlierFailure", () => {
    const o = barAt20({
      pressAt: 20.7,
      failed: [
        fail(POLYMORPH, 20.4, "Not yet recovered"),
        fail(POLYMORPH, 21.0, LOS),
        fail(POLYMORPH, 21.2, LOS),
      ],
    });
    expect(o.end.kind).toBe("none");
    expect(o.laterPress?.rows.map((r) => r.tSeconds)).toEqual([21.0, 21.2]);
    expect(o.earlierFailure).toBe(true);
  });

  it("中间没有这样的按键:晚到的拒绝照旧是读条的结局(被减速的读条能读过 DB2 时间)", () => {
    const o = barAt20({ failed: [fail(POLYMORPH, 22.3, LOS)] });
    expect(o.end).toEqual({
      kind: "refused",
      atS: 22.3,
      row: fail(POLYMORPH, 22.3, LOS),
    });
    expect(o.laterPress).toBeUndefined();
  });

  it("拒绝在按键之前:是这条读条的", () => {
    const o = barAt20({ pressAt: 20.7, failed: [fail(POLYMORPH, 20.5, LOS)] });
    expect(o.end.kind).toBe("refused");
    expect(o.laterPress).toBeUndefined();
  });

  it("拒绝和按键在同一毫秒:行没有先后,算这条读条的", () => {
    const o = barAt20({ pressAt: 20.7, failed: [fail(POLYMORPH, 20.7, LOS)] });
    expect(o.end.kind).toBe("refused");
  });

  it("按键之后只有「尚未恢复」行:也不挡被顶掉,记下来,readAsRefusal = false", () => {
    const o = barAt20({
      pressAt: 20.7,
      failed: [fail(POLYMORPH, 22.5, "Not yet recovered")],
    });
    expect(o.end.kind === "none" && o.end.superseded?.atS).toBe(20.7);
    expect(o.laterPress?.readAsRefusal).toBe(false);
  });
});
