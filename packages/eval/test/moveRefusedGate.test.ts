/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * Pipeline T425 (GH #248) — scan5/t318 `moveRefused*` / `moveRepress*`: what
 * the game answers "not ready" for besides the cooldown, and a press the
 * ledger dates only at its latest.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { unitCooldownEntry } from "@gladlog/analysis/src/utils/cooldowns";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { makeAdvancedAction } from "../../analysis/test/ported/testHelpers";
import { run } from "../scripts/scan5/t318";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const row = (
  event: LogEvent,
  spellId: string,
  s: number,
  src: string,
  dest = src,
): any => ({
  logLine: { event, timestamp: at(s) },
  timestamp: at(s),
  spellId,
  srcUnitId: src,
  destUnitId: dest,
});
const unit = (id: string, over: Record<string, unknown>): any => ({
  id,
  name: id,
  reaction: CombatUnitReaction.Friendly,
  info: { talents: [], pvpTalents: [] },
  spellCastEvents: [],
  castStartEvents: [],
  auraEvents: [],
  actionIn: [],
  actionOut: [],
  damageIn: [],
  damageOut: [],
  advancedActions: [],
  ...over,
});

function scan(owner: any, failed: Array<[string, number]>, others: any[] = []) {
  const seen: Array<{ check: string; kind: string }> = [];
  const units = [owner, ...others];
  run({
    units,
    players: units,
    owner,
    start: START,
    firstOwnerOfRound: true,
    legacy: {
      startTime: START,
      endTime: at(300),
      units: Object.fromEntries(units.map((u) => [u.id, u])),
    },
    roundKey: "r",
    rawStreams: () => ({
      available: true,
      manaSamples: [],
      castFailed: failed.map(([spellId, s]) => ({
        tSeconds: s,
        unitGuid: owner.id,
        spellId: Number(spellId),
        spellName: "",
        reason: "Not yet recovered",
      })),
    }),
    violate: (check: string, kind: string) => seen.push({ check, kind }),
    bump: () => {},
  } as any);
  return seen;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

const BLINK = "1953";
const mage = (over: Record<string, unknown> = {}) =>
  unit("mage", {
    class: CombatUnitClass.Mage,
    spec: CombatUnitSpec.Mage_Frost,
    spellCastEvents: [row(LogEvent.SPELL_CAST_SUCCESS, BLINK, 10, "mage")],
    ...over,
  });

describe("moveRefused — a refusal the cooldown did not cause", () => {
  it("a refusal with the model back and nothing else to answer for it is reported", () => {
    expect(scan(mage(), [[BLINK, 60]])).toEqual([
      { check: "moveRefusedNoAllyCharge", kind: "Blink" },
    ]);
  });

  it("an own cast bar started in the global cooldown before it: not judged", () => {
    const m = mage({
      castStartEvents: [row(LogEvent.SPELL_CAST_START, "118", 59.4, "mage")],
    });
    expect(scan(m, [[BLINK, 60]])).toEqual([]);
    // a bar started longer ago than a global cooldown answers for nothing
    const old = mage({
      castStartEvents: [row(LogEvent.SPELL_CAST_START, "118", 58, "mage")],
    });
    expect(scan(old, [[BLINK, 60]])).toHaveLength(1);
  });

  it("under an enemy's stun the press could not go out: not judged — but Blink leaves a stun", () => {
    const rogue = unit("rogue", {
      class: CombatUnitClass.Rogue,
      spec: CombatUnitSpec.Rogue_Subtlety,
      reaction: CombatUnitReaction.Hostile,
    });
    const stun = [
      row(LogEvent.SPELL_AURA_APPLIED, "408", 59, "rogue", "mage"),
      row(LogEvent.SPELL_AURA_REMOVED, "408", 63, "rogue", "mage"),
    ];
    // Shimmer under Kidney Shot: the stun answers for the refusal
    const SHIMMER = "212653";
    const sh = mage({
      spellCastEvents: [row(LogEvent.SPELL_CAST_SUCCESS, SHIMMER, 10, "mage")],
      auraEvents: stun,
    });
    expect(scan(sh, [[SHIMMER, 60]], [rogue])).toEqual([]);
    // after the stun the refusal is the cooldown's again
    expect(scan(sh, [[SHIMMER, 70]], [rogue])).toHaveLength(1);
    // Blink ends the stun it is pressed in (`breakRemovesCc`): a refusal
    // there is the cooldown's (codex 85-tk-L1-T425-1 #1)
    const m = mage({ auraEvents: stun });
    expect(scan(m, [[BLINK, 60]], [rogue])).toEqual([
      { check: "moveRefusedNoAllyCharge", kind: "Blink" },
    ]);
  });

  it("a kick lockout of Blink's school answers for the refusal", () => {
    const shaman = unit("shaman", {
      class: CombatUnitClass.Shaman,
      spec: CombatUnitSpec.Shaman_Enhancement,
      reaction: CombatUnitReaction.Hostile,
    });
    // Wind Shear on an Arcane cast: 3 s on Arcane
    const kick = {
      ...row(LogEvent.SPELL_INTERRUPT, "57994", 59, "shaman", "mage"),
      extraSpellId: "118",
    };
    const m = mage({ actionIn: [kick] });
    expect(scan(m, [[BLINK, 60]], [shaman])).toEqual([]);
    expect(scan(m, [[BLINK, 70]], [shaman])).toHaveLength(1);
  });

  it("Heroic Leap's key repeated in the air, before the landing row: not judged", () => {
    const LEAP = "6544";
    const warrior = (landings: number[]) =>
      unit("warrior", {
        class: CombatUnitClass.Warrior,
        spec: CombatUnitSpec.Warrior_Arms,
        spellCastEvents: landings.map((s) =>
          row(LogEvent.SPELL_CAST_SUCCESS, "52174", s, "warrior"),
        ),
      });
    expect(scan(warrior([10, 70.6]), [[LEAP, 70]])).toEqual([]);
    // further from the landing than a leap flies
    expect(scan(warrior([10, 72]), [[LEAP, 70]])).toEqual([
      { check: "moveRefusedNoAllyCharge", kind: "Heroic Leap" },
    ]);
  });
});

describe("moveRepress — a press the ledger dates only at its latest", () => {
  const SPRINT = "2983";
  // the rogue leaves stealth: the log re-lists its auras in one batch, the
  // Sprint pressed unseen among them (5ae7be01 r1: aura 6.57 s, no cast row)
  const batch = (s: number) =>
    [SPRINT, "1784", "115191", "1459", "21562", "6673"].map((id) =>
      row(LogEvent.SPELL_AURA_APPLIED, id, s, "rogue"),
    );
  const rogue = (presses: number[], auraEvents: any[]) =>
    unit("rogue", {
      class: CombatUnitClass.Rogue,
      spec: CombatUnitSpec.Rogue_Assassination,
      spellCastEvents: presses.map((s) =>
        row(LogEvent.SPELL_CAST_SUCCESS, SPRINT, s, "rogue"),
      ),
      auraEvents,
    });

  it("a re-press short of the cooldown only from the undated press is not reported", () => {
    expect(scan(rogue([62.15], batch(6.57)), [])).toEqual([]);
  });

  it("…unless the aura's own REMOVED bounds the undated press close enough", () => {
    // seen 11.97 s, off 13.60 s: Sprint runs 8 s (+1 s slack), so the press
    // went out no earlier than 4.6 s — its cooldown (120 s untalented) is short at 53.8 s
    // (codex 85-tk-L1-T425-1 #2, 1215 ba812ef4 r1)
    const off = row(LogEvent.SPELL_AURA_REMOVED, SPRINT, 13.6, "rogue");
    expect(scan(rogue([53.8], [...batch(11.97), off]), [])).toEqual([
      { check: "moveRepressNoAllyCharge", kind: "Sprint" },
    ]);
    // far enough past the bound: not reported
    expect(scan(rogue([130], [...batch(11.97), off]), [])).toEqual([]);
  });

  it("an undated press is not judged itself, and stays the press before the next one", () => {
    // dated 10 s, seen again in a batch at 60 s (a second press, undated):
    // no instant of its own to judge (review 85-tk-L1-T425-2 #5)
    expect(scan(rogue([10], batch(60)), [])).toEqual([]);
    // …and the dated press after it is short of it by the REMOVED's bound
    const off = row(LogEvent.SPELL_AURA_REMOVED, SPRINT, 61.5, "rogue");
    expect(scan(rogue([10, 150], [...batch(60), off]), [])).toEqual([
      { check: "moveRepressNoAllyCharge", kind: "Sprint" },
    ]);
  });

  it("a re-press short of a dated press still is", () => {
    expect(scan(rogue([70, 80], batch(6.57)), [])).toEqual([
      { check: "moveRepressNoAllyCharge", kind: "Sprint" },
    ]);
    expect(scan(rogue([10, 20], []), [])).toHaveLength(1);
  });
});

describe("GH #248 — separate same-button RecoveryTime", () => {
  const success = LogEvent.SPELL_CAST_SUCCESS;

  it("Death Charge's 819 ms refusal fits its own recovery even with a spare charge", () => {
    const dk = unit("dk", {
      class: CombatUnitClass.DeathKnight,
      spec: CombatUnitSpec.DeathKnight_Unholy,
      info: {
        talents: [
          { id1: 95060, id2: 123412, count: 1 },
          { id1: 102007, id2: 126015, count: 1 }, // Death's Echo
        ],
        pvpTalents: [],
      },
      spellCastEvents: [
        row(success, "444347", 6.636, "dk"),
        row(success, "444347", 9.001, "dk"),
      ],
    });
    expect(scan(dk, [["444347", 7.455]])).toEqual([]);
    // The base button is the same key. Exactly 1,000 ms is outside recovery.
    expect(scan(dk, [["48265", 7.635]])).toEqual([]);
    expect(scan(dk, [["48265", 7.636]])).toHaveLength(1);
  });

  it("Leap of Faith's 617 ms refusal fits its recovery during Save the Day", () => {
    const priest = unit("priest", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Holy,
      info: {
        talents: [{ id1: 94675, id2: 119331, count: 1 }],
        pvpTalents: [],
      },
      spellCastEvents: [row(success, "73325", 189.057, "priest", "ally")],
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, "458650", 189.059, "priest"),
      ],
    });
    expect(scan(priest, [["73325", 189.674]])).toEqual([]);
    expect(scan(priest, [["73325", 190.057]])).toHaveLength(1);
  });

  it("Divine Steed uses 750 ms, and both logged successes 743 ms apart survive", () => {
    const steed = "190784";
    const paladin = unit("paladin", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Holy,
      info: {
        talents: [{ id1: 81605, id2: 102592, count: 1 }],
        pvpTalents: [],
      },
      spellCastEvents: [row(success, steed, 126.036, "paladin")],
    });
    expect(scan(paladin, [[steed, 126.785]])).toEqual([]);
    expect(scan(paladin, [[steed, 126.786]])).toHaveLength(1);
    paladin.spellCastEvents.push(row(success, steed, 126.779, "paladin"));
    const cd = unitCooldownEntry(
      paladin,
      { startTime: START, endTime: at(300), units: { paladin } } as any,
      steed,
    );
    expect(cd?.casts.map((c) => c.timeSeconds)).toEqual([126.036, 126.779]);
    expect(scan(paladin, [])).toEqual([]);
  });
});

