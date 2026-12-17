/** `stackedDefensivePairs` + `[STACKED DEFENSIVES]` renderer (GH #95): two
 * majors from two casters on one friendly, overlap on the grid, B priced
 * over the overlap and its full run, owner-anchored. */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  formatStackedDefensiveLines,
  STACKED_DEFENSIVES_CAP,
  STACKED_DEFENSIVES_TAG,
} from "../context/stackedDefensives";
import {
  STACKED_DEFENSIVE_MAJOR_IDS,
  stackedDefensivePairs,
} from "./stackedDefensives";

const T0 = 1_000_000;
// Pain Suppression (external, 40 %) and Barkskin-class personal: pick two ids
// the product prices as percentage auras.
const PS = "33206";
const aura = (
  t: number,
  event: string,
  spellId: string,
  srcUnitId: string,
  srcUnitName: string,
) => ({
  timestamp: T0 + t,
  spellId,
  srcUnitId,
  srcUnitName,
  destUnitId: "M",
  logLine: { event, timestamp: T0 + t },
});
/** a damage row as the compat layer writes it (negative, with its log line) */
const hit = (t: number, amount: number) => ({
  timestamp: T0 + t,
  amount: -amount,
  effectiveAmount: -amount,
  logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: T0 + t },
});
const unit = (
  id: string,
  name: string,
  over: Record<string, unknown> = {},
) => ({
  id,
  name,
  spec: CombatUnitSpec.Warrior_Arms,
  reaction: CombatUnitReaction.Friendly,
  info: { teamId: "0" },
  advancedActions: [
    { timestamp: T0, advancedActorCurrentHp: 100, advancedActorMaxHp: 100 },
  ],
  damageIn: [],
  absorbsIn: [],
  auraEvents: [],
  spellCastEvents: [],
  ...over,
});
function combat(units: any[]) {
  const map: Record<string, any> = {};
  for (const u of units) map[u.id] = u;
  return {
    startTime: T0,
    endTime: T0 + 60_000,
    units: map,
    startInfo: { bracket: "3v3" },
  };
}

const personal = [...STACKED_DEFENSIVE_MAJOR_IDS].find((id) => id !== PS)!;

