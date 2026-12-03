/**
 * Pipeline T475 (GH #256 AU6 part a): Charge 100's arrival is logged as a
 * second SPELL_CAST_SUCCESS of 126664 at the same target 0.4–1.1 s later. No
 * DB2 trigger edge joins them (100 is DUMMY + ENERGIZE; the charge is a
 * script-cast unlogged variant), so the edge is a hand override
 * (`PRESS_TRIGGERED_CAST_OVERRIDES`) merged into `PRESS_TRIGGERED_CAST_IDS`.
 * Before it, the impact row read as a press of its own: 605 2-1-19 0:43 /
 * 1215 44-1-130 1:01 `[ROOT] … cast 1 spell on others meanwhile (Charge → …)`
 * for a Charge pressed 0.58 s / 0.79 s before the root landed.
 */
import { describe, expect, it } from "vitest";

import { CURATED_ID_TABLES } from "../src/data/curatedIdRegistry";
import { PRESS_TRIGGERED_CAST_OVERRIDES } from "../src/data/pressTriggeredCastOverrides";
import { PRESS_TRIGGERED_CAST_IDS } from "../src/utils/castMissRows";
import {
  filterRealPresses,
  isNoPressRow,
  isPressImpactRow,
  pressImpactRow,
} from "../src/utils/castPress";
import { rootedCastsOnOthers } from "../src/utils/rootReachability";
import { makeSpellCastEvent } from "./ported/testHelpers";

const T0 = 1_000_000;
type Row = Parameters<typeof isNoPressRow>[0];
const row = (id: string, ms: number, dest = "hunter"): Row =>
  makeSpellCastEvent(
    id,
    T0 + ms,
    dest,
    "Target",
    "war",
    "Warrior",
    0,
    "Charge",
  ) as unknown as Row;

describe("T475 — Charge 100 → 126664 的落地行", () => {
  it("覆盖表的边并入读者表", () => {
    expect(PRESS_TRIGGERED_CAST_OVERRIDES.get("100")).toEqual(["126664"]);
    expect(PRESS_TRIGGERED_CAST_IDS.get("100")).toContain("126664");
  });

  it("1215 1:01 形状:100 按下,893 ms 后同目标 126664 —— 一次按键", () => {
    const press = row("100", 12_605);
    const impact = row("126664", 13_498);
    const rows = [press, impact];
    expect(pressImpactRow(press, rows)).toBe(impact);
    expect(isPressImpactRow(impact, rows)).toBe(true);
    expect(isNoPressRow(impact, rows)).toBe(true);
    expect(isNoPressRow(press, rows)).toBe(false);
  });

  it("没有前置 100 的 126664(语料 1 | 1 行)、换了目标的、过了 2.5 s 的,仍算按键", () => {
    const lone = row("126664", 5_000);
    expect(isNoPressRow(lone, [lone])).toBe(false);
    const press = row("100", 10_000);
    const elsewhere = row("126664", 10_600, "priest");
    expect(isNoPressRow(elsewhere, [press, elsewhere])).toBe(false);
    const late = row("126664", 12_600);
    expect(isNoPressRow(late, [press, late])).toBe(false);
  });

  it("同一毫秒:落地行记在按键行之后才是这次按键的(codex -1 #2:2a2e57bf r3 0:06 相邻两行)", () => {
    // makeSpellCastEvent numbers lineIndex in creation order = log order
    const press = row("100", 6_578);
    const impact = row("126664", 6_578);
    const rows = [press, impact];
    expect(pressImpactRow(press, rows)).toBe(impact);
    expect(isNoPressRow(impact, rows)).toBe(true);
    expect(filterRealPresses(rows)).toEqual([press]);
    // logged before the press row: not its impact
    const early = row("126664", 9_000);
    const late = row("100", 9_000);
    expect(isNoPressRow(early, [late, early])).toBe(false);
    expect(pressImpactRow(late, [late, early])).toBeUndefined();
  });

  it("两次 Charge 各认各的落地行", () => {
    const p1 = row("100", 10_000);
    const i1 = row("126664", 10_700);
    const p2 = row("100", 11_000);
    const i2 = row("126664", 11_600);
    const rows = [p1, i1, p2, i2];
    expect(pressImpactRow(p1, rows)).toBe(i1);
    expect(pressImpactRow(p2, rows)).toBe(i2);
    expect(rows.filter((r) => !isNoPressRow(r, rows))).toEqual([p1, p2]);
  });

  it("[ROOT] 的 meanwhile:定身前按的 Charge,落地行在定身内,不算定身中出手", () => {
    // 605 2-1-19 0:43: 100 at 42.342, Earthgrab at 42.922, 126664 at 43.422
    const rows = [row("100", 42_342), row("126664", 43_422)];
    const X = { id: "war", spellCastEvents: rows } as never;
    const players = [{ id: "war" }, { id: "hunter" }];
    expect(rootedCastsOnOthers(X, players, T0 + 42_922, T0 + 48_926)).toEqual(
      [],
    );
    // the press itself inside the root still counts once
    expect(
      rootedCastsOnOthers(X, players, T0 + 42_000, T0 + 48_926).map(
        (c) => c.atMs - T0,
      ),
    ).toEqual([42_342]);
  });

  it("轮转抽取(filterRealPresses)把落地行并进按键,留按键时刻(codex -1 #3:485e09e2 r0 0:05 起手 Charge → Charge)", () => {
    const press = row("100", 5_807);
    const impact = row("126664", 6_049);
    const spear = row("376079", 6_900, "hunter");
    expect(filterRealPresses([press, impact, spear])).toEqual([press, spear]);
    // a 126664 with no press before it stays a press
    const lone = row("126664", 9_000);
    expect(filterRealPresses([lone])).toEqual([lone]);
  });

  it("tick 折叠丢掉的第二次 Charge 按键,它的落地行替它留下(codex -1b:1ae91584 r0 0:02)", () => {
    const p1 = row("100", 2_086);
    const leap = row("6544", 2_092, "ground");
    const p2 = row("100", 2_220);
    const a2 = row("126664", 2_916);
    const bolt = row("107570", 3_500);
    expect(filterRealPresses([p1, leap, p2, a2, bolt])).toEqual([
      p1,
      leap,
      a2,
      bolt,
    ]);
    // 49643222 r1 2:40: two buttons 1,037 ms apart, two arrivals — two Charges
    const q1 = row("100", 160_485);
    const b1 = row("126664", 161_000);
    const q2 = row("100", 161_522);
    const b2 = row("126664", 162_100);
    expect(filterRealPresses([q1, b1, q2, b2])).toEqual([q1, b2]);
  });

  it("登记表:生成表条目只列生成表的 id,覆盖边记在自己的条目下(codex -1 #5)", () => {
    const byName = new Map(CURATED_ID_TABLES.map((t) => [t.name, t]));
    const gen = byName.get("PRESS_TRIGGERED_CAST_IDS")!;
    const ov = byName.get("PRESS_TRIGGERED_CAST_OVERRIDES")!;
    expect(gen.file).toBe("data/pressTriggeredCastsGenerated.ts");
    expect(gen.ids()).not.toContain("100");
    expect(gen.ids()).not.toContain("126664");
    expect(ov.file).toBe("data/pressTriggeredCastOverrides.ts");
    expect(ov.ids().sort()).toEqual(["100", "126664"]);
  });
});
