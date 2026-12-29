import {
  formatRootReachabilityEntries,
  type IRootInstance,
  ROOT_SAMPLED_SECONDS_LEGEND,
} from "@gladlog/analysis/src/utils/rootReachability";

import { checkRootSampledSeconds } from "../src/quality/promptQualityCheck";

// Question 20, option B (user ruling 2026-12-27): the gate reads the count
// through the producer's own pattern.
describe("门规:[ROOT] 行用采样格数表达", () => {
  const produced = (over: Partial<IRootInstance>) =>
    "6:16  " +
    formatRootReachabilityEntries(
      [
        {
          atSeconds: 376,
          durationSeconds: 2.2,
          spellId: "102359",
          spellName: "Mass Entanglement",
          rootedId: "h",
          rootedName: "2(RDruid)",
          rootedIsFriendly: true,
          rootedRole: "healer",
          sourceLabel: "5(BDruid)",
          unreachableSeconds: 3,
          significant: true,
          worstAlly: { name: "1(DWarlock)", seconds: 3 },
          ...over,
        } as IRootInstance,
      ],
      "o",
      undefined,
      undefined,
      true,
    )[0]!.line;

  it("生成侧的三种角色的行 + 图例:通过", () => {
    expect(
      checkRootSampledSeconds([
        ROOT_SAMPLED_SECONDS_LEGEND,
        produced({}),
        produced({ rootedRole: "melee" }),
        produced({ rootedRole: "ranged" }),
        produced({ worstAlly: { name: "1(DWarlock)", seconds: 1 } }),
      ]),
    ).toEqual([]);
  });

  it("没有 [ROOT] 行也没有图例:通过", () => {
    expect(
      checkRootSampledSeconds(["0:10  [STATE]   friends 1(X):90"]),
    ).toEqual([]);
  });

  it("旧写法(for 3s)的行:判红", () => {
    const old = produced({}).replace("in 3 sampled seconds", "for 3s");
    const f = checkRootSampledSeconds([ROOT_SAMPLED_SECONDS_LEGEND, old]);
    expect(f).toHaveLength(2);
    expect(f[0]).toContain("没有用采样格数");
    expect(f[1]).toContain("写成了时长");
  });

  it("有行没有图例、没有行却有图例:都判红", () => {
    expect(checkRootSampledSeconds([produced({})])).toEqual([
      "有 [ROOT] 行,但没有印 in N sampled seconds 的图例",
    ]);
    expect(checkRootSampledSeconds([ROOT_SAMPLED_SECONDS_LEGEND])).toEqual([
      "没有 [ROOT] 行,却印了 in N sampled seconds 的图例",
    ]);
  });

  it("图例正文里提到 [ROOT] 不算一条行", () => {
    expect(
      checkRootSampledSeconds([
        "  [ROOT] = a root that left its target unable to reach anyone",
      ]),
    ).toEqual([]);
  });
});
