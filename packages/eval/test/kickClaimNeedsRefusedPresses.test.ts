/**
 * `checkKickClaimNeedsRefusedPresses` — read from a log somebody else
 * recorded, a kick-eaten line may not say the player waited out the lockout
 * or cast nothing: the refused presses that would show otherwise are only in
 * the player's own log.
 */
import { refusedPressesRosterAttr } from "@gladlog/analysis/src/utils/refusedPressVisibility";
import { describe, expect, it } from "vitest";

import {
  checkKickClaimNeedsRefusedPresses,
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
