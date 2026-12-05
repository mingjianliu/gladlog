/**
 * T491 (codex 85-tk-L2-T491-1 #4, R126): Unstable Affliction's dispel
 * backlash 196364 is its own ability in a unit's damage share
 * (`damageShareKey`), so its damage never lifts the DoT's casts past the
 * 5 % high-value share. 605 3 | 1215 3 units did (T491-3).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { damageShareKey, isSameSpell } from "../src/utils/damagePress";
import {
  getHighValueSpellIds,
  highValueShareOf,
  pressLandingRows,
} from "../src/utils/offensiveWasteAnalysis";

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

describe("T491 round 2 (codex 85-tk-L9-T491-2)", () => {
  it("#3:反噬 196364 与 DoT 1259790 不是同一个技能(isSameSpell)", () => {
    expect(
      isSameSpell(
        "196364",
        "Unstable Affliction",
        "1259790",
        "Unstable Affliction",
      ),
    ).toBe(false);
    expect(
      isSameSpell(
        "196364",
        "Unstable Affliction",
        "196364",
        "Unstable Affliction",
      ),
    ).toBe(true);
  });
  it("#1:目标驱散后打出的反噬不是这次 UA 施法的命中(88d301a7 r0 0:33)", () => {
    const press = {
      spellId: "1259790",
      spellName: "Unstable Affliction",
      destUnitId: "e1",
      atMs: 33_065,
    };
    const caster = {
      id: "w1",
      damageOut: [
        {
          ...hit("196364", "Unstable Affliction", 120_000),
          srcUnitId: "w1",
          timestamp: 33_558,
          logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: 33_558 },
        },
      ],
    } as never;
    const landing = pressLandingRows([press], (p) => p.atMs, caster, []).get(
      press,
    );
    expect(landing?.spellId).not.toBe("196364");
    expect(landing?.atMs).not.toBe(33_558);
  });
  it("#2:有伤害但没有技能到 5% 是「量过、没有」,不是「没数据」", () => {
    const even = Array.from({ length: 21 }, (_, i) =>
      hit(String(1000 + i), `Spell ${i}`, 10_000),
    );
    const r = highValueShareOf({ damageOut: even } as never);
    expect(r.ids.size).toBe(0);
    expect(r.measured).toBe(true);
    expect(highValueShareOf({ damageOut: [] } as never).measured).toBe(false);
  });
});
