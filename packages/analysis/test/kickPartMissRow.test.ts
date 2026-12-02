/**
 * Pipeline T448 (GH #254 B253 analogue): a failed row of a kick's own part
 * (its DB2 mechanic is "interrupt") refuses the kick, never a control.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import mechanics from "../src/data/spellMechanicsGenerated.json";
import { ccSpellIds } from "../src/data/spellTags";
import {
  INTERRUPT_MECHANIC,
  isControlCast,
  isControlPressKickPart,
  missReportsControl,
  missRowIsKickPart,
} from "../src/utils/castMissRows";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("missRowIsKickPart — Axe Toss 的打断部分被拒不是控制没落地(T448)", () => {
  it("347008 是打断部分;眩晕 89766 的行仍算控制", () => {
    expect(missRowIsKickPart("347008")).toBe(true);
    expect(missReportsControl("347008")).toBe(false);
    // DB2 also files 347008 under the stun DR category: the readers that
    // test `ccSpellIds` first ([CC AVOIDED?] 1b) need the kick-part test too
    expect(ccSpellIds.has("347008")).toBe(true);
    expect(missRowIsKickPart("89766")).toBe(false);
    expect(missReportsControl("89766")).toBe(true);
  });

  it("DB2 里机制为打断、又被当成控制的 id 只有 347008(新增的要人看)", () => {
    const spells = (mechanics as { spells: Record<string, { mech?: number }> })
      .spells;
    const both = Object.keys(spells).filter(
      (id) =>
        spells[id]!.mech === INTERRUPT_MECHANIC &&
        (ccSpellIds.has(id) || isControlCast(id)),
    );
    expect(both).toEqual(["347008"]);
  });

  it("控制按键附带的打断部分只有 347008;普通打断(Spell Lock)不是", () => {
    expect(isControlPressKickPart("347008")).toBe(true);
    expect(isControlPressKickPart("19647")).toBe(false);
    expect(isControlPressKickPart("89766")).toBe(false);
  });

  it("只认 id 自己的机制:Solar Beam 经触发技能继承的打断机制不算(codex T448-1 #4)", () => {
    const spells = (
      mechanics as {
        spells: Record<string, { mech?: number; mechVia?: string }>;
      }
    ).spells;
    expect(spells["78675"]).toMatchObject({ mech: 26, mechVia: "trigger" });
    expect(missRowIsKickPart("78675")).toBe(false);
    expect(missRowIsKickPart("97547")).toBe(true);
  });
});
