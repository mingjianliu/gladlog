/**
 * Advice repair 03 (C6): the kick-eaten legend said the lock covers every
 * spell of the school, instants included, and that a first cast of the
 * locked school means the lock was over — dropping the two exceptions the
 * analysis itself models (`isSchoolLockExemptCast`, DB2 PreventionType;
 * `LOCK_LATE_OVERRIDE_BUFFS`, pipeline T322). 2e1e1199 r0 1:26: Ray of Frost
 * kicked, a 6 s Frost lock, `first cast 1.2s later (Comet Storm)` beside nine
 * refused Ice Barriers — nothing explained the Frost spell going out.
 */
import { describe, expect, it } from "vitest";

import { CHAIN_LEGENDS } from "../src/analysis/buildFindingsPrompt";
import { LOCK_IGNORING_CAST_IDS } from "../src/utils/ccTrinketAnalysis";
import { LOCK_LATE_OVERRIDE_BUFFS } from "../src/utils/lockLateOverride";
import { isSchoolLockExemptCast } from "../src/utils/spellMechanics";

describe("kick-eaten 图例:锁不住的同系技能", () => {
  const legend = CHAIN_LEGENDS["kick-eaten"]!;

  it("写明例外(不穷举),并且不许据此写成同系全部不可用", () => {
    expect(legend).toContain(
      "Some same-school spells the lock does not hold — among them",
    );
    expect(legend).toContain("the list is not complete");
    expect(legend).toContain(
      "a few others seen going out through a lock (Holy Fire, Demonic Circle: Teleport)",
    );
    expect(legend).toContain("one that no school lockout stops");
    expect(legend).toContain(
      "one a buff put on the button only after the kicked cast had begun",
    );
    expect(legend).toContain(
      "do not write that every button of the school was unavailable when facts.postKick shows a same-school spell going out inside the lockout",
    );
  });

  it("first cast 的说明不再只有「锁已结束」一种解释", () => {
    expect(legend).not.toContain(
      "(it can be of the locked school, once the lock was over)",
    );
    expect(legend).toContain(
      "or inside it when it is a spell the lock does not hold",
    );
    // the early end of the lock is a cast the lock holds, not any same-school one
    expect(legend).toContain(
      "once a spell of the locked school that the lock holds went out or began its cast bar",
    );
  });

  it("图例举的例子在产品自己的三张表里", () => {
    // Barkskin, Dispersion, Stormstrike
    for (const id of ["22812", "47585", "17364"])
      expect(isSchoolLockExemptCast(id)).toBe(true);
    // Comet Storm, Benediction
    for (const id of ["153595", "1262763"])
      expect(LOCK_LATE_OVERRIDE_BUFFS[id]).toBeDefined();
    // Holy Fire, Demonic Circle: Teleport
    for (const id of ["14914", "48020"])
      expect(LOCK_IGNORING_CAST_IDS.has(id)).toBe(true);
  });
});
