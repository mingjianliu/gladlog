/**
 * FIX-META-CC: the note's words on finished lines, fed directly.
 */
import { describe, expect, it } from "vitest";

import {
  demonFormCastTag,
  demonFormNoteLegend,
  readDemonFormNote,
  withDemonFormNote,
  withoutDemonFormNote,
} from "../src/context/timelineSections/demonFormStartNote";

const HEAD =
  "1:25  [CC NOT LANDED]   5(DDHunter) ← Fear (by 2(AWarlock)) — logged IMMUNE";
const M = "Metamorphosis" as const;
const V = "Void Metamorphosis" as const;

describe("变形免疫说明的措辞", () => {
  it.each([
    ["", `. The brief immunity as ${M} began may explain this.`],
    [
      " (DR: Disorient Immune)",
      `. The brief immunity as ${M} began may also explain this.`,
    ],
    [
      " (Glimpse was up)",
      `. The brief immunity as ${M} began may also explain this.`,
    ],
    [
      " (a Cyclone was on them)",
      `. The brief immunity as ${M} began may also explain this.`,
    ],
  ])("原文 %j 一字不动,后接短句", (tail, note) => {
    const line = withDemonFormNote(HEAD + tail, M);
    expect(line).toBe(HEAD + tail + note);
    expect(withoutDemonFormNote(line)).toBe(HEAD + tail);
  });

  it("我方的 [CC AVOIDED?] 行不归这个句式管:读不出说明", () => {
    const ours =
      "2:23  [CC AVOIDED?]   1(HDHunter): Cyclone (by 4(BDruid)) logged IMMUNE";
    for (const tail of [
      `. The brief immunity as ${M} began may explain this.`,
      `. Possible explanations include Glimpse (own), DR: Disorient Immune, and brief immunity at the start of ${M}.`,
    ])
      expect(readDemonFormNote(ours + tail)).toBeNull();
  });

  it("没有变形:行与标签都不变", () => {
    expect(withDemonFormNote(HEAD, undefined)).toBe(HEAD);
    expect(demonFormCastTag(undefined, true)).toBe("");
    expect(demonFormNoteLegend([HEAD, { gap: 1 }])).toEqual([]);
  });

  it("施法行:点名、带原因、后接别的标签都读得回来", () => {
    for (const [tag, cause] of [
      ["[IMMUNE]", false],
      ["[IMMUNE: 5(HDHunter)]", false],
      ["[IMMUNE — Glimpse was up]", true],
      ["[IMMUNE: 5(HDHunter) — DR: Stun Immune]", true],
    ] as const) {
      const bare = `1:45  [YOU] [CC]   Leg Sweep → 6(RPaladin) ${tag}`;
      const line = `${bare}${demonFormCastTag(V, cause)} | dampening: 4%`;
      expect(readDemonFormNote(line)).toEqual({
        form: V,
        rest: `${bare} | dampening: 4%`,
      });
      expect(
        readDemonFormNote(`${bare}${demonFormCastTag(V, !cause)}`),
      ).toBeNull();
    }
  });

  it("两种变形都出现:图例两种都写,仍只一份", () => {
    const g = demonFormNoteLegend([
      withDemonFormNote(HEAD, M),
      withDemonFormNote(HEAD, V),
    ]).join("\n");
    expect(g.match(/as Metamorphosis began/g)).toHaveLength(1);
    expect(g.match(/as Void Metamorphosis began/g)).toHaveLength(1);
  });
});
