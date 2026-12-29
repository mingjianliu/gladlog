/**
 * `checkDeathSetupGaps` (advice repair 02, C4): a death-setup line's
 * `lastRunS` sits inside its `lockedS`, and each `gaps` entry runs between
 * two of its own chain entries with the casts it names inside it.
 */
import { describe, expect, it } from "vitest";

import { checkDeathSetupGaps } from "../src/quality/promptQualityCheck";

const line = (extra: string, chain = "Sin and Punishment 176.3-179.3; Silence 179.7-180.7") =>
  `  - id=death-setup:P2:181:healer-locked type=death-setup t=176.3s units=P1/P2 facts={t=176.3, kind=healer-locked, deathT=180.8, victim=P2, healer=P1, cc=Sin and Punishment, duration=3.0, chain=${chain}, chainFrom=176.3, lockedS=4.1${extra}, freeBeforeDeathS=0, landedWhileLocked=false}`;

describe("checkDeathSetupGaps", () => {
  it("没有新字段的行不查；写对的行通过", () => {
    expect(checkDeathSetupGaps([line("")])).toEqual([]);
    expect(checkDeathSetupGaps([line(", lastRunS=1.1, gaps=179.3-179.7: Penance 179.4")])).toEqual([]);
    expect(checkDeathSetupGaps([line(", lastRunS=1.1, gaps=179.3-179.7: no cast logged")])).toEqual([]);
    expect(checkDeathSetupGaps([line(", lastRunS=1.1, gaps=179.3-179.7: Penance 179.4、Fade 179.6、+2 more")])).toEqual([]);
    expect(checkDeathSetupGaps([line(", lastRunS=1.1")])).toEqual([]);
  });
  it("最后一段比累计还长：红", () => {
    expect(checkDeathSetupGaps([line(", lastRunS=4.5")])).toHaveLength(1);
  });
  it("间隙不是从一条链的结束到另一条的开始：红", () => {
    expect(checkDeathSetupGaps([line(", lastRunS=1.1, gaps=179.2-179.7: no cast logged")])).toHaveLength(1);
    expect(checkDeathSetupGaps([line(", lastRunS=1.1, gaps=179.3-179.9: no cast logged")])).toHaveLength(1);
  });
  it("间隙里列的施法不在间隙内：红", () => {
    expect(checkDeathSetupGaps([line(", lastRunS=1.1, gaps=179.3-179.7: Penance 178.0")])).toHaveLength(1);
  });
  it("只有间隙没有最后一段：红", () => {
    expect(checkDeathSetupGaps([line(", gaps=179.3-179.7: no cast logged")])).toHaveLength(1);
  });
  it("间隙中间夹着另一段控制，或起止倒过来：红", () => {
    const chain = "Freezing Trap 70.2-73.2; Kidney Shot 74.5-75; Silence 75.5-76";
    expect(checkDeathSetupGaps([line(", lastRunS=0.5, gaps=73.2-75.5: Swipe 74.7", chain)])).toHaveLength(1);
    expect(checkDeathSetupGaps([line(", lastRunS=0.5, gaps=76-70.2: no cast logged", chain)])).toHaveLength(1);
    expect(checkDeathSetupGaps([line(", lastRunS=0.5, gaps=73.2-74.5: Swipe 74.3; 75-75.5: no cast logged", chain)])).toEqual([]);
  });
  it("定身条目不当作链的端点", () => {
    const chain = "Sin and Punishment 176.3-179.3; Entangling Roots (root) 179.3-179.5; Silence 179.7-180.7";
    expect(checkDeathSetupGaps([line(", lastRunS=1.1, gaps=179.5-179.7: no cast logged", chain)])).toHaveLength(1);
    expect(checkDeathSetupGaps([line(", lastRunS=1.1, gaps=179.3-179.7: no cast logged", chain)])).toEqual([]);
  });
});
