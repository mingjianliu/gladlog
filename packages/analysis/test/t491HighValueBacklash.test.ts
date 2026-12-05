/**
 * T491 (codex 85-tk-L2-T491-1 #4, R126): Unstable Affliction's dispel
 * backlash 196364 is its own ability in a unit's damage share
 * (`damageShareKey`), so its damage never lifts the DoT's casts past the
 * 5 % high-value share. 605 3 | 1215 3 units did (T491-3).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { damageShareKey } from "../src/utils/damagePress";
import { getHighValueSpellIds } from "../src/utils/offensiveWasteAnalysis";

beforeAll(async () => {
  await ensureAnalysisData();
});

const hit = (spellId: string, spellName: string, amount: number) => ({
  spellId,
  spellName,
  destUnitId: "e1",
  effectiveAmount: -amount,
  logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: 1 },
});

describe("T491 — the backlash keeps its own damage share", () => {
  it("196364 的键带反噬后缀,DoT 1259790 不带", () => {
    expect(damageShareKey("196364", "Unstable Affliction")).toBe(
      "Unstable Affliction (dispel backlash)",
    );
    expect(damageShareKey("1259790", "Unstable Affliction")).toBe(
      "Unstable Affliction",
    );
  });
  it("DoT 4% + 反噬 4%:痛苦无常不算高价值", () => {
    const ids = getHighValueSpellIds({
      damageOut: [
        hit("1259790", "Unstable Affliction", 40_000),
        hit("196364", "Unstable Affliction", 40_000),
        hit("980", "Agony", 920_000),
      ],
    } as never);
    expect(ids.has("Unstable Affliction")).toBe(false);
    expect(ids.has("Agony")).toBe(true);
  });
});
