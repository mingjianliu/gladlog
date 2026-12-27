/** FIX-META-CC: the gate on the demon-form note, its legend and its prohibition. */
import {
  demonFormCastTag,
  demonFormNoteLegend,
  withDemonFormNote,
} from "@gladlog/analysis/src/context/timelineSections/demonFormStartNote";
import { describe, expect, it } from "vitest";

import type { DemonFormRefusal } from "../src/quality/demonFormRefusals";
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

describe("说明只写在施法行与 [CC NOT LANDED] 上,并由原始事件证明", () => {
  const roster = [
    '  <unit id="1" name="Me-R" spec="Balance Druid" role="log owner">',
    '  <unit id="3" name="Mate-R" spec="Balance Druid" role="teammate">',
    '  <unit id="5" name="Dh-R" spec="Havoc Demon Hunter" role="enemy">',
    '  <unit id="6" name="Other-R" spec="Devourer Demon Hunter" role="enemy">',
  ];
  const tag = demonFormCastTag(M, false);
  const refusal = (o: Partial<DemonFormRefusal> = {}): DemonFormRefusal => ({
    atMs: 19_062,
    srcUnitId: "P3",
    srcUnitName: "Mate-R",
    destUnitId: "E5",
    destUnitName: "Dh-R",
    spellId: "33786",
    spellName: "Cyclone",
    missType: "IMMUNE",
    control: true,
    lineName: "Cyclone",
    spellNames: ["Cyclone"],
    form: M,
    castAtMs: [19_000],
    ...o,
  });
  const check = (l: string[], refusals?: DemonFormRefusal[]) =>
    checkDemonFormStartNote([...roster, ...withLegend(...l)], refusals);
  const noted = withDemonFormNote(theirs, M);

  it.each([
    "[YOU] [KICK]   Counterspell → 5(HDHunter)",
    "[YOU] [DAMAGE]   Shadow Word: Pain → 5(HDHunter)",
    "[TEAM] [CAST]   3(BDruid) cast Cyclone → 5(HDHunter)",
    "[TEAM] [KICK]   3(BDruid) (Balance Druid): Solar Beam → 5(HDHunter)",
  ])("不是施法行型:%s", (l) => {
    expect(check([`0:19  ${l} [IMMUNE]${tag}`])).toHaveLength(1);
  });

  it("五种施法行型都认", () => {
    for (const l of [
      "[YOU] [CC]   Cyclone → 5(HDHunter)",
      "[YOU] [CD]   Cyclone → 5(HDHunter)",
      "[YOU] [CAST]   Cyclone → 5(HDHunter)",
      "[TEAM] [CC]   3(BDruid) (Balance Druid) cast Cyclone → 5(HDHunter)",
      "[TEAM] [CD]   3(BDruid) (Balance Druid): Cyclone → 5(HDHunter)",
    ]) {
      const line = `0:19  ${l} [IMMUNE]${tag}`;
      expect(check([line]), l).toEqual([]);
      const by = l.startsWith("[YOU]") ? "Me-R" : "Mate-R";
      expect(check([line], [refusal({ srcUnitName: by })]), l).toEqual([]);
    }
  });

  it("有原始事件:技能、目标、施法者、时刻、变形逐项相符才过", () => {
    expect(check([noted], [refusal()])).toEqual([]);
    for (const o of [
      { spellNames: ["Fear"], lineName: "Fear" },
      { control: false },
      { destUnitName: "Other-R" },
      { srcUnitName: "Me-R" },
      { atMs: 21_000 },
      { form: V },
    ] as Array<Partial<DemonFormRefusal>>)
      expect(check([noted], [refusal(o)]), JSON.stringify(o)).toHaveLength(1);
  });

  it("伤害技能印成 [YOU] [CAST]:行型对,但没有控制事件 → 失败", () => {
    const l = `0:19  [YOU] [CAST]   Shadow Word: Pain → 5(HDHunter) [IMMUNE]${tag}`;
    expect(check([l], [refusal({ srcUnitName: "Me-R" })])).toHaveLength(1);
    expect(check([l], [])).toHaveLength(1);
  });

  it("一个事件只证明一行", () => {
    expect(check([noted, noted], [refusal()])).toHaveLength(1);
    // the owner's row and its pet's are two lines; two rows of one unit in one
    // second are one
    const pet = refusal({ srcUnitId: "Pet3" });
    expect(check([noted, noted], [refusal(), pet])).toEqual([]);
    expect(check([noted, noted], [refusal(), refusal()])).toHaveLength(1);
  });

  it("施法行可以早于免疫几秒;点名的目标以标签里的为准", () => {
    const l = `0:17  [YOU] [CC]   Binding Shot [IMMUNE: 5(HDHunter)]${tag}`;
    const e = refusal({
      srcUnitName: "Me-R",
      spellNames: ["Binding Shot"],
      castAtMs: [17_200],
    });
    expect(check([l], [e])).toEqual([]);
    expect(check([l], [{ ...e, destUnitName: "Other-R" }])).toHaveLength(1);
  });

  it("施法行只认免疫实际归属的那次施法所在的秒,不认窗口内别的秒", () => {
    // the constructed Silence: pressed and refused at 8:20.350
    const e = refusal({
      atMs: 500_350,
      srcUnitName: "Me-R",
      spellNames: ["Silence"],
      castAtMs: [500_350],
    });
    const l = (at: string) =>
      `${at}  [YOU] [CC]   Silence → 5(HDHunter) [IMMUNE]${tag}`;
    expect(check([l("8:20")], [e])).toEqual([]);
    for (const at of ["8:18", "8:19", "8:21"])
      expect(check([l(at)], [e]), at).toHaveLength(1);
    // a row that belongs to no logged press stands behind no cast line
    expect(check([l("8:20")], [{ ...e, castAtMs: [] }])).toHaveLength(1);
  });

  const cyclone = (atMs: number, form?: typeof M) =>
    refusal({ atMs, form, castAtMs: [] });

  it("同一秒先有一条不该写的免疫:单列行代表的是它,后一条不能替它作证", () => {
    expect(check([noted], [cyclone(19_100), cyclone(19_700, M)])).toHaveLength(
      1,
    );
    expect(check([noted], [cyclone(19_100, M), cyclone(19_700)])).toEqual([]);
    // the later row can still stand behind its own press's cast line
    const l = `0:19  [TEAM] [CC]   3(BDruid) (Balance Druid) cast Cyclone → 5(HDHunter) [IMMUNE]${tag}`;
    const later = { ...cyclone(19_700, M), castAtMs: [19_650] };
    expect(check([l], [cyclone(19_100), later])).toEqual([]);
  });

  describe("施法行已经表述过的免疫及其重复行,不算单列行的代表", () => {
    // Moonfire refused at .050 stands on its own cast line; a control's row
    // 50 ms later is its twin (`isTwinMissRow`), so the control's own line is
    // about the next one
    const moonfire = (o: Partial<DemonFormRefusal> = {}) =>
      refusal({
        atMs: 19_050,
        spellId: "8921",
        spellName: "Moonfire",
        control: false,
        lineName: "Moonfire",
        spellNames: ["Moonfire"],
        form: undefined,
        castAtMs: [19_050],
        ...o,
      });
    const stated =
      "0:19  [TEAM] [CD]   3(BDruid) (Balance Druid): Moonfire → 5(HDHunter) [IMMUNE]";

    it("后一条该写:说明成立;那条施法行不在,就不成立", () => {
      const rows = [moonfire(), cyclone(19_100), cyclone(19_700, M)];
      expect(check([stated, noted], rows)).toEqual([]);
      expect(check([noted], rows)).toHaveLength(1);
      // the cast line is there, but it states no refusal of this target
      const landed = stated.replace(" [IMMUNE]", "");
      expect(check([landed, noted], rows)).toHaveLength(1);
      const other = stated.replace("5(HDHunter)", "6(DDHunter)");
      expect(check([other, noted], rows)).toHaveLength(1);
    });

    it("反向:前一条该写、后一条不该写", () => {
      const rows = [moonfire(), cyclone(19_100, M), cyclone(19_700)];
      expect(check([stated, noted], rows)).toHaveLength(1);
      expect(check([noted], rows)).toEqual([]);
    });

    it("相隔超过 100 毫秒、名字不同:不是重复行,代表仍是第一条", () => {
      const rows = [
        moonfire({ atMs: 18_990, castAtMs: [18_990] }),
        cyclone(19_100),
        cyclone(19_700, M),
      ];
      const at18 = stated.replace("0:19", "0:18");
      expect(check([at18, noted], rows)).toHaveLength(1);
    });

    it("MISS 一类的标签、不带标签的占用(T494)同样算已表述", () => {
      const rows = (o: Partial<DemonFormRefusal>) => [
        refusal({ atMs: 19_050, castAtMs: [19_050], form: undefined, ...o }),
        cyclone(19_100),
        cyclone(19_700, M),
      ];
      const cc =
        "0:19  [TEAM] [CC]   3(BDruid) (Balance Druid) cast Cyclone → 5(HDHunter)";
      const missed = `${cc} [MISSED on 5(HDHunter)]`;
      expect(check([missed, noted], rows({ missType: "MISS" }))).toEqual([]);
      expect(check([cc, noted], rows({ missType: "MISS" }))).toHaveLength(1);
      // same name, same second, both IMMUNE: every Cyclone row is covered
      expect(check([cc, noted], rows({ untagged: true }))).toHaveLength(1);
      expect(
        check(
          [cc, noted],
          [
            refusal({
              atMs: 19_050,
              spellId: "339",
              spellName: "Entangling Roots",
              spellNames: ["Cyclone"],
              castAtMs: [19_050],
              form: undefined,
              untagged: true,
            }),
            cyclone(19_100),
            cyclone(19_700, M),
          ],
        ),
      ).toEqual([]);
    });
  });
});
