/**
 * Pipeline T563 (GH #268 J5, b7f63b92 D1): the owner's Mortal Coil was cast
 * at the DK 0.18 s before his Blood Fury opener and landed 0.15 s after it.
 * F-B4's pre-opener check read the still-in-flight coil as "expired before
 * the burst" and refused it, while its Havoc copy on the hunter — on the
 * landed path, checked only for an aura from before the opener — was
 * credited, so the line named only the hunter. The aimed path now mirrors
 * the landed one (`aimedPreOpenerStillUp`).
 */
import { describe, expect, it } from "vitest";

import {
  aimedControlUpAt,
  aimedPreOpenerStillUp,
} from "../src/analysis/burstWindowDecisionPoints";

const COIL = "6789";
const CAST = 19_251;
const OPENER = 19_428;
const aura = (timestamp: number, event: string, src = "owner") => ({
  timestamp,
  spellId: COIL,
  srcUnitId: src,
  logLine: { event },
});

describe("T563:开场前施放、开场后才落地的定向控制不做「开场前已过期」检查", () => {
  it("b7f63b92:死亡缠绕 19.251 施放、19.580 落地,开场 19.428 —— 不检查(以前判为已过期)", () => {
    const dk = { auraEvents: [aura(19_580, "SPELL_AURA_APPLIED")] };
    const landings = [{ spellId: COIL, atMs: 19_580 }];
    // the old reading: the cast's aura is not up at the opener
    expect(aimedControlUpAt(dk, "owner", COIL, CAST, OPENER)).toBe(false);
    expect(
      aimedPreOpenerStillUp(dk, "owner", OPENER, landings),
    ).toBeUndefined();
  });

  it("开场前就落地:照旧检查 —— 还在为 true,开场前被解掉为 false", () => {
    const landings = [{ spellId: COIL, atMs: 19_300 }];
    const up = { auraEvents: [aura(19_300, "SPELL_AURA_APPLIED")] };
    expect(aimedPreOpenerStillUp(up, "owner", OPENER, landings)).toBe(true);
    const gone = {
      auraEvents: [
        aura(19_300, "SPELL_AURA_APPLIED"),
        aura(19_400, "SPELL_AURA_REMOVED"),
      ],
    };
    expect(aimedPreOpenerStillUp(gone, "owner", OPENER, landings)).toBe(false);
  });

  it("没落地:不检查(由 landed 判)", () => {
    expect(
      aimedPreOpenerStillUp({ auraEvents: [] }, "owner", OPENER, []),
    ).toBeUndefined();
  });

  it("光环比施法行早记 1 ms:从落地光环读,仍在(codex -1 #1,605 1b7f19cc 偷袭)", () => {
    // Cheap Shot aura 11.496, cast row 11.497, Combustion 11.829
    const CHEAP = "1833";
    const holder = {
      auraEvents: [
        {
          timestamp: 11_496,
          spellId: CHEAP,
          srcUnitId: "rogue",
          logLine: { event: "SPELL_AURA_APPLIED" },
        },
      ],
    };
    // the old reading, from the cast row: not up
    expect(aimedControlUpAt(holder, "rogue", CHEAP, 11_497, 11_829)).toBe(
      false,
    );
    expect(
      aimedPreOpenerStillUp(holder, "rogue", 11_829, [
        { spellId: CHEAP, atMs: 11_496, srcId: "rogue" },
      ]),
    ).toBe(true);
  });

  it("宠物上的光环来源是宠物:按落地光环的来源读(codex -1 #3,胁迫 24394)", () => {
    const holder = {
      auraEvents: [
        {
          timestamp: 19_300,
          spellId: "24394",
          srcUnitId: "pet",
          logLine: { event: "SPELL_AURA_APPLIED" },
        },
      ],
    };
    // the old reading, keyed on the hunter: not up
    expect(aimedControlUpAt(holder, "hunter", "19577", CAST, OPENER)).toBe(
      false,
    );
    expect(
      aimedPreOpenerStillUp(holder, "hunter", OPENER, [
        { spellId: "24394", atMs: 19_300, srcId: "pet" },
      ]),
    ).toBe(true);
  });
});
