import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { SHAPESHIFT_FORM_AURA_IDS } from "../src/data/shapeshiftFormsGenerated";
import {
  AURA_REBROADCAST_GAP_MS,
  auraRebroadcastGapMs,
  dropAuraRebroadcasts,
  FORM_AURA_REBROADCAST_GAP_MS,
} from "../src/utils/auraRebroadcast";
import { makeAuraEvent } from "./ported/testHelpers";

// Pipeline T417: a shapeshift form's aura (DB2 EffectAura 36) is re-sent while
// it runs and its two lines can sit 2–3 ms apart (352b7bd2 r5 / r6: Ancient
// of Lore printed a false [BUFF FADED] and a (no press) line). Every other
// aura (poisons, proc stacks) re-applies for real there and keeps 1 ms.
type Row = {
  spellId?: string | null;
  srcUnitId?: string;
  destUnitId?: string;
  timestamp: number;
  logLine: { event: string };
};
const AOL = "473909";
const DRUID = "Player-druid";
const s = (sec: number) => Math.round(sec * 1000);
const aura = (
  event: LogEvent,
  id: string,
  sec: number,
  src = DRUID,
  dst = DRUID,
) => makeAuraEvent(event, id, s(sec), src, dst, "BUFF") as unknown as Row;

describe("变形光环的重发间隔放宽到 FORM_AURA_REBROADCAST_GAP_MS(T417)", () => {
  it("Ancient of Lore 和猫形态是 DB2 变形光环，毒不是", () => {
    expect(SHAPESHIFT_FORM_AURA_IDS.has(AOL)).toBe(true);
    expect(SHAPESHIFT_FORM_AURA_IDS.has("768")).toBe(true);
    expect(auraRebroadcastGapMs(AOL)).toBe(FORM_AURA_REBROADCAST_GAP_MS);
    expect(auraRebroadcastGapMs("8680")).toBe(AURA_REBROADCAST_GAP_MS);
    expect(auraRebroadcastGapMs(undefined)).toBe(AURA_REBROADCAST_GAP_MS);
  });

  it("352b7bd2:按下、2 ms 闪断、之后 Reforestation 触发 —— 一段形态 77712.322 → 77731.101", () => {
    const rows = [
      aura(LogEvent.SPELL_AURA_APPLIED, AOL, 77712.322),
      aura(LogEvent.SPELL_AURA_REMOVED, AOL, 77713.429),
      aura(LogEvent.SPELL_AURA_APPLIED, AOL, 77713.431),
      aura(LogEvent.SPELL_AURA_REMOVED, AOL, 77731.101),
    ];
    const kept = dropAuraRebroadcasts(rows);
    expect(kept.map((a) => [a.logLine.event, a.timestamp])).toEqual([
      [LogEvent.SPELL_AURA_APPLIED, s(77712.322)],
      [LogEvent.SPELL_AURA_REMOVED, s(77731.101)],
    ]);
  });

  it("形态 3 ms 闪断算一段光环;6 ms 算结束加新挂上", () => {
    const at = (gapMs: number) =>
      dropAuraRebroadcasts([
        aura(LogEvent.SPELL_AURA_APPLIED, AOL, 77783.468),
        aura(LogEvent.SPELL_AURA_REMOVED, AOL, 77794.607),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          AOL,
          s(77794.607) + gapMs,
          DRUID,
          DRUID,
          "BUFF",
        ) as unknown as Row,
        aura(LogEvent.SPELL_AURA_REMOVED, AOL, 77795.485),
      ]).length;
    expect(at(3)).toBe(2);
    expect(at(FORM_AURA_REBROADCAST_GAP_MS)).toBe(2);
    expect(at(FORM_AURA_REBROADCAST_GAP_MS + 1)).toBe(4);
  });

  it("毒在 2 ms 内掉了又挂上，仍是两次挂上", () => {
    const rows = [
      aura(LogEvent.SPELL_AURA_APPLIED, "8680", 10, "rogue", "enemy"),
      aura(LogEvent.SPELL_AURA_REMOVED, "8680", 22, "rogue", "enemy"),
      aura(LogEvent.SPELL_AURA_APPLIED, "8680", 22.002, "rogue", "enemy"),
      aura(LogEvent.SPELL_AURA_REMOVED, "8680", 34, "rogue", "enemy"),
    ];
    expect(dropAuraRebroadcasts(rows)).toHaveLength(4);
  });
});
