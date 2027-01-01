/**
 * `checkKickClaimNeedsRefusedPresses` — read from a log somebody else
 * recorded, a kick-eaten line may not say the player waited out the lockout
 * or cast nothing: the refused presses that would show otherwise are only in
 * the player's own log.
 */
import {
  kickPressureTier,
  kickPressureTierOfFacts,
} from "@gladlog/analysis/src/analysis/kickPressure";
import { refusedPressesRosterAttr } from "@gladlog/analysis/src/utils/refusedPressVisibility";
import { describe, expect, it } from "vitest";

import {
  checkKickClaimNeedsRefusedPresses,
  checkKickOrderNeedsRefusedPresses,
} from "../src/quality/promptQualityCheck";

const prompt = (visible: "yes" | "no" | "unknown", postKick: string) => [
  `  <unit id="1" name="Me-Realm" spec="Destruction Warlock" role="log owner"${refusedPressesRosterAttr(visible)}>`,
  "    <cooldowns>none tracked</cooldowns>",
  "  </unit>",
  `  - id=kick-eaten:P1:22 type=kick-eaten t=22.0s units=Me/Sham facts={t=22.0, interrupted=Chaos Bolt, kick=Wind Shear, source=Sham, lockout=2.0, postKick=${postKick}}`,
];
const CLAIMS = [
  "waited out the lockout (first cast 3.1s later)",
  "no cast for 5s after the kick",
  "no cast before dying 2.1s after the kick",
];

describe("checkKickClaimNeedsRefusedPresses", () => {
  it("名单行说读不到被拒按键时,等完锁定和没有施法都判红", () => {
    for (const v of ["no", "unknown"] as const)
      for (const c of CLAIMS)
        expect(checkKickClaimNeedsRefusedPresses(prompt(v, c))).toHaveLength(1);
  });

  it("缺本人名单行、或有两条:当作读不到,断言和次序都判红(审查 2026-12-31 高 2)", () => {
    const twoOwners = (lines: string[]) => [lines[0]!, ...lines];
    for (const c of CLAIMS) {
      const p = prompt("yes", c);
      expect(checkKickClaimNeedsRefusedPresses(p.slice(1))).toHaveLength(1);
      expect(checkKickClaimNeedsRefusedPresses(twoOwners(p))).toHaveLength(1);
    }
    const m = menu(
      "yes",
      [6.9, IDLE, BURST],
      [87.3, "first successful cast 3.0s later", LOW],
    );
    expect(checkKickOrderNeedsRefusedPresses(m)).toEqual([]);
    expect(checkKickOrderNeedsRefusedPresses(m.slice(1))).toHaveLength(1);
    expect(checkKickOrderNeedsRefusedPresses(twoOwners(m))).toHaveLength(1);
  });

  it("读得到时同样的话放行", () => {
    for (const c of CLAIMS)
      expect(checkKickClaimNeedsRefusedPresses(prompt("yes", c))).toEqual([]);
  });

  it("读不到时只说成功施法的写法放行", () => {
    for (const c of [
      "first successful cast 3.1s later",
      "no successful cast for 5s after the kick",
      "first cast 1.3s later",
      "acted on another school 1.2s later (Shadowfury; hard cast)",
    ])
      expect(checkKickClaimNeedsRefusedPresses(prompt("no", c))).toEqual([]);
  });
});

/** Two or more kick rows under one roster line, in menu order. */
const menu = (
  visible: "yes" | "no" | "unknown",
  ...rows: [t: number, postKick: string, pressure: string][]
) => [
  ...prompt(visible, "").slice(0, 3),
  ...rows.map(
    ([t, postKick, pressure]) =>
      `  - id=kick-eaten:P1:${t} type=kick-eaten t=${t}s units=Me/Sham facts={t=${t}, interrupted=Chaos Bolt, postKick=${postKick}, ${pressure}}`,
  ),
];
const IDLE = "no successful cast for 5s after the kick";
const LOW = "theirLowUnit=Foe, theirLowPct=30, ourBurst=Avatar";
const BURST = "ourBurst=Avatar";

describe("checkKickOrderNeedsRefusedPresses", () => {
  it("读不到时,没有成功施法的排在压力更高的前面 → 红;读得到时放行", () => {
    // 19-1 as the opponent's log printed it before the ruling
    const rows: [number, string, string][] = [
      [6.9, IDLE, BURST],
      [87.3, "first successful cast 3.0s later", LOW],
    ];
    for (const v of ["no", "unknown"] as const) {
      expect(checkKickOrderNeedsRefusedPresses(menu(v, ...rows))).toHaveLength(1);
      expect(
        checkKickOrderNeedsRefusedPresses(menu(v, rows[1]!, rows[0]!)),
      ).toEqual([]);
    }
    expect(checkKickOrderNeedsRefusedPresses(menu("yes", ...rows))).toEqual([]);
  });

  it("同一压力档按时间排;不相邻的也比", () => {
    expect(
      checkKickOrderNeedsRefusedPresses(
        menu(
          "no",
          [60, IDLE, BURST],
          [70, "first successful cast 3.0s later", BURST],
          [20, "acted on another school 1.0s later (X; not a hard cast)", BURST],
        ),
      ),
    ).toHaveLength(1);
  });

  it("硬读条切系可以排在最后,不比", () => {
    expect(
      checkKickOrderNeedsRefusedPresses(
        menu(
          "no",
          [60, IDLE, BURST],
          [20, "acted on another school 1.0s later (X; hard cast)", LOW],
        ),
      ),
    ).toEqual([]);
  });

  it("从印出来的事实读回的压力档与排序用的同一档", () => {
    const calm = { burstAgainst: [] as string[] };
    const cases = [
      [{ ...calm, death: { unit: "A", atSec: 1 } }, "ourDeathUnit"],
      [{ ...calm, low: { unit: "A", pct: 9, atSec: 1 } }, "ourLowUnit"],
      [{ burstAgainst: ["Avatar"] }, "enemyBurst"],
      [calm, "burstReady"],
    ] as const;
    for (const [ours, key] of cases)
      expect(kickPressureTierOfFacts({ [key]: "A" })).toBe(
        kickPressureTier({ ours: ours as never, theirs: calm, burstReady: ["A"] }),
      );
  });
});
