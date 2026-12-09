/**
 * Pipeline T555 (GH #268 G3, c8f3c912 r0 1:19): a `[RES]` `cc:` entry of a
 * control the round end cut printed the seconds to the cut as its remaining
 * — `cc:1/Cyclone-<1s` for a Cyclone with 3.1 s left at a 3v3 round's first
 * death. It prints the round's end (`RES_CC_ROUND_END_TEXT`), and the ledger
 * prune still reads the entry's spell.
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  classifyNoChangeResRows,
  RES_CC_ROUND_END_TEXT,
  resCcRemainingOf,
} from "../src/context/resLedgerPrune";
import { buildResourceSnapshot } from "../src/context/resourceSnapshot";
import { ensureAnalysisData } from "../src/data/ensure";

beforeAll(async () => {
  await ensureAnalysisData();
});

const row = (
  timeSeconds: number,
  inst: Record<string, unknown>,
  slot: "ccInstances" | "rootInstances" | "disarmInstances" = "ccInstances",
) =>
  buildResourceSnapshot({
    timeSeconds,
    ownerCDs: [],
    ownerName: "P-R",
    ownerSpec: "Holy Paladin",
    teammateCDs: [],
    ccTrinketSummaries: [
      {
        playerName: "P-R",
        trinketUseTimes: [],
        ccInstances: [],
        rootInstances: [],
        disarmInstances: [],
        [slot]: [inst],
      },
    ] as never,
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    matchStartMs: 1_000_000,
  });

describe("T555 — a control the round ended on prints the round's end", () => {
  it("Cyclone 1:17.26 落地、回合 1:19.15 结束:印回合结束,不印 <1s", () => {
    const cyclone = {
      atSeconds: 77.26,
      durationSeconds: 1.89,
      spellName: "Cyclone",
      stillOnAtRoundEnd: true as const,
    };
    const line = row(79.15, cyclone);
    expect(line).toContain(`cc:P-R/Cyclone-${RES_CC_ROUND_END_TEXT}`);
    expect(line).not.toContain("Cyclone-<1s");
    // 回合结束前的行也不印截到回合结束的秒数
    expect(row(78, cyclone)).toContain(`Cyclone-${RES_CC_ROUND_END_TEXT}`);
  });

  it("没被回合结束截断的控制照旧印剩余秒数", () => {
    expect(
      row(78, { atSeconds: 77.26, durationSeconds: 4, spellName: "Cyclone" }),
    ).toContain("cc:P-R/Cyclone-3s");
    expect(resCcRemainingOf({ atSeconds: 10, durationSeconds: 2.3 }, 12)).toBe(
      "<1s",
    );
  });

  it("定身和缴械槽同样处理", () => {
    const inst = {
      atSeconds: 70,
      durationSeconds: 5,
      spellName: "Frost Nova",
      stillOnAtRoundEnd: true as const,
    };
    expect(row(73, inst, "rootInstances")).toContain(
      `Frost Nova-${RES_CC_ROUND_END_TEXT}[root]`,
    );
    expect(
      row(73, { ...inst, spellName: "Disarm" }, "disarmInstances"),
    ).toContain(`Disarm-${RES_CC_ROUND_END_TEXT}[disarm]`);
  });

  it("裁剪器读得出这种条目的法术名", () => {
    const lines = [
      "1:17  [CC ON TEAM]   1(HPriest) ← Cyclone (by 6(RDruid)) | still on them when the round ended, 2s",
      `1:19  [STATE]   friends 1(HPriest):80`,
      `      [RES] rdy:Δ  cd:—  focus:2  cc:1/Cyclone-${RES_CC_ROUND_END_TEXT}`,
    ];
    expect(classifyNoChangeResRows(lines)[0]!.uniqueFacts).not.toContain("cc");
    // 没有落地行覆盖时它是这一行独有的事实
    expect(classifyNoChangeResRows(lines.slice(1))[0]!.uniqueFacts).toContain(
      "cc",
    );
  });
});
