import {
  KILL_WINDOW_CAST_BAR_BEGUN_LEGEND,
  ownerCcBarsBegunClause,
  parseKillWindowCastBarsBegun,
} from "@gladlog/analysis/src/utils/healerOffenseAnalysis";

import { checkKillWindowCastBarBegun } from "../src/quality/promptQualityCheck";

// Advice repair 02 (C9): the gate reads the clause back through the
// producer's own parser.
describe("门规:击杀窗口行的 cast bar begun inside", () => {
  const line = (span: string, clause: string, tag = "KILL WINDOW") =>
    `  [${tag}] ${span} on Holy Priest (P6): team offensive CDs ready at 1:10: Volley; your CC ready: Cyclone (enemy healer DR: 50%); you cast no CC${clause}; your damage on it 0k; free 16s of 19s, team min HP 36%; target defenseless 1:10–1:37.`;
  const clause = ownerCcBarsBegunClause({
    ownerCcBarsBegun: [
      { spellName: "Cyclone", atSeconds: 74 },
      { spellName: "Mass Entanglement", atSeconds: 80 },
    ],
  });

  it("生成侧写出的子句,读回是同一组时刻", () => {
    expect(clause).toBe(
      " (cast bar begun inside: Cyclone 1:14, Mass Entanglement 1:20)",
    );
    expect(parseKillWindowCastBarsBegun(line("1:13–1:32", clause))).toEqual({
      from: "1:13",
      to: "1:32",
      bars: ["1:14", "1:20"],
    });
    expect(parseKillWindowCastBarsBegun(line("1:13–1:32", ""))).toBeUndefined();
  });

  it("时刻在窗口内、带图例:通过([VULNERABLE] 行同样)", () => {
    for (const tag of ["KILL WINDOW", "VULNERABLE"])
      expect(
        checkKillWindowCastBarBegun([
          KILL_WINDOW_CAST_BAR_BEGUN_LEGEND,
          line("1:13–1:32", clause, tag),
        ]),
      ).toEqual([]);
  });

  it("没有子句的 prompt 不要求图例", () => {
    expect(checkKillWindowCastBarBegun([line("1:13–1:32", "")])).toEqual([]);
  });

  it("时刻落在窗口外:判红", () => {
    const f = checkKillWindowCastBarBegun([
      KILL_WINDOW_CAST_BAR_BEGUN_LEGEND,
      line("1:15–1:19", clause),
    ]);
    expect(f).toHaveLength(2);
    expect(f[0]).toContain("1:14 不在窗口内");
    expect(f[1]).toContain("1:20 不在窗口内");
  });

  it("窗口两端的整秒算在内", () => {
    expect(
      checkKillWindowCastBarBegun([
        KILL_WINDOW_CAST_BAR_BEGUN_LEGEND,
        line("1:14–1:20", clause),
      ]),
    ).toEqual([]);
  });

  it("带子句却没有图例:判红", () => {
    expect(checkKillWindowCastBarBegun([line("1:13–1:32", clause)])).toEqual([
      "窗口行带 cast bar begun inside,但没有印它的图例",
    ]);
  });

  it("时刻倒序:判红", () => {
    const f = checkKillWindowCastBarBegun([
      KILL_WINDOW_CAST_BAR_BEGUN_LEGEND,
      line("1:13–1:32", " (cast bar begun inside: Cyclone 1:20, Cyclone 1:14)"),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("倒序");
  });

  it("子句不在 you cast no CC 之后、或时刻写坏:判红", () => {
    const moved = line("1:13–1:32", "").replace(
      "; your damage on it 0k",
      "; your damage on it 0k (cast bar begun inside: Cyclone 1:14)",
    );
    expect(
      checkKillWindowCastBarBegun([KILL_WINDOW_CAST_BAR_BEGUN_LEGEND, moved]),
    ).toHaveLength(1);
    const bad = checkKillWindowCastBarBegun([
      KILL_WINDOW_CAST_BAR_BEGUN_LEGEND,
      line("1:13–1:32", " (cast bar begun inside: Cyclone 1:74)"),
    ]);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toContain("读不出");
  });

  it("图例自己不算窗口行", () => {
    expect(
      checkKillWindowCastBarBegun([KILL_WINDOW_CAST_BAR_BEGUN_LEGEND]),
    ).toEqual([]);
  });
});
