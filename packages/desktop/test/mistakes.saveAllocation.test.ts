// User ruling 2026-12-27 (advice repair, question 9, "C"): a teammate's
// cd-hoarded row that carries the analysis' save-allocation evidence is
// titled as a question of whom the save went to, and its sentence adds both
// units' readings; a row without that evidence reads as before.
import { describe, expect, it } from "vitest";

import {
  candidateDetail,
  localizeMistakes,
  type Mistake,
  SAVE_ALLOCATION_FACT,
} from "../src/renderer/src/report/derive/mistakes";

const FACTS = {
  t: "130",
  crisisUnit: "Mate",
  crisisHpPct: "31",
  readyCds: "Lay on Hands",
  own: "no",
  spentElsewhere: "Lay on Hands → Pal +2.0s",
  pressedLate: "Blessing of Sacrifice → Mate +6.0s",
};
const ALLOCATION = {
  [SAVE_ALLOCATION_FACT]: "self",
  allocationSpell: "Lay on Hands",
  allocationOwnPct: "33",
  allocationCrisisLowPct: "24",
  allocationCrisisAfterPct: "6",
};
const row = (facts: Record<string, string>): Mistake =>
  ({
    tS: 130, unitName: "Pal", type: "cd-hoarded", label: "", severity: "high", detail: "",
    seekNames: [], isOwner: true, timed: true,
    text: { kind: "candidate", facts },
  }) as unknown as Mistake;

describe("失误卡：圣疗给了自己的队友危机行", () => {
  it("带分配证据：标题改成给了谁，正文加双方读数和之后的结果", () => {
    const zh = candidateDetail({ type: "cd-hoarded", facts: { ...FACTS, ...ALLOCATION } }, "zh");
    expect(zh).toContain("。另有施放 Lay on Hands → Pal +2.0s");
    expect(zh).toContain(
      "。Lay on Hands 这次用在自己身上：按键时自己 33%，Mate 此前最低 24%；此后 Mate 最低 6%（按键时还不知道）",
    );
    // a zh list is returned as derived; the label is re-worded for another language
    const [en] = localizeMistakes([row({ ...FACTS, ...ALLOCATION, allocationCrisisDied: "yes" })], "en");
    expect(en!.label).toBe("Who the save went to");
    expect(en!.detail).toContain(
      ". Lay on Hands went to the presser: 33% at the press, Mate as low as 24% before it; afterwards Mate as low as 6%, died in the window (not known at the press)",
    );
  });
  it("没有分配证据：标题和正文照旧", () => {
    const [en] = localizeMistakes([row(FACTS)], "en");
    expect(en!.label).toBe("Major cooldown held too long");
    expect(en!.detail).toBe(candidateDetail({ type: "cd-hoarded", facts: FACTS }, "en"));
    expect(candidateDetail({ type: "cd-hoarded", facts: FACTS }, "zh")).not.toContain("这次用在自己身上");
  });
  it("缺读数时写问号，不编数字", () => {
    expect(
      candidateDetail({ type: "cd-hoarded", facts: { ...FACTS, [SAVE_ALLOCATION_FACT]: "self" } }, "zh"),
    ).toContain("按键时自己 ?%，Mate 此前最低 ?%；此后 Mate 最低 ?%");
  });
});
