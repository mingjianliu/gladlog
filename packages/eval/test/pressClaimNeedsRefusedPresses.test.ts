/**
 * `checkPressClaimNeedsRefusedPresses` — nobody but the log's recorder has
 * refused presses in the log, so a prompt never says a player did not press
 * something, and an `[UNUSED]` on anyone else comes with the line that says
 * what the tag means.
 */
import { KIT_UNUSED_LEGEND } from "@gladlog/analysis/src/context/kitUnusedNote";
import { refusedPressesRosterAttr } from "@gladlog/analysis/src/utils/refusedPressVisibility";
import { NO_HEAL_CAST_LINE_TAG } from "@gladlog/analysis/src/utils/renderGrid";
import { describe, expect, it } from "vitest";

import {
  checkKickClaimNeedsRefusedPresses,
  checkKickOrderNeedsRefusedPresses,
  checkPressClaimNeedsRefusedPresses,
  pressDenialsIn,
} from "../src/quality/promptQualityCheck";

const roster = (
  owner: "yes" | "no" | "unknown",
  unusedOn: "owner" | "mate" | "enemy" | null,
  legend: boolean,
) => {
  const kit = (who: string) =>
    `    <cooldowns>Evasion [120s]${unusedOn === who ? " [UNUSED]" : ""}</cooldowns>`;
  return [
    ...(legend ? [KIT_UNUSED_LEGEND] : []),
    `  <unit id="1" name="Me" spec="Outlaw Rogue" role="log owner"${refusedPressesRosterAttr(owner)}>`,
    kit("owner"),
    "  </unit>",
    `  <unit id="2" name="Mate" spec="Outlaw Rogue" role="teammate">`,
    kit("mate"),
    "  </unit>",
    `  <unit id="3" name="Foe" spec="Outlaw Rogue" role="enemy">`,
    kit("enemy"),
    "  </unit>",
  ];
};

