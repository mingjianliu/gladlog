/**
 * The one cast → effect-aura table (triage 2026-09-29 G3, ruling A10 = both:
 * DB2 nominates, the corpus verifies). It absorbed the hand list
 * `CC_CAST_EFFECT_AURA` (GH #111 / reliability round 2 W1g); every one of
 * those 14 rows must still resolve the same way through the DR view, and the
 * pairs the hand list could not hold must be there.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import generated from "../src/data/castEffectAuraGenerated.json";
import {
  castAndEffectIds,
  castEffectPairs,
  castsOfEffectAura,
  effectAurasOfCast,
  isCastOrEffect,
} from "../src/data/castEffectAuras";
import { pressImmuneMissRows } from "../src/utils/castMissRows";
import {
  drCategoryKnown,
  drCategoryOfCast,
  drEffectAuraOfCast,
  drEffectAurasOfCast,
  getDRCategory,
} from "../src/utils/drAnalysis";

/** The hand list as it stood on 2026-10-02 (drAnalysis.ts, 14 rows). */
const FORMER_HAND_ROWS: Record<string, string> = {
  "46968": "132168", // Shockwave
  "192058": "118905", // Capacitor Totem → Static Charge
  "5782": "118699", // Fear
  "187650": "3355", // Freezing Trap
  "109248": "117526", // Binding Shot → stun
  "19577": "24394", // Intimidation
  "474421": "24394", // Intimidation (12.x id)
  "115750": "105421", // Blinding Light
  "113724": "82691", // Ring of Frost
  "207684": "207685", // Sigil of Misery
  "22570": "203123", // Maim
  "305483": "305485", // Lightning Lasso
  "198898": "198909", // Song of Chi-Ji
  "389794": "389831", // Snowdrift
};

describe("castEffectAuras — the generated cast → effect table", () => {
  it("every former hand row resolves to the same DR-bearing aura and DR category", () => {
    for (const [cast, aura] of Object.entries(FORMER_HAND_ROWS)) {
      expect(effectAurasOfCast(cast), cast).toContain(aura);
      expect(drEffectAuraOfCast(cast), cast).toBe(aura);
      expect(drCategoryOfCast(cast), cast).toBe(getDRCategory(aura));
    }
  });

  it("holds what the single-valued hand list could not (enemy-def F-E25b, F-E25a)", () => {
    // Storm Bolt's stun — its IMMUNE miss is logged under 132169
    expect(effectAurasOfCast("107570")).toContain("132169");
    expect(drCategoryOfCast("107570")).toBe(getDRCategory("132169"));
    // Freezing Trap: the plain trap and Diamond Ice
    expect(drEffectAurasOfCast("187650")).toEqual(
      expect.arrayContaining(["3355", "203337"]),
    );
    expect(isCastOrEffect("187650", "203337")).toBe(true);
    // Maim's MISS is logged under its stun (cc-dr F-TM1)
    expect(castAndEffectIds("22570").has("203123")).toBe(true);
  });

  it("the DR view skips an effect aura without a DR category (Binding Shot's tether)", () => {
    expect(effectAurasOfCast("109248")).toContain("117405");
    expect(drEffectAuraOfCast("109248")).toBe("117526");
  });

  it("a cast whose aura carries its own id has no row and answers for itself", () => {
    expect(effectAurasOfCast("853")).toEqual([]); // Hammer of Justice
    expect(drCategoryOfCast("853")).toBe(getDRCategory("853"));
    expect(isCastOrEffect("853", "853")).toBe(true);
    expect(isCastOrEffect("853", "132169")).toBe(false);
  });

  it("the inverse view and the pair list agree with the forward view", () => {
    expect(castsOfEffectAura("24394")).toEqual(
      expect.arrayContaining(["19577", "474421"]),
    );
    for (const [cast, aura] of castEffectPairs())
      expect(effectAurasOfCast(cast)).toContain(aura);
  });

  it("every row clears the rule stated in the file's meta (hits ≥ 10, mostly fast)", () => {
    // fast on the cast's side (≥ 50 % of hits within 3 s) or, for a cast that
    // applies the aura only sometimes, on the aura's side (≥ 90 % of ≥ 10
    // applications within 3 s of the nearest cast — a stealth Rake's stun,
    // Deep Breath's Terror of the Skies; F20 dr residual)
    const meta = (generated as { meta: { rule: string } }).meta;
    expect(meta.rule).toContain("covered share");
    for (const rows of Object.values(
      (
        generated as unknown as {
          casts: Record<
            string,
            Array<{
              hits: number;
              hitsWithin3s: number;
              coveredShare: number;
              via?: string;
              nearApps?: number;
              nearWithin3s?: number;
            }>
          >;
        }
      ).casts,
    ))
      for (const r of rows) {
        expect(r.hits).toBeGreaterThanOrEqual(10);
        expect(r.coveredShare).toBeGreaterThanOrEqual(0.5);
        const castSide = r.via !== "talent" && r.hitsWithin3s / r.hits >= 0.5;
        const auraSide =
          (r.nearApps ?? 0) >= 10 &&
          (r.nearWithin3s ?? 0) / (r.nearApps ?? 1) >= 0.9;
        expect(castSide || auraSide).toBe(true);
      }
  });
});

