/**
 * Question 20, option B (user ruling 2026-12-27): a `[ROOT]` line's reach
 * count is sample cells, and the line says so. 383f093b r0 6:16 printed
 * `rooted … for 2.2s — … out of range/LoS for 3s`: three cells of a 2.2 s
 * root. Every line stays; only the wording of the count and its legend
 * changed.
 */
import { describe, expect, it } from "vitest";

import {
  formatRootReachabilityEntries,
  type IRootInstance,
  ROOT_REACH_COUNT_ANY_WORDING_RE_SRC,
  ROOT_SAMPLED_SECONDS_LEGEND,
  ROOT_SAMPLED_SECONDS_RE_SRC,
  rootSampledSecondsPhrase,
  rootSweptSeconds,
} from "../src/utils/rootReachability";

const inst = (over: Partial<IRootInstance>): IRootInstance =>
  ({
    atSeconds: 376,
    durationSeconds: 2.2,
    spellId: "102359",
    spellName: "Mass Entanglement",
    rootedId: "h",
    rootedName: "Healer",
    rootedIsFriendly: true,
    rootedRole: "healer",
    sourceLabel: "Druid",
    unreachableSeconds: 3,
    significant: true,
    ...over,
  }) as IRootInstance;
const lineOf = (over: Partial<IRootInstance>, movement = true) =>
  formatRootReachabilityEntries(
    [inst(over)],
    "owner",
    undefined,
    undefined,
    movement,
  )[0]!.line;
const RE = new RegExp(ROOT_SAMPLED_SECONDS_RE_SRC);

describe("[ROOT] 行用采样格数表达够不着的次数(第 20 题 B)", () => {
  it("2.2 秒的定身占 3 个采样格:格数可以大于定身时长,这是格子不是时长", () => {
    // 376.4–378.6: 376 overlaps 0.6 s, 377 a whole second, 378 0.6 s
    expect(rootSweptSeconds({ fromS: 376.4, toS: 378.6 })).toEqual([
      376, 377, 378,
    ]);
  });

  it("治疗(383f093b r0 6:16 的形状):写队友的采样格数,不再写 for 3s", () => {
    const line = lineOf({ worstAlly: { name: "Mate", seconds: 3 } });
    expect(line).toBe(
      "[ROOT]   Mass Entanglement (from Druid) rooted friendly Healer (healer) for 2.2s — Mate (taking damage) out of range/LoS in 3 sampled seconds — position-based reach estimate",
    );
    expect(line).not.toMatch(/LoS for \d+s/);
    expect(RE.exec(line)![1]).toBe("3");
  });

  it("治疗:行上印的是该队友的格数,可以小于上榜用的总格数", () => {
    const line = lineOf({
      unreachableSeconds: 4,
      worstAlly: { name: "Mate", seconds: 1 },
    });
    expect(line).toContain("out of range/LoS in 1 sampled second —");
    expect(RE.exec(line)![1]).toBe("1");
  });

  it("近战与远程各自的说法", () => {
    expect(
      lineOf({
        rootedRole: "melee",
        durationSeconds: 2.9,
        unreachableSeconds: 3,
      }),
    ).toContain(
      "for 2.9s — nearest enemy beyond 12yd in 3 sampled seconds — position-based reach estimate",
    );
    expect(
      lineOf({
        rootedRole: "ranged",
        durationSeconds: 6,
        unreachableSeconds: 5,
      }),
    ).toContain("for 6.0s — no enemy in range/LoS in 5 sampled seconds —");
  });

  it("旧措辞的那一支(could not attack)同样改说法", () => {
    expect(
      lineOf({ rootedRole: "melee", unreachableSeconds: 3 }, false),
    ).toContain("beyond 12yd in 3 sampled seconds — could not attack");
  });

  it("措辞与读回的模式成对", () => {
    for (const n of [1, 2, 3, 10]) {
      const m = RE.exec(`x ${rootSampledSecondsPhrase(n)} — y`);
      expect(m && Number(m[1])).toBe(n);
    }
    expect(RE.test("out of range/LoS for 3s")).toBe(false);
  });

  it("历史输出的读者两种写法都读(只有门规用严格模式)", () => {
    const any = new RegExp(ROOT_REACH_COUNT_ANY_WORDING_RE_SRC);
    expect(any.exec("out of range/LoS for 3s — could not")![1]).toBe("3");
    expect(
      any.exec("beyond 12yd in 4 sampled seconds — position-based")![1],
    ).toBe("4");
    expect(any.exec("LoS in 1 sampled second — x")![1]).toBe("1");
    expect(any.test("rooted friendly 1(X) (melee)")).toBe(false);
  });

  it("图例说明:与定身重叠半秒、格首取位置、不是连续时长、不能推出一定无法施法、治疗行的差别", () => {
    for (const part of [
      "each overlapping the root by half a second or more",
      "read from the positions at its start",
      "it can exceed the root's printed length",
      "its first second can be read just before the root landed",
      "neither one continuous stretch nor proof that no cast was possible",
      "On a healer's line N is the named ally's count",
      "which can be higher",
    ])
      expect(ROOT_SAMPLED_SECONDS_LEGEND).toContain(part);
  });
});
