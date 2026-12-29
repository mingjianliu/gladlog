/** FIX-META-CC: the gates on the demon form listed on our `[CC AVOIDED?]`. */
import { demonFormNoteLegend } from "@gladlog/analysis/src/context/timelineSections/demonFormStartNote";
import { describe, expect, it } from "vitest";

import {
  checkCcAvoidedMissType,
  checkDemonFormStartNote,
} from "../src/quality/promptQualityCheck";

const OURS =
  "2:23  [CC AVOIDED?]   2(HDHunter): Cyclone (by 5(BDruid)) logged IMMUNE";
const M = "brief immunity at the start of Metamorphosis";
const LIST = ". Possible explanations include";
/** what each gate finds, the legend being the producer's for that line */
const both = (l: string) => [
  checkCcAvoidedMissType([l]).length,
  checkDemonFormStartNote([...demonFormNoteLegend([l]), l]).length,
];

describe("我方列举带变形:门规", () => {
  it("生成的写法都过,带不带重施后缀都一样", () => {
    for (const tail of [
      `${LIST} ${M}`,
      `${LIST} DR: Disorient Immune and ${M}`,
      `${LIST} a Cyclone was on them and ${M}`,
      `${LIST} Glimpse (own), DR: Disorient Immune, and ${M}`,
      `; Glimpse (own) active${LIST} ${M}`,
    ])
      for (const end of ["", " — recast landed +0.9s"])
        expect(both(OURS + tail + end), tail).toEqual([0, 0]);
  });

  it("拿不出的原因、把规避技能列进来、改写、写在 MISS 上:失败", () => {
    for (const l of [
      `${OURS}${LIST} Glimpse (own) and ${M}`,
      `${OURS}${LIST} Glimpse (own), a Cyclone was on them, and ${M}`,
      `${OURS}; Glimpse (own) active${LIST} Glimpse (own) and ${M}`,
      `${OURS}${LIST} ${M} and DR: Disorient Immune`,
      `${OURS}; either DR: Disorient Immune or ${M}`,
      `${OURS}. The reason is ${M}`,
      `${OURS} (${M})`,
      `${OURS.replace("IMMUNE", "MISS")}${LIST} ${M}`,
    ])
      expect(both(l)[1], l).toBeGreaterThan(0);
  });

  it("没有图例、图例印两份:失败", () => {
    const l = `${OURS}${LIST} ${M}`;
    const legend = demonFormNoteLegend([l]);
    expect(checkDemonFormStartNote([l])).toHaveLength(1);
    expect(checkDemonFormStartNote([...legend, ...legend, l])).toHaveLength(1);
  });
});
