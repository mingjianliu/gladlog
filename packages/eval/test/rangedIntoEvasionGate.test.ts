import { RANGED_INTO_EVASION_LEGEND } from "@gladlog/analysis/src/utils/evasionRangedShots";
import { describe, expect, it } from "vitest";

import { checkRangedIntoEvasion } from "../src/quality/promptQualityCheck";

/** FIX-EVASION-RANGED (user ruling C, 2026-12-26): a record of outcomes on
 * the Evasion line, adding up, with its legend. */
const line = (clause: string, wall = "Evasion (dodge, 10.0s)") =>
  `1:02  [ENEMY DEF]   4(SRogue) (Subtlety Rogue): ${wall} (at 41% HP)${clause}`;
const GOOD = " | 4 ranged attacks fired into it by 2(MHunter): 3 dodged, 1 hit";
const check = (...body: string[]) =>
  checkRangedIntoEvasion([...RANGED_INTO_EVASION_LEGEND, ...body]);

describe("checkRangedIntoEvasion", () => {
  it("对得上的一段,以及没有这一段的闪避,都不报", () => {
    expect(check(line(GOOD))).toEqual([]);
    expect(
      check(
        line(
          `${GOOD}; 2 ranged attacks fired into it by 3(Hunter): 1 absorbed whole, 1 with no single result logged`,
        ),
      ),
    ).toEqual([]);
    expect(checkRangedIntoEvasion([line("")])).toEqual([]);
  });
  it("加起来不等于总数", () => {
    expect(check(line(GOOD.replace("3 dodged", "2 dodged")))).toEqual([
      expect.stringContaining("加起来是 3"),
    ]);
  });
  it("写成了判断", () => {
    expect(check(line(GOOD.replace("3 dodged", "3 wasted")))).toEqual([
      expect.stringContaining("加起来是 NaN"),
    ]);
  });
  it("不足两发", () => {
    expect(
      check(line(" | 1 ranged attacks fired into it by 2(MHunter): 1 dodged")),
    ).toEqual([expect.stringContaining("不足 2 发")]);
  });
  it("写到别的减伤上", () => {
    expect(check(line(GOOD, "Cloak of Shadows (x, 5.0s)"))).toEqual([
      expect.stringContaining("别的行"),
    ]);
  });
  it("读不回来的写法", () => {
    expect(
      check(line(" | some ranged attacks fired into it by 2(MHunter)")),
    ).toEqual([expect.stringContaining("读不回来")]);
  });
  it("图例只随正文出现", () => {
    expect(checkRangedIntoEvasion([line(GOOD)])).toEqual([
      expect.stringContaining("图例印了 0/"),
    ]);
    expect(check(line(""))).toEqual([expect.stringContaining("正文没有")]);
  });
});
