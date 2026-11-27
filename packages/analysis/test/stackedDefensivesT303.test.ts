/**
 * Pipeline T303 (codex 85-tk-L1-T303-1 #1) — a Mistweaver's Fortifying Brew
 * holds 20 % of each hit back into Stagger (its absorb rows are a deferral,
 * `DEFERRAL_ROW_ONLY_SHIELD_IDS`), but its 20 % reduction came off the whole
 * hit: the held part belongs in the base its `[STACKED DEFENSIVES]` price is
 * computed from. 64 landed + 16 held = 80 after the reduction → 100 before
 * it → 20 blocked = 20 % of max HP, not 16 %.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { stackedDefensivePairs } from "../src/analysis/stackedDefensives";
import { ensureAnalysisData } from "../src/data/ensure";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const BREW = "120954";
const PAIN_SUPPRESSION = "33206";

const pairs = (held: number, brewFirst = false) => {
  const aura = (t: number, event: string, spellId: string, src: string) => ({
    spellId,
    spellName: spellId,
    srcUnitId: src,
    srcUnitName: `${src}-R`,
    destUnitId: "M",
    timestamp: T0 + t,
    logLine: { event, timestamp: T0 + t },
  });
  const unit = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    name: `${id}-R`,
    spec: CombatUnitSpec.Monk_Mistweaver,
    reaction: CombatUnitReaction.Friendly,
    info: { teamId: "0" },
    advancedActions: [
      {
        timestamp: T0,
        advancedActorCurrentHp: 100_000,
        advancedActorMaxHp: 100_000,
      },
    ],
    damageIn: [],
    absorbsIn: [],
    auraEvents: [],
    spellCastEvents: [],
    ...over,
  });
  const owner = unit("P", { spec: CombatUnitSpec.Priest_Discipline });
  const monk = unit("M", {
    damageIn: [
      {
        logLine: {
          event: "SPELL_DAMAGE",
          timestamp: T0 + 15_000,
          parameters: [],
        },
        timestamp: T0 + 15_000,
        amount: -64_000,
        effectiveAmount: -64_000,
        spellId: "133",
        spellName: "Fireball",
        spellSchoolId: "0x4",
        srcUnitId: "E",
      },
    ],
    absorbsIn:
      held > 0
        ? [
            {
              logLine: {
                event: "SPELL_ABSORBED",
                timestamp: T0 + 15_000,
                parameters: new Array(10).fill("").concat(["0x4"]),
              },
              timestamp: T0 + 15_000,
              absorbedAmount: held,
              spellId: BREW,
              spellName: "Fortifying Brew",
              srcUnitId: "M",
              srcUnitName: "M-R",
              attackerId: "E",
              attackSpellId: "133",
            },
          ]
        : [],
    auraEvents: [
      aura(
        10_000,
        LogEvent.SPELL_AURA_APPLIED,
        brewFirst ? BREW : PAIN_SUPPRESSION,
        brewFirst ? "M" : "P",
      ),
      aura(
        12_000,
        LogEvent.SPELL_AURA_APPLIED,
        brewFirst ? PAIN_SUPPRESSION : BREW,
        brewFirst ? "P" : "M",
      ),
      aura(
        18_000,
        LogEvent.SPELL_AURA_REMOVED,
        brewFirst ? BREW : PAIN_SUPPRESSION,
        brewFirst ? "M" : "P",
      ),
      aura(
        20_000,
        LogEvent.SPELL_AURA_REMOVED,
        brewFirst ? PAIN_SUPPRESSION : BREW,
        brewFirst ? "P" : "M",
      ),
    ],
  });
  return stackedDefensivePairs(
    owner as never,
    {
      startTime: T0,
      endTime: T0 + 60_000,
      units: { P: owner, M: monk },
      startInfo: { bracket: "3v3" },
    } as never,
  );
};

describe("[STACKED DEFENSIVES] — Fortifying Brew is priced on what reached it, its held part included (T303)", () => {
  it("64k landed + 16k held: the brew blocked 20 % of max HP", () => {
    const [p] = pairs(16_000);
    expect(p).toMatchObject({
      second: { spellId: BREW },
      pricing: "pct",
      blockedOverlapPct: 20,
    });
  });

  it("the brew first, Pain Suppression later: its 40 % is priced on the held part too (codex 1b #2)", () => {
    // 64k landed + 16k held = 80k after both walls' reductions came off:
    // Pain Suppression blocked 80k × 0.4 / 0.6 ≈ 53 % of max HP
    const [p] = pairs(16_000, true);
    expect(p).toMatchObject({
      second: { spellId: PAIN_SUPPRESSION },
      pricing: "pct",
      blockedOverlapPct: 53,
    });
    expect(pairs(0, true)[0]).toMatchObject({ blockedOverlapPct: 43 });
  });

  it("with nothing held the base is what landed (16 %)", () => {
    const [p] = pairs(0);
    expect(p).toMatchObject({ pricing: "pct", blockedOverlapPct: 16 });
  });
});