describe("moveRefused — Chi Torpedo is on no global cooldown (pipeline T537, GH #248)", () => {
  const CHI_TORPEDO = "115008";
  const TIGER_PALM = "100780";
  const monk = (own: Array<[string, number]>) =>
    unit("monk", {
      class: CombatUnitClass.Monk,
      spec: CombatUnitSpec.Monk_Mistweaver,
      spellCastEvents: own.map(([id, s]) =>
        row(LogEvent.SPELL_CAST_SUCCESS, id, s, "monk"),
      ),
    });

  it("a refusal 0.6 s after an own on-GCD success is judged: DB2 gives 115008 no SpellCooldowns row", () => {
    const m = monk([
      [CHI_TORPEDO, 10],
      [TIGER_PALM, 89.4],
    ]);
    expect(
      unitCooldownEntry(m, { units: { monk: m } } as any, CHI_TORPEDO),
    ).toBeDefined();
    expect(scan(m, [[CHI_TORPEDO, 90]])).toEqual([
      { check: "moveRefusedNoAllyCharge", kind: "Chi Torpedo" },
    ]);
  });

  it("the key held down inside 0.5 s of its own row is still set aside", () => {
    const m = monk([
      [CHI_TORPEDO, 10],
      [CHI_TORPEDO, 89.7],
    ]);
    expect(scan(m, [[CHI_TORPEDO, 90]])).toEqual([]);
  });

  it("an on-GCD button (Demonic Circle: Teleport) is still refused by the global cooldown", () => {
    const TELEPORT = "48020";
    const w = unit("warlock", {
      class: CombatUnitClass.Warlock,
      spec: CombatUnitSpec.Warlock_Affliction,
      spellCastEvents: [
        row(LogEvent.SPELL_CAST_SUCCESS, TELEPORT, 10, "warlock"),
        row(LogEvent.SPELL_CAST_SUCCESS, "172", 89.4, "warlock"),
      ],
    });
    expect(scan(w, [[TELEPORT, 90]])).toEqual([]);
    expect(scan(w, [[TELEPORT, 95]])).toEqual([
      { check: "moveRefusedNoAllyCharge", kind: "Demonic Circle: Teleport" },
    ]);
  });

  it("an off-GCD cast before the refusal starts no global cooldown: judged (GH #252.B4)", () => {
    const TELEPORT = "48020";
    const SOULBURN = "385899";
    const w = unit("warlock", {
      class: CombatUnitClass.Warlock,
      spec: CombatUnitSpec.Warlock_Affliction,
      spellCastEvents: [
        row(LogEvent.SPELL_CAST_SUCCESS, TELEPORT, 10, "warlock"),
        row(LogEvent.SPELL_CAST_SUCCESS, SOULBURN, 89.4, "warlock"),
      ],
    });
    expect(scan(w, [[TELEPORT, 90]])).toEqual([
      { check: "moveRefusedNoAllyCharge", kind: "Demonic Circle: Teleport" },
    ]);
  });

  it("a refusal 16 ms before the press's own success is that press, queued: not judged", () => {
    const TELEPORT = "48020";
    const w = (successAt: number) =>
      unit("warlock", {
        class: CombatUnitClass.Warlock,
        spec: CombatUnitSpec.Warlock_Affliction,
        spellCastEvents: [
          row(LogEvent.SPELL_CAST_SUCCESS, TELEPORT, 10, "warlock"),
          row(LogEvent.SPELL_CAST_SUCCESS, TELEPORT, successAt, "warlock"),
        ],
      });
    expect(scan(w(90.016), [[TELEPORT, 90]])).toEqual([]);
    // 77 ms ahead is past the queue window (`REJECT_QUEUED_MS`)
    expect(scan(w(90.077), [[TELEPORT, 90]])).toHaveLength(1);
  });

  it("the global cooldown's cutoff is the recast scan's 1600 ms (codex 85-tk-L1-T590-1 #2)", () => {
    const TELEPORT = "48020";
    const CORRUPTION = "172";
    const w = (castAt: number) =>
      unit("warlock", {
        class: CombatUnitClass.Warlock,
        spec: CombatUnitSpec.Warlock_Affliction,
        spellCastEvents: [
          row(LogEvent.SPELL_CAST_SUCCESS, TELEPORT, 10, "warlock"),
          row(LogEvent.SPELL_CAST_SUCCESS, CORRUPTION, castAt, "warlock"),
        ],
      });
    // 7686e97d r2: refused 1517 ms after an on-GCD cast
    expect(scan(w(88.483), [[TELEPORT, 90]])).toEqual([]);
    expect(scan(w(88.39), [[TELEPORT, 90]])).toHaveLength(1);
  });

  it("an on-GCD press that writes only its aura starts the global cooldown too (codex 85-tk-L1-T590-1 #1)", () => {
    const TELEPORT = "48020";
    const RAIN_FROM_ABOVE = "206803";
    const w = (auraAt: number | null) =>
      unit("warlock", {
        class: CombatUnitClass.Warlock,
        spec: CombatUnitSpec.Warlock_Affliction,
        spellCastEvents: [
          row(LogEvent.SPELL_CAST_SUCCESS, TELEPORT, 10, "warlock"),
        ],
        auraEvents:
          auraAt === null
            ? []
            : [
                row(
                  LogEvent.SPELL_AURA_APPLIED,
                  RAIN_FROM_ABOVE,
                  auraAt,
                  "warlock",
                ),
              ],
      });
    // 928f085e r1: refused 366 ms into Rain from Above's global cooldown
    expect(scan(w(89.634), [[TELEPORT, 90]])).toEqual([]);
    expect(scan(w(85), [[TELEPORT, 90]])).toHaveLength(1);
    expect(scan(w(null), [[TELEPORT, 90]])).toHaveLength(1);
  });
});

