import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import {
  checkAuraEndWithinRound,
  checkEnemyDefEndNotLogged,
  checkEnemyDefSaveEffect,
  checkKillAttemptUpSinceEndLogged,
  checkNoWindowAcrossOwnSave,
  checkSchoolLimitedImmuneLabel,
} from "../src/quality/promptQualityCheck";

/**
 * FIX-CLOAK (user ruling C, 2026-12-27): Cloak of Shadows' `[ENEMY DEF]`
 * label left the `immune …` family. Every gate that re-parses that label has
 * to keep reading it — one that no longer matches fails nothing, silently.
 */
beforeAll(() => ensureAnalysisData());

const OLD = "immune to magic";
const NEW = "brief magic immunity, then resists most harmful spells";
const ROSTER =
  '  <unit id="4" name="Rogue-Realm-US" spec="Subtlety Rogue" role="enemy">';
const DEF_LEGEND =
  "  [ENEMY DEF] = an enemy pressed a defensive at that second: `(N%, Ts)` = official damage reduction and the";
const END_LEGEND =
  "    `end not logged` in place of Ts = the log never shows that aura end";
const CLOAK_LEGEND = `    \`${NEW}\` = Cloak of Shadows; Ts is the length of the aura as the log shows it, not of the immunity alone.`;
const SHORT = "brief magic immunity";
const SHORT_LEGEND = `    \`${SHORT}\` alone = the aura was seen for less than about a second after the press, so the second part is not shown`;
const LATE = "[aura logged after the press]";
const LATE_LEGEND = `    \`${LATE}\` = the aura row came later than the press, so the length shown starts after the Cloak began;`;
const BAIT = "Bait and Switch: 20% less physical damage taken (game data)";
const BAIT_LEGEND = `    \`${BAIT}\` = talent identified from the loadout or a logged successful cast under the talent's own spell ID; the number is the game's own, not measured in this match;`;
const def = (rest: string, at = "2:04") =>
  `${at}  [ENEMY DEF]   4(SRogue) (Subtlety Rogue): ${rest}`;
const cloak = (label: string, dur = "5.0s", tail = " (at 60% HP)") =>
  def(`Cloak of Shadows (${label}, ${dur})${tail}`);

describe("checkNoWindowAcrossOwnSave 仍然认得斗篷", () => {
  const VULNERABLE =
    "  [VULNERABLE] 1:35–2:51 (76s) on Subtlety Rogue (Rogue-Realm-US): no major defensives, never punished (team damage 5k total); team offensive CDs ready at 1:35: none.";
  it.each([
    ["旧文字", cloak(OLD)],
    ["新文字", cloak(NEW)],
    ["新文字,没有结束记录", cloak(NEW, "end not logged")],
    ["只写第一段", cloak(SHORT, "0.6s — ended at death")],
    ["新文字,光环晚于按键", cloak(NEW, "0.8s — removed early", ` ${LATE}`)],
    ["新文字,回合结束仍在", cloak(NEW, "3.4s — still up when the round ended")],
    ["新文字,带诱导转向", cloak(NEW, "5.0s", ` (at 60% HP) | ${BAIT}`)],
  ])("%s:窗口跨过它就报", (_, line) => {
    expect(checkNoWindowAcrossOwnSave([ROSTER, VULNERABLE, line])).toHaveLength(
      1,
    );
  });
  it("窗口外的斗篷不报", () => {
    expect(
      checkNoWindowAcrossOwnSave([
        ROSTER,
        VULNERABLE,
        def(`Cloak of Shadows (${NEW}, 5.0s)`, "3:10"),
      ]),
    ).toEqual([]);
  });
});

describe("checkEnemyDefEndNotLogged", () => {
  it("新文字的 `end not logged` 站在时长位上:不报", () => {
    expect(
      checkEnemyDefEndNotLogged([END_LEGEND, cloak(NEW, "end not logged")]),
    ).toEqual([]);
  });
  it("后面又写了结束原因:照样报", () => {
    expect(
      checkEnemyDefEndNotLogged([
        END_LEGEND,
        cloak(NEW, "end not logged — removed early"),
      ]),
    ).toHaveLength(1);
  });
});

