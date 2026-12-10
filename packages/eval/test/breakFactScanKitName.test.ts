/**
 * breakFactScan `refusedPressMechanic` reads a refused press under the kit
 * entry the producer does (codex 85-tk-L11-T560-1 #2: a8755977, two German
 * presses of Predator's Wake 1259431 under Mind Control were dropped — the
 * kit prints the press under The Hunt 1246167, `canonicalSpellId`).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { kitNameOfRefusedPress } from "../scripts/breakFactScan";

beforeAll(async () => {
  await ensureAnalysisData();
});

const kit = new Set(["The Hunt", "Blur"]);
/** a unit whose round is dated 2026-12-08 (12.1.7) */
const holder = {
  spellCastEvents: [{ logLine: { timestamp: Date.UTC(2026, 11, 8) } }],
};

describe("kitNameOfRefusedPress", () => {
  it("Predator's Wake 是 The Hunt 的按键(codex -1 #2)", () => {
    expect(kitNameOfRefusedPress({ spellId: 1259431 }, kit, holder)).toBe(
      "The Hunt",
    );
  });
  it("没有单位来定日期时只认自己的名字", () => {
    expect(kitNameOfRefusedPress({ spellId: 1259431 }, kit)).toBeUndefined();
  });
  it("自己就在技能表里的按键照旧", () => {
    expect(kitNameOfRefusedPress({ spellId: 198589 }, kit, holder)).toBe(
      "Blur",
    );
  });
});