describe("moveRepress — a trigger after the re-press explains nothing (codex 85-tk-L1-T537-1 #2)", () => {
  const TELEPORT = "48020";
  const STEED = "190784";
  const standing = Array.from({ length: 301 }, (_, s) =>
    makeAdvancedAction(at(s), 0, 0),
  );
  const pair = (steedS: number) => {
    const w = unit("warlock", {
      class: CombatUnitClass.Warlock,
      spec: CombatUnitSpec.Warlock_Affliction,
      spellCastEvents: [
        row(LogEvent.SPELL_CAST_SUCCESS, TELEPORT, 10, "warlock"),
        row(LogEvent.SPELL_CAST_SUCCESS, TELEPORT, 37.9, "warlock"),
      ],
      advancedActions: standing,
    });
    const p = unit("paladin", {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Holy,
      info: { talents: [], pvpTalents: ["469780"] },
      spellCastEvents: [
        row(LogEvent.SPELL_CAST_SUCCESS, STEED, steedS, "paladin"),
      ],
      advancedActions: standing,
    });
    return scan(w, [], [p]);
  };

  it("a Steed 0.2 s after the second Teleport does not bring the first one back for it", () => {
    expect(pair(38.1)).toEqual([
      { check: "moveRepressNoAllyCharge", kind: "Demonic Circle: Teleport" },
    ]);
  });

  it("a Steed before it does: 30 − 3 s, back at 37.5 s", () => {
    expect(pair(37.5)).toEqual([]);
  });
});
