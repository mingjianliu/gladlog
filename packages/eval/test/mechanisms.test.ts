import { describe, expect, it } from "vitest";

import {
  discoverMechanisms,
  mechanismFold,
  type MechanismRow,
  roundGaps,
} from "../scripts/roundState/mechanisms";

const actors = [...Array(100)].map((_, i) => `Player-fixture-${i}`);
const train = actors.filter((x) => mechanismFold(x) === "train").slice(0, 4);
const holdout = actors
  .filter((x) => mechanismFold(x) === "holdout")
  .slice(0, 4);
const feature = "cast:17@8311ms:L122";

function window(
  actor: string,
  ix: number,
  spell: string,
  state: MechanismRow["state"],
  features: MechanismRow["features"],
  build: MechanismRow["build"] = "12.1.7.71423",
): MechanismRow {
  const archive = "archive-" + actor;
  return {
    ref: `${archive}#${ix}|${actor}|${spell}|${ix}|${build}`,
    archive,
    round: `${archive}#${ix}`,
    actor,
    spec: "105",
    build,
    spell,
    name: "button " + spell,
    capacity: 1,
    fromMs: 7000,
    toMs: state === "unexplained" ? 20000 : 46000,
    staticMs: 30000,
    fromLine: 15,
    toLine: 200,
    modeledRemainingMs: state === "unexplained" ? 17000 : 0,
    state,
    reason: "test fact",
    features,
  };
}

function associated(spell: string, replicate = true) {
  return [...train, ...holdout].flatMap((actor) =>
    [...Array(3)].flatMap((_, n) => [
      window(
        actor,
        n,
        spell,
        replicate || train.includes(actor) ? "unexplained" : "control",
        [feature],
      ),
      window(actor, n + 3, spell, "control", []),
      window(actor, n + 6, spell, "explained", [feature]),
    ]),
  );
}

describe("cooldown mechanism discovery", () => {
  it("用角色隔离保留集确认关联，并且同一关联覆盖多技能", () => {
    const result = discoverMechanisms([
      ...associated("31"),
      ...associated("42"),
    ]);
    expect(result.hypotheses).toHaveLength(2);
    expect(result.hypotheses.every((lead) => lead.replicated)).toBe(true);
    expect(result.hypotheses[0]?.holdout.withinActor).toEqual({
      matchedActors: 4,
      difference: 1,
    });
    expect(result.hypotheses[0]?.evidence).toMatchObject({
      level: "hypothesis",
      refs: expect.arrayContaining([expect.stringContaining(feature)]),
    });
    expect(result.crossSpell[0]?.spells).toEqual(["31", "42"]);
    expect(result.summary.states.explained).toBe(48);
  });

  it("保留训练线索，保留组无关联时不宣称复现", () => {
    const result = discoverMechanisms(associated("31", false));
    expect(result.hypotheses[0]?.train.difference).toBe(1);
    expect(result.hypotheses[0]?.holdout.difference).toBe(0);
    expect(result.hypotheses[0]?.replicated).toBe(false);
    expect(result.crossSpell).toEqual([]);
  });

  it("去除跨视角重复并剔除冲突记录；没有等长窗口就不计入特征对照", () => {
    const original = associated("31");
    const early = window("Player-short", 2, "39", "unexplained", null);
    const result = discoverMechanisms([
      ...original,
      ...original,
      early,
      { ...original[0]!, state: "ambiguous" },
    ]);
    expect(result.summary.uniqueRows).toBe(original.length);
    expect(result.summary.states.unexplained).toBe(24);
    expect(result.summary.associationEligible).toBe(47);
    expect(result.hypotheses[0]?.replicated).toBe(true);
  });

  it("版本比较只使用明确版本，并在独立角色上检查同方向漂移", () => {
    const rows = [...train, ...holdout].flatMap((actor) =>
      [...Array(3)].flatMap((_, i) => [
        window(actor, i, "42", "control", [], "12.1.7.71423"),
        window(actor, i + 3, "42", "unexplained", [], "12.1.7.71500"),
        window(actor, i + 6, "42", "control", [], null),
      ]),
    );
    const result = discoverMechanisms(rows);
    expect(result.summary.unknownBuild).toBe(24);
    expect(result.versionDrift).toHaveLength(1);
    expect(result.versionDrift[0]).toMatchObject({
      older: "12.1.7.71423",
      newer: "12.1.7.71500",
      replicated: true,
      evidence: { level: "hypothesis" },
    });
  });
});

it("保留整段对照时间无事件的缺口，避免把未见事件当成没有触发", () => {
  const lines = [
    "36.102",
    "36.103",
    "44.706",
    "44.713",
    "50.712",
    "56.712",
  ].map((t) => "11/30/2026 20:10:" + t + "-8  SPELL_CAST_SUCCESS");
  const gaps = roundGaps({
    start: 0,
    roundEndAt: Number.MAX_SAFE_INTEGER,
    rawLines: lines,
  });
  expect(gaps.map(([from, to]) => to - from)).toEqual([8603, 6000]);
  expect(
    roundGaps({ start: gaps[0][1], roundEndAt: gaps[1][0], rawLines: lines }),
  ).toEqual([]);
});
