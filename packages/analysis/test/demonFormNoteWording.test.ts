/**
 * FIX-META-CC: the note's words on finished lines, fed directly.
 *
 * 整合后须通过: the "Possible explanations include X and Y." lines are
 * FIX-CCREASON's final text (2026-12-27: a plain list, no "either … or"),
 * which this branch does not render yet. Once that fix is under this one, its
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

  // 整合后须通过: the inputs are FIX-CCREASON's final outcome text
  it.each([
    [
      ". Possible explanations include Glimpse (own) and DR: Disorient Immune.",
      "",
      "Glimpse (own), DR: Disorient Immune",
    ],
    [
      " — recast landed +0.8s. Possible explanations include Nullifying Shroud (from 2(PEvoker)) and DR: Disorient Immune.",
      " — recast landed +0.8s",
      "Nullifying Shroud (from 2(PEvoker)), DR: Disorient Immune",
    ],
  ])(
    "整合后须通过:已是列举句 %j → 往列表里加一项,不另起短句",
    (tail, recast, two) => {
      for (const form of [M, V]) {
        const line = withDemonFormNote(HEAD + tail, form);
        expect(line).toBe(
          `${HEAD}${recast}. Possible explanations include ${two}, and brief immunity at the start of ${form}.`,
        );
        expect(line).not.toMatch(/either|explain this/);
        // 图例与门规按去掉说明后的原行判断:DR 的图例因此照样会印
        expect(readDemonFormNote(line)).toEqual({
          form,
          rest: HEAD + tail,
          listed: true,
        });
      }
    },
  );

  it("整合后须通过:图例按本局出现的行取句", () => {
    const both = `${HEAD}. Possible explanations include Glimpse (own) and DR: Disorient Immune.`;
    const LISTED = "`Possible explanations include …`";
    const g = (...l: string[]) => demonFormNoteLegend(l).join("\n");
    // 只有双因行(变形在别的事件上,或没有):不写列表那句
    expect(g(both)).toBe("");
    expect(g(both, withDemonFormNote(HEAD, M))).not.toContain(LISTED);
    // 只有三因行;两种都有:写一次
    expect(g(withDemonFormNote(both, M)).split(LISTED)).toHaveLength(2);
    expect(g(both, withDemonFormNote(both, M)).split(LISTED)).toHaveLength(2);
    expect(g(withDemonFormNote(both, M))).not.toMatch(/either|two/);
    // 图例只引用这些行里真出现的写法
    const SHORT = "`the brief immunity as Metamorphosis began`";
    const ITEM = "`brief immunity at the start of Metamorphosis`";
    const only = g(withDemonFormNote(both, M));
    expect([only.includes(ITEM), only.includes(SHORT)]).toEqual([true, false]);
    const note = g(withDemonFormNote(HEAD, M));
    expect([note.includes(ITEM), note.includes(SHORT)]).toEqual([false, true]);
    const mixed = g(withDemonFormNote(both, M), withDemonFormNote(HEAD, M));
    expect([mixed.includes(ITEM), mixed.includes(SHORT)]).toEqual([true, true]);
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
        listed: false,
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
