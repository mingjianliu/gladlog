/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * Pipeline T425 (GH #248) — scan5/t318 `moveRefused*` / `moveRepress*`: what
 * the game answers "not ready" for besides the cooldown, and a press the
 * ledger dates only at its latest.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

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
