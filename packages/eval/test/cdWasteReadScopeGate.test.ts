/**
 * `checkCdWasteReadScope` (advice repair 02, C9): a cd-waste row's reading
 * scope agrees with the [MATCH END] line.
 */
import { describe, expect, it } from "vitest";

import { checkCdWasteReadScope } from "../src/quality/promptQualityCheck";

const row = (extra: string) =>
  `  - id=cd-waste:P4:342245 type=cd-waste t=whole-round units=P4 facts={spell=Alter Time, unit=P4${extra}}`;
const END_CUT =
  "1:18 [MATCH END] damp: 10% (the log runs on to 3:00; nothing after this death is read)";
const END = "3:00 [MATCH END] damp: 40%";

describe("checkCdWasteReadScope", () => {
  it("裁切的回合带范围且对得上终局行：通过；没裁切的回合不带：通过", () => {
    expect(checkCdWasteReadScope([END_CUT, row(", readTo=78.1, logRanTo=180.4")])).toEqual([]);
    expect(checkCdWasteReadScope([END, row("")])).toEqual([]);
  });
  it("终局行写了日志还在继续，候选却没带范围：红", () => {
    expect(checkCdWasteReadScope([END_CUT, row("")])).toHaveLength(1);
  });
  it("范围和终局行的秒对不上：红", () => {
    expect(checkCdWasteReadScope([END_CUT, row(", readTo=70.1, logRanTo=180.4")])).toHaveLength(1);
    expect(checkCdWasteReadScope([END_CUT, row(", readTo=78.1, logRanTo=175.4")])).toHaveLength(1);
  });
  it("死亡和日志结束印出来是同一个时刻：不红（codex 第 9 轮 P1）", () => {
    expect(
      checkCdWasteReadScope([
        "0:21  [MATCH END]   damp: 10%   (the log runs on to 0:21; nothing after this death is read)",
        row(", readTo=21.5, logRanTo=21.5"),
      ]),
    ).toEqual([]);
  });
  it("离场裁切的终局行，候选没带范围：红；带了：通过（codex 第 9 轮 P2）", () => {
    const leave =
      "1:18  [MATCH END]   (P2 left the arena here; the log runs on, nothing after this is read)";
    expect(checkCdWasteReadScope([leave, row("")])).toHaveLength(1);
    expect(checkCdWasteReadScope([leave, row(", readTo=78.1, logRanTo=180.4")])).toEqual([]);
  });
  it("只带一半，或日志终点不在读数终点之后：红", () => {
    expect(checkCdWasteReadScope([END_CUT, row(", readTo=78.1")])).toHaveLength(1);
    expect(checkCdWasteReadScope([END_CUT.replace("3:00", "1:10"), row(", readTo=78.1, logRanTo=70.4")])).toHaveLength(1);
  });
});