describe("a cast whose variants sit in different DR families (codex 35-CD-06)", () => {
  // Holy Word: Chastise 88625 → stun 200200 / incapacitate 200196
  it("is unknown without the caster's evidence — never the more popular family", () => {
    expect(effectAurasOfCast("88625")).toEqual(
      expect.arrayContaining(["200200", "200196"]),
    );
    expect(drCategoryOfCast("88625")).toBe("spell:88625");
    expect(drCategoryKnown("88625")).toBe(false);
  });
  it("takes the family of the variant the caster applied", () => {
    expect(drCategoryOfCast("88625", new Set(["200196"]))).toBe(
      getDRCategory("200196"),
    );
    expect(drCategoryOfCast("88625", new Set(["200200"]))).toBe(
      getDRCategory("200200"),
    );
    expect(drCategoryKnown("88625", new Set(["200200"]))).toBe(true);
    // both seen: still unknown
    expect(drCategoryOfCast("88625", new Set(["200196", "200200"]))).toBe(
      "spell:88625",
    );
  });
});

describe("pairs the consumed / sibling-summon test refuses (GH #169 item 2)", () => {
  // a cast that EATS its name-twin aura (Sheilun's Gift's clouds, which
  // regenerate every ~4 s and so always follow a cast; Benediction), and a
  // summon's spell credited with what a sibling summon of the same owner
  // applied (Lord of the Dead's Frostbolt / Necrotic Bolt) — refused by
  // castEffectAuraScan.ts, 2026-11-05; a regeneration must not bring them back
  const REFUSED: Array<[string, string]> = [
    ["399491", "399497"],
    ["399491", "399510"],
    ["1262763", "1262766"],
    ["317792", "1292107"],
    ["1297055", "1297086"],
    // pipeline T586 (codex 85-tk-L13-T586-1, 4213589f 02:23:20.256): the
    // Risen Skulker's Blighted Arrow eats the 1239422 its owner's Necrotic
    // Coil put up — refused on the casts that went out with it up
    ["1239356", "1239422"],
  ];
  it.each(REFUSED)("%s does not own %s", (cast, aura) => {
    expect(effectAurasOfCast(cast)).not.toContain(aura);
    expect(castsOfEffectAura(aura)).not.toContain(cast);
  });
});

describe("a control aura a ruling left out is no cast's effect (R48, R76; pipeline T586)", () => {
  // the 12.1.7 re-emit verified these pairs; the table file keeps them, no
  // reader sees them — read as Intimidation's effect, a 1258508 IMMUNE on a
  // bystander became the press's refusal while its stun landed (codex
  // 85-tk-L13-T586-1, 792e9cd7 r6 0:42.493)
  const RULED_OUT: Array<[string, string]> = [
    ["19577", "1258508"],
    ["61882", "77505"],
    ["462620", "77505"],
  ];
  const casts = (
    generated as unknown as { casts: Record<string, { aura: string }[]> }
  ).casts;
  it.each(RULED_OUT)("%s → %s is in the file and in no view", (cast, aura) => {
    expect(casts[cast]?.map((r) => r.aura)).toContain(aura);
    expect(effectAurasOfCast(cast)).not.toContain(aura);
    expect(castAndEffectIds(cast).has(aura)).toBe(false);
    expect(castsOfEffectAura(aura)).not.toContain(cast);
  });
  it("Intimidation keeps its stun", () => {
    expect(effectAurasOfCast("19577")).toContain("24394");
  });
  it("a 1258508 IMMUNE on a bystander is no refusal of the Intimidation press", () => {
    const immune = {
      spellId: "1258508",
      missType: "IMMUNE",
      destUnitId: "B",
      timestamp: 42_500,
      logLine: { event: LogEvent.SPELL_MISSED },
    };
    expect(
      pressImmuneMissRows([immune], "19577", [42_493], 42_493),
    ).toHaveLength(0);
    // the stun's own IMMUNE still is
    expect(
      pressImmuneMissRows(
        [{ ...immune, spellId: "24394", destUnitId: "T" }],
        "19577",
        [42_493],
        42_493,
      ),
    ).toHaveLength(1);
  });
});
