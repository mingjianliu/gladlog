/** FIX-META-CC: the gate on the demon-form note, its legend and its prohibition. */
import {
  demonFormCastTag,
  demonFormNoteLegend,
  withDemonFormNote,
} from "@gladlog/analysis/src/context/timelineSections/demonFormStartNote";
import { describe, expect, it } from "vitest";

import {
  checkCcAvoidedLandedConsistency,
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
      withDemonFormNote(ours, V),
      withDemonFormNote(`${ours}; Glimpse (own) active`, M),
      withDemonFormNote(`${ours} (DR: Disorient Immune)`, V),
      `${cast}${demonFormCastTag(V, false)} | dampening: 4%`,
    ];
    expect(checkDemonFormStartNote(withLegend(...l))).toEqual([]);
    expect(checkCcNotLandedLines(l)).toEqual([]);
    expect(checkCcAvoidedMissType(l)).toEqual([]);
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
      "0:19  [CC ON ENEMY]   5(HDHunter) ← Cyclone (by 3(BDruid)) logged IMMUNE. The brief immunity as Metamorphosis began may explain this.",
    ])
      expect(
        checkDemonFormStartNote(withLegend(withDemonFormNote(ours, M), l)),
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

  it("行尾有 recast landed 时加说明:落地一致性检查仍读得到它", () => {
    const landed =
      "2:23  [CC ON TEAM]   2(HDHunter) ← Cyclone (by 5(BDruid)) | trinket: used";
    const noted = withDemonFormNote(`${ours} — recast landed +0.9s`, M);
    expect(
      checkCcAvoidedLandedConsistency([withDemonFormNote(ours, M), landed]),
    ).toHaveLength(1);
    expect(checkCcAvoidedLandedConsistency([noted, landed])).toEqual([]);
  });

  it("整合后须通过(FIX-CCREASON 定稿文字):三项并存的列表行通过;改写或缺一项失败", () => {
    const l = withDemonFormNote(
      `${ours}. Possible explanations include Glimpse (own) and DR: Disorient Immune.`,
      M,
    );
    expect(checkDemonFormStartNote(withLegend(l))).toEqual([]);
    for (const bad of [
      l.replace("Possible explanations include", "The explanations are"),
      l.replace("DR: Disorient Immune, ", ""),
    ])
      expect(
        checkDemonFormStartNote([...demonFormNoteLegend([l]), bad]),
        bad,
      ).not.toEqual([]);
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
