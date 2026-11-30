import { describe, expect, it } from "vitest";

import {
  exposureRefCandidates,
  formatExposureEnemyRef,
} from "../src/utils/exposureEnemyRef";

interface IU {
  id: string;
  spec: string;
  label: string;
}

const roster: IU[] = [
  { id: "a", spec: "Survival Hunter", label: "1(SHunter)" },
  { id: "b", spec: "Survival Hunter", label: "2(SHunter)" },
  { id: "c", spec: "Vengeance Demon Hunter", label: "3(VDH)" },
];
const resolve = (ref: string): string[] =>
  exposureRefCandidates(
    ref,
    roster,
    (u) => u.spec,
    (label) => roster.find((u) => u.label === label),
  ).map((u) => u.id);

describe("exposureEnemyRef:渲染端写、门规读同一套称呼", () => {
  it("同专精被两个带威胁的敌人共用时印标签，否则印裸专精", () => {
    expect(formatExposureEnemyRef("Survival Hunter", "1(SHunter)", true)).toBe(
      "Survival Hunter (1(SHunter))",
    );
    expect(formatExposureEnemyRef("Survival Hunter", "1(SHunter)", false)).toBe(
      "Survival Hunter",
    );
  });

  it("裸专精指该专精的每个敌人，名册里另一个不带威胁的同专精敌人也在内(bundle B #6)", () => {
    expect(resolve("Survival Hunter")).toEqual(["a", "b"]);
    expect(resolve("Vengeance Demon Hunter")).toEqual(["c"]);
  });

  it("带标签的称呼只指那个单位;标签解析不到时没有候选", () => {
    expect(resolve("Survival Hunter (2(SHunter))")).toEqual(["b"]);
    expect(resolve("Survival Hunter (9(SHunter))")).toEqual([]);
  });

  it("渲染端写出的每个称呼都能读回到写它的那个敌人", () => {
    for (const u of roster)
      for (const shared of [true, false])
        expect(
          resolve(formatExposureEnemyRef(u.spec, u.label, shared)),
        ).toContain(u.id);
  });
});
