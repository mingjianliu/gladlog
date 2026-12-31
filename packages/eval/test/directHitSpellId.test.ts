import { describe, expect, it } from "vitest";

import { directHitSpellId } from "../src/corpus/directHitSpellId";

const units = `Player-1-A,"甲, 乙-服",0x548,0x80000000,Player-2-B,"B-Realm",0x511,0x80000002`;
const row = (event: string, rest: string) =>
  `12/15/2026 01:14:15.1738  ${event},${units},${rest}`;

describe("directHitSpellId", () => {
  it("直接命中、未命中、被盾吃掉:取攻击的 id", () => {
    for (const e of [
      "SPELL_DAMAGE",
      "RANGE_DAMAGE",
      "SPELL_MISSED",
      "RANGE_MISSED",
    ])
      expect(
        directHitSpellId(row(e, `1306923,"神圣仲裁者",0x2,ABSORB,nil`)),
      ).toBe("1306923");
    expect(
      directHitSpellId(
        row(
          "SPELL_ABSORBED",
          `20271,"审判",0x2,Player-3-C,"C-R",0x512,0x80000004,1246768,"盾",0x2,16617,22239,nil`,
        ),
      ),
    ).toBe("20271");
  });
  it("持续伤害、平砍、别的事件:没有", () => {
    for (const l of [
      row("SPELL_PERIODIC_DAMAGE", `589,"痛",0x20,x`),
      row("SWING_DAMAGE", `Player-1-A,0,1,2`),
      row(
        "SPELL_ABSORBED",
        `Player-3-C,"C-R",0x512,0x0,1246768,"盾",0x2,1,2,nil`,
      ),
      row(
        "SPELL_ABSORBED",
        `0000000000000000,nil,0x512,0x0,1246768,"盾",0x2,1,2`,
      ),
      row("SPELL_CAST_SUCCESS", `589,"痛",0x20,x`),
      "",
    ])
      expect(directHitSpellId(l), l).toBeUndefined();
  });
});
