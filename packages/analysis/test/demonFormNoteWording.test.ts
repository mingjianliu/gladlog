/**
 * FIX-META-CC: the note's words on finished lines, fed directly.
 *
 * 整合后须通过: the "either … or" lines are FIX-CCREASON's final text, which
 * this branch does not render yet. Once that fix is under this one, its
 * end-to-end case replaces the direct feed here.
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
  "1:25  [CC AVOIDED?]   1(DDHunter): Fear (by 4(AWarlock)) logged IMMUNE";
const M = "Metamorphosis" as const;
const V = "Void Metamorphosis" as const;

describe("变形免疫说明的措辞", () => {
  it.each([
    ["", `. The brief immunity as ${M} began may explain this.`],
    [
      " — recast landed +1.2s",
      `. The brief immunity as ${M} began may explain this.`,
    ],
    [
      " (DR: Disorient Immune)",
      `. The brief immunity as ${M} began may also explain this.`,
    ],
    [
      "; Glimpse (own) active",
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

  it.each([
    "; either Glimpse (own) or DR: Disorient Immune",
    "; either Nullifying Shroud (from 2(PEvoker)) or DR: Disorient Immune — recast landed +0.8s",
  ])("整合后须通过(FIX-CCREASON 定稿文字)%j:说明前句没有列尽", (tail) => {
    const line = withDemonFormNote(HEAD + tail, V);
    expect(line).toBe(
      `${HEAD}${tail}. Not only these two: the brief immunity as ${V} began is also possible.`,
    );
    expect(readDemonFormNote(line)).toEqual({
      form: V,
      rest: HEAD + tail,
      third: true,
    });
    const legend = demonFormNoteLegend([line]).join("\n");
    expect(legend).toContain("the log confirms none of the three");
    expect(
      demonFormNoteLegend([withDemonFormNote(HEAD, V)]).join("\n"),
    ).not.toContain("three");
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
        third: false,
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
