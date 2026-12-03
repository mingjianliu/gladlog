import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { DR_CATEGORIES_GENERATED } from "../src/data/drCategoriesGenerated";
import {
  DISPLACEMENT_EVIDENCE_IDS,
  forcedStopInstantsMs,
} from "../src/utils/castStopEvidence";
import { getDRCategory } from "../src/utils/drAnalysis";

const aura = (event: LogEvent, spellId: string, t: number, src = "E1") =>
  ({
    spellId,
    srcUnitId: src,
    destUnitId: "P1",
    timestamp: t,
    logLine: { event, timestamp: t },
  }) as never;

describe("pipeline T503: 击退 DR 家族来自 DB2 DiminishType 8", () => {
  it("原手工表的三个 id 与台风眩晕、飞翼打击、升龙横扫都归入 Knockback", () => {
    for (const id of ["51490", "132469", "108199", "61391", "357214", "460280"])
      expect(getDRCategory(id)).toBe("Knockback");
  });

  it("位移证据集合就是生成的击退家族", () => {
    expect([...DISPLACEMENT_EVIDENCE_IDS].sort()).toEqual(
      [...DR_CATEGORIES_GENERATED["knockback"]!].sort(),
    );
  });

  it("同一来源未移除就再次写出、或被重播成 REMOVED + APPLIED 的光环只算一次落地", () => {
    const unit = {
      id: "P1",
      damageIn: [],
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "357214", 50631),
        aura(LogEvent.SPELL_AURA_APPLIED, "357214", 50700),
        aura(LogEvent.SPELL_AURA_APPLIED, "357214", 51794),
        // the game's re-broadcast: REMOVED + APPLIED in one millisecond
        aura(LogEvent.SPELL_AURA_REMOVED, "357214", 52155),
        aura(LogEvent.SPELL_AURA_APPLIED, "357214", 52155),
        aura(LogEvent.SPELL_AURA_REMOVED, "357214", 54631),
        aura(LogEvent.SPELL_AURA_APPLIED, "357214", 150000),
        // another source's application while the first is up is its own
        aura(LogEvent.SPELL_AURA_APPLIED, "357214", 150100, "E2"),
      ],
    };
    expect(forcedStopInstantsMs(unit).displaced).toEqual([
      50631, 150000, 150100,
    ]);
  });
});
