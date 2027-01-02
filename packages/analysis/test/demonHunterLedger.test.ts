import {
  type AtomicArenaCombat,
  CombatUnitClass as Class,
  CombatUnitSpec as Spec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  cdAvailableAt,
  cdChargesReadyAt,
  cooldownEntryExactAt,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import {
  makeAuraEvent,
  makeCombat,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(ensureAnalysisData);
const start = Date.UTC(2026, 11, 14);
const id = "Player-1";
const talent = (id1: number, id2: number) => ({ id1, id2, count: 1 });
const T = {
  reapCharge: talent(110009, 136499),
  craving: talent(107770, 133106),
  metamorphosis: talent(107340, 132282),
  violentTransformation: talent(110115, 136622),
  umbralBlade: talent(107997, 133368),
  voidpurge: talent(110174, 136699),
  massAcceleration: talent(109447, 135665),
  unhinderedAssault: talent(94911, 123047),
};
type Row = ["cast" | "on" | "off" | "fury", string, number];

/** a level-90 stat block (`hasteRating.ts`): haste 7th to 9th from the end */
const stats = (haste: number) =>
  Array.from({ length: 22 }, (_, i) => (i >= 13 && i <= 15 ? haste : 0));

function ledger(
  spec: Spec,
  talents: object[] | undefined,
  rows: Row[],
  haste?: number,
  endS = 100,
) {
  const sorted = [...rows].sort((a, b) => a[2] - b[2]);
  const casts: object[] = [];
  const auras: object[] = [];
  for (const [kind, spell, s] of sorted) {
    const at = start + s * 1000;
    if (kind === "cast")
      casts.push(makeSpellCastEvent(spell, at, "Player-2", "Enemy", id));
    else
      auras.push(
        makeAuraEvent(
          kind === "fury"
            ? LogEvent.SPELL_ENERGIZE
            : kind === "on"
              ? LogEvent.SPELL_AURA_APPLIED
              : LogEvent.SPELL_AURA_REMOVED,
          spell,
          at,
          id,
          id,
          "BUFF",
        ),
      );
  }
  const unit = makeUnit(id, {
    class: Class.DemonHunter,
    spec,
    info: {
      specId: Number(spec),
      equipment: [],
      pvpTalents: [],
      talents,
      ...(haste === undefined ? {} : { statValues: stats(haste) }),
    },
    spellCastEvents: casts,
    auraEvents: auras,
    actionOut: auras,
  });
  const combat = {
    ...makeCombat(start, start + endS * 1000),
    units: { [id]: unit },
  } as unknown as AtomicArenaCombat;
  return (spell: string) => unitCooldownEntry(unit, combat, spell)!;
}
/** first tenth of a second from `from` on at which a charge is in hand */
function back(entry: ReturnType<ReturnType<typeof ledger>>, from: number) {
  for (let s = from; s < 100; s = Math.round((s + 0.1) * 10) / 10)
    if (cdAvailableAt(entry, s)) return s;
  return Infinity;
}

describe("吞噬:收割的充能", () => {
  const base = [T.reapCharge, T.metamorphosis, T.craving];
  const spent: Row[] = [
    ["cast", "1226019", 10],
    ["cast", "1245453", 12],
  ];
  it("每次吞噬减 1 秒", () => {
    const plain = ledger(Spec.DemonHunter_Devourer, base, spent);
    const fed = ledger(Spec.DemonHunter_Devourer, base, [
      ...spent,
      ["cast", "1217610", 13],
      ["cast", "1217610", 14],
    ]);
    expect(back(plain("1226019"), 12.1) - back(fed("1226019"), 12.1)).toBeCloseTo(2, 5);
  });
  it("噬欲时刻返一层,不是两层", () => {
    const e = ledger(Spec.DemonHunter_Devourer, base, [
      ...spent,
      ["on", "1238495", 14],
    ])("1226019");
    expect(cdChargesReadyAt(e, 15)).toBe(1);
  });
  it("没点晦暗之刃不吃急速,点了才吃", () => {
    const read = (talents: object[]) =>
      ledger(Spec.DemonHunter_Devourer, talents, spent, 880)("1226019");
    expect(read(base).cooldownSeconds).toBe(8);
    expect(back(read(base), 12.1)).toBeCloseTo(17.5, 5);
    const umbral = read([...base, T.umbralBlade]);
    expect(umbral.unhastedCooldownSeconds).toBe(8);
    expect(umbral.cooldownSeconds).toBeLessThan(7);
  });
  it("根除不写成功行,也花一层", () => {
    const e = ledger(Spec.DemonHunter_Devourer, base, [
      ["cast", "1226019", 10],
      ["on", "1239524", 11],
      ["fury", "1261679", 12],
      ["off", "1239524", 12],
    ])("1226019");
    expect(cdChargesReadyAt(e, 13)).toBe(0);
    expect(back(e, 12.1)).toBeCloseTo(17.5, 5);
  });
  it("灌注让点了晦暗之刃的收割更快转好", () => {
    const rows: Row[] = [["on", "10060", 9], ...spent];
    const at = (talents: object[]) =>
      back(ledger(Spec.DemonHunter_Devourer, talents, rows)("1226019"), 12.1);
    expect(at(base)).toBeCloseTo(17.5, 5);
    // 8 s of work at 1.2 from the first press on
    expect(at([...base, T.umbralBlade])).toBeCloseTo(16.2, 5);
  });
  it("质量加速:进虚空变形返一层", () => {
    const rows: Row[] = [...spent, ["on", "1217607", 14]];
    const charges = (talents: object[]) =>
      cdChargesReadyAt(
        ledger(Spec.DemonHunter_Devourer, talents, rows)("1226019"),
        15,
      );
    expect(charges(base)).toBe(0);
    expect(charges([...base, T.massAcceleration])).toBe(1);
  });
});

describe("吞噬:不吃急速的充能", () => {
  it("灵魂献祭、虚空之刃按原时长恢复", () => {
    const at = ledger(
      Spec.DemonHunter_Devourer,
      [T.metamorphosis],
      [
        ["cast", "1241937", 10],
        ["cast", "1245412", 10],
      ],
      880,
    );
    expect(at("1241937").cooldownSeconds).toBe(60);
    expect(at("1245412").cooldownSeconds).toBe(30);
  });
});

describe("吞噬:虚空射线只在虚空变形里有冷却", () => {
  const read = (rows: Row[], extra: object[] = [], haste?: number) =>
    ledger(
      Spec.DemonHunter_Devourer,
      [T.metamorphosis, ...extra],
      rows,
      haste,
    )("473728");
  it("形态外按下不进冷却", () => {
    const e = read([["cast", "473728", 10]]);
    expect(back(e, 10.1)).toBe(10.1);
  });
  it("形态内 16 秒,点虚空净化 13.5 秒", () => {
    const rows: Row[] = [
      ["on", "1217607", 5],
      ["cast", "473728", 10],
    ];
    expect(back(read(rows), 10.1)).toBeCloseTo(25.5, 5);
    expect(back(read(rows, [T.voidpurge]), 10.1)).toBeCloseTo(23, 5);
    const hasted = read(rows, [], 880);
    expect(hasted.unhastedCooldownSeconds).toBe(16);
    expect(hasted.cooldownSeconds).toBeLessThan(14);
  });
  it("离开形态立刻转好", () => {
    const e = read([
      ["on", "1217607", 5],
      ["cast", "473728", 10],
      ["off", "1217607", 14],
    ]);
    expect(back(e, 10.1)).toBeCloseTo(13.5, 5);
  });
});

describe("浩劫", () => {
  it("恶魔变形的 20% 急速让邪能之刃更早转好", () => {
    const e = ledger(Spec.DemonHunter_Havoc, [], [
      ["on", "162264", 8],
      ["cast", "232893", 10],
      ["off", "162264", 30],
    ])("232893");
    expect(back(e, 10.1)).toBeCloseTo(19.5, 5);
  });
});

/** when the spell is back, read at `s` on the exact model */
const exactBack = (
  e: ReturnType<ReturnType<typeof ledger>>,
  s: number,
): number => {
  const read = cooldownEntryExactAt(e, s)!;
  return read.remainingS ? s + read.remainingS : read.readySinceS!;
};

describe("审查第一轮的反例", () => {
  const entered: Row[] = [
    ["off", "1225789", 45],
    ["on", "1217607", 45],
  ];
  it("单层充能:根除之后的吞噬照样减秒", () => {
    const e = ledger(
      Spec.DemonHunter_Devourer,
      [T.metamorphosis, T.craving],
      [
        ...entered,
        ["on", "1239524", 50],
        ["fury", "1261679", 51],
        ["off", "1239524", 51],
        ["cast", "1217610", 53],
        ["cast", "1217610", 55],
      ],
    )("1226019");
    expect(e.charges).toBe(1);
    expect(exactBack(e, 56.5)).toBeCloseTo(57, 5);
  });

  const spentInForm: Row[] = [
    ...entered,
    ["cast", "1245453", 47],
    ["cast", "1245453", 49],
  ];
  it("形态光环重报不是又进了一次形态", () => {
    const talents = [T.metamorphosis, T.massAcceleration, T.reapCharge];
    const at = (rows: Row[]) =>
      cdChargesReadyAt(
        ledger(Spec.DemonHunter_Devourer, talents, rows)("1226019"),
        51,
      );
    expect(at([...spentInForm, ["on", "1217607", 50]])).toBe(0);
    // removed and applied again a millisecond later: the same form
    expect(
      at([
        ...spentInForm,
        ["off", "1217607", 50],
        ["on", "1217607", 50.001],
        ["off", "1217607", 66],
      ]),
    ).toBe(0);
    // a real second entry still returns one
    expect(
      at([...spentInForm, ["off", "1217607", 49.5], ["on", "1217607", 50]]),
    ).toBe(1);
  });
  it("猛烈变形:重报也不重置灵魂献祭", () => {
    const read = (rows: Row[]) =>
      ledger(
        Spec.DemonHunter_Devourer,
        [T.metamorphosis, T.violentTransformation],
        [...entered, ["cast", "1241937", 47], ...rows],
      )("1241937");
    expect(exactBack(read([["on", "1217607", 50]]), 51)).toBeCloseTo(107, 5);
    expect(
      exactBack(read([["off", "1217607", 49], ["on", "1217607", 50]]), 51),
    ).toBeCloseTo(50, 5);
  });
  it("形态重报、重播都不让虚空射线提前转好", () => {
    const read = (rows: Row[]) =>
      exactBack(
        ledger(Spec.DemonHunter_Devourer, [T.metamorphosis], [
          ...entered,
          ["cast", "473728", 50],
          ...rows,
        ])("473728"),
        55,
      );
    expect(
      read([
        ["off", "1217607", 54],
        ["on", "1217607", 54.001],
        ["off", "1217607", 68],
      ]),
    ).toBeCloseTo(66, 5);
    expect(read([["on", "1217607", 54], ["off", "1217607", 68]])).toBeCloseTo(
      66,
      5,
    );
    expect(read([["off", "1217607", 54]])).toBeCloseTo(54, 5);
  });
  it("没有天赋信息时,出形态也重置虚空射线、吞噬也减秒", () => {
    const at = ledger(Spec.DemonHunter_Devourer, undefined, [
      ...entered,
      ["cast", "1245453", 46],
      ["cast", "1217610", 48],
      ["cast", "473728", 50],
      ["off", "1217607", 54],
    ]);
    expect(exactBack(at("473728"), 55)).toBeCloseTo(54, 5);
    expect(exactBack(at("1226019"), 47)).toBeCloseTo(53, 5);
  });
  it("复仇专精的答案与本族改动前一样", () => {
    for (const [spell, back] of [
      ["258920", 25],
      ["203720", 30],
    ] as const) {
      const e = ledger(Spec.DemonHunter_Vengeance, [], [
        ["on", "10060", 9],
        ["cast", spell, 10],
        ["off", "10060", 24],
      ])(spell);
      expect(e.rateWindows).toBeUndefined();
      expect(exactBack(e, 23.5)).toBeCloseTo(back, 5);
    }
  });

  // Review round 2: the first form's REMOVED never reached the log
  const paid = (at: number): Row[] => [
    ["fury", "473671", at],
    ["fury", "473671", at],
    ["off", "1225789", at],
    ["on", "1217607", at],
  ];
  const reentered = (second: Row[], exit: Row[] = []) => {
    const at = ledger(
      Spec.DemonHunter_Devourer,
      [
        T.metamorphosis,
        T.violentTransformation,
        T.massAcceleration,
        T.reapCharge,
      ],
      [
        ...paid(45),
        ["cast", "473728", 50],
        ...exit,
        ["cast", "1241937", 109],
        ["cast", "1245412", 111],
        ["cast", "1226019", 113],
        ["cast", "1226019", 115],
        ...second,
      ],
      undefined,
      150,
    );
    return [
      exactBack(at("1241937"), 119),
      exactBack(at("1245412"), 119),
      cdChargesReadyAt(at("1226019"), 118.5),
    ];
  };
  it("上次形态的移除行缺失:花了魂层的再次进入照样重置", () => {
    expect(reentered(paid(118))).toEqual([118, 118, 1]);
    // the same answers as with the removal in the log
    expect(reentered(paid(118), [["off", "1217607", 65]])).toEqual([
      118, 118, 1,
    ]);
    // the paid row and its re-broadcast are one entry
    expect(
      reentered([
        ...paid(118),
        ["off", "1217607", 118.001],
        ["on", "1217607", 118.002],
      ]),
    ).toEqual([118, 118, 1]);
  });
  it("只有重报、没有花魂层:仍不重置", () => {
    expect(reentered([["on", "1217607", 118]])).toEqual([169, 141, 0]);
  });
  it("移除行缺失不给前一段的虚空射线凭空重置", () => {
    const ray = (rows: Row[]) =>
      exactBack(
        ledger(Spec.DemonHunter_Devourer, [T.metamorphosis], [
          ...paid(45),
          ["cast", "473728", 50],
          ...rows,
        ])("473728"),
        61,
      );
    expect(ray([])).toBeCloseTo(66, 5);
    expect(ray(paid(60))).toBeCloseTo(66, 5);
  });
});