describe("checkPressClaimNeedsRefusedPresses", () => {
  it("队友或敌方带 [UNUSED] 却没有图例 → 红;有图例放行", () => {
    for (const who of ["mate", "enemy"] as const) {
      expect(
        checkPressClaimNeedsRefusedPresses(roster("yes", who, false)),
      ).toHaveLength(1);
      expect(
        checkPressClaimNeedsRefusedPresses(roster("yes", who, true)),
      ).toEqual([]);
    }
  });

  it("本人带 [UNUSED]:读得到被拒按键时不需要图例,读不到时需要", () => {
    expect(
      checkPressClaimNeedsRefusedPresses(roster("yes", "owner", false)),
    ).toEqual([]);
    for (const v of ["no", "unknown"] as const)
      expect(
        checkPressClaimNeedsRefusedPresses(roster(v, "owner", false)),
      ).toHaveLength(1);
  });

  it("本人读不到、[UNUSED] 只在别人身上:照样要图例(审查 2026-12-31 高 2)", () => {
    for (const v of ["no", "unknown"] as const)
      for (const who of ["mate", "enemy"] as const) {
        expect(
          checkPressClaimNeedsRefusedPresses(roster(v, who, false)),
        ).toHaveLength(1);
        expect(
          checkPressClaimNeedsRefusedPresses(roster(v, who, true)),
        ).toEqual([]);
      }
  });

  it("没有本人名单行、或有两条:当作读不到", () => {
    const own = roster("yes", "owner", false);
    expect(
      checkPressClaimNeedsRefusedPresses(
        own.map((l) => l.replace(' role="log owner"', "")),
      ),
    ).toHaveLength(1);
    expect(
      checkPressClaimNeedsRefusedPresses(
        own.map((l) => l.replace('role="teammate"', 'role="log owner"')),
      ),
    ).toHaveLength(1);
  });

  it("名单行的属性读不全:当作读不到,三道门都红(审查 pw2 高 2)", () => {
    const body = [
      `0:21–0:28  ${NO_HEAL_CAST_LINE_TAG}   7.0s with no heal pressed (free to cast; nothing else pressed) — 2 79% → 72%`,
      "  - id=kick-eaten:P1:6.9 type=kick-eaten t=6.9s units=Me/Sham facts={t=6.9, postKick=no cast for 5s after the kick, ourBurst=Avatar}",
      "  - id=kick-eaten:P1:87.3 type=kick-eaten t=87.3s units=Me/Sham facts={t=87.3, postKick=first successful cast 3.0s later, theirLowUnit=Foe, theirLowPct=30, ourBurst=Avatar}",
    ];
    const failures = (tagEnd: string) => {
      const lines = [
        ...roster("yes", "owner", false).map((l) =>
          l.replace('role="log owner">', `role="log owner"${tagEnd}`),
        ),
        ...body,
      ];
      return [
        checkPressClaimNeedsRefusedPresses(lines).length,
        checkKickClaimNeedsRefusedPresses(lines).length,
        checkKickOrderNeedsRefusedPresses(lines).length,
      ];
    };
    expect(failures(">")).toEqual([0, 0, 0]);
    for (const tagEnd of [
      ' refused_presses="not in this log">',
      ' refused_presses="garbled">',
      " refused_presses=unknown>",
      ' refused_presses = "unknown">',
      ' refused_presses="unknown',
      "",
    ])
      // [UNUSED] without its legend, and the healer line's two clauses
      expect(failures(tagEnd), tagEnd).toEqual([3, 1, 1]);
  });

  it("[NO HEAL CAST] 的「no heal pressed」只在读得到本人被拒按键时放行", () => {
    const line = `0:21–0:28  ${NO_HEAL_CAST_LINE_TAG}   7.0s with no heal pressed (free to cast; nothing else pressed) — 2 79% → 72%`;
    const of = (v: "yes" | "no" | "unknown") =>
      checkPressClaimNeedsRefusedPresses([...roster(v, null, false), line]);
    expect(of("yes")).toEqual([]);
    expect(of("no")).toHaveLength(2);
    expect(of("unknown")).toHaveLength(2);
    expect(checkPressClaimNeedsRefusedPresses([line])).toHaveLength(2);
    // the same words on any other line are a claim about anyone
    expect(
      checkPressClaimNeedsRefusedPresses([
        ...roster("yes", null, false),
        "7.0s with no heal pressed",
      ]),
    ).toHaveLength(1);
  });

  // one sentence per case: a second denial in the same text hides a miss of
  // the first (codex pw2 #3)
  it.each([
    // the review's own five, and its Chinese pair
    "The teammate did not press the trinket.",
    "He never pressed that wall.",
    "Nobody pressed it.",
    "NOBODY PRESSED IT.",
    "nobody on the team has pressed it",
    "no friendly pressed a counted answer within 8 s",
    "7.0s with no heal pressed (free to cast",
    "7.0s with no other heal ever pressed",
    "no teammate of yours had pressed a wall",
    "No one pressed a wall.",
    "no-one tried it",
    "None of them pressed anything.",
    "Neither healer pressed it.",
    "Not one of them has pressed it.",
    "; nothing else pressed",
    "that player pressed nothing",
    "he presses nothing here",
    "pressed no defensive",
    "it was not even pressed",
    "it has not yet been pressed",
    "it was never once pressed",
    "They didn't press it",
    "They didn’t press the trinket",
    "She hasn't pressed it",
    "They weren't pressing anything",
    "He did not try the trinket.",
    "He never attempted a kick.",
    "He did not kick, nor did he press a wall.",
    "died without pressing a wall",
    "died without ever pressing it",
    "failed to press Ice Block",
    "neglected to press it",
    "not a single press of it",
    "there was no press by the healer",
    "left unpressed",
    "两个大招都没有按下技能",
    "没有按下技能",
    "整场未按",
    "从未按过",
    "没按减伤",
    "没人按减伤",
    "没有人按减伤",
    "没有任何队友按减伤",
    "没有及时按减伤",
    "未曾按过",
    "不曾按下",
    "无人按",
    "没有尝试打断",
  ])("算否认按键:%s", (s) => {
    expect(pressDenialsIn(s)).toHaveLength(1);
  });

  it.each([
    "could not press it (control or a lockout)",
    "a stunned player cannot press anything",
    "he can not press it",
    "they couldn't press it",
    "They can’t press it while stunned",
    "a passive, not a press",
    "a refused press of the owner",
    "no successful cast logged",
    "no row of a pressed ability",
    "no counted answer from a friendly is logged within 8 s",
    "fired on its own, with no button behind it",
    "nobody died, and the log shows he pressed it",
    "nothing in the window is a press the log shows",
    "No wall was up when he pressed the trinket",
    "Do not say they never pressed it.",
    "被控住,没法按",
    "没能按出来",
    "没按时间排序",
    "Mindgames(未见按键)",
    "目标未受压下按下",
    "没有录到时按键的先后",
  ])("不算否认按键:%s", (s) => {
    expect(pressDenialsIn(s)).toEqual([]);
  });

  it("改字之前的说法都红", () => {
    for (const l of [
      "A unit whose kit holds a major defensive it never pressed ([UNUSED])",
      "who was inside it is not stated. Absent = not pressed.",
      "a teammate's external that was ready but not pressed — Pain Suppression",
      'These are "available but not pressed" facts',
      "Divine Shield 可用未按(Warr)",
      "| fed by: nobody pressed into it 1 s or more after it went up",
    ])
      expect(checkPressClaimNeedsRefusedPresses([l])).toHaveLength(1);
  });

  it("不许这么说的指令、没有按键的被动、成功施法的说法放行", () => {
    for (const l of [
      'never phrase this as "never pressed", hoarding or negligence',
      "say `no successful cast logged`, never that they did not press it.",
      "refused a killing blow — passives nobody pressed,",
      "its timeline line reads `[no press logged]`) — nobody pressed it.",
      "a major defensive with no successful cast logged this round ([UNUSED])",
      "a passive, not a press",
      "`1(HPaladin)` could not press it (control or a lockout)",
      "| fed by: nothing absorbed traced to a cast 1 s or more after it went up",
    ])
      expect(checkPressClaimNeedsRefusedPresses([l])).toEqual([]);
  });

  it("指令只管它自己那一句:下一句照样查", () => {
    expect(
      checkPressClaimNeedsRefusedPresses([
        "never say they waited. It was never pressed.",
      ]),
    ).toHaveLength(1);
  });
});