describe("checkEnemyDefSaveEffect", () => {
  it("两种新文字都是合法标签;缺一截的由学派标签那条门规抓", () => {
    expect(checkEnemyDefSaveEffect([DEF_LEGEND, cloak(NEW)])).toEqual([]);
    expect(checkEnemyDefSaveEffect([DEF_LEGEND, cloak(SHORT, "0.6s")])).toEqual(
      [],
    );
    expect(
      checkSchoolLimitedImmuneLabel([
        CLOAK_LEGEND,
        SHORT_LEGEND,
        cloak("brief magic immunity, then resists"),
      ]),
    ).toHaveLength(1);
  });
});

describe("checkAuraEndWithinRound", () => {
  it.each([
    ["旧文字", OLD],
    ["新文字", NEW],
  ])("%s:时长越过回合结束就报", (_, label) => {
    const end = "2:07  [MATCH END]";
    expect(checkAuraEndWithinRound([cloak(label), end])).toHaveLength(1);
    expect(checkAuraEndWithinRound([cloak(label, "2.0s"), end])).toEqual([]);
  });
});

describe("checkKillAttemptUpSinceEndLogged:斗篷仍算可能的免疫", () => {
  const ATTEMPT =
    "  [2:06–2:10] on Rogue-Realm-US — Avatar burst (no stun) | opportunity: trinket up (no softer target) | team focus 55% (0.98M on target inside it, 1.23M incl. the 5 s after) | FAILED: forced a full immunity [up since 2:04] (Cloak of Shadows/Vanish, a win — re-open after it drops)";
  const vanish = def("Vanish (immune, end not logged)");
  it("同秒只有没结束记录的消失:报", () => {
    expect(
      checkKillAttemptUpSinceEndLogged([DEF_LEGEND, ROSTER, vanish, ATTEMPT]),
    ).toHaveLength(1);
  });
  it.each([
    ["旧文字", OLD],
    ["新文字", NEW],
  ])("同秒还有结束有记录的斗篷(%s):不报", (_, label) => {
    expect(
      checkKillAttemptUpSinceEndLogged([
        DEF_LEGEND,
        ROSTER,
        vanish,
        cloak(label),
        ATTEMPT,
      ]),
    ).toEqual([]);
  });
});

