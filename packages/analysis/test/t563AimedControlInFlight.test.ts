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
      aimedPreOpenerStillUp(dk, "owner", COIL, CAST, OPENER, landings),
    ).toBeUndefined();
  });

  it("开场前就落地:照旧检查 —— 还在为 true,开场前被解掉为 false", () => {
    const landings = [{ spellId: COIL, atMs: 19_300 }];
    const up = { auraEvents: [aura(19_300, "SPELL_AURA_APPLIED")] };
    expect(
      aimedPreOpenerStillUp(up, "owner", COIL, CAST, OPENER, landings),
    ).toBe(true);
    const gone = {
      auraEvents: [
        aura(19_300, "SPELL_AURA_APPLIED"),
        aura(19_400, "SPELL_AURA_REMOVED"),
      ],
    };
    expect(
      aimedPreOpenerStillUp(gone, "owner", COIL, CAST, OPENER, landings),
    ).toBe(false);
  });

  it("没落地:不检查(由 landed 判)", () => {
    expect(
      aimedPreOpenerStillUp(
        { auraEvents: [] },
        "owner",
        COIL,
        CAST,
        OPENER,
        [],
      ),
    ).toBeUndefined();
  });
});