describe("stackedDefensivePairs", () => {
  it("prices the later aura over the overlap and its full run, names both casters, owner-anchored", () => {
    const owner = unit("H", "Heals-R", {
      spec: CombatUnitSpec.Priest_Discipline,
    });
    const mate = unit("M", "Mate-R", {
      auraEvents: [
        aura(10_000, LogEvent.SPELL_AURA_APPLIED, personal, "M", "Mate-R"),
        aura(12_000, LogEvent.SPELL_AURA_APPLIED, PS, "H", "Heals-R"),
        aura(15_000, LogEvent.SPELL_AURA_REMOVED, personal, "M", "Mate-R"),
        aura(20_000, LogEvent.SPELL_AURA_REMOVED, PS, "H", "Heals-R"),
      ],
      damageIn: [hit(13_000, 30), hit(18_000, 30)],
    });
    const pairs = stackedDefensivePairs(owner, combat([owner, mate]));
    expect(pairs).toHaveLength(1);
    const p = pairs[0]!;
    expect(p.targetName).toBe("Mate-R");
    expect(p.first.casterName).toBe("Mate-R");
    expect(p.second.spellId).toBe(PS);
    expect(p.second.casterIsOwner).toBe(true);
    expect(p.overlapFromSec).toBe(12);
    expect(p.overlapToSec).toBe(15);
    expect(p.overlapSeconds).toBe(3);
    expect(p.pricing).toBe("pct");
    // 40 % aura: 30 damage taken in the overlap → 30 × 0.4 / 0.6 = 20 % blocked;
    // 60 over the full run → 40 %
    expect(p.blockedOverlapPct).toBe(20);
    expect(p.blockedFullPct).toBe(40);
    expect(p.secondRunSeconds).toBe(8);

    // a bystander owner (neither caster nor target) sees nothing
    const other = unit("X", "Other-R");
    expect(stackedDefensivePairs(other, combat([owner, mate, other]))).toEqual(
      [],
    );
  });

  it.each([
    { relisted: true, overlap: 1 },
    { relisted: false, overlap: 4 },
  ])("uses the witnessed wall end for overlapping protection ($relisted)", ({
    relisted,
    overlap,
  }) => {
    const immune = "642";
    const priest = unit("H", "Heals-R", {
      spec: CombatUnitSpec.Priest_Discipline,
    });
    const target = unit("M", "Paladin", {
      spec: CombatUnitSpec.Paladin_Retribution,
      spellCastEvents: [{
        spellId: immune,
        destUnitId: "M",
        timestamp: T0 + 1000,
        logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: T0 + 1000 },
      }],
      auraEvents: [
        aura(4000, LogEvent.SPELL_AURA_APPLIED, immune, "M", "Paladin"),
        ...Array.from({ length: relisted ? 6 : 0 }, (_, i) =>
          aura(4000, LogEvent.SPELL_AURA_APPLIED, String(900000 + i), "M", "Paladin"),
        ),
        aura(8000, LogEvent.SPELL_AURA_APPLIED, PS, "H", "Heals-R"),
        aura(14000, LogEvent.SPELL_AURA_REMOVED, PS, "H", "Heals-R"),
      ],
    });
    expect(stackedDefensivePairs(priest, combat([priest, target]))).toEqual([
      expect.objectContaining({ overlapSeconds: overlap }),
    ]);
  });

  it("prices only the second caster's absorbs before the overlap closes", () => {
    const cocoon = "116849";
    const owner = unit("H", "Heals-R", {
      spec: CombatUnitSpec.Monk_Mistweaver,
    });
    const close = aura(15_000, LogEvent.SPELL_AURA_REMOVED, PS, "P", "Priest");
    const absorb = (
      lineIndex: number,
      srcUnitId: string,
      absorbedAmount: number,
    ) => ({
      timestamp: T0 + 15_000,
      spellId: cocoon,
      srcUnitId,
      srcUnitName: "Heals-R",
      absorbedAmount,
      logLine: {
        event: LogEvent.SPELL_ABSORBED,
        timestamp: T0 + 15_000,
        lineIndex,
      },
    });
    const mate = unit("M", "Mate-R", {
      auraEvents: [
        aura(10_000, LogEvent.SPELL_AURA_APPLIED, PS, "P", "Priest"),
        aura(12_000, LogEvent.SPELL_AURA_APPLIED, cocoon, "H", "Heals-R"),
        { ...close, logLine: { ...close.logLine, lineIndex: 20 } },
        aura(20_000, LogEvent.SPELL_AURA_REMOVED, cocoon, "H", "Heals-R"),
      ],
      absorbsIn: [
        absorb(19, "H", 10),
        absorb(21, "H", 30),
        absorb(18, "other", 40),
      ],
    });
    const [pair] = stackedDefensivePairs(
      owner,
      combat([owner, mate, unit("P", "Priest")]),
    );
    expect(pair).toMatchObject({ pricing: "absorb", blockedOverlapPct: 10 });
  });

  it("keeps a shield's own terminal absorb when its removal came first in the same millisecond", () => {
    const cocoon = "116849";
    const owner = unit("H", "Heals-R");
    const close = aura(
      15_000,
      LogEvent.SPELL_AURA_REMOVED,
      cocoon,
      "H",
      "Heals-R",
    );
    const mate = unit("M", "Mate-R", {
      auraEvents: [
        aura(10_000, LogEvent.SPELL_AURA_APPLIED, PS, "P", "Priest"),
        aura(12_000, LogEvent.SPELL_AURA_APPLIED, cocoon, "H", "Heals-R"),
        { ...close, logLine: { ...close.logLine, lineIndex: 20 } },
        aura(20_000, LogEvent.SPELL_AURA_REMOVED, PS, "P", "Priest"),
      ],
      absorbsIn: [
        {
          timestamp: T0 + 15_000,
          spellId: cocoon,
          srcUnitId: owner.id,
          absorbedAmount: 10,
          logLine: {
            event: LogEvent.SPELL_ABSORBED,
            timestamp: T0 + 15_000,
            lineIndex: 21,
          },
        },
      ],
    });
    const [pair] = stackedDefensivePairs(
      owner,
      combat([owner, mate, unit("P", "Priest")]),
    );
    expect(pair).toMatchObject({ pricing: "absorb", blockedOverlapPct: 10 });
  });

  it("a percentage comes off before an absorb: what the shields ate is priced too (fact7 D77)", () => {
    const owner = unit("H", "Heals-R", {
      spec: CombatUnitSpec.Priest_Discipline,
    });
    const mate = unit("M", "Mate-R", {
      auraEvents: [
        aura(10_000, LogEvent.SPELL_AURA_APPLIED, personal, "M", "Mate-R"),
        aura(12_000, LogEvent.SPELL_AURA_APPLIED, PS, "H", "Heals-R"),
        aura(15_000, LogEvent.SPELL_AURA_REMOVED, personal, "M", "Mate-R"),
        aura(20_000, LogEvent.SPELL_AURA_REMOVED, PS, "H", "Heals-R"),
      ],
      damageIn: [hit(13_000, 10)],
      absorbsIn: [
        {
          timestamp: T0 + 13_000,
          spellId: "385787", // Matted Fur
          attackerId: "E",
          attackSpellId: "12294",
          absorbedAmount: 20,
          logLine: { event: LogEvent.SPELL_ABSORBED, timestamp: T0 + 13_000 },
        },
      ],
    });
    const [p] = stackedDefensivePairs(owner, combat([owner, mate]));
    // (10 landed + 20 absorbed) × 0.4 / 0.6 = 20 % of 100
    expect(p!.blockedOverlapPct).toBe(20);
  });

  it("a friendly totem's wall is its owner's: Spirit Link Totem names the shaman, not the totem (codex R6C-05 #3; F19 605 diff)", () => {
    const SLT = "325174";
    const owner = unit("S", "Sham-R", {
      spec: CombatUnitSpec.Shaman_Restoration,
    });
    const totem = {
      id: "T",
      name: "Spirit Link Totem",
      ownerId: "S",
      reaction: CombatUnitReaction.Friendly,
      auraEvents: [],
      spellCastEvents: [],
    };
    const mate = unit("M", "Mate-R", {
      auraEvents: [
        aura(10_000, LogEvent.SPELL_AURA_APPLIED, personal, "M", "Mate-R"),
        aura(12_000, LogEvent.SPELL_AURA_APPLIED, SLT, "T", "Spirit Link Totem"),
        aura(15_000, LogEvent.SPELL_AURA_REMOVED, personal, "M", "Mate-R"),
        aura(18_000, LogEvent.SPELL_AURA_REMOVED, SLT, "T", "Spirit Link Totem"),
      ],
      damageIn: [hit(13_000, 30)],
    });
    const pairs = stackedDefensivePairs(owner, combat([owner, mate, totem]));
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.second.spellId).toBe(SLT);
    expect(pairs[0]!.second.casterName).toBe("Sham-R");
    expect(pairs[0]!.second.casterIsOwner).toBe(true);
    // HAS TEETH: an enemy totem's aura is nobody's wall here
    const enemyTotem = { ...totem, ownerId: "E" };
    const enemy = unit("E", "Foe-R", {
      reaction: CombatUnitReaction.Hostile,
      info: { teamId: "1" },
    });
    expect(
      stackedDefensivePairs(owner, combat([owner, mate, enemyTotem, enemy])),
    ).toEqual([]);
  });

  it("a later Time Dilation is priced by what the log says it held back, not D × b / (1 − b) over its own delayed ticks (fact1215 retest idx 10)", () => {
    const TD = "357170";
    const owner = unit("H", "Heals-R", {
      spec: CombatUnitSpec.Evoker_Preservation,
    });
    const held = (t: number, amt: number) => ({
      timestamp: T0 + t,
      spellId: TD,
      srcUnitId: "H",
      srcUnitName: "Heals-R",
      absorbedAmount: amt,
    });
    const mate = unit("M", "Mate-R", {
      auraEvents: [
        aura(10_000, LogEvent.SPELL_AURA_APPLIED, PS, "P", "Priest-R"),
        aura(12_000, LogEvent.SPELL_AURA_APPLIED, TD, "H", "Heals-R"),
        aura(15_000, LogEvent.SPELL_AURA_REMOVED, PS, "P", "Priest-R"),
        aura(20_000, LogEvent.SPELL_AURA_REMOVED, TD, "H", "Heals-R"),
      ],
      // the delayed half landing as the unit's own damage (361029) — what the
      // back-computation read as damage Time Dilation then "blocked"
      damageIn: [{ ...hit(13_000, 40), spellId: "361029" }],
      absorbsIn: [held(12_500, 10), held(14_000, 5), held(18_000, 20)],
    });
    const priest = unit("P", "Priest-R");
    const pairs = stackedDefensivePairs(owner, combat([owner, mate, priest]));
    expect(pairs).toHaveLength(1);
    const p = pairs[0]!;
    expect(p.second.spellId).toBe(TD);
    expect(p.pricing).toBe("deferred");
    expect(p.blockedOverlapPct).toBe(15);
    expect(p.blockedFullPct).toBe(35);
    const [e] = formatStackedDefensiveLines(pairs);
    expect(e!.line).toContain(
      "the later one, Time Dilation, held back ~15% of their max HP during the overlap (~35% over its full 8s run), which lands later as their own damage",
    );
  });

  it("two auras from the SAME caster, or an overlap under 0.5 s, are not a stack", () => {
    const owner = unit("H", "Heals-R", {
      spec: CombatUnitSpec.Priest_Discipline,
    });
    const mate = unit("M", "Mate-R", {
      auraEvents: [
        aura(10_000, LogEvent.SPELL_AURA_APPLIED, personal, "M", "Mate-R"),
        aura(14_800, LogEvent.SPELL_AURA_APPLIED, PS, "H", "Heals-R"),
        aura(15_000, LogEvent.SPELL_AURA_REMOVED, personal, "M", "Mate-R"),
        aura(20_000, LogEvent.SPELL_AURA_REMOVED, PS, "H", "Heals-R"),
      ],
    });
    expect(stackedDefensivePairs(owner, combat([owner, mate]))).toEqual([]);
  });
});

