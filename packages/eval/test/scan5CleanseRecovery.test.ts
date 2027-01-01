import { ensureAnalysisData } from "@gladlog/analysis";
import { DISPEL_COOLDOWNS_BY_SPELL } from "@gladlog/analysis/src/utils/dispelAnalysis";
import { beforeAll, expect, it, vi } from "vitest";

import { checkNamedRemoval, run } from "../scripts/scan5/cleanseRecovery";
import type { IRoundCtx } from "../scripts/scan5/ctx";

beforeAll(ensureAnalysisData);

it.each([["64", "475"], ["103", "2782"]])("detects a zero cooldown on spec %s", (spec, id) => {
  const violate = vi.fn();
  const ctx = { menu: "", owner: { spec }, start: 0, bump: vi.fn(), violate } as unknown as IRoundCtx;
  run(ctx);
  expect(violate).not.toHaveBeenCalled();
  const saved = DISPEL_COOLDOWNS_BY_SPELL.get(id)!;
  try {
    DISPEL_COOLDOWNS_BY_SPELL.set(id, 0);
    run(ctx);
    expect(violate).toHaveBeenCalledWith("curseRemovalBaseCooldown", id, 0, id,
      "base cooldown 0s, expected 8s from DB2");
  } finally {
    DISPEL_COOLDOWNS_BY_SPELL.set(id, saved);
  }
});

it("finds a spent owner button on a teammate's opportunity", () => {
  const violate = vi.fn();
  const ctx = {
    owner: { id: "owner", name: "owner", spec: "64", info: {} },
    menu: "- id=missed-cleanse:ally:12 type=missed-cleanse t=11.7s units=ally facts={t=11.7, target=ally, cc=Hex, duration=6.0, ownerDispelSpell=Remove Curse}",
    byName: new Map([["ally", { name: "ally" }]]),
    start: 0, bump: vi.fn(), violate,
  } as unknown as IRoundCtx;
  const check = (timeSeconds: number) => checkNamedRemoval(ctx, {
    allyCleanse: [{ timeSeconds, sourceName: "owner", dispelSpellId: "475", dispelKind: "deliberate" }],
    missedCleanseWindows: [{ targetName: "ally", spellName: "Hex", dispelType: "Curse",
      timeSeconds: 11.7, durationSeconds: 6 }],
    lateCleanseWindows: [],
  } as never);
  check(9);
  expect(violate).not.toHaveBeenCalled();
  check(10);
  expect(violate.mock.calls[0]?.slice(0, 2)).toEqual(["spentOwnerCleanseNamed", "475"]);
});