describe("checkSchoolLimitedImmuneLabel", () => {
  it("斗篷写回整段魔法免疫:报", () => {
    expect(checkSchoolLimitedImmuneLabel([cloak(OLD)])).toHaveLength(1);
    expect(checkSchoolLimitedImmuneLabel([cloak("immune")])).toHaveLength(1);
  });
  it("新文字没有图例:报;有图例:不报", () => {
    expect(checkSchoolLimitedImmuneLabel([cloak(NEW)])).toHaveLength(1);
    expect(checkSchoolLimitedImmuneLabel([CLOAK_LEGEND, cloak(NEW)])).toEqual(
      [],
    );
  });
  it("只写第一段:要有它自己的图例", () => {
    const line = cloak(SHORT, "0.6s — ended at death");
    expect(checkSchoolLimitedImmuneLabel([CLOAK_LEGEND, line])).toHaveLength(1);
    expect(
      checkSchoolLimitedImmuneLabel([CLOAK_LEGEND, SHORT_LEGEND, line]),
    ).toEqual([]);
  });
  it("两种文字要与印出的时长相符,两个方向都抓:0.9s 及以下只写第一段,1.0s 及以上写两段", () => {
    const fails = (line: string) =>
      checkSchoolLimitedImmuneLabel([CLOAK_LEGEND, SHORT_LEGEND, line]).length;
    for (const [s, short] of [
      ["0.1s", true],
      ["0.9s", true],
      ["1.0s", false],
      ["5.0s", false],
    ] as const) {
      expect(fails(cloak(SHORT, `${s} — ended at death`)), s).toBe(+!short);
      expect(fails(cloak(NEW, `${s} — ended at death`)), s).toBe(+short);
    }
    expect(fails(cloak(SHORT, "end not logged"))).toBe(1);
    expect(fails(cloak(SHORT, "0.6s", " [no press logged]"))).toBe(1);
    for (const tag of [" [no press logged]", " [pressed while unseen]"])
      expect(fails(cloak(NEW, "0.6s", tag))).toBe(0);
    expect(fails(cloak(SHORT, "at least 0.6s"))).toBe(1);
    expect(fails(cloak(NEW, "at least 0.6s"))).toBe(0);
    expect(fails(cloak(NEW, "end not logged"))).toBe(0);
    expect(fails(cloak(NEW, "no aura logged"))).toBe(0);
  });
  it("光环晚于按键的标记:印出不到 1.0s 才有,有它就写两段;别处出现即报", () => {
    const fails = (line: string) =>
      checkSchoolLimitedImmuneLabel([
        CLOAK_LEGEND,
        SHORT_LEGEND,
        LATE_LEGEND,
        line,
      ]).length;
    for (const s of ["0.1s", "0.9s — removed early"]) {
      expect(fails(cloak(NEW, s, ` ${LATE}`)), s).toBe(0);
      expect(fails(cloak(SHORT, s, ` ${LATE}`)), s).toBe(1);
      expect(fails(cloak(NEW, s)), s).toBe(1);
    }
    for (const s of ["1.0s", "5.0s", "end not logged", "at least 0.6s"])
      expect(fails(cloak(NEW, s, ` ${LATE}`)), s).toBe(1);
    // 没有可靠按键就谈不上"晚于按键"
    expect(fails(cloak(NEW, "0.6s", ` [no press logged] ${LATE}`))).toBe(1);
    // 别的技能没有这个标记
    expect(
      fails(def(`Blessing of Spellwarding (immune to magic, 0.6s) ${LATE}`)),
    ).toBe(1);
  });
  it("光环晚于按键的标记没有图例:报", () => {
    const line = cloak(NEW, "0.8s", ` ${LATE}`);
    expect(checkSchoolLimitedImmuneLabel([CLOAK_LEGEND, line])).toHaveLength(1);
    expect(
      checkSchoolLimitedImmuneLabel([CLOAK_LEGEND, LATE_LEGEND, line]),
    ).toEqual([]);
  });
  it("诱导转向那一段没有图例:报;有图例:不报", () => {
    const line = cloak(NEW, "5.0s", ` | ${BAIT}`);
    expect(checkSchoolLimitedImmuneLabel([CLOAK_LEGEND, line])).toHaveLength(1);
    expect(
      checkSchoolLimitedImmuneLabel([CLOAK_LEGEND, BAIT_LEGEND, line]),
    ).toEqual([]);
  });
  it("通用图例还把斗篷列在整段免疫里:报", () => {
    expect(
      checkSchoolLimitedImmuneLabel([
        "    `immune to magic` / `immune to physical` = an immunity to those schools only — the other school still hits (Cloak of Shadows, Blessing of Protection, Blessing of Spellwarding);",
        CLOAK_LEGEND,
        cloak(NEW),
      ]),
    ).toHaveLength(1);
  });
  it("别的学派免疫照旧", () => {
    expect(
      checkSchoolLimitedImmuneLabel([
        def("Blessing of Spellwarding (immune to magic, 6.0s)"),
        def("Peaceweaver (immune to magic, 2.0s)"),
        def("Blessing of Protection (immune to physical, 6.0s)"),
      ]),
    ).toEqual([]);
    expect(
      checkSchoolLimitedImmuneLabel([
        def("Blessing of Protection (immune, 6.0s)"),
      ]),
    ).toHaveLength(1);
  });
});

it("checks a recap without enemy Cloak, including its legend", () => {
  const line = `   Mitigation audit: Cloak of Shadows (${NEW}) was up 0.9s in the final 10s`;
  expect(checkSchoolLimitedImmuneLabel([line])).not.toEqual([]);
  expect(checkSchoolLimitedImmuneLabel([CLOAK_LEGEND, line])).toEqual([]);
  expect(
    checkSchoolLimitedImmuneLabel([CLOAK_LEGEND, line.replace(NEW, SHORT)]),
  ).not.toEqual([]);
  expect(
    checkSchoolLimitedImmuneLabel([
      "Mitigation audit: Cloak of Shadows (magic damage) immunity covered 2.0s",
    ]),
  ).not.toEqual([]);
  expect(
    checkSchoolLimitedImmuneLabel([
      "Mitigation audit: Divine Shield immunity covered 2.0s",
    ]),
  ).toEqual([]);
});