describe("formatStackedDefensiveLines", () => {
  const pair = (over: Record<string, unknown> = {}) => ({
    targetId: "M",
    targetName: "Mate-R",
    targetIsOwner: false,
    first: {
      spellId: "1",
      spellName: "Die by the Sword",
      casterName: "Mate-R",
      casterIsOwner: false,
    },
    second: {
      spellId: PS,
      spellName: "Pain Suppression",
      casterName: "Heals-R",
      casterIsOwner: true,
    },
    overlapFromSec: 12,
    overlapToSec: 15,
    overlapSeconds: 3,
    pricing: "pct" as const,
    unpricedReason: null,
    blockedOverlapPct: 20,
    blockedFullPct: 40,
    secondRunSeconds: 8,
    ...over,
  });

  it("states who cast each, the overlap on the grid and what the later one blocked — a fact, not a verdict", () => {
    const [e] = formatStackedDefensiveLines([pair()]);
    expect(e!.atSeconds).toBe(12);
    expect(e!.line).toBe(
      `${STACKED_DEFENSIVES_TAG}   Mate-R had Die by the Sword (from Mate-R) and Pain Suppression (from you) up together 0:12–0:15 (3s); the later one, Pain Suppression, blocked ~20% of their max HP during the overlap (~40% over its full 8s run) — a fact about the stack, not a verdict`,
    );
  });

  it("labels the span with the difference of its rendered endpoints, never the raw overlap", () => {
    const [e] = formatStackedDefensiveLines([
      pair({ overlapFromSec: 34, overlapToSec: 38, overlapSeconds: 4.3 }),
    ]);
    expect(e!.line).toContain("up together 0:34–0:38 (4s);");
    const [z] = formatStackedDefensiveLines([
      pair({ overlapFromSec: 34, overlapToSec: 34, overlapSeconds: 0.7 }),
    ]);
    expect(z!.line).toContain("up together for under 1 s at 0:34;");
  });

  it("unpriced auras say so; the cap keeps the longest overlaps, emitted in time order", () => {
    const [u] = formatStackedDefensiveLines([
      pair({
        pricing: "unpriced",
        unpricedReason: "immunity",
        blockedOverlapPct: null,
        blockedFullPct: null,
      }),
    ]);
    expect(u!.line).toContain("is not priced here (immunity)");
    const out = formatStackedDefensiveLines([
      pair({ overlapFromSec: 30, overlapSeconds: 1 }),
      pair({ overlapFromSec: 50, overlapSeconds: 5 }),
      pair({ overlapFromSec: 10, overlapSeconds: 4 }),
    ]);
    expect(out).toHaveLength(STACKED_DEFENSIVES_CAP);
    expect(out.map((e) => e.atSeconds)).toEqual([10, 50]);
  });
});
