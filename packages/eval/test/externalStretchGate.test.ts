import { DECISION_PREFIX } from "@gladlog/analysis/src/analysis/decisionNotes";
import { describe, expect, it } from "vitest";

import { checkExternalStretchNote } from "../src/quality/promptQualityCheck";

const ID = "external-unused:P6:P2:94";
const menu = (gap = "3.6") =>
  `  - id=${ID} type=external-unused t=94.3s units=P6/P2 facts={t=94.3, victim=P2, owner=P6, external=Blessing of Spellwarding, freeGapS=${gap}}`;
const note = (over: { from?: string; to?: string; inside?: string; late?: string } = {}) =>
  `Behind facts.freeGapS — the stretch is ${over.from ?? "90.726"}s to ${over.to ?? "94.375"}s, time outside the restrictions the log shows on Blessing of Spellwarding, not time shown free for a press; ` +
  (over.inside ?? "in it successful casts by P6: Wake of Ashes at 91.762s, Eternal Flame on P6 at 93.236s, each on the global cooldown Blessing of Spellwarding shares") +
  "; no use of Blessing of Spellwarding by P6 is logged before the death: off cooldown is the cooldown ledger's reading, no cast shows it" +
  (over.late ?? "; after the death at 94.375s P6 pressed Blessing of Spellwarding at 94.459s (84 ms after, refused: not ready yet), at 94.49s (115 ms after, refused: the target was dead)");
const evidence = (text: string, id = ID) => DECISION_PREFIX + JSON.stringify([id, text]);

describe("外援空档说明与它所在事件自洽", () => {
  it("起止给出的长度就是事件的 freeGapS，其间的施法在其间，死后的按键在死后", () => {
    expect(checkExternalStretchNote([menu(), evidence(note())])).toEqual([]);
    expect(checkExternalStretchNote([menu(), evidence(note({ inside: "in it no successful cast by P6 on the global cooldown", late: "" }))])).toEqual([]);
    expect(checkExternalStretchNote([menu(), evidence(note({ inside: "Blessing of Sacrifice is off the global cooldown" }))])).toEqual([]);
    expect(checkExternalStretchNote([menu(), evidence("Observed responses — nothing to do with a stretch")])).toEqual([]);
  });

  it.each([
    ["起止与 freeGapS 对不上", [menu("2.1"), evidence(note())], "is not the event's freeGapS=2.1"],
    ["事件不在菜单里", [evidence(note())], "no external-unused menu line"],
    ["别的事件的 freeGapS 不算数", [menu(), evidence(note(), "external-unused:P6:P3:94")], "no external-unused menu line"],
    ["列出的施法在空档之前", [menu(), evidence(note({ inside: "in it successful casts by P6: Wake of Ashes at 90.725s, each on the global cooldown Blessing of Spellwarding shares" }))], "a cast at 90.725s outside the stretch"],
    ["列出的施法在空档之后", [menu(), evidence(note({ inside: "in it successful casts by P6: Wake of Ashes at 94.376s, each on the global cooldown Blessing of Spellwarding shares" }))], "a cast at 94.376s outside the stretch"],
    ["所谓死后的按键其实在死前", [menu(), evidence(note({ late: "; after the death at 94.375s P6 pressed Blessing of Spellwarding at 94.3s (84 ms after, refused: not ready)" }))], "calls a press at 94.3s after the death"],
    ["空档越过了死亡", [menu("3.7"), evidence(note({ to: "94.459" }))], "stretch ends at 94.459s, after the death"],
    ["施法清单里有一项读不出时刻", [menu(), evidence(note({ inside: "in it successful casts by P6: Wake of Ashes, each on the global cooldown Blessing of Spellwarding shares" }))], "a clause of it cannot be read"],
    ["死后按键的子句读不回", [menu(), evidence(note({ late: "; after the death at 94.375s P6 pressed Blessing of Spellwarding sometime" }))], "a clause of it cannot be read"],
    ["带空格的名字不让检查跳过", [menu(), evidence(note({ inside: "in it successful casts by Two Words: Wake of Ashes at 90.1s, each on the global cooldown Blessing of Spellwarding shares" }))], "a cast at 90.1s outside the stretch"],
    ["读不回的空档说明", [menu(), evidence("Behind facts.freeGapS — the stretch is long")], "unreadable"],
  ])("%s → 判红", (_name, lines, expected) => {
    const out = checkExternalStretchNote(lines);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain(expected);
  });

  it("技能名里的逗号不把清单切坏", () => {
    expect(checkExternalStretchNote([menu(), evidence(note({
      inside: "in it successful casts by P6: Invoke Chi-Ji, the Red Crane at 92s, Wake of Ashes on P6 at 93.236s and 2 more, each on the global cooldown Blessing of Spellwarding shares",
    }))])).toEqual([]);
    expect(checkExternalStretchNote([menu(), evidence(note({
      inside: "in it successful casts by P6: Invoke Chi-Ji, the Red Crane at 92s, Wake of Ashes on P6 at 95s, each on the global cooldown Blessing of Spellwarding shares",
    }))])[0]).toContain("a cast at 95s outside the stretch");
  });

  it("名字和原因里的「at Ns」不当时刻读", () => {
    expect(checkExternalStretchNote([menu(), evidence(note({
      inside: "in it successful casts by P6: Wake of Ashes on Test at 12s at 91.762s, each on the global cooldown Blessing of Spellwarding shares",
      late: "; after the death at 94.375s P6 pressed Blessing of Spellwarding at 94.459s (84 ms after, refused: try again at 3s)",
    }))])).toEqual([]);
  });

  it("毫秒起止与一位小数的事实之间留舍入余量，再多即红", () => {
    expect(checkExternalStretchNote([menu("3.6"), evidence(note({ from: "90.726", to: "94.326" }))])).toEqual([]);
    expect(checkExternalStretchNote([menu("3.6"), evidence(note({ from: "90.726", to: "94.375", late: "" }))])).toEqual([]);
    expect(checkExternalStretchNote([menu("3.6"), evidence(note({ from: "90.726", to: "94.38", late: "" }))])).toHaveLength(1);
  });
});
