/**
 * Pipeline T529 (GH #234): Xuen's Battlegear 392993 — a Rising Sun Kick
 * critical strike takes 2 s (the PvP value of DB2's 4 s) off Fists of Fury.
 * One credit per kick: the ordinary kick's hit 185099, a single-target
 * Rushing Wind Kick's 468179 and Glory of the Dawn's extra hit 392959.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  critHitUseTimesMs,
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionsFor,
  eventTriggersFor,
  eventTriggerTimesMs,
} from "../src/data/talentScriptedCooldowns";

const T0 = 1_000_000;
const R = EVENT_COOLDOWN_REDUCTIONS["392993"]!;
const C = R.triggerCritHitUses!;
const hit = (spellId: string, ms: number, crit = false, dest = "e1") => ({
  logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: T0 + ms },
  timestamp: T0 + ms,
  spellId,
  srcUnitId: "monk",
  destUnitId: dest,
  ...(crit ? { crit: true as const } : {}),
});
const absorbed = (spellId: string, ms: number, crit = false) => ({
  logLine: { event: LogEvent.SPELL_MISSED, timestamp: T0 + ms },
  timestamp: T0 + ms,
  spellId,
  srcUnitId: "monk",
  destUnitId: "e1",
  missType: "ABSORB",
  ...(crit ? { crit: true as const } : {}),
});
const monk = (damageOut: unknown[], missesOut: unknown[] = []) =>
  ({
    id: "monk",
    spellCastEvents: [],
    actionOut: [],
    damageOut,
    missesOut,
  }) as never;
const at = (u: never) => critHitUseTimesMs(u, C).map((t) => t - T0);

describe("T529 雪怒战甲:旭日东升踢暴击,怒雷破 −2 秒", () => {
  it("这一行:目标只有怒雷破,2 秒,三个命中 id,疾风踢只认单目标", () => {
    expect(R.targets).toEqual(["113656"]);
    expect(R.seconds).toBe(2);
    expect(C).toEqual({
      hitIds: ["185099", "468179", "392959"],
      sameUseMs: 600,
      singleTargetOnlyIds: ["468179"],
    });
    expect(eventReductionsFor("113656", (t) => t === "392993")).toContain(R);
    expect(eventReductionsFor("113656", () => false)).not.toContain(R);
    // the kick itself gets nothing back from it
    expect(eventReductionsFor("107428", (t) => t === "392993")).not.toContain(
      R,
    );
  });

  it("普通踢暴击算一次,没暴击不算", () => {
    expect(at(monk([hit("185099", 45_254, true)]))).toEqual([45_254]);
    expect(at(monk([hit("185099", 45_254)]))).toEqual([]);
  });

  it("被护盾全吸收的暴击也算(23.281 秒那次回转的 33.222 秒)", () => {
    expect(at(monk([], [absorbed("185099", 33_222, true)]))).toEqual([33_222]);
    expect(at(monk([], [absorbed("185099", 33_222)]))).toEqual([]);
  });

  it("主踢没暴击、追加的 Glory of the Dawn 暴击:算一次,记在追加那一刻", () => {
    expect(
      at(monk([hit("185099", 66_556), hit("392959", 66_917, true)])),
    ).toEqual([66_917]);
  });

  it("主踢和追加都暴击:同一次踢只算一次", () => {
    expect(
      at(monk([hit("185099", 10_000, true), hit("392959", 10_361, true)])),
    ).toEqual([10_000]);
  });

  it("600 毫秒以内是同一次踢,超过就是下一次", () => {
    expect(
      at(monk([hit("185099", 10_000, true), hit("185099", 10_600, true)])),
    ).toEqual([10_000]);
    expect(
      at(monk([hit("185099", 10_000, true), hit("185099", 10_601, true)])),
    ).toEqual([10_000, 10_601]);
  });

  it("疾风踢:只打到一个目标的暴击算;打到两个目标的整次不算", () => {
    expect(at(monk([hit("468179", 49_815, true)]))).toEqual([49_815]);
    expect(
      at(
        monk([
          hit("468179", 49_815, true, "e1"),
          hit("468179", 49_815, false, "e2"),
        ]),
      ),
    ).toEqual([]);
    // …the Glory hit of that wide kick included
    expect(
      at(
        monk([
          hit("468179", 49_815, false, "e1"),
          hit("468179", 49_815, false, "e2"),
          hit("392959", 50_100, true, "e1"),
        ]),
      ),
    ).toEqual([]);
  });

  it("别的技能的暴击不算", () => {
    expect(at(monk([hit("100784", 10_000, true)]))).toEqual([]);
  });

  it("经 eventTriggersFor 出来是每次 2 秒", () => {
    const u = monk([hit("185099", 45_254, true), hit("185099", 60_000, true)]);
    expect(eventTriggerTimesMs(u, R).map((t) => t - T0)).toEqual([
      45_254, 60_000,
    ]);
    expect(eventTriggersFor(u, [R]).map((g) => g.seconds)).toEqual([2, 2]);
  });
});
