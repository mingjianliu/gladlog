/** What the opening proof takes as held without a talent
 * (`BASELINE_BUTTONS_BY_SPEC`, genBaselineButtons.ts). */
import { beforeAll, describe, expect, it } from "vitest";

import {
  BASELINE_BUTTONS_BY_SPEC,
  heldBasis,
} from "../src/actionWindows/foeOpening";
import baselineDefensives from "../src/data/baselineDefensivesGenerated.json";
import { ensureAnalysisData } from "../src/data/ensure";
import talentTrees from "../src/data/talentIdMap.json";
import { TALENT_REPLACES_GENERATED } from "../src/data/talentReplacesGenerated";
import { CD_TALENT_MODIFIERS } from "../src/utils/talentModifiers";
import { HERO, rogue, round } from "./support/stackRounds";

type Node = {
  id: number;
  entries: Array<{ id: number; spellId?: number; maxRanks?: number }>;
};
type Tree = {
  specId: number;
  classNodes?: Node[];
  specNodes?: Node[];
  heroNodes?: Node[];
};

beforeAll(() => ensureAnalysisData());

describe("专精自带的按钮", () => {
  it("四十个专精都有;自带的防御技能一个不少", () => {
    expect(Object.keys(BASELINE_BUTTONS_BY_SPEC)).toHaveLength(40);
    for (const [spec, rows] of Object.entries(baselineDefensives.bySpec))
      for (const r of rows)
        expect(BASELINE_BUTTONS_BY_SPEC[spec]).toContain(r.id);
  });

  it("职业自带的在每个专精里,别的专精、别的职业的不在", () => {
    for (const spec of ["259", "260", "261"])
      expect(BASELINE_BUTTONS_BY_SPEC[spec]).toContain("1856"); // Vanish
    expect(BASELINE_BUTTONS_BY_SPEC["258"]).toContain("15286"); // Vampiric Embrace
    expect(BASELINE_BUTTONS_BY_SPEC["257"]).not.toContain("15286");
    expect(BASELINE_BUTTONS_BY_SPEC["70"]).not.toContain("1856");
  });

  it("种族技能、宠物技能不算:日志里没有种族,宠物可能不在", () => {
    const all = new Set(Object.values(BASELINE_BUTTONS_BY_SPEC).flat());
    for (const id of ["20572", "33702", "33697", "19647", "272682"])
      expect(all.has(id)).toBe(false);
  });

  it("被天赋顶掉的自带按钮不算持有:没点那个天赋才算", () => {
    // every pair of a baseline button and a talent of the spec that puts
    // another in its place for good
    const pairs = Object.entries(BASELINE_BUTTONS_BY_SPEC).flatMap(
      ([spec, ids]) => {
        const tree = (talentTrees as Tree[]).find((t) => String(t.specId) === spec)!;
        const nodes = [tree.classNodes, tree.specNodes, tree.heroNodes]
          .flatMap((n) => n ?? []);
        const takes = (talentSpellId: string) =>
          nodes.flatMap((n) =>
            n.entries
              .filter((e) => String(e.spellId) === talentSpellId)
              .map((e) => ({ id1: n.id, id2: e.id, count: e.maxRanks ?? 1 })),
          );
        return ids.flatMap((id) => [
          ...(CD_TALENT_MODIFIERS[id] ?? [])
            .filter((m) => m.effect === "replace_spell" && !m.isConditional)
            .map((m) => m.talentSpellId),
          ...Object.entries(TALENT_REPLACES_GENERATED)
            .filter(([, gone]) => gone.includes(id))
            .map(([talent]) => talent),
        ].flatMap((talent) => takes(talent).map((entry) => ({ spec, id, talent, entry }))));
      },
    );
    expect(pairs.length).toBeGreaterThan(5);
    const held = pairs.flatMap(({ spec, id, talent, entry }) => {
      const unit = round({
        ...rogue,
        spec: spec as never,
        info: { ...rogue.info, talents: [entry] } as never,
      }).units[HERO]!;
      const basis = heldBasis(unit, id);
      return basis ? [`${spec} ${id} beside ${talent}: ${basis}`] : [];
    });
    expect(held).toEqual([]);
  });

  it("PvP 天赋给的按钮按天赋自己的编号认:救赎之魂 215769 由 215982 带来", () => {
    const priest = (pvpTalents: string[]) =>
      round({
        ...rogue,
        spec: "257" as never,
        info: { ...rogue.info, pvpTalents } as never,
      }).units[HERO]!;
    expect(heldBasis(priest(["215982"]), "215769")).toBe("pvp-talent");
    expect(heldBasis(priest([]), "215769")).toBeUndefined();
  });
});
