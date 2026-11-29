/**
 * Canonical offensive-cooldown table membership (GH #60 tail, unification
 * 2026-09-02). Pins the union-minus-dead construction and — the point of the
 * unification — that BOTH former consumers answer through the same set.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { hasOffensiveSpellActive } from "./cooldowns";
import {
  isOffensiveSpell,
  OFFENSIVE_CD_DEAD_IDS,
  OFFENSIVE_CD_SPELL_IDS,
  OFFENSIVE_PRESS_FACT_IDS,
  offensiveEffectCdId,
} from "./spellDanger";

describe("OFFENSIVE_CD_SPELL_IDS — canonical membership", () => {
  it("the dead list is exactly the nine audited zero-S2 classMetadata ids", () => {
    expect([...OFFENSIVE_CD_DEAD_IDS].sort()).toEqual(
      [
        "113860", // Dark Soul: Misery
        "137639", // Storm, Earth, and Fire
        "207289", // Unholy Assault
        "231895", // Crusade
        "266779", // Coordinated Assault
        "275699", // Apocalypse
        "323764", // Convoke the Spirits (renumbered → 322109)
        "359844", // Call of the Wild
        "391109", // Dark Ascension
      ].sort(),
    );
  });

  it("no dead id is a member, of the set or of the predicate", () => {
    for (const id of OFFENSIVE_CD_DEAD_IDS) {
      expect(OFFENSIVE_CD_SPELL_IDS.has(id)).toBe(false);
      expect(isOffensiveSpell(id)).toBe(false);
    }
  });

  it("Empower Rune Weapon is not an offensive cooldown: a 12.x rotation button with no aura (triage kick-eaten F-K2, ruling C7)", () => {
    expect(OFFENSIVE_CD_SPELL_IDS.has("47568")).toBe(false);
    expect(isOffensiveSpell("47568")).toBe(false);
  });

  it("the five former forward-gap ids (classMetadata-only, live) are members now", () => {
    for (const id of [
      "114050", // Ascendance (Elemental)
      "123904", // Invoke Xuen, the White Tiger
      "191427", // Metamorphosis
      "227847", // Bladestorm
      "265187", // Summon Demonic Tyrant
    ]) {
      expect(isOffensiveSpell(id)).toBe(true);
    }
  });

  it("the spellTags side survived intact (spot checks, incl. tag-side-only ids)", () => {
    for (const id of [
      "190319", // Combustion (both sides)
      "360194", // Deathmark (both sides)
      "84714", // Frozen Orb (tag side only)
      "42650", // Army of the Dead (tag side only)
      "10060", // Power Infusion — still a member; lead exclusion is a separate fact
    ]) {
      expect(isOffensiveSpell(id)).toBe(true);
    }
  });

  it("union-minus-dead arithmetic: 43 ∪ 45 (overlap 19) − 9 dead = 60 (2026-09-18: + Zenith, + 10 casts and the Voidform aura id from offensiveCdGapScan; 2026-09-30: + Heroism 204362, triage G7-P1; 2026-10-01: − Empower Rune Weapon 47568, triage kick-eaten F-K2; 2026-10-20: + 9 racial window ids and Ultimate Penitence 421453, user ruling; 2026-11-03: + Dark Harvest 1257052, user ruling, fact9 D7; 2026-11-04: + Breath of Eons 403631 and Frostwyrm's Fury 279302, user ruling, fact10 D2–D4 D31; 2026-11-05: + Ravager 228920 and Execution Sentence 343527, user ruling, GH #184; 2026-11-10: + Odyn's Fury 385059, Meteor 153561, Reaper's Mark 439843, Goremaw's Bite 426591 and Mindgames 375901, user ruling R19, pipeline T72; 2026-11-17: + Champion's Spear 376079, user ruling A8, pipeline T154)", () => {
    expect(OFFENSIVE_CD_SPELL_IDS.size).toBe(81);
    for (const id of [
      "228920",
      "343527",
      "385059",
      "153561",
      "439843",
      "426591",
      "375901",
      "376079",
    ]) {
      expect(OFFENSIVE_CD_SPELL_IDS.has(id)).toBe(true);
      expect(OFFENSIVE_PRESS_FACT_IDS.has(id)).toBe(false);
    }
    // a button with a use condition stays a press fact (Touch of Death)
    expect(OFFENSIVE_PRESS_FACT_IDS.has("322109")).toBe(true);
    expect(OFFENSIVE_CD_SPELL_IDS.has("1257052")).toBe(true);
    for (const id of ["403631", "279302"])
      expect(OFFENSIVE_CD_SPELL_IDS.has(id)).toBe(true);
    // Maneuverability's Breath of Eons 442204 is a press of the 403631 row
    // (TALENT_REPLACE_VARIANT_IDS), not a second roster row; Chosen of
    // Frostbrood's free re-summon 1265384 is Frostwyrm's Fury's effect
    // activation (user ruling 2026-11-04), never a cooldown press
    expect(OFFENSIVE_CD_SPELL_IDS.has("442204")).toBe(false);
    expect(offensiveEffectCdId("442204")).toBe("403631");
    expect(OFFENSIVE_CD_SPELL_IDS.has("1265384")).toBe(false);
    expect(offensiveEffectCdId("1265384")).toBe("279302");
    expect(OFFENSIVE_PRESS_FACT_IDS.has("279302")).toBe(false);
    // user ruling 2026-10-20: racial damage buffs and Ultimate Penitence are
    // offensive cooldowns; the racial nukes are not windows
    for (const id of [
      "20572",
      "33697",
      "33702",
      "26297",
      "274738",
      "274742",
      "421453",
    ])
      expect(OFFENSIVE_CD_SPELL_IDS.has(id)).toBe(true);
    expect(OFFENSIVE_CD_SPELL_IDS.has("255647")).toBe(false); // Light's Judgment
    expect(OFFENSIVE_CD_SPELL_IDS.has("204362")).toBe(true);
    // live renumber of a registered spell, and the Shadow successor
    expect(OFFENSIVE_CD_SPELL_IDS.has("446035")).toBe(true);
    expect(OFFENSIVE_CD_SPELL_IDS.has("228260")).toBe(true);
    // deliberately excluded: no spec gate, Holy presses the same id as a heal
    expect(OFFENSIVE_CD_SPELL_IDS.has("375576")).toBe(false);
    // deliberately excluded: no spec gate, Resto Druids press the same id as a heal channel
    expect(OFFENSIVE_CD_SPELL_IDS.has("391528")).toBe(false);
    expect(OFFENSIVE_CD_SPELL_IDS.has("323764")).toBe(false);
    // Meteor: excluded as an instant nuke until user ruling R19 (2026-11-10)
    expect(OFFENSIVE_CD_SPELL_IDS.has("153561")).toBe(true);
    // The Windwalker burst that replaced the dead Storm, Earth, and Fire.
    expect(OFFENSIVE_CD_SPELL_IDS.has("1249625")).toBe(true);
    expect(OFFENSIVE_CD_SPELL_IDS.has("137639")).toBe(false);
  });

  it("every newly added 2026-09-18 burst cooldown is a member of the canonical set", () => {
    for (const id of [
      "1249625", // Zenith
      "446035", // Bladestorm live
      "167105", // Colossus Smash
      "260243", // Volley
      "385627", // Kingsbane
      "228260", // Voidform (Void Eruption)
      "194249", // Voidform (buff aura)
      "1249658", // Breath of Sindragosa
      "384352", // Doom Winds
      "321507", // Touch of the Magi
      "1276452", // Grimoire: Imp Lord
      "205636", // Force of Nature
      "202770", // Fury of Elune
    ]) {
      expect(OFFENSIVE_CD_SPELL_IDS.has(id)).toBe(true);
      expect(isOffensiveSpell(id)).toBe(true);
    }
  });

  it("isOffensiveSpell IS the set — no second membership rule", () => {
    for (const id of OFFENSIVE_CD_SPELL_IDS)
      expect(isOffensiveSpell(id)).toBe(true);
    expect(isOffensiveSpell("8936")).toBe(false); // Regrowth, never offensive
  });
});

describe("both consumers read the canonical table", () => {
  it("hasOffensiveSpellActive (threatActiveAt's aura evidence) now sees a tag-side-only offensive aura", () => {
    // Frozen Orb 84714 sat only in the spellTags table; before 2026-09-02 the
    // classMetadata-only OFFENSIVE_SPELL_IDS could not see it at all.
    const unit = {
      auraEvents: [
        {
          spellId: "84714",
          srcUnitId: "E1",
          timestamp: 1_000,
          logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: 1_000 },
        },
      ],
    } as any;
    expect(hasOffensiveSpellActive(unit, 2_000, null)).toBe(true);
  });

  it("fact2: asked of any source, an opponent's offensive DEBUFF on the unit is not the unit's own cooldown", () => {
    // Feral Frenzy's bleed 274838 (its cast 274837) put on an enemy rogue by
    // the friendly druid — ab7fbe2e 0:17
    const unit = (auraType: string) =>
      ({
        id: "E1",
        auraEvents: [
          {
            spellId: "274838",
            srcUnitId: "F1",
            destUnitId: "E1",
            auraType,
            timestamp: 1_000,
            logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: 1_000 },
          },
        ],
      }) as never;
    expect(hasOffensiveSpellActive(unit("DEBUFF"), 2_000, null)).toBe(false);
    // asked for those sources by name, the debuff is still read
    expect(
      hasOffensiveSpellActive(unit("DEBUFF"), 2_000, new Set(["F1"])),
    ).toBe(true);
  });

  it("…and no longer reacts to a dead id's aura", () => {
    const unit = {
      auraEvents: [
        {
          spellId: "323764", // dead Convoke id
          srcUnitId: "E1",
          timestamp: 1_000,
          logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: 1_000 },
        },
      ],
    } as any;
    expect(hasOffensiveSpellActive(unit, 2_000, null)).toBe(false);
  });
});
