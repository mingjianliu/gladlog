/** FIX-META-CC: the gate on the demon-form note, its legend and its prohibition. */
import {
  demonFormCastTag,
  demonFormNoteLegend,
  withDemonFormNote,
} from "@gladlog/analysis/src/context/timelineSections/demonFormStartNote";
import { describe, expect, it } from "vitest";

import {
  checkCcAvoidedMissType,
  checkCcNotLandedLines,
  checkDemonFormStartNote,
} from "../src/quality/promptQualityCheck";

const M = "Metamorphosis" as const;
const V = "Void Metamorphosis" as const;
const theirs =
  "0:19  [CC NOT LANDED]   5(HDHunter) ← Cyclone (by 3(BDruid)) — logged IMMUNE";
const ours =
  "2:23  [CC AVOIDED?]   2(HDHunter): Cyclone (by 5(BDruid)) logged IMMUNE";
const cast = "1:45  [YOU] [CC]   Cyclone → 5(DDHunter) [IMMUNE]";
const withLegend = (...l: string[]) => [...demonFormNoteLegend(l), ...l];

describe("checkDemonFormStartNote 与行尾格式", () => {
  it("固定短句通过三道检查", () => {
    const l = [
      withDemonFormNote(theirs, M),
      withDemonFormNote(`${theirs} (Glimpse was up)`, M),
      withDemonFormNote(theirs, V),
      withDemonFormNote(`${theirs} (DR: Disorient Immune)`, V),
      `${cast}${demonFormCastTag(V, false)} | dampening: 4%`,
    ];
    expect(checkDemonFormStartNote(withLegend(...l))).toEqual([]);
    expect(checkCcNotLandedLines(l)).toEqual([]);
  });

  it("行尾是别的句子:仍判格式错误", () => {
    for (const tail of [
      ". The brief immunity as Metamorphosis began explains this.",
      ". It was avoidable.",
      " because of Metamorphosis",
    ]) {
      expect(checkCcNotLandedLines([theirs + tail]), tail).toHaveLength(1);
      expect(checkCcAvoidedMissType([ours + tail]), tail).toHaveLength(1);
    }
    expect(
      checkDemonFormStartNote([
        `${theirs}. The brief immunity as Metamorphosis began explains this.`,
      ]),
    ).toHaveLength(1);
  });

  it("措辞与是否已有原因不符,或写在 MISS 行、别的行上:失败", () => {
    for (const l of [
      `${theirs}. The brief immunity as Metamorphosis began may also explain this.`,
      `${theirs.replace("IMMUNE", "MISS")}. The brief immunity as Metamorphosis began may explain this.`,
      `${ours}. The brief immunity as Metamorphosis began may explain this.`,
      `${ours}. Possible explanations include Glimpse (own) and brief immunity at the start of Metamorphosis`,
      "0:19  [CC ON ENEMY]   5(HDHunter) ← Cyclone (by 3(BDruid)) logged IMMUNE. The brief immunity as Metamorphosis began may explain this.",
    ])
      expect(
        checkDemonFormStartNote(withLegend(withDemonFormNote(theirs, M), l)),
        l,
      ).toHaveLength(1);
  });

  it("有短句没有图例、图例缺禁止语、图例印两份:失败", () => {
    const l = withDemonFormNote(theirs, M);
    const legend = [...demonFormNoteLegend([l])];
    expect(checkDemonFormStartNote([l])).toHaveLength(1);
    expect(checkDemonFormStartNote([...legend.slice(0, -1), l])).toHaveLength(
      1,
    );
    expect(checkDemonFormStartNote([...legend, ...legend, l])).toHaveLength(1);
  });

  it("有图例没有短句:失败;都没有:通过", () => {
    const legend = demonFormNoteLegend([withDemonFormNote(theirs, M)]);
    expect(checkDemonFormStartNote([...legend, theirs])).toHaveLength(1);
    expect(checkDemonFormStartNote([theirs, ours, cast])).toEqual([]);
  });

  it("图例的变形类型与行不符:失败", () => {
    expect(
      checkDemonFormStartNote([
        ...demonFormNoteLegend([withDemonFormNote(theirs, V)]),
        withDemonFormNote(theirs, M),
      ]),
    ).toHaveLength(1);
  });
});
