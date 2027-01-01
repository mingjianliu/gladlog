/* eslint-disable @typescript-eslint/no-explicit-any */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { saveSchoolMask } from "../src/analysis/candidates/cooldownTiming";
import { CRISIS_PROC_ANSWERS } from "../src/analysis/crisisDecisionPoints";
import { ABILITY_EFFECTS_GENERATED } from "../src/data/abilityEffectsGenerated";
import castEffectAurasJson from "../src/data/castEffectAuraGenerated.json";
import { ensureAnalysisData } from "../src/data/ensure";
import { wallDoorPct } from "../src/data/mitigationComponents";
import {
  MITIGATION_TABLE,
  SELF_WALL_AURA_TO_CAST_ID,
} from "../src/data/mitigationData";
import spellIdLists, {
  ENEMY_ALLY_SAVE_IDS,
  ENEMY_AREA_SAVE_IDS,
  ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS,
  ENEMY_IMMUNITY_SAVE_AURAS,
  ENEMY_PROC_SAVES,
  ENEMY_REDIRECT_SAVE_IDS,
  ENEMY_SELF_SAVE_ONLY_IDS,
} from "../src/data/spellIdLists";
import { immunitySchoolMask } from "../src/data/spellSchools";
import talentEffectInventory from "../src/data/talentEffectInventoryGenerated.json";
import { HOTFIX_2026_08_25_EPOCH_MS } from "../src/data/talentMitigationModifiers";
import { auraOnlyActivations } from "../src/utils/auraOnlyActivations";
import { AURA_ONLY_ACTIVATION_IDS, unitCooldownEntry } from "../src/utils/cooldowns";
import { EXTERNAL_DEFENSIVE_SPELLS } from "../src/utils/deathOutcomeAnalysis";
import {
  absorbedDuring,
  castlessImmunityPressesMs,
  effectSaves,
  ENEMY_SAVE_EFFECT_BY_NAME,
  enemyDefensiveEvents,
  enemySaveEffectNote,
  enemySaveEffectOfNote,
  EXTERNAL_DEF_IDS,
  externalAuraOf,
  FEIGN_DEATH_ABSORB_AURA_IDS,
  IMMUNITY_IDS,
  IMMUNITY_SAVE_AURA_NAMES,
  immunityCountsWhenAlreadyUp,
  immunityLastsItsAura,
  isExternalSaveId,
  isFoldedRiderShieldId,
  isImmunitySaveAura,
  isIntervalFrom,
  isRiderShieldExternal,
  joinReappliedIntervals,
  limitedAbsorbSchoolMask,
  limitedImmunitySchoolMask,
  MITIGATION_AURA_IDS,
  MITIGATION_AURA_MIN_PCT,
  ownSaveSpanS,
  ownWallSpanS,
  pressSecondsOfAura,
  REMOVED_EARLY_SLACK_S,
  renderedExternalSpanS,
  RIDER_ABSORB_SAVE_AURAS,
  RIDER_SHIELD_FOLD_GAP_S,
  RIDER_SHIELD_FOLD_LINE_RE,
  RIDER_SHIELD_FOLD_NAMES,
  riderShieldFoldNote,
  riderShieldFolds,
  SAVE_AURA_END_UNSEEN_IDS,
  SAVE_AURA_END_UNSEEN_NAMES,
  saveAuraCountsWhenAlreadyUp,
  saveAuraIntervals,
  SELF_SAVE_IDS,
  selfSaveCasts,
  splitAtRepressRefresh,
  wallTableIdOfAura,
} from "../src/utils/enemyDefensives";
import { computeOffensiveWindows } from "../src/utils/offensiveWindows";
import { makeHealEvent } from "./ported/testHelpers";

/**
 * GH #97 `[ENEMY DEF]` source predicate. Pins the boundaries that would
 * silently produce a wrong timeline line:
 *  1. a wall an ALLY put on the unit (talent-shared copy) is not "the unit
 *     popped a wall" — source must be the unit itself;
 *  2. an external is attributed to the CASTER, with the recipient named, and
 *     its duration comes from the recipient's aura interval;
 *  3. `removedEarly` needs a real REMOVED event (never an inferred end) and
 *     the observed span short of the full duration by more than the slack;
 *  4. the id sets are the same slice of the official table the KILL
 *     ATTEMPTS attribution uses (Shared-Predicate Rule).
 */

const MATCH_START = Date.UTC(2026, 8, 15);
const ms = (s: number): number => MATCH_START + s * 1000;
const BARKSKIN = "22812"; // 20 %, 12 s
const IRONBARK = "102342"; // external, 12 s
const DIVINE_SHIELD = "642"; // immunity (pct 100), 8 s

function unit(id: string, over: Record<string, unknown> = {}): any {
  return {
    id,
    name: id,
    type: 1,
    spec: "105",
    reaction: 1,
    info: {},
    spellCastEvents: [],
    auraEvents: [],
    damageOut: [],
    damageIn: [],
    healIn: [],
    deathRecords: [],
    advancedActions: [],
    ...over,
  };
}

function aura(
  spellId: string,
  src: string,
  dest: string,
  atS: number,
  event: LogEvent,
): any {
  return {
    spellId,
    spellName: `S${spellId}`,
    srcUnitId: src,
    srcUnitName: src,
    destUnitId: dest,
    destUnitName: dest,
    timestamp: ms(atS),
    logLine: { event, timestamp: ms(atS), parameters: [] },
    auraType: "BUFF",
  };
}
const applied = (id: string, src: string, dest: string, atS: number) =>
  aura(id, src, dest, atS, LogEvent.SPELL_AURA_APPLIED);
const removed = (id: string, src: string, dest: string, atS: number) =>
  aura(id, src, dest, atS, LogEvent.SPELL_AURA_REMOVED);
const cast = (spellId: string, dest: string, atS: number): any => ({
  spellId,
  spellName: `S${spellId}`,
  destUnitId: dest,
  destUnitName: dest,
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: ms(atS),
    parameters: [],
  },
});

const combat = { startTime: ms(0), endTime: ms(120) };

describe("enemyDefensiveEvents", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("id sets are the official-table slice killAttempts attributes on", () => {
    expect(MITIGATION_TABLE[BARKSKIN]?.pct).toBe(20);
    expect(MITIGATION_AURA_IDS.has(BARKSKIN)).toBe(true);
    expect(IMMUNITY_IDS.has(DIVINE_SHIELD)).toBe(true);
    expect(MITIGATION_AURA_IDS.has(DIVINE_SHIELD)).toBe(false);
    expect(EXTERNAL_DEF_IDS.has(IRONBARK)).toBe(true);
    for (const id of MITIGATION_AURA_IDS) {
      const pct = MITIGATION_TABLE[id].pct;
      expect(pct).toBeGreaterThanOrEqual(MITIGATION_AURA_MIN_PCT);
      // fact4 D6: a deflection (Aspect of the Turtle) is the one pct-100 row
      // here — an own defensive, no immunity
      if (MITIGATION_TABLE[id].deflectsDirectAttacks) continue;
      expect(pct).toBeLessThan(100);
    }
    expect(MITIGATION_AURA_IDS.has("186265")).toBe(true);
    expect(IMMUNITY_IDS.has("186265")).toBe(false);
    for (const id of IMMUNITY_IDS) expect(MITIGATION_TABLE[id].pct).toBe(100);
  });

  it("an aura kind carries its press: the nearest logged cast, up to 1 s before or 50 ms after the aura", () => {
    const at = (castS: number | null) => {
      const u = unit("e1", {
        auraEvents: [
          applied(BARKSKIN, "e1", "e1", 10),
          removed(BARKSKIN, "e1", "e1", 22),
        ],
        spellCastEvents: castS === null ? [] : [cast(BARKSKIN, "e1", castS)],
      });
      // the caster is looked up among the enemies passed in
      return enemyDefensiveEvents(u, [u], combat)[0]!.pressSeconds;
    };
    expect(at(9.8)).toBeCloseTo(9.8, 6);
    // the cast line logged a few ms AFTER its aura (review of F-E11)
    expect(at(10.02)).toBeCloseTo(10.02, 6);
    // exactly 50 ms after (10.05 - 10 is not 0.05 in floating point)
    expect(at(10.05)).toBeCloseTo(10.05, 6);
    // too far either side: no press, the line falls back to the aura time
    expect(at(8.5)).toBeUndefined();
    expect(at(10.2)).toBeUndefined();
    expect(at(null)).toBeUndefined();
  });

  it("self wall / immunity / external, in cast order, with observed duration", () => {
    const druid = unit("e1", {
      auraEvents: [
        applied(BARKSKIN, "e1", "e1", 10),
        removed(BARKSKIN, "e1", "e1", 22),
      ],
      // the presses behind the walls (an aura with no press of it is a
      // copy — `noPressLogged`, F15 C5)
      spellCastEvents: [cast(BARKSKIN, "e1", 10), cast(IRONBARK, "e2", 30)],
    });
    const pal = unit("e2", {
      auraEvents: [
        applied(IRONBARK, "e1", "e2", 30),
        removed(IRONBARK, "e1", "e2", 42),
        applied(DIVINE_SHIELD, "e2", "e2", 50),
        removed(DIVINE_SHIELD, "e2", "e2", 53),
      ],
      spellCastEvents: [cast(DIVINE_SHIELD, "e2", 50)],
    });
    const enemies = [druid, pal];

    const fromDruid = enemyDefensiveEvents(druid, enemies, combat);
    expect(
      fromDruid.map((e) => [e.kind, e.spellId, e.atSeconds, e.observedSeconds]),
    ).toEqual([
      ["self", BARKSKIN, 10, 12],
      ["external", IRONBARK, 30, 12],
    ]);
    // 20 + the Restoration PvP aura's 10, owned by spec (GH #163); the
    // fixture carries no talents, so Oakskin stays off the lower bound
    expect(fromDruid[0].pct).toBe(30);
    expect(fromDruid[0].removedEarly).toBe(false);
    expect(fromDruid[1].casterName).toBe("e1");
    expect(fromDruid[1].recipientName).toBe("e2");
    expect(fromDruid[1].removedEarly).toBe(false);

    const fromPal = enemyDefensiveEvents(pal, enemies, combat);
    // the Ironbark the druid put on the paladin is NOT the paladin's own
    // defensive — it belongs to the caster's list above
    expect(fromPal.map((e) => [e.kind, e.spellId, e.atSeconds])).toEqual([
      ["immune", DIVINE_SHIELD, 50],
    ]);
    expect(fromPal[0].pct).toBe(100);
    // 3 s observed against an 8 s Divine Shield → removed early (cancelled)
    expect(fromPal[0].observedSeconds).toBe(3);
    expect(fromPal[0].removedEarly).toBe(true);
  });

  it("an ally-sourced copy of a self wall does not count for the recipient", () => {
    const a = unit("e1");
    const b = unit("e2", {
      auraEvents: [
        applied(BARKSKIN, "e1", "e2", 5),
        removed(BARKSKIN, "e1", "e2", 17),
      ],
    });
    expect(enemyDefensiveEvents(b, [a, b], combat)).toEqual([]);
    // and it is not an external either (Barkskin is not in the external set)
    expect(enemyDefensiveEvents(a, [a, b], combat)).toEqual([]);
  });

  // 138e632d: the Demon Hunter's unit is named "Antagonist" (9 log lines) and
  // every one of his aura events says "Antagonist-Balnazzar-US" (20,778). The
  // unit id is the same on both; the name is not a key.
  it("the unit's own wall is recognised by unit id when the log names the player two ways", () => {
    const withRealm = (e: any) => ({ ...e, srcUnitName: "e1-Balnazzar-US" });
    const a = unit("e1", {
      auraEvents: [
        withRealm(applied(BARKSKIN, "e1", "e1", 5)),
        withRealm(removed(BARKSKIN, "e1", "e1", 17)),
      ],
    });
    const ev = enemyDefensiveEvents(a, [a], combat);
    expect(ev.map((d) => [d.kind, d.spellId, d.casterName])).toEqual([
      ["self", BARKSKIN, "e1"],
    ]);
    const iv = saveAuraIntervals(a, [a], combat)[0]!;
    expect(iv.srcUnitId).toBe("e1");
    expect(isIntervalFrom(iv, a)).toBe(true);
    // an interval with no id falls back to the name
    expect(isIntervalFrom({ ...iv, srcUnitId: undefined }, a)).toBe(false);
    // and an ally's copy is still not the unit's own (same test as above, by id)
    expect(isIntervalFrom(iv, unit("e2"))).toBe(false);
  });

  it("F15 C5: a wall aura with no press of it logged is a copy — tagged, and never early on length alone", () => {
    const SOTF = "264735"; // Survival of the Fittest, 8 s pressed; 3 s via Exhilaration
    const hunter = unit("e1", {
      auraEvents: [
        applied(SOTF, "e1", "e1", 10),
        removed(SOTF, "e1", "e1", 13),
      ],
      spellCastEvents: [cast("109304", "e1", 10)], // Exhilaration, same ms
    });
    const [ev] = enemyDefensiveEvents(hunter, [hunter], combat);
    expect(ev).toMatchObject({
      spellId: SOTF,
      noPressLogged: true,
      removedEarly: false,
    });
    // pressed, the same 3 s is early against its 8 s
    const pressed = unit("e1", {
      auraEvents: [
        applied(SOTF, "e1", "e1", 10),
        removed(SOTF, "e1", "e1", 13),
      ],
      spellCastEvents: [cast(SOTF, "e1", 10)],
    });
    const [p] = enemyDefensiveEvents(pressed, [pressed], combat);
    expect(p.noPressLogged).toBeUndefined();
    expect(p.removedEarly).toBe(true);
  });

  it("fact3 D32 / corpusFactScan: a press logged up to the aura-before-cast lag (150 ms) after its aura is the press — no `[no press logged]`", () => {
    const SOTF = "264735";
    const at = (lagS: number) =>
      enemyDefensiveEvents(
        unit("e1", {
          auraEvents: [
            applied(SOTF, "e1", "e1", 10),
            removed(SOTF, "e1", "e1", 18),
          ],
          spellCastEvents: [cast(SOTF, "e1", 10 + lagS)],
        }),
        [],
        combat,
      )[0]!;
    expect(at(0.053).noPressLogged).toBeUndefined();
    expect(at(0.104).noPressLogged).toBeUndefined(); // Die by the Sword, 82-5 1:48
    expect(at(0.15).noPressLogged).toBeUndefined();
    expect(at(0.2).noPressLogged).toBe(true);
  });

  it("fact7 D27 / fact9 D13: a press that refreshes a copy already up is a press of its own — the copy keeps its start, `[no press logged]`, up to the press", () => {
    const SOTF = "264735";
    const refreshed = (atS: number) => ({
      ...applied(SOTF, "e1", "e1", atS),
      logLine: {
        ...applied(SOTF, "e1", "e1", atS).logLine,
        event: LogEvent.SPELL_AURA_REFRESH,
      },
    });
    const all = (auraEvents: any[]) =>
      enemyDefensiveEvents(
        unit("e1", {
          auraEvents: [
            applied(SOTF, "e1", "e1", 60.584),
            ...auraEvents,
            removed(SOTF, "e1", "e1", 68.918),
          ],
          spellCastEvents: [cast(SOTF, "e1", 60.932)],
        }),
        [],
        combat,
      );
    const [copy, press, ...rest] = all([refreshed(60.932)]);
    expect(rest).toEqual([]);
    expect(copy).toMatchObject({ atSeconds: 60.584, noPressLogged: true });
    expect(copy!.pressSeconds).toBeUndefined();
    expect(copy!.observedSeconds).toBeCloseTo(0.348, 3);
    expect(press).toMatchObject({ atSeconds: 60.932, pressSeconds: 60.932 });
    expect(press!.noPressLogged).toBeUndefined();
    expect(press!.observedSeconds).toBeCloseTo(7.986, 3);
    // no REFRESH beside the cast: that cast put up nothing of this span
    const [only, ...none] = all([]);
    expect(none).toEqual([]);
    expect(only!.noPressLogged).toBe(true);
  });

  it("fact9 D13 / codex 20-F24-09 #2: a refreshing press after the round ended does not split the copy — it stays up at the round's end", () => {
    const SOTF = "264735";
    const [copy, ...rest] = enemyDefensiveEvents(
      unit("e1", {
        auraEvents: [
          applied(SOTF, "e1", "e1", 42.06),
          {
            ...applied(SOTF, "e1", "e1", 43.17),
            logLine: {
              ...applied(SOTF, "e1", "e1", 43.17).logLine,
              event: LogEvent.SPELL_AURA_REFRESH,
            },
          },
          removed(SOTF, "e1", "e1", 51.18),
        ],
        spellCastEvents: [cast(SOTF, "e1", 43.17)],
      }),
      [],
      combat,
      ms(42.5),
    );
    expect(rest).toEqual([]);
    expect(copy).toMatchObject({ atSeconds: 42.06, noPressLogged: true });
    expect(copy!.pressSeconds).toBeUndefined();
    expect(copy!.observedSeconds).toBeCloseTo(0.44, 2);
    expect(copy!.upAtRoundEnd).toBe(true);
    // a press AT the round's end is the round's, as the timeline keeps it
    // (codex 20-F24-11 #2): the copy and the press, as inside the round
    const atEnd = enemyDefensiveEvents(
      unit("e1", {
        auraEvents: [
          applied(SOTF, "e1", "e1", 42.06),
          {
            ...applied(SOTF, "e1", "e1", 43.17),
            logLine: {
              ...applied(SOTF, "e1", "e1", 43.17).logLine,
              event: LogEvent.SPELL_AURA_REFRESH,
            },
          },
          removed(SOTF, "e1", "e1", 51.18),
        ],
        spellCastEvents: [cast(SOTF, "e1", 43.17)],
      }),
      [],
      combat,
      ms(43.17),
    );
    expect(atEnd.map((e) => e.atSeconds)).toEqual([42.06, 43.17]);
    expect(atEnd[1]!.pressSeconds).toBeCloseTo(43.17, 3);
  });

  it("removedEarly needs a real REMOVED event and more than the slack short", () => {
    // no REMOVED → the interval end is inferred (round end) → never "early"
    const inferred = unit("e1", {
      auraEvents: [applied(BARKSKIN, "e1", "e1", 100)],
    });
    const [ev] = enemyDefensiveEvents(inferred, [inferred], combat);
    expect(ev.removedEarly).toBe(false);

    // within slack of the full 12 s → not early; beyond → early
    const mk = (durS: number) =>
      unit("e1", {
        auraEvents: [
          applied(BARKSKIN, "e1", "e1", 10),
          removed(BARKSKIN, "e1", "e1", 10 + durS),
        ],
        spellCastEvents: [cast(BARKSKIN, "e1", 10)],
      });
    const within = mk(12 - REMOVED_EARLY_SLACK_S);
    expect(enemyDefensiveEvents(within, [within], combat)[0].removedEarly).toBe(
      false,
    );
    const short = mk(12 - REMOVED_EARLY_SLACK_S - 0.5);
    expect(enemyDefensiveEvents(short, [short], combat)[0].removedEarly).toBe(
      true,
    );
  });

  it("an external cast with no recipient aura still lists, without a duration", () => {
    const druid = unit("e1", { spellCastEvents: [cast(IRONBARK, "e2", 30)] });
    const pal = unit("e2");
    const [ev] = enemyDefensiveEvents(druid, [druid, pal], combat);
    expect(ev.kind).toBe("external");
    expect(ev.observedSeconds).toBeUndefined();
    expect(ev.removedEarly).toBe(false);
    // a self-cast external (Ironbark on the druid itself) is a self wall, listed once
    const selfCast = unit("e1", {
      spellCastEvents: [cast(IRONBARK, "e1", 30)],
      auraEvents: [
        applied(IRONBARK, "e1", "e1", 30),
        removed(IRONBARK, "e1", "e1", 42),
      ],
    });
    const evs = enemyDefensiveEvents(selfCast, [selfCast, pal], combat);
    expect(evs.map((e) => e.kind)).toEqual(["self"]);
  });

  it("an external seen only as the recipient's aura (cast event missing) still lists — GH #103 F", () => {
    // match 44f529e3: Ironbark applied on the ally at 9.724 s, no SPELL_CAST_SUCCESS
    const druid = unit("e1");
    const ally = unit("e2", {
      auraEvents: [
        applied(IRONBARK, "e1", "e2", 9.7),
        removed(IRONBARK, "e1", "e2", 21.7),
      ],
    });
    const [ev] = enemyDefensiveEvents(druid, [druid, ally], combat);
    expect(ev).toMatchObject({
      kind: "external",
      spellId: IRONBARK,
      recipientId: "e2",
      atSeconds: 9.7,
    });
    expect(ev.observedSeconds).toBeCloseTo(12, 5);
    // with the cast present it stays one event (cast-paired), not two
    const withCast = unit("e1", {
      spellCastEvents: [cast(IRONBARK, "e2", 9.7)],
    });
    expect(
      enemyDefensiveEvents(withCast, [withCast, ally], combat),
    ).toHaveLength(1);
  });

  it("carries recipientId for external defensives", () => {
    const druid = unit("druid", {
      spellCastEvents: [cast(IRONBARK, "rogue", 10)],
    });
    const rogue = unit("rogue", {
      auraEvents: [
        applied(IRONBARK, "druid", "rogue", 10),
        removed(IRONBARK, "druid", "rogue", 22),
      ],
    });
    const events = enemyDefensiveEvents(druid, [druid, rogue], combat);
    const ext = events.find((e) => e.kind === "external");
    expect(ext).toBeDefined();
    expect(ext?.recipientId).toBe("rogue");
    expect(ext?.recipientName).toBe("rogue");
  });
});

describe("Greater Invisibility is no mitigation (user ruling R58, 2026-11-18)", () => {
  // It had a cast-keyed 60 % row from 2026-09-26 on the strength of buff
  // 113862 (aura 87 −60). Nothing triggers that buff in DB2 12.1.5.70391, it has 0
  // rows in 605 files / 713 casts, and damage taken is 0.98x baseline. No
  // row, no self-save membership: KILL ATTEMPTS and the kill windows do not
  // count it. Its `[ENEMY DEF]` line is the fact `(invisible, …)` (R61).
  it("no table row for the cast, the logged aura or the buff; not a self-save; not an immunity", () => {
    expect(MITIGATION_TABLE["110959"]).toBeUndefined();
    expect(MITIGATION_TABLE["110960"]).toBeUndefined();
    expect(MITIGATION_TABLE["113862"]).toBeUndefined();
    expect(SELF_SAVE_IDS.has("110959")).toBe(false);
    expect(isImmunitySaveAura("110960")).toBe(false);
  });

  it("a GI cast plus its 113862 buff yields at most one enemy defensive event", () => {
    const mage: any = {
      id: "mage",
      name: "mage",
      spellCastEvents: [
        {
          spellId: "110959",
          spellName: "Greater Invisibility",
          destUnitId: "mage",
          logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: 10_000 },
        },
      ],
      auraEvents: [
        {
          spellId: "113862",
          spellName: "Greater Invisibility",
          srcUnitId: "mage",
          destUnitId: "mage",
          logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: 10_000 },
        },
        {
          spellId: "113862",
          spellName: "Greater Invisibility",
          srcUnitId: "mage",
          destUnitId: "mage",
          logLine: { event: LogEvent.SPELL_AURA_REMOVED, timestamp: 13_000 },
        },
      ],
    };
    const events = enemyDefensiveEvents(mage, [mage], {
      startTime: 0,
      endTime: 60_000,
    });
    expect(events.length).toBeLessThanOrEqual(1);
  });
});

/**
 * Triage 2026-09-29, enemy-def F-E7 / F-E4 / F-E9 (rulings A11, A20, U3).
 * The enemy-only save sets render and count in KILL ATTEMPTS, and must never
 * reach a friendly roster: every list they are kept out of is an accusation
 * source ("had X available", cd-hoarded, a Critical purge target).
 */
describe("enemy-only saves: self-saves, instant heals, grips / redirects", () => {
  const LAY_ON_HANDS = "471195";
  const LEAP_OF_FAITH = "73325";
  const ROAR_OF_SACRIFICE = "53480";
  const DARK_PACT = "108416";
  const NIL = "0000000000000000";

  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("the enemy-only sets stay out of every friendly roster", () => {
    const friendly = new Set<string>([
      ...spellIdLists.externalDefensiveSpellIds,
      ...spellIdLists.bigDefensiveSpellIds,
      ...Object.keys(EXTERNAL_DEFENSIVE_SPELLS),
    ]);
    for (const id of [...ENEMY_ALLY_SAVE_IDS, ...ENEMY_REDIRECT_SAVE_IDS])
      expect(friendly.has(id), id).toBe(false);
    for (const id of ENEMY_SELF_SAVE_ONLY_IDS) {
      expect(spellIdLists.externalDefensiveSpellIds.includes(id), id).toBe(
        false,
      );
      expect(spellIdLists.bigDefensiveSpellIds.includes(id), id).toBe(false);
    }
  });

  it("no enemy-only save is also a %-wall or an immunity (it would render twice)", () => {
    for (const id of [
      ...ENEMY_SELF_SAVE_ONLY_IDS,
      ...ENEMY_ALLY_SAVE_IDS,
      ...ENEMY_REDIRECT_SAVE_IDS,
    ]) {
      expect(MITIGATION_AURA_IDS.has(id), id).toBe(false);
      expect(IMMUNITY_IDS.has(id), id).toBe(false);
      expect(SELF_SAVE_IDS.has(id), id).toBe(true);
    }
    expect(isExternalSaveId(LAY_ON_HANDS)).toBe(true);
    expect(isExternalSaveId(LEAP_OF_FAITH)).toBe(true);
    expect(isExternalSaveId(DARK_PACT)).toBe(false);
    // the friendly roster itself is unchanged by the enemy-only sets
    expect(EXTERNAL_DEF_IDS.has(LAY_ON_HANDS)).toBe(false);
    expect(EXTERNAL_DEF_IDS.has(LEAP_OF_FAITH)).toBe(false);
  });

  it("a nil-dest self-save (Dark Pact) is one self-save event", () => {
    const lock = unit("e1", { spellCastEvents: [cast(DARK_PACT, NIL, 7)] });
    const evs = enemyDefensiveEvents(lock, [lock], combat);
    expect(evs.map((e) => [e.kind, e.spellId, e.atSeconds])).toEqual([
      ["self-save", DARK_PACT, 7],
    ]);
  });

  it("Lay on Hands on an ally is an external without a duration; on oneself a self-save", () => {
    const pal = unit("e1", {
      spellCastEvents: [
        cast(LAY_ON_HANDS, "e2", 127.19),
        cast(LAY_ON_HANDS, "e1", 200),
      ],
    });
    const lock = unit("e2");
    const evs = enemyDefensiveEvents(pal, [pal, lock], {
      startTime: ms(0),
      endTime: ms(300),
    });
    expect(evs.map((e) => [e.kind, e.recipientId, e.observedSeconds])).toEqual([
      ["external", "e2", undefined],
      ["self-save", undefined, undefined],
    ]);
  });

  it("a grip renders the move, not its 1 s aura: no duration, no removed-early, no paired interval", () => {
    const priest = unit("e1", {
      spellCastEvents: [cast(LEAP_OF_FAITH, "e2", 66.9)],
    });
    const dk = unit("e2", {
      auraEvents: [
        applied(LEAP_OF_FAITH, "e1", "e2", 66.9),
        removed(LEAP_OF_FAITH, "e1", "e2", 67.9),
      ],
    });
    const evs = enemyDefensiveEvents(priest, [priest, dk], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({
      kind: "external",
      recipientId: "e2",
      removedEarly: false,
    });
    expect(evs[0].observedSeconds).toBeUndefined();
    expect(evs[0].auraFromS).toBeUndefined();
  });

  it("Roar of Sacrifice on oneself is a self-save; on an ally an external", () => {
    const hunter = unit("e1", {
      spellCastEvents: [
        cast(ROAR_OF_SACRIFICE, "e1", 17.8),
        cast(ROAR_OF_SACRIFICE, "e2", 80),
      ],
    });
    const mate = unit("e2");
    const evs = enemyDefensiveEvents(hunter, [hunter, mate], combat);
    expect(evs.map((e) => e.kind)).toEqual(["self-save", "external"]);
  });
});

/**
 * Triage 2026-09-29, enemy-def F-E5 / F-E6 (ruling A25): untargetable saves
 * are kind `immune` — from enemy-only tables, never from `MITIGATION_TABLE`,
 * so `IMMUNITY_IDS` stays the pct-100 slice other predicates read. Ruling D8
 * (2026-10-10) split A25's list by effect: Feign Death (an absorb), Nature's
 * Guardian (a heal proc), Cheat Death and Cauterize (cheat-death procs) are
 * self-saves named by that effect, no longer `immune`.
 */
describe("immunity-kind saves (Burrow, Time Stop, Vanish, Guardian of the Forgotten Queen …) and the effect saves ruling D8 took out of them", () => {
  const TIME_STOP = "378441";
  const BURROW = "409293";
  const SURVIVAL_TACTICS = "202748";
  const GOTFQ_CAST = "228049";
  const GOTFQ_AURA = "228050";
  const NATURES_GUARDIAN = "31616";

  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("IMMUNITY_IDS is untouched; the save auras are a separate, table-free set", () => {
    for (const id of IMMUNITY_SAVE_AURA_NAMES.keys()) {
      expect(IMMUNITY_IDS.has(id), id).toBe(false);
      expect(id in MITIGATION_TABLE, id).toBe(false);
      expect(isImmunitySaveAura(id), id).toBe(true);
    }
    for (const id of Object.keys(ENEMY_IMMUNITY_SAVE_AURAS))
      expect(IMMUNITY_SAVE_AURA_NAMES.has(id), id).toBe(true);
    expect(isImmunitySaveAura(DIVINE_SHIELD)).toBe(true);
    expect(isImmunitySaveAura(BARKSKIN)).toBe(false);
  });

  it("Feign Death is read from the ledger's own aura table, not a second copy — and is no immunity (ruling D8)", () => {
    const auras = AURA_ONLY_ACTIVATION_IDS["5384"];
    expect(auras).toContain(SURVIVAL_TACTICS);
    expect([...FEIGN_DEATH_ABSORB_AURA_IDS].sort()).toEqual([...auras].sort());
    for (const a of auras) {
      expect(IMMUNITY_SAVE_AURA_NAMES.has(a), a).toBe(false);
      expect(isImmunitySaveAura(a), a).toBe(false);
    }
  });

  it("a self Burrow / Time Stop aura is one `immune` event named after the ability; Feign Death's is an absorb self-save", () => {
    const u = unit("e1", {
      auraEvents: [
        applied(BURROW, "e1", "e1", 10),
        removed(BURROW, "e1", "e1", 15),
        applied(TIME_STOP, "e1", "e1", 30.35),
        removed(TIME_STOP, "e1", "e1", 35.35),
        applied(SURVIVAL_TACTICS, "e1", "e1", 52.6),
        removed(SURVIVAL_TACTICS, "e1", "e1", 54.1),
      ],
      // the Time Stop cast itself (dest = the caster) adds nothing
      spellCastEvents: [cast(TIME_STOP, "e1", 30.35)],
    });
    const evs = enemyDefensiveEvents(u, [u], combat);
    expect(
      evs.map((e) => [e.kind, e.effect, e.spellName, e.atSeconds]),
    ).toEqual([
      ["immune", undefined, "Burrow", 10],
      ["immune", undefined, "Time Stop", 30.35],
      ["self-save", "absorb", "Feign Death", 52.6],
    ]);
    expect(evs[0].observedSeconds).toBeCloseTo(5, 5);
    // the shield lasts its aura; with no absorb line in the log, no amount
    expect(evs[2].observedSeconds).toBeCloseTo(1.5, 5);
    expect(evs[2].absorbedAmount).toBeUndefined();
  });

  it("Time Stop cast on an ally is an external timed by the ally's aura, with no during-it interval", () => {
    const evoker = unit("e1", { spellCastEvents: [cast(TIME_STOP, "e2", 40)] });
    const ally = unit("e2", {
      auraEvents: [
        applied(TIME_STOP, "e1", "e2", 40),
        removed(TIME_STOP, "e1", "e2", 45),
      ],
    });
    const evs = enemyDefensiveEvents(evoker, [evoker, ally], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "external", recipientId: "e2" });
    expect(evs[0].observedSeconds).toBeCloseTo(5, 5);
    expect(evs[0].auraFromS).toBeUndefined();
    // the ally itself did not press anything
    expect(enemyDefensiveEvents(ally, [evoker, ally], combat)).toEqual([]);
  });

  it("T163: an immunity external carries its paired aura's end, and the defenseless cut reaches it (press 24.4 s, aura 25.2–30.2 s)", () => {
    const evoker = unit("e1", {
      spellCastEvents: [cast(TIME_STOP, "e2", 24.4)],
    });
    const ally = unit("e2", {
      auraEvents: [
        applied(TIME_STOP, "e1", "e2", 25.2),
        removed(TIME_STOP, "e1", "e2", 30.2),
      ],
    });
    const [ev] = enemyDefensiveEvents(evoker, [evoker, ally], combat);
    expect(ev!.pairedToS).toBeCloseTo(30.2, 5);
    // still no during-it interval for an immunity
    expect(ev!.auraToS).toBeUndefined();
    expect(renderedExternalSpanS(ev!)!.to).toBeCloseTo(30.2, 5);
    // control: without the paired end the cut is press + length, 0.8 s short
    expect(
      renderedExternalSpanS({
        atSeconds: ev!.atSeconds,
        observedSeconds: ev!.observedSeconds,
      })!.to,
    ).toBeCloseTo(29.4, 5);
  });

  it("Guardian of the Forgotten Queen: the paladin's cast is the external, timed by the guardian's 228050 on the ally", () => {
    // dfcccbf2 round 5: cast 47.549 → 228050 from the summoned guardian 47.777
    const pal = unit("e1", {
      spellCastEvents: [cast(GOTFQ_CAST, "e2", 47.549)],
    });
    const warrior = unit("e2", {
      auraEvents: [
        applied(GOTFQ_AURA, "guardian", "e2", 47.777),
        removed(GOTFQ_AURA, "guardian", "e2", 53.777),
      ],
    });
    const evs = enemyDefensiveEvents(pal, [pal, warrior], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({
      kind: "external",
      spellId: GOTFQ_CAST,
      recipientId: "e2",
      atSeconds: 47.549,
    });
    expect(evs[0].observedSeconds).toBeCloseTo(6, 5);
    // the guardian-sourced aura is not "the warrior pressed an immunity"
    expect(enemyDefensiveEvents(warrior, [pal, warrior], combat)).toEqual([]);
  });

  it.each([
    [-50, "e1", 0], [0, "e1", 0], [50, "e1", 0],
    [51, "e1", 1], [0, "other", 1],
  ] as const)("Gift at %i ms from %s leaves %i Queen presses", (offset, src, count) => {
    const pal = unit("e1", {
      spec: "66",
      auraEvents: [
        applied(GOTFQ_CAST, "e1", "e1", 30),
        applied("393879", src, "e1", 30 + offset / 1000),
        applied(GOTFQ_AURA, "guardian", "e1", 30.1),
        removed(GOTFQ_AURA, "guardian", "e1", 34.1),
      ],
    });
    const game = { ...combat, units: { e1: pal } } as never;
    const events = enemyDefensiveEvents(pal, [pal], game).filter(e => e.spellId === GOTFQ_CAST);
    expect(events).toHaveLength(1);
    expect(events[0]?.kind).toBe("immune");
    expect(!!events[0]?.noPressLogged).toBe(count === 0);
    expect.soft(castlessImmunityPressesMs(pal, GOTFQ_CAST)).toHaveLength(count);
    expect(unitCooldownEntry(pal, game, GOTFQ_CAST)?.casts ?? []).toHaveLength(count);
  });

  it("cuts a Gift immunity out of defenseless windows without a Queen press", () => {
    const pal = unit("e1", {
      spec: "66",
      spellCastEvents: ["31850", "642", "86659"].map(id => cast(id, "e1", 2)),
      auraEvents: [
        applied(GOTFQ_CAST, "e1", "e1", 30),
        applied("393879", "e1", "e1", 30),
        applied("393108", "e1", "e1", 30),
        applied(GOTFQ_AURA, "guardian", "e1", 30.2),
        removed(GOTFQ_AURA, "guardian", "e1", 35.2),
      ],
    });
    const game = { ...combat, units: { e1: pal } } as never;
    expect(computeOffensiveWindows([pal], [], game).map(w => [w.fromSeconds, w.toSeconds]))
      .toEqual([[14, 30], [35.2, 92]]);
  });

  it("keeps the fallback for Gift on someone else or a refreshed Gift", () => {
    for (const gift of [
      applied("393879", "e1", "other", 30),
      aura("393879", "e1", "e1", 30, LogEvent.SPELL_AURA_REFRESH),
    ]) {
      const pal = unit("e1", { auraEvents: [applied(GOTFQ_CAST, "e1", "e1", 30), gift] });
      expect(castlessImmunityPressesMs(pal, GOTFQ_CAST)).toEqual([ms(30)]);
    }
  });

  it("keeps a logged Queen cast alongside Gift", () => {
    const pal = unit("e1", {
      spec: "66",
      spellCastEvents: [cast(GOTFQ_CAST, "e1", 30)],
      auraEvents: [
        applied(GOTFQ_CAST, "e1", "e1", 30),
        applied("393879", "e1", "e1", 30),
        applied(GOTFQ_AURA, "guardian", "e1", 30.1),
        removed(GOTFQ_AURA, "guardian", "e1", 34.1),
      ],
    });
    const game = { ...combat, units: { e1: pal } } as never;
    expect(enemyDefensiveEvents(pal, [pal], game).filter(e => e.spellId === GOTFQ_CAST)).toHaveLength(1);
    expect(unitCooldownEntry(pal, game, GOTFQ_CAST)?.casts).toHaveLength(1);
  });

  it("T566 — Guardian of the Forgotten Queen kept on the paladin with no cast row: the marker aura is the press, the guardian's 228050 its immunity", () => {
    // Synthetic fallback without Gift: the paladin's own 228049 at 87.626, the
    // guardian's 228050 on the paladin 87.819–92.676, no SPELL_CAST_SUCCESS
    const pal = unit("e1", {
      auraEvents: [
        applied(GOTFQ_CAST, "e1", "e1", 87.626),
        applied(GOTFQ_AURA, "guardian", "e1", 87.819),
        removed(GOTFQ_AURA, "guardian", "e1", 92.676),
      ],
    });
    expect(castlessImmunityPressesMs(pal, GOTFQ_CAST)).toEqual([ms(87.626)]);
    const evs = enemyDefensiveEvents(pal, [pal], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({
      kind: "immune",
      spellId: GOTFQ_CAST,
      spellName: "Guardian of the Forgotten Queen",
      atSeconds: 87.626,
    });
    expect(evs[0].observedSeconds).toBeCloseTo(4.857, 3);
    expect(evs[0].noPressLogged).toBeUndefined();
    // the shield goes up 0.2 s after its press: the span it cuts runs to
    // the aura's own end, not press + length (review round 1 #1)
    expect(evs[0].pairedToS).toBeCloseTo(92.676, 3);
    expect(ownSaveSpanS(evs[0], false)).toEqual({
      from: 87.626,
      to: 92.676,
    });
  });

  it("T566 — one shield, one event: a second marker row, a cast row 1.6 s from the marker, another unit's guardian", () => {
    const shield = [
      applied(GOTFQ_AURA, "guardian", "e1", 87.819),
      removed(GOTFQ_AURA, "guardian", "e1", 92.676),
    ];
    const twice = unit("e1", {
      auraEvents: [
        applied(GOTFQ_CAST, "e1", "e1", 87.626),
        applied(GOTFQ_CAST, "e1", "e1", 88.476),
        ...shield,
      ],
    });
    expect(castlessImmunityPressesMs(twice, GOTFQ_CAST)).toEqual([ms(87.626)]);
    expect(enemyDefensiveEvents(twice, [twice], combat)).toHaveLength(1);
    // the cast row pairs with the shield (1.4 s) and keeps it; the marker
    // 1.6 s before that row adds no second event
    const both = unit("e1", {
      spellCastEvents: [cast(GOTFQ_CAST, "e1", 89.226)],
      auraEvents: [applied(GOTFQ_CAST, "e1", "e1", 87.626), ...shield],
    });
    expect(
      enemyDefensiveEvents(both, [both], combat).map((e) => e.atSeconds),
    ).toEqual([89.226]);
    // …and the ledger's marker reading gives that press to the cast row
    // too (codex 85-tk-L13-T566-2: it read 87.626 where the line said
    // 89.226)
    expect(castlessImmunityPressesMs(both, GOTFQ_CAST)).toEqual([]);
    // a cast row with no target claims no shield: the marker stays the
    // press, in the ledger and on the line (codex 85-tk-L13-T566-3)
    const untargeted = unit("e1", {
      spellCastEvents: [cast(GOTFQ_CAST, "0000000000000000", 89.226)],
      auraEvents: [applied(GOTFQ_CAST, "e1", "e1", 87.626), ...shield],
    });
    expect(castlessImmunityPressesMs(untargeted, GOTFQ_CAST)).toEqual([
      ms(87.626),
    ]);
    expect(
      enemyDefensiveEvents(untargeted, [untargeted], combat).map(
        (e) => e.atSeconds,
      ),
    ).toEqual([87.626]);
    // a guardian the round knows as another paladin's
    const pal = unit("e1", {
      auraEvents: [applied(GOTFQ_CAST, "e1", "e1", 87.626), ...shield],
    });
    const theirs = { ...unit("guardian"), ownerId: "e2" };
    expect(
      enemyDefensiveEvents(pal, [pal], {
        ...combat,
        units: { e1: pal, guardian: theirs },
      } as never),
    ).toEqual([]);
    const own = { ...unit("guardian"), ownerId: "e1" };
    expect(
      enemyDefensiveEvents(pal, [pal], {
        ...combat,
        units: { e1: pal, guardian: own },
      } as never),
    ).toHaveLength(1);
  });

  it("T566 — a press WITH a cast row is read off that row: the marker adds no second event, and a guardian sent to an ally leaves the paladin no immunity of its own", () => {
    // 13:45:41: cast on an ally at 41.083, the shield on the paladin
    // 41.203–41.334, then on the ally
    const pal = unit("e1", {
      spellCastEvents: [cast(GOTFQ_CAST, "e2", 41.083)],
      auraEvents: [
        applied(GOTFQ_CAST, "e1", "e1", 41.083),
        applied(GOTFQ_AURA, "guardian", "e1", 41.203),
        removed(GOTFQ_AURA, "guardian", "e1", 41.334),
      ],
    });
    const ally = unit("e2", {
      auraEvents: [
        applied(GOTFQ_AURA, "guardian", "e2", 41.334),
        removed(GOTFQ_AURA, "guardian", "e2", 47.361),
      ],
    });
    expect(castlessImmunityPressesMs(pal, GOTFQ_CAST)).toEqual([]);
    expect(
      enemyDefensiveEvents(pal, [pal, ally], combat).map((e) => e.kind),
    ).toEqual(["external"]);
    // a self cast with its row: one event, as before
    const self = unit("e1", {
      spellCastEvents: [cast(GOTFQ_CAST, "e1", 60)],
      auraEvents: [
        applied(GOTFQ_CAST, "e1", "e1", 60),
        applied(GOTFQ_AURA, "guardian", "e1", 60.2),
        removed(GOTFQ_AURA, "guardian", "e1", 66.2),
      ],
    });
    expect(
      enemyDefensiveEvents(self, [self], combat).map((e) => e.kind),
    ).toEqual(["immune"]);
  });

  it("T566 — the marker with no guardian shield on the unit, an ally's guardian with no marker, Time Stop: no castless press", () => {
    const lone = unit("e1", {
      auraEvents: [applied(GOTFQ_CAST, "e1", "e1", 30)],
    });
    expect(enemyDefensiveEvents(lone, [lone], combat)).toEqual([]);
    const shielded = unit("e2", {
      auraEvents: [
        applied(GOTFQ_AURA, "guardian", "e2", 30.2),
        removed(GOTFQ_AURA, "guardian", "e2", 36.2),
      ],
    });
    expect(enemyDefensiveEvents(shielded, [shielded], combat)).toEqual([]);
    const evoker = unit("e1", {
      auraEvents: [applied(TIME_STOP, "e1", "e1", 30)],
    });
    expect(castlessImmunityPressesMs(evoker, TIME_STOP)).toEqual([]);
  });

  it("Nature's Guardian: the self heal is a `heal proc` self-save without a duration (ruling D8 — it was `immune`)", () => {
    const sham = unit("e1", {
      healIn: [
        {
          spellId: NATURES_GUARDIAN,
          srcUnitId: "e1",
          destUnitId: "e1",
          effectiveAmount: 150_000,
          logLine: {
            event: LogEvent.SPELL_HEAL,
            timestamp: ms(77),
            parameters: [],
          },
        },
        // somebody else's heal with a different id is nothing
        {
          spellId: "8004",
          srcUnitId: "e2",
          destUnitId: "e1",
          effectiveAmount: 50_000,
          logLine: {
            event: LogEvent.SPELL_HEAL,
            timestamp: ms(78),
            parameters: [],
          },
        },
      ],
    });
    const evs = enemyDefensiveEvents(sham, [sham], combat);
    expect(
      evs.map((e) => [e.kind, e.effect, e.spellName, e.atSeconds]),
    ).toEqual([["self-save", "heal proc", "Nature's Guardian", 77]]);
    expect(evs[0].observedSeconds).toBeUndefined();
  });

  it("Cheat Death / Cauterize: the proc's own aura is a `cheat-death proc` self-save at the moment it fired — no duration", () => {
    for (const [auraId, name] of [
      ["45182", "Cheat Death"],
      ["87023", "Cauterize"],
    ] as const) {
      const u = unit("e1", {
        auraEvents: [
          applied(auraId, "e1", "e1", 40),
          removed(auraId, "e1", "e1", 43),
        ],
      });
      const evs = enemyDefensiveEvents(u, [u], combat);
      expect(evs, name).toHaveLength(1);
      expect(evs[0], name).toMatchObject({
        kind: "self-save",
        effect: "cheat-death proc",
        spellName: name,
        atSeconds: 40,
        removedEarly: false,
      });
      // the aura the proc leaves is not how long anything protected the unit
      expect(evs[0].observedSeconds, name).toBeUndefined();
      expect(evs[0].earlyEnd, name).toBeUndefined();
    }
  });

  it("Feign Death's amount is the SPELL_ABSORBED lines that name its aura while it was up — 0e0663e6 0:21: 594,477 → 530,795", () => {
    const absorbedLine = (
      atS: number,
      amount: number,
      shield: string,
    ): any => ({
      spellId: shield,
      spellName: `S${shield}`,
      srcUnitId: "e1",
      srcUnitName: "e1",
      destUnitId: "e1",
      destUnitName: "e1",
      attackerId: "f1",
      absorbedAmount: amount,
      timestamp: ms(atS),
      logLine: {
        event: LogEvent.SPELL_ABSORBED,
        timestamp: ms(atS),
        parameters: [],
      },
    });
    const hunter = unit("e1", {
      auraEvents: [
        { ...applied(SURVIVAL_TACTICS, "e1", "e1", 21.3), amount: 594_477 },
        { ...removed(SURVIVAL_TACTICS, "e1", "e1", 23.3), amount: 530_795 },
      ],
      absorbsIn: [
        absorbedLine(21.4, 3_002, SURVIVAL_TACTICS),
        absorbedLine(22.0, 40_000, SURVIVAL_TACTICS),
        absorbedLine(23.1, 20_680, SURVIVAL_TACTICS),
        // another shield on the hunter is not Feign Death's
        absorbedLine(22.5, 9_000, "17"),
        // …nor is a hit after the aura dropped
        absorbedLine(24, 5_000, SURVIVAL_TACTICS),
      ],
    });
    const [d] = enemyDefensiveEvents(hunter, [hunter], combat);
    expect(d).toMatchObject({
      kind: "self-save",
      effect: "absorb",
      absorbedAmount: 63_682,
      removedEarly: false,
    });
    expect(d.observedSeconds).toBeCloseTo(2, 5);
    // the same reader, called directly
    const [iv] = saveAuraIntervals(hunter, [hunter], combat);
    expect(absorbedDuring(hunter, iv, combat.startTime)).toBe(63_682);
  });

  it("effectSaves is the one reader of the four: Feign Death's aura, the two proc auras, the heal — the unit's OWN only", () => {
    const u = unit("e1", {
      auraEvents: [
        applied(SURVIVAL_TACTICS, "e1", "e1", 10),
        removed(SURVIVAL_TACTICS, "e1", "e1", 12),
        applied("87023", "e1", "e1", 30),
        removed("87023", "e1", "e1", 36),
        // somebody else's aura of the same id on this unit is not its save
        applied("45182", "e2", "e1", 50),
        removed("45182", "e2", "e1", 53),
        // a wall and an immunity are not effect saves
        applied(BARKSKIN, "e1", "e1", 60),
        removed(BARKSKIN, "e1", "e1", 72),
        applied(BURROW, "e1", "e1", 80),
        removed(BURROW, "e1", "e1", 85),
      ],
      healIn: [
        {
          spellId: NATURES_GUARDIAN,
          srcUnitId: "e1",
          destUnitId: "e1",
          effectiveAmount: 1,
          logLine: {
            event: LogEvent.SPELL_HEAL,
            timestamp: ms(20),
            parameters: [],
          },
        },
        // the same heal id from another unit is not this unit's proc
        {
          spellId: NATURES_GUARDIAN,
          srcUnitId: "e2",
          destUnitId: "e1",
          effectiveAmount: 1,
          logLine: {
            event: LogEvent.SPELL_HEAL,
            timestamp: ms(25),
            parameters: [],
          },
        },
      ],
    });
    const saves = effectSaves(
      u,
      saveAuraIntervals(u, [u], combat),
      combat.startTime,
    );
    expect(saves.map((s) => [s.atSeconds, s.spellName, s.effect])).toEqual([
      [10, "Feign Death", "absorb"],
      [20, "Nature's Guardian", "heal proc"],
      [30, "Cauterize", "cheat-death proc"],
    ]);
    expect(saves[1].interval).toBeUndefined();
    expect(saves[0].interval?.spellId).toBe(SURVIVAL_TACTICS);
  });

  /**
   * Game-Behaviour rule, the DB2 leg, re-read on every run: what each of the
   * four IS in the official data, and that none of them carries a school
   * immunity. A build that changes one turns this red.
   */
  it("DB2: Feign Death's aura is an all-school absorb, Nature's Guardian a heal, Cheat Death / Cauterize aura 316 on every school — none an immunity", () => {
    for (const a of FEIGN_DEATH_ABSORB_AURA_IDS) {
      expect(ABILITY_EFFECTS_GENERATED[a]?.absorbs, a).toBe(true);
      expect(ABILITY_EFFECTS_GENERATED[a]?.absorbSchoolMask, a).toBe(0x7f);
      expect(immunitySchoolMask(a), a).toBeUndefined();
    }
    const rows = (
      talentEffectInventory as {
        rows: Array<{
          spellId: string;
          effect: number;
          aura: number;
          misc0: number;
          basePoints: number;
        }>;
      }
    ).rows;
    const rowsOf = (id: string) => rows.filter((r) => r.spellId === id);
    // Nature's Guardian 31616: effect 136 (heal, % of max health), 40
    expect(ABILITY_EFFECTS_GENERATED["31616"]?.healsSelf).toBe(true);
    expect(
      rowsOf("31616").map((r) => [r.effect, r.aura, r.basePoints]),
    ).toEqual([[136, 0, 40]]);
    // the talents behind the two proc auras: aura 316, mask 127
    for (const talent of ["31230", "86949", "404195"])
      expect(
        rowsOf(talent).some((r) => r.aura === 316 && r.misc0 === 0x7f),
        talent,
      ).toBe(true);
    for (const id of [
      ...Object.keys(ENEMY_PROC_SAVES),
      "31230",
      "86949",
      "404195",
    ]) {
      expect(immunitySchoolMask(id), id).toBeUndefined();
      expect(
        rowsOf(id).some((r) => r.aura === 39),
        id,
      ).toBe(false);
      expect(id in MITIGATION_TABLE, id).toBe(false);
      expect(isImmunitySaveAura(id), id).toBe(false);
    }
  });

  // T190 (Curated-List forward check): DB2 names the cheat-death talents —
  // a passive aura 316. Each is a proc save here, or is listed with why not.
  // A talent a new build adds turns this red until it is read off the logs.
  it("every DB2 passive aura-316 talent is a proc save or a documented gap", () => {
    const rows = (
      talentEffectInventory as unknown as {
        rows: Array<{ spellId: string; aura: number; activation?: string }>;
      }
    ).rows;
    const db2 = [
      ...new Set(
        rows
          .filter((r) => r.aura === 316 && r.activation === "passive")
          .map((r) => r.spellId),
      ),
    ].sort();
    // talent → the logged marker in ENEMY_PROC_SAVES
    const COVERED: Record<string, string> = {
      "31230": "45182", // Cheat Death → Cheating Death
      "86949": "87023", // Cauterize → its burn (and its heal 1286444)
      "404195": "404381", // Defy Fate → its own aura, self → self
      // T320: the survival-state aura in the absorb's millisecond
      "114556": "116888", // Purgatory → Shroud of Purgatory (3 s)
      "1265361": "1265600", // Kill or Be Killed → its 8 s buff
    };
    // not read: no proc in the 605 files nor the 749 downloaded logs
    // (T320 raw scan, 2026-11-28); scan5 t190 `cheatDeathProcNoLine` keeps
    // flagging any proc of them
    const GAPS = [
      "209258", // Last Resort (Vengeance DH): 0 procs (209261)
      "20711", // Spirit of Redemption (Holy Priest): 1 — the priest dies into the form
    ];
    expect(db2).toEqual([...Object.keys(COVERED), ...GAPS].sort());
    for (const [talent, marker] of Object.entries(COVERED)) {
      expect(ENEMY_PROC_SAVES[marker]?.effect, talent).toBe("cheat-death proc");
      expect(CRISIS_PROC_ANSWERS.get(marker)?.kind, talent).toBe("cheatDeath");
    }
  });

  it("the proc saves read the same as the owner-side CRISIS_PROC_ANSWERS: heal → proc, aura → cheatDeath, same names", () => {
    for (const [id, p] of Object.entries(ENEMY_PROC_SAVES)) {
      const owner = CRISIS_PROC_ANSWERS.get(id);
      expect(owner, id).toBeDefined();
      expect(owner!.name, id).toBe(p.name);
      expect(owner!.via, id).toBe(p.via);
      expect(owner!.kind, id).toBe(
        p.effect === "cheat-death proc" ? "cheatDeath" : "proc",
      );
    }
    // and every cheat-death the owner side knows is one here
    for (const [id, a] of CRISIS_PROC_ANSWERS)
      if (a.kind === "cheatDeath")
        expect(ENEMY_PROC_SAVES[id]?.effect, id).toBe("cheat-death proc");
  });

  it("the rendered note and its reader agree: every effect, with and without an amount", () => {
    expect(enemySaveEffectNote("absorb", 63_682, "2.0s")).toBe(
      "absorb 64k, 2.0s",
    );
    expect(enemySaveEffectNote("absorb", undefined, "2.0s")).toBe(
      "absorb, 2.0s",
    );
    expect(enemySaveEffectNote("absorb", 300, "0.4s — removed early")).toBe(
      "absorb <1k, 0.4s — removed early",
    );
    expect(enemySaveEffectNote("heal proc", undefined, "")).toBe("heal proc");
    expect(enemySaveEffectNote("cheat-death proc", undefined, "")).toBe(
      "cheat-death proc",
    );
    for (const [effect, amount, dur] of [
      ["absorb", 63_682, "2.0s"],
      ["absorb", undefined, "2.0s"],
      ["absorb", 300, "0.4s — removed early"],
      ["absorb", 594_000, "1.2s — used up"],
      ["heal proc", undefined, ""],
      ["cheat-death proc", undefined, ""],
    ] as const)
      expect(
        enemySaveEffectOfNote(
          `(${enemySaveEffectNote(effect, amount, dur)}) (at 67% HP)`,
        ),
        `${effect} ${amount}`,
      ).toBe(effect);
    for (const other of [
      "(immune, 2.0s)",
      "(30%, 12.0s)",
      "(heal)",
      "(dodge)",
      "(area)",
      "",
    ])
      expect(enemySaveEffectOfNote(other), other).toBeUndefined();
    // the saves read off an aura or a heal; a PRESSED shield (Ultimate
    // Penitence, Dark Pact …) is `selfDefensiveMechanism`'s since 2026-10-11
    expect([...ENEMY_SAVE_EFFECT_BY_NAME].sort()).toEqual([
      ["Angelic Bulwark", "absorb"],
      ["Cauterize", "cheat-death proc"],
      ["Cheat Death", "cheat-death proc"],
      // a rider absorb shield (RIDER_ABSORB_SAVE_AURAS, ruling R174, T622)
      ["Chi Cocoon", "absorb"],
      ["Defy Fate", "cheat-death proc"],
      ["Feign Death", "absorb"],
      ["Kill or Be Killed", "cheat-death proc"],
      // a rider absorb shield (RIDER_ABSORB_SAVE_AURAS, ruling 2026-11-29)
      ["Matted Fur", "absorb"],
      ["Nature's Guardian", "heal proc"],
      ["Purgatory", "cheat-death proc"],
      // a rider absorb shield (RIDER_ABSORB_SAVE_AURAS, user ruling 2026-10-20)
      ["Shield of Vengeance", "absorb"],
    ]);
  });
});

/**
 * Triage 2026-09-29, enemy-def F-E12: a second APPLIED of an aura that is
 * still up is the same press re-announced, not a second press.
 */
describe("a re-applied aura with no REMOVED between is one press (F-E12)", () => {
  const GUARDIAN_SPIRIT = "47788";

  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("f4eb8c87 2:47: Divine Shield applied, re-applied 0.87 s later, removed at 8.0 s → one 8.0 s immunity", () => {
    const pal = unit("e1", {
      spellCastEvents: [cast(DIVINE_SHIELD, "e1", 47.295)],
      auraEvents: [
        applied(DIVINE_SHIELD, "e1", "e1", 47.293),
        applied(DIVINE_SHIELD, "e1", "e1", 48.159),
        removed(DIVINE_SHIELD, "e1", "e1", 55.299),
      ],
    });
    const evs = enemyDefensiveEvents(pal, [pal], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "immune", atSeconds: 47.293 });
    expect(evs[0].observedSeconds).toBeCloseTo(8.006, 3);
    expect(evs[0].removedEarly).toBe(false);
  });

  it("69546267 2:05: Guardian Spirit on an ally, re-applied 1.6 s later → one external, full duration, not removed early", () => {
    const priest = unit("e1", {
      spellCastEvents: [cast(GUARDIAN_SPIRIT, "e2", 5.975)],
    });
    const mage = unit("e2", {
      auraEvents: [
        applied(GUARDIAN_SPIRIT, "e1", "e2", 5.975),
        applied(GUARDIAN_SPIRIT, "e1", "e2", 7.587),
        removed(GUARDIAN_SPIRIT, "e1", "e2", 17.973),
      ],
    });
    const evs = enemyDefensiveEvents(priest, [priest, mage], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "external", recipientId: "e2" });
    expect(evs[0].observedSeconds).toBeCloseTo(11.998, 3);
    expect(evs[0].removedEarly).toBe(false);
  });

  it("two real presses stay two: a second cast behind the second APPLIED keeps the split", () => {
    const iv = (fromS: number, toS: number, inferredEnd: boolean) => ({
      spellId: BARKSKIN,
      spellName: "Barkskin",
      srcUnitName: "e1",
      fromS,
      toS,
      inferredStart: false,
      inferredEnd,
    });
    const split = [iv(10, 14, true), iv(14, 26, false)];
    expect(joinReappliedIntervals(split, () => [10])).toEqual([
      iv(10, 26, false),
    ]);
    expect(joinReappliedIntervals(split, () => [])).toEqual([
      iv(10, 26, false),
    ]);
    expect(joinReappliedIntervals(split, () => [10, 14])).toEqual(split);
    // a real end (REMOVED logged) followed by a new application is never joined
    const ended = [iv(10, 14, false), iv(14, 26, false)];
    expect(joinReappliedIntervals(ended, () => [10])).toEqual(ended);
    // a gap between the two is not a re-announce
    const gap = [iv(10, 14, true), iv(15, 26, false)];
    expect(joinReappliedIntervals(gap, () => [10])).toEqual(gap);
  });

  it("a joined interval ends at the later one's closing row (codex 20-F24-15 #3)", () => {
    const row = { ms: 1_026_000, lineIndex: 50 };
    const split = [
      {
        spellId: BARKSKIN,
        spellName: "Barkskin",
        srcUnitName: "e1",
        fromS: 10,
        toS: 14,
        inferredStart: false,
        inferredEnd: true,
      },
      {
        spellId: BARKSKIN,
        spellName: "Barkskin",
        srcUnitName: "e1",
        fromS: 14,
        toS: 26,
        inferredStart: false,
        inferredEnd: false,
        toRow: row,
      },
    ];
    expect(joinReappliedIntervals(split, () => [10])).toMatchObject([
      { fromS: 10, toS: 26, toRow: row },
    ]);
  });
});

/**
 * Triage 2026-09-29, enemy-def F-E1a: Blur and Greater Invisibility are table
 * rows keyed by the cast id; the log carries another aura id on the caster.
 */
const castEffectAuras = castEffectAurasJson as unknown as {
  casts: Record<
    string,
    { aura: string; casts: number; hits: number; via: string }[]
  >;
};

describe("a wall keyed by its cast is found under its logged aura (F-E1a)", () => {
  const BLUR_CAST = "198589";
  const BLUR_AURA = "212800";
  const GI_CAST = "110959";
  const GI_AURA = "110960";

  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("the alias points at real table rows and never at an aura that is itself a row", () => {
    for (const [aura, castId] of Object.entries(SELF_WALL_AURA_TO_CAST_ID)) {
      expect(MITIGATION_TABLE[castId], castId).toBeDefined();
      expect(MITIGATION_TABLE[aura], aura).toBeUndefined();
      // fact2 C10: derived from the cast→effect table, the map also links a
      // row under the 20 % wall floor (Spirit Link Totem 98008 → 325174) —
      // resolved for pricing, never a wall line
      expect(
        MITIGATION_AURA_IDS.has(castId) || castId === "98008",
        castId,
      ).toBe(true);
      expect(wallTableIdOfAura(aura)).toBe(castId);
    }
    expect(wallTableIdOfAura(BARKSKIN)).toBe(BARKSKIN);
  });

  it("FT-T05: every table row whose cast logs a same-named aura under another id is linked (forward check against the generated cast→aura table)", () => {
    // rows read some other way than "an aura with the row's id on the unit":
    // an area save renders from its cast (ENEMY_AREA_SAVE_IDS)
    const readFromCast = new Set(["98008"]); // Spirit Link Totem
    const linked = new Set(Object.values(SELF_WALL_AURA_TO_CAST_ID));
    const unlinked: string[] = [];
    for (const castId of Object.keys(MITIGATION_TABLE)) {
      if (linked.has(castId) || readFromCast.has(castId)) continue;
      for (const e of castEffectAuras.casts[castId] ?? []) {
        // the cast's own buff: applied by (nearly) every cast, under the
        // cast's name — not a rider another talent adds to some casts
        if (e.aura === castId || !e.via.includes("name")) continue;
        if (e.hits / e.casts < 0.9) continue;
        unlinked.push(`${castId} → ${e.aura} (${e.hits}/${e.casts})`);
      }
    }
    expect(unlinked).toEqual([]);
    expect(SELF_WALL_AURA_TO_CAST_ID["120954"]).toBe("115203");
  });

  it("an enemy Fortifying Brew: one self wall at 20 %, timed by the 120954 aura", () => {
    const monk = unit("e1", {
      spec: "269",
      spellCastEvents: [cast("115203", "0000000000000000", 40)],
      auraEvents: [
        applied("120954", "e1", "e1", 40),
        removed("120954", "e1", "e1", 55),
      ],
    });
    const evs = enemyDefensiveEvents(monk, [monk], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({
      kind: "self",
      spellId: "120954",
      pct: MITIGATION_TABLE["115203"].pct,
      atSeconds: 40,
    });
    expect(evs[0].observedSeconds).toBeCloseTo(15, 5);
  });

  it.each([
    ["1480", 0, 15],
    ["577", 1, 25],
  ])(
    "an enemy Blur on spec %s at talent rank %i uses the 212800 aura",
    (spec, rank, pct) => {
      const dh = unit("e1", {
        spec,
        info: {
          talents: rank ? [{ id1: 93016, id2: 115248, count: rank }] : [],
        },
        spellCastEvents: [cast(BLUR_CAST, "0000000000000000", 82)],
        auraEvents: [
          applied(BLUR_AURA, "e1", "e1", 82),
          removed(BLUR_AURA, "e1", "e1", 92),
        ],
      });
      const evs = enemyDefensiveEvents(dh, [dh], combat);
      expect(evs).toHaveLength(1);
      expect(evs[0]).toMatchObject({
        kind: "self",
        spellId: BLUR_AURA,
        pct,
        atSeconds: 82,
      });
      expect(evs[0].observedSeconds).toBeCloseTo(10, 5);
    },
  );

  it("prices each Blur application on its own stated side of the August hotfix", () => {
    const statedStart = HOTFIX_2026_08_25_EPOCH_MS - 50_000;
    const dh = unit("e1", {
      spec: "1480",
      logClockOffsetMs: statedStart - MATCH_START,
      spellCastEvents: [
        cast(BLUR_CAST, "0000000000000000", 10),
        cast(BLUR_CAST, "0000000000000000", 82),
      ],
      auraEvents: [
        applied(BLUR_AURA, "e1", "e1", 10),
        removed(BLUR_AURA, "e1", "e1", 20),
        applied(BLUR_AURA, "e1", "e1", 82),
        removed(BLUR_AURA, "e1", "e1", 92),
      ],
    });
    expect(enemyDefensiveEvents(dh, [dh], combat).map((e) => e.pct)).toEqual([
      25, 15,
    ]);
  });

  it("an enemy Greater Invisibility: one fact event `invisible`, its length from the 110960 aura — no wall, no percentage (rulings R58 / R61)", () => {
    const mage = unit("e1", {
      spec: "63",
      spellCastEvents: [cast(GI_CAST, "0000000000000000", 40)],
      auraEvents: [
        applied(GI_AURA, "e1", "e1", 40),
        removed(GI_AURA, "e1", "e1", 42),
      ],
    });
    const evs = enemyDefensiveEvents(mage, [mage], combat);
    expect(evs.map((e) => [e.kind, e.pct, e.mechanism?.kind])).toEqual([
      ["self-save", undefined, "invisible"],
    ]);
    expect(evs[0]!.observedSeconds).toBeCloseTo(2, 5);
    expect(evs[0]!.removedEarly).toBe(false);
    // no span reader cuts a kill window on it
    expect(ownSaveSpanS(evs[0]!, false)).toBeUndefined();
    expect(ownWallSpanS(evs[0]!, false)).toBeUndefined();
  });

  it("the event carries the press's own instant when the aura row comes after the cast row — the line's HP and offensive tag are the press's (codex 85-tk-WIN-T157r58-1 #1)", () => {
    const mage = unit("e1", {
      spec: "63",
      spellCastEvents: [cast(GI_CAST, "0000000000000000", 39.8)],
      auraEvents: [
        applied(GI_AURA, "e1", "e1", 40),
        removed(GI_AURA, "e1", "e1", 42),
      ],
    });
    const [ev] = enemyDefensiveEvents(mage, [mage], combat);
    expect(ev!.atSeconds).toBeCloseTo(40, 5);
    expect(ev!.pressSeconds).toBeCloseTo(39.8, 5);
  });

  it("an invisibility aura with no press row beside it says so — our side's `[PROC] … (no press)` line reads the flag (R62: every reader of our own button stays)", () => {
    const mage = unit("e1", {
      spec: "63",
      auraEvents: [
        applied(GI_AURA, "e1", "e1", 40),
        removed(GI_AURA, "e1", "e1", 42),
      ],
    });
    const [ev] = enemyDefensiveEvents(mage, [mage], combat);
    expect(ev!.noPressLogged).toBe(true);
    expect(ev!.pressSeconds).toBeUndefined();
    expect(
      auraOnlyActivations(mage, [mage], combat.startTime, combat.endTime).map(
        (a) => [a.family, a.spellId, a.atSeconds],
      ),
    ).toEqual([["save", GI_CAST, 40]]);
    // up before the log's first row (only its REMOVED row is there): the
    // event stands at the round's start, no press beside it — the 0:00
    // `[PROC] … (no press)` line (T157-4: 14 such lines on the 605 files)
    const carried = unit("e3", {
      spec: "63",
      auraEvents: [removed(GI_AURA, "e3", "e3", 5.72)],
    });
    const [early] = enemyDefensiveEvents(carried, [carried], combat);
    expect([early!.atSeconds, early!.noPressLogged]).toEqual([0, true]);
    expect(early!.observedSeconds).toBeCloseTo(5.72, 5);
    expect(
      auraOnlyActivations(
        carried,
        [carried],
        combat.startTime,
        combat.endTime,
      ).map((a) => [a.family, a.spellId, a.atSeconds]),
    ).toEqual([["save", GI_CAST, 0]]);
    // a pressed one carries no flag and no such line
    const pressed = unit("e2", {
      spec: "63",
      spellCastEvents: [cast(GI_CAST, "0000000000000000", 40)],
      auraEvents: [
        applied(GI_AURA, "e2", "e2", 40),
        removed(GI_AURA, "e2", "e2", 42),
      ],
    });
    expect(
      enemyDefensiveEvents(pressed, [pressed], combat)[0]!.noPressLogged,
    ).toBeUndefined();
    expect(
      auraOnlyActivations(pressed, [pressed], combat.startTime, combat.endTime),
    ).toEqual([]);
  });

  it("with no end in the log the event says so, never the official 20 s", () => {
    const mage = unit("e1", {
      spec: "63",
      spellCastEvents: [cast(GI_CAST, "0000000000000000", 40)],
      auraEvents: [applied(GI_AURA, "e1", "e1", 40)],
    });
    const [ev] = enemyDefensiveEvents(mage, [mage], combat);
    expect(ev!.endNotLogged).toBe(true);
    expect(ev!.observedSeconds).toBeUndefined();
  });
});

/**
 * Triage 2026-09-29, enemy-def F-E1b + crisis-external F-A1b (ruling A15):
 * an area save is one `area` event per cast — the caster and the second.
 */
describe("area saves are anchored on the cast (F-E1b / F-A1b)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("the area saves are friendly-roster externals with a nil-dest cast", () => {
    for (const id of ENEMY_AREA_SAVE_IDS)
      expect(EXTERNAL_DEF_IDS.has(id), id).toBe(true);
  });

  it.each([
    ["51052", "Anti-Magic Zone"],
    ["196718", "Darkness"],
    ["97462", "Rallying Cry"],
    // user ruling P-E1b2 (2026-10-01): the same shape, the same line
    ["98008", "Spirit Link Totem"],
    ["62618", "Power Word: Barrier"],
  ])("%s (%s): one `area` event, no recipient, no duration", (id) => {
    const caster = unit("e1", {
      spellCastEvents: [cast(id, "0000000000000000", 99.55)],
    });
    const mate = unit("e2", {
      // Rallying Cry's 97463 / Anti-Magic Zone's 145629 / Spirit Link's 325174
      // / Barrier's 81782 on a teammate add nothing
      auraEvents: [
        applied("97463", "e1", "e2", 99.55),
        applied("325174", "totem", "e2", 99.6),
        applied("81782", "barrier", "e2", 99.6),
      ],
    });
    const evs = enemyDefensiveEvents(caster, [caster, mate], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({
      kind: "area",
      spellId: id,
      atSeconds: 99.55,
    });
    expect(evs[0].recipientId).toBeUndefined();
    expect(evs[0].observedSeconds).toBeUndefined();
    expect(evs[0].pct).toBeUndefined();
    expect(enemyDefensiveEvents(mate, [caster, mate], combat)).toEqual([]);
  });
});

/**
 * Triage 2026-09-29: Anti-Magic Shell (enemy-def F-E7's AMS half, crisis-
 * external F-A7; rulings A7, A11, A7-补) and the school masks KILL ATTEMPTS
 * gates on (F-E24, ruling A30).
 */
describe("Anti-Magic Shell routing and the school-limited save masks", () => {
  const AMS_SELF = "48707";
  const AMS_ALLY = "410358";
  const BOP = "1022";
  const SPELLWARDING = "204018";

  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("48707 is a self-save only; 410358 is an external on an ally and a self-save on oneself; neither is a table row", () => {
    expect(SELF_SAVE_IDS.has(AMS_SELF)).toBe(true);
    expect(isExternalSaveId(AMS_SELF)).toBe(false);
    expect(SELF_SAVE_IDS.has(AMS_ALLY)).toBe(true);
    expect(isExternalSaveId(AMS_ALLY)).toBe(true);
    expect(MITIGATION_TABLE[AMS_SELF]).toBeUndefined();
    expect(MITIGATION_TABLE[AMS_ALLY]).toBeUndefined();
    // and it stays out of the friendly missed-options roster
    expect(spellIdLists.externalDefensiveSpellIds.includes(AMS_ALLY)).toBe(
      false,
    );
  });

  it("410358 on an ally renders as an external timed by the ally's aura; on oneself as a self-save", () => {
    const dk = unit("e1", {
      spellCastEvents: [cast(AMS_ALLY, "e2", 9.684), cast(AMS_ALLY, "e1", 47)],
      auraEvents: [
        applied(AMS_ALLY, "e1", "e1", 47),
        removed(AMS_ALLY, "e1", "e1", 52),
      ],
    });
    const evoker = unit("e2", {
      auraEvents: [
        applied(AMS_ALLY, "e1", "e2", 9.684),
        removed(AMS_ALLY, "e1", "e2", 15.684),
      ],
    });
    const evs = enemyDefensiveEvents(dk, [dk, evoker], combat);
    expect(evs.map((e) => [e.kind, e.recipientId])).toEqual([
      ["external", "e2"],
      ["self-save", undefined],
    ]);
    expect(evs[0].observedSeconds).toBeCloseTo(6, 5);
  });

  it("an external's aura is the one from THAT caster, nearest to its cast (two Death Knights' shells 0.8 s apart)", () => {
    const iv = (src: string, fromS: number, toS: number) => ({
      spellId: AMS_ALLY,
      spellName: "Anti-Magic Shell",
      srcUnitName: src,
      srcUnitId: src,
      fromS,
      toS,
      inferredStart: false,
      inferredEnd: false,
    });
    const intervals = [iv("dk1", 8.8, 9.2), iv("dk2", 9.6, 15.6)];
    expect(externalAuraOf(AMS_ALLY, 8.8, intervals, "dk1")?.toS).toBe(9.2);
    expect(externalAuraOf(AMS_ALLY, 9.0, intervals, "dk2")?.toS).toBe(15.6);
    // no caster known: the nearest application
    expect(externalAuraOf(AMS_ALLY, 9.5, intervals)?.toS).toBe(15.6);
  });

  it("410358 seen only as the ally's aura (the cast is missing from the log) still lists, once", () => {
    const dk = unit("e1", {});
    const evoker = unit("e2", {
      auraEvents: [
        applied(AMS_ALLY, "e1", "e2", 9.684),
        removed(AMS_ALLY, "e1", "e2", 15.684),
      ],
      absorbsIn: [
        {
          spellId: AMS_ALLY,
          srcUnitId: "e1",
          logLine: { timestamp: ms(11) },
          absorbedAmount: 131_000,
        },
        {
          spellId: AMS_ALLY,
          srcUnitId: "other",
          logLine: { timestamp: ms(12) },
          absorbedAmount: 200_000,
        },
      ],
    });
    const evs = enemyDefensiveEvents(dk, [dk, evoker], combat);
    expect(evs.map((e) => [e.kind, e.recipientId, e.atSeconds])).toEqual([
      ["external", "e2", 9.684],
    ]);
    expect(evs[0]).toMatchObject({ effect: "absorb", absorbedAmount: 131_000 });
    // with the cast logged, the aura is that cast's — no second line
    const logged = unit("e1", {
      spellCastEvents: [cast(AMS_ALLY, "e2", 9.684)],
    });
    expect(
      enemyDefensiveEvents(logged, [logged, evoker], combat),
    ).toMatchObject([{ effect: "absorb", absorbedAmount: 131_000 }]);
  });

  it("an ally Anti-Magic Shell's amount counts from the press when the log restated its aura after an absorb (T597, 80-WSL-B293-1 #1: 58a92059 r6 0:53)", () => {
    // press 9.051, 341 absorbed at 9.385, aura restated at 9.395 — alone,
    // and inside a re-stating batch (the real round: the interval then
    // already starts at the press)
    for (const batch of [false, true]) {
      const evoker = unit("e2", {
        auraEvents: [
          ...(batch
            ? ["1459", "21562", "1126", "6673", "381748"].map((id) =>
                applied(id, "x", "e2", 9.394),
              )
            : []),
          applied(AMS_ALLY, "e1", "e2", 9.395),
          removed(AMS_ALLY, "e1", "e2", 15.051),
        ],
        absorbsIn: [
          // the shell before this press is not this press's
          {
            spellId: AMS_ALLY,
            srcUnitId: "e1",
            logLine: { timestamp: ms(8) },
            absorbedAmount: 90_000,
          },
          {
            spellId: AMS_ALLY,
            srcUnitId: "e1",
            logLine: { timestamp: ms(9.385) },
            absorbedAmount: 341,
          },
        ],
      });
      const dk = unit("e1", {
        spellCastEvents: [cast(AMS_ALLY, "e2", 9.051)],
      });
      const evs = enemyDefensiveEvents(dk, [dk, evoker], combat);
      expect(evs, `batch ${batch}`).toMatchObject([
        {
          kind: "external",
          recipientId: "e2",
          atSeconds: 9.051,
          effect: "absorb",
          absorbedAmount: 341,
        },
      ]);
      expect(
        enemySaveEffectNote("absorb", evs[0].absorbedAmount, "6.0s"),
      ).toBe("absorb <1k, 6.0s");
    }
  });

  it("an immunity lasts its aura for a pct-100 table row, an aura with DB2's all-school immunity, and Burrow / Vanish / Mass Invisibility (rulings U-KA3, U-KA3b)", () => {
    // table rows
    for (const id of ["642", "45438", BOP, SPELLWARDING])
      expect(immunityLastsItsAura(id), id).toBe(true);
    // Time Stop, Guardian of the Forgotten Queen: aura 39, every school
    for (const id of ["378441", "228050"]) {
      expect(immunitySchoolMask(id), id).toBe(0x7f);
      expect(immunityLastsItsAura(id), id).toBe(true);
    }
    // Burrow and Vanish: user ruling U-KA3 (2026-10-06) — the unit cannot
    // be attacked while the aura is up; a DoT already on it and area damage
    // still land, and are not evidence against the immunity. Neither has a
    // school immunity in DB2, so the signed list is what admits them.
    // Mass Invisibility: U-KA3b, "和消失一样算免疫".
    for (const id of ["409293", "11327", "414664"]) {
      expect(isImmunitySaveAura(id), id).toBe(true);
      expect(immunitySchoolMask(id) ?? 0, id).not.toBe(0x7f);
      expect(ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS.has(id), id).toBe(true);
      expect(immunityLastsItsAura(id), id).toBe(true);
    }
    // Cheat Death, Cauterize, Feign Death's Survival Tactics: no immunity at
    // all since ruling D8 (other-than-periodic damage lands through 7 / 10,
    // 62 / 72 and 1,135 / 1,474 of their auras) — they were `immune` auras
    // that did not last (A25) before it
    for (const id of ["45182", "87023", "202748"]) {
      expect(isImmunitySaveAura(id), id).toBe(false);
      expect(immunityLastsItsAura(id), id).toBe(false);
    }
    // so every aura left in the immunity list holds while it is up
    for (const id of IMMUNITY_SAVE_AURA_NAMES.keys())
      expect(immunityLastsItsAura(id), id).toBe(true);
    // the signed list never admits an aura the enemy-save predicate does not know
    for (const id of ENEMY_IMMUNITY_HOLDS_ITS_AURA_IDS)
      expect(id in ENEMY_IMMUNITY_SAVE_AURAS, id).toBe(true);
  });

  it("already-up immunities: the ruled-in stealth-kind auras count only when the log saw them end (ruling P-FU-b8)", () => {
    const iv = (spellId: string, inferredEnd: boolean) => ({
      spellId,
      inferredEnd,
    });
    for (const id of ["409293", "11327", "414664"]) {
      expect(immunityCountsWhenAlreadyUp(iv(id, false)), id).toBe(true);
      // closed at the official length because the REMOVED was lost
      expect(immunityCountsWhenAlreadyUp(iv(id, true)), id).toBe(false);
    }
    // a pct-100 table row and a DB2 all-school immunity keep the cap
    for (const id of ["642", "45438", "378441"])
      expect(immunityCountsWhenAlreadyUp(iv(id, true)), id).toBe(true);
    // an effect save (ruling D8) is no immunity, up or not
    for (const id of ["87023", "45182", "202748"])
      expect(immunityCountsWhenAlreadyUp(iv(id, false)), id).toBe(false);
  });

  it("already-up saves of any kind: ruling D6 extends P-FU-b8 to Greater Invisibility — an unseen carrier's aura counts only when the log saw it end", () => {
    const iv = (spellId: string, inferredEnd: boolean) => ({
      spellId,
      inferredEnd,
    });
    // the three ruled-in immunities and Greater Invisibility's aura 110960
    // (no wall since R58; its carrier still goes unseen)
    for (const id of ["409293", "11327", "414664", "110960"]) {
      expect(SAVE_AURA_END_UNSEEN_IDS.has(id), id).toBe(true);
      expect(saveAuraCountsWhenAlreadyUp(iv(id, false)), id).toBe(true);
      expect(saveAuraCountsWhenAlreadyUp(iv(id, true)), id).toBe(false);
    }
    expect(SAVE_AURA_END_UNSEEN_IDS.size).toBe(4);
    // Greater Invisibility is never an immunity: the immunity test could not
    // carry the rule to it
    expect(isImmunitySaveAura("110960")).toBe(false);
    expect(immunityCountsWhenAlreadyUp(iv("110960", false))).toBe(false);
    // every other save keeps the cap — a wall, an external, a table
    // immunity, Feign Death's shield: their carrier stays in sight
    for (const id of [BARKSKIN, "102342", "642", "45438", "378441", "202748"])
      expect(saveAuraCountsWhenAlreadyUp(iv(id, true)), id).toBe(true);
    // the immunity reading is this one plus "the aura is the immunity"
    for (const id of ["409293", "11327", "414664", "642", "378441", "87023"])
      for (const inferredEnd of [true, false])
        expect(immunityCountsWhenAlreadyUp(iv(id, inferredEnd)), id).toBe(
          immunityLastsItsAura(id) &&
            saveAuraCountsWhenAlreadyUp(iv(id, inferredEnd)),
        );
    // the names a KILL ATTEMPTS cause can print, in the ids' order — not
    // Greater Invisibility, which is no cause of any attempt (R58)
    expect([...SAVE_AURA_END_UNSEEN_NAMES]).toEqual([
      "Burrow",
      "Vanish",
      "Mass Invisibility",
    ]);
  });

  it("the absorb mask is the DB2 one (datagen), read through cd-hoarded's saveSchoolMask — no literal", () => {
    for (const id of [AMS_SELF, AMS_ALLY]) {
      const db2 = ABILITY_EFFECTS_GENERATED[id]?.absorbSchoolMask;
      expect(db2, id).toBeDefined();
      expect(limitedAbsorbSchoolMask(id)).toBe(db2);
      expect(limitedAbsorbSchoolMask(id)).toBe(saveSchoolMask(id));
      // magic only: every school bit but physical
      expect((db2! & 0x1) === 0 && (db2! & 0x7e) === 0x7e).toBe(true);
      // not an immunity
      expect(limitedImmunitySchoolMask(id)).toBeUndefined();
    }
    // an all-school absorb and a %-wall are not gated
    expect(limitedAbsorbSchoolMask("11426")).toBeUndefined(); // Ice Barrier
    expect(limitedAbsorbSchoolMask(BARKSKIN)).toBeUndefined();
  });

  it("a school-limited immunity's mask is its pct-100 table row's; a full immunity and a wall have none", () => {
    expect(limitedImmunitySchoolMask(BOP)).toBe(
      MITIGATION_TABLE[BOP].schoolMask,
    );
    expect(limitedImmunitySchoolMask(BOP)).toBe(0x1);
    expect(limitedImmunitySchoolMask(SPELLWARDING)).toBe(0x7e);
    expect(limitedImmunitySchoolMask(DIVINE_SHIELD)).toBeUndefined();
    expect(limitedImmunitySchoolMask(BARKSKIN)).toBeUndefined();
    // a table row is never read as an absorb
    expect(limitedAbsorbSchoolMask(BOP)).toBeUndefined();
  });
});

/** crisis-external F-A9: the Ultimate Sacrifice cast id of Blessing of
 * Sacrifice is an enemy external, and stays out of the friendly roster (a
 * second roster row for the same button doubled the missed-option line). */
describe("Blessing of Sacrifice 199448 (Ultimate Sacrifice)", () => {
  const BOSAC_HOLY = "199448";

  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("is an external save for the enemy predicate and absent from the friendly rosters", () => {
    expect(isExternalSaveId(BOSAC_HOLY)).toBe(true);
    expect(EXTERNAL_DEF_IDS.has(BOSAC_HOLY)).toBe(false);
    expect(spellIdLists.externalDefensiveSpellIds.includes(BOSAC_HOLY)).toBe(
      false,
    );
    expect(BOSAC_HOLY in EXTERNAL_DEFENSIVE_SPELLS).toBe(false);
  });

  it("renders as an external timed by the recipient's 199448 aura (7f67e778 4:46)", () => {
    const pal = unit("e1", {
      spellCastEvents: [cast(BOSAC_HOLY, "e2", 46)],
    });
    const warrior = unit("e2", {
      auraEvents: [
        applied(BOSAC_HOLY, "e1", "e2", 46),
        removed(BOSAC_HOLY, "e1", "e2", 52),
      ],
    });
    const evs = enemyDefensiveEvents(pal, [pal, warrior], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "external", recipientId: "e2" });
    expect(evs[0].observedSeconds).toBeCloseTo(6, 5);
  });
});

describe("splitAtRepressRefresh — a cast-backed REFRESH is a second press (round-1 retest idx 55)", () => {
  // 332b9b2f: Obsidian Scales pressed 0:12.98, refreshed by a second press
  // at 0:23.64, removed 0:35.64 — one 22.7 s interval
  const iv = {
    spellId: "363916",
    spellName: "Obsidian Scales",
    srcUnitName: "Evoker",
    fromS: 12.98,
    toS: 35.64,
    inferredStart: false,
    inferredEnd: false,
  };
  const unit = (refreshAt: number) =>
    ({
      id: "e",
      auraEvents: [
        {
          spellId: "363916",
          srcUnitName: "Evoker",
          timestamp: refreshAt * 1000,
          logLine: {
            event: LogEvent.SPELL_AURA_REFRESH,
            timestamp: refreshAt * 1000,
          },
        },
      ],
    }) as never;
  it("splits at the REFRESH its source cast beside", () => {
    const out = splitAtRepressRefresh([iv], unit(23.64), 0, () => [
      12.98, 23.639,
    ]);
    expect(out.map((x) => [x.fromS, x.toS, !!x.endedByRepress])).toEqual([
      [12.98, 23.64, true],
      [23.64, 35.64, false],
    ]);
  });
  it("control: a REFRESH with no cast beside it (a talent) stays one press", () => {
    const out = splitAtRepressRefresh([iv], unit(23.64), 0, () => [12.98]);
    expect(out.map((x) => [x.fromS, x.toS])).toEqual([[12.98, 35.64]]);
  });
  it("a piece the re-press ends carries no cap anchor; the last piece keeps the interval's (T84, codex 85-tk-G-T84-1d)", () => {
    const open = { ...iv, inferredEnd: true, capFromS: 23.64 };
    const out = splitAtRepressRefresh([open], unit(23.64), 0, () => [
      12.98, 23.639,
    ]);
    expect(out.map((x) => [x.inferredEnd, x.capFromS])).toEqual([
      [false, undefined],
      [true, 23.64],
    ]);
    expect("capFromS" in out[0]!).toBe(false);
  });
});

// User ruling 2026-10-20 (fact1215 retest idx 22, 「都要」): an absorb shield
// that rides another press — Shield of Vengeance with every Retribution
// Divine Protection, no cast of its own — gets its own `[ENEMY DEF]` event,
// printed like Feign Death's shield.
describe("enemyDefensiveEvents — a press-less rider absorb shield", () => {
  const SHIELD_OF_VENGEANCE = "184662";
  const DIVINE_PROTECTION_RET = "403876";

  it("is registered, and reads as an absorb self-save with what it absorbed", () => {
    expect(RIDER_ABSORB_SAVE_AURAS.get(SHIELD_OF_VENGEANCE)).toBe(
      "Shield of Vengeance",
    );
    const absorbed = (atS: number, amount: number): any => ({
      spellId: SHIELD_OF_VENGEANCE,
      spellName: "Shield of Vengeance",
      srcUnitId: "e1",
      srcUnitName: "e1",
      destUnitId: "e1",
      destUnitName: "e1",
      attackerId: "f1",
      absorbedAmount: amount,
      timestamp: ms(atS),
      logLine: {
        event: LogEvent.SPELL_ABSORBED,
        timestamp: ms(atS),
        parameters: [],
      },
    });
    const paladin = unit("e1", {
      auraEvents: [
        applied(DIVINE_PROTECTION_RET, "e1", "e1", 10.768),
        {
          ...applied(SHIELD_OF_VENGEANCE, "e1", "e1", 10.768),
          amount: 310_082,
        },
        { ...removed(SHIELD_OF_VENGEANCE, "e1", "e1", 12.344), amount: 0 },
        removed(DIVINE_PROTECTION_RET, "e1", "e1", 18.768),
      ],
      absorbsIn: [absorbed(11.0, 200_000), absorbed(12.2, 110_082)],
      spellCastEvents: [cast(DIVINE_PROTECTION_RET, "e1", 10.768)],
    });
    const sov = enemyDefensiveEvents(paladin, [paladin], combat).find(
      (e) => e.spellId === SHIELD_OF_VENGEANCE,
    );
    expect(sov).toMatchObject({
      kind: "self-save",
      effect: "absorb",
      spellName: "Shield of Vengeance",
      absorbedAmount: 310_082,
      // F16 retest idx 53 (e49b7c3b): no press of its own — the line says so
      noPressLogged: true,
    });
    expect(sov!.observedSeconds).toBeCloseTo(1.576, 3);
    // control: Feign Death's shield, the other effect save, carries no tag
    expect(
      enemyDefensiveEvents(paladin, [paladin], combat).filter(
        (e) => e.noPressLogged && e.spellId !== SHIELD_OF_VENGEANCE,
      ),
    ).toEqual([]);
  });
});

// GH #225 B2 (pipeline T375), new ruling 2026-11-29: Matted Fur, the
// absorb shield a Barkskin or Survival Instincts puts up, is a rider shield
// (4ab243fc r0 1:02.315: 170,938 under a Restoration Druid's Barkskin).
describe("enemyDefensiveEvents — Matted Fur rides Barkskin (B2)", () => {
  const MATTED_FUR = "385787";
  const BARKSKIN = "22812";
  it("reads as an absorb self-save beside the Barkskin line, no press of its own", () => {
    expect(RIDER_ABSORB_SAVE_AURAS.get(MATTED_FUR)).toBe("Matted Fur");
    const absorbed = (atS: number, amount: number): any => ({
      spellId: MATTED_FUR,
      spellName: "Matted Fur",
      srcUnitId: "e1",
      srcUnitName: "e1",
      destUnitId: "e1",
      destUnitName: "e1",
      attackerId: "f1",
      absorbedAmount: amount,
      timestamp: ms(atS),
      logLine: {
        event: LogEvent.SPELL_ABSORBED,
        timestamp: ms(atS),
        parameters: [],
      },
    });
    const druid = unit("e1", {
      auraEvents: [
        applied(BARKSKIN, "e1", "e1", 62.315),
        { ...applied(MATTED_FUR, "e1", "e1", 62.315), amount: 170_938 },
        { ...removed(MATTED_FUR, "e1", "e1", 64.29), amount: 0 },
        removed(BARKSKIN, "e1", "e1", 74.315),
      ],
      absorbsIn: [absorbed(63.0, 100_000), absorbed(64.2, 70_938)],
      spellCastEvents: [cast(BARKSKIN, "e1", 62.315)],
    });
    const events = enemyDefensiveEvents(druid, [druid], combat);
    expect(events.find((e) => e.spellId === MATTED_FUR)).toMatchObject({
      kind: "self-save",
      effect: "absorb",
      spellName: "Matted Fur",
      absorbedAmount: 170_938,
      noPressLogged: true,
    });
    expect(events.some((e) => e.spellId === BARKSKIN)).toBe(true);
  });
});

describe("pressSecondsOfAura — one press per cast/effect twin (F19 605 diff)", () => {
  const row = (ms: number, spellId: string) => ({
    spellId,
    logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
  });
  it("Greater Invisibility's 110959 + 110960 rows, 0–1 ms apart, are one press; a later press is its own", () => {
    const casts = [
      row(10_000, "110960"),
      row(10_000, "110959"),
      row(70_000, "110960"),
      row(70_001, "110959"),
    ] as never;
    expect(pressSecondsOfAura(casts, "110960", 0)).toEqual([10, 70]);
  });
  it("HAS TEETH: two presses of one id stay two however close (Blur's second charge)", () => {
    const casts = [row(10_000, "198589"), row(10_050, "198589")] as never;
    expect(pressSecondsOfAura(casts, "212800", 0)).toEqual([10, 10.05]);
  });
  it("joinReappliedIntervals joins a re-announced aura behind one twin-row press", () => {
    const casts = [row(12_000, "110960"), row(12_000, "110959")] as never;
    const ivs = [
      {
        spellId: "110960",
        srcUnitName: "Mage",
        fromS: 12,
        toS: 12.1,
        inferredStart: false,
        inferredEnd: true,
      },
      {
        spellId: "110960",
        srcUnitName: "Mage",
        fromS: 12.1,
        toS: 30,
        inferredStart: false,
        inferredEnd: true,
      },
    ] as never;
    const joined = joinReappliedIntervals(ivs, (_n, id) =>
      pressSecondsOfAura(casts, id, 0),
    );
    expect(joined).toHaveLength(1);
  });
});

describe("selfSaveCasts — a self-save aura with no press of its own (user ruling 2026-10-27)", () => {
  const row = (
    event: LogEvent,
    id: string,
    ms: number,
    auraType: "BUFF" | "DEBUFF",
  ) => ({
    spellId: id,
    spellName: id,
    srcUnitId: "u",
    srcUnitName: "U",
    destUnitId: "u",
    timestamp: ms,
    auraType,
    logLine: { event, timestamp: ms, parameters: [] },
  });
  const unit = (auraEvents: unknown[]) =>
    ({ id: "u", name: "U", auraEvents, spellCastEvents: [] }) as never;
  it("Guardian Spirit put on its holder with no press of it is a [no press logged] save", () => {
    const out = selfSaveCasts(
      unit([row(LogEvent.SPELL_AURA_APPLIED, "47788", 10_000, "BUFF")]),
      0,
    );
    expect(out).toEqual([
      expect.objectContaining({ spellId: "47788", noPressLogged: true }),
    ]);
  });
  it("files a Renewing Blaze proc once, for the caster's own HoT (#271 K)", () => {
    const self = row(LogEvent.SPELL_AURA_APPLIED, "374349", 10_042, "BUFF");
    const ally = { ...self, destUnitId: "mate" };
    expect(selfSaveCasts(unit([self, ally]), 0)).toEqual([
      expect.objectContaining({
        spellId: "374348",
        spellName: "Renewing Blaze",
        noPressLogged: true,
      }),
    ]);
    expect(selfSaveCasts(unit([ally]), 0)).toEqual([]);
  });

  it("HAS TEETH: a harmful aura of a save's family is none (codex 20-G2 #1: Touch of Karma's reflected-damage debuff 124280)", () => {
    expect(
      selfSaveCasts(
        unit([row(LogEvent.SPELL_AURA_APPLIED, "124280", 10_000, "DEBUFF")]),
        0,
      ),
    ).toEqual([]);
  });
});

describe("Survival of the Fittest produced by Smoke Screen (GH #247)", () => {
  const wall = "264735";
  const heal = "109304";
  const hunterId = "hunter";
  const castBy = (id: string, at: number, source = hunterId, name = "") => ({
    ...cast(id, "0000000000000000", at),
    srcUnitId: source,
    spellName: name,
  });
  const makeHunter = (casts: ReturnType<typeof castBy>[]) =>
    unit(hunterId, {
      spec: "254",
      info: { talents: [{ id1: 94959, id2: 123779, count: 1 }] },
      spellCastEvents: casts,
      auraEvents: [
        {
          ...applied(wall, hunterId, hunterId, 10),
          spellName: "Survie du plus fort",
        },
        removed(wall, hunterId, hunterId, 13),
      ],
    });
  const delayedHunter = (delayMs: number, healRow = 41, castRow = healRow + 1) => {
    const exhilaration = castBy(heal, 10 + delayMs / 1000);
    const hunter = makeHunter([
      { ...exhilaration, logLine: { ...exhilaration.logLine, lineIndex: castRow } },
    ]);
    hunter.auraEvents[0].logLine.lineIndex = 40;
    const selfHeal = makeHealEvent(ms(10), hunterId, 10_000);
    hunter.healOut = [{
      ...selfHeal,
      spellId: heal,
      destUnitId: hunterId,
      logLine: { ...selfHeal.logLine, lineIndex: healRow },
    }];
    return hunter;
  };
  const price = (
    hunter: ReturnType<typeof makeHunter>,
    sourceId = hunterId,
    targetId = hunterId,
  ) =>
    wallDoorPct(wall, {
      caster: hunter,
      carrierIsCaster: true,
      atMs: ms(10),
      application: { sourceId, targetId },
    });

  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it.each([9.999, 10, 10.001])(
    "prices the same hunter's proc at 12.5 (cast at %s)",
    (at) => {
      const hunter = makeHunter([castBy(heal, at, hunterId, "Enthousiasme")]);
      expect(price(hunter)).toBe(12.5);
      expect(
        enemyDefensiveEvents(hunter, [hunter], combat).filter(
          (e) => e.spellId === wall,
        ),
      ).toEqual([
        expect.objectContaining({
          pct: 12.5,
          spellId: wall,
          noPressLogged: true,
        }),
      ]);
    },
  );

  it.each([9.999, 10, 10.001])(
    "a direct cast at %s takes priority by ID on a French client",
    (at) => {
      const hunter = makeHunter([
        castBy(heal, 10),
        castBy(wall, at, hunterId, "Survie du plus fort"),
      ]);
      expect(price(hunter)).toBe(25);
      expect(enemyDefensiveEvents(hunter, [hunter], combat)[0]).toMatchObject({
        pct: 25,
        pressSeconds: at,
      });
    },
  );

  it("an active Shell Cover wall retains its talent modifier", () => {
    const hunter = makeHunter([castBy(wall, 10)]);
    hunter.spec = "253";
    hunter.info.talents = [{ id1: 94967, id2: 117564, count: 1 }];
    expect(price(hunter)).toBe(33);
  });

  it.each([[2, 41], [3, 42], [51, 41], [78, 42], [79, 41]])(
    "prices a delayed %d ms success when the same hunter's self-heal is on row %d",
    (delayMs, healRow) => {
      const hunter = delayedHunter(delayMs, healRow);
      expect(price(hunter)).toBe(12.5);
    },
  );

  it("keeps direct-cast strength when a successful direct press competes in the same rows", () => {
    const hunter = delayedHunter(78, 42);
    const direct = castBy(wall, 9.998, hunterId, "Survie du plus fort");
    hunter.spellCastEvents.unshift({
      ...direct,
      logLine: { ...direct.logLine, lineIndex: 38 },
    });
    expect(price(hunter)).toBe(25);
  });

  it("does not match consecutive rows from a different press seconds later", () => {
    const hunter = delayedHunter(2_000, 42);
    hunter.healOut[0].logLine.timestamp = ms(12);
    expect(price(hunter)).toBe(25);
  });

  it("uses the aura row immediately before the heal when the same millisecond contains a restatement", () => {
    const hunter = delayedHunter(78);
    const aura = hunter.auraEvents[0];
    hunter.auraEvents.unshift({ ...aura, logLine: { ...aura.logLine, lineIndex: 30 } });
    expect(price(hunter)).toBe(12.5);
  });

  it("requires the observed talent, self-heal, and ordered success for a delayed pairing", () => {
    const noTalent = delayedHunter(9);
    noTalent.info.talents = [];
    const noLoadout = delayedHunter(9);
    noLoadout.info = {};
    const otherTarget = delayedHunter(9);
    otherTarget.healOut[0].destUnitId = "pet";
    const otherSource = delayedHunter(9);
    otherSource.healOut[0].srcUnitId = "other-hunter";
    const missingRow = delayedHunter(9);
    delete missingRow.auraEvents[0].logLine.lineIndex;
    for (const hunter of [
      noTalent, noLoadout, otherTarget, otherSource, missingRow,
      delayedHunter(9, 39, 41), delayedHunter(9, 41, 44),
    ]) {
      expect(price(hunter)).toBe(25);
    }
  });

  it.each([
    ["no cast", []],
    ["cast two milliseconds away", [castBy(heal, 10.002)]],
    ["a different hunter's heal", [castBy(heal, 10, "other-hunter")]],
    ["spell name alone", [castBy("116670", 10, hunterId, "Exhilaration")]],
    [
      "a failed heal",
      [
        {
          ...castBy(heal, 10),
          logLine: { event: LogEvent.SPELL_CAST_FAILED, timestamp: ms(10) },
        },
      ],
    ],
  ])("keeps the baseline for a short aura with %s", (_, casts) => {
    expect(price(makeHunter(casts))).toBe(25);
  });

  it("requires this application and keeps another hunter or a pet out of the pairing", () => {
    const hunter = makeHunter([castBy(heal, 10)]);
    expect(price(hunter, "other-hunter")).toBe(25);
    expect(price(hunter, hunterId, "pet")).toBe(25);
    expect(
      wallDoorPct(wall, {
        caster: hunter,
        carrierIsCaster: true,
        atMs: ms(10),
      }),
    ).toBe(25);
    expect(price({ ...hunter, auraEvents: [] })).toBe(25);
  });
});

// Pipeline T622 (GH #268 A2), user ruling R174 2026-12-08: Chi Cocoon, the
// absorb shield a Mistweaver's Invoke Chi-Ji / Yu'lon and the Enveloping
// Mists under them put up, has no cast of its own. On a teammate it is an
// external; on the monk its own rider shield.
describe("enemyDefensiveEvents — Chi Cocoon 是没有按键的护盾 (T622)", () => {
  const CHI_COCOON = "406220";
  const CHI_COCOON_ENV = "1260681";
  const absorbed = (id: string, dest: string, atS: number, amount: number) =>
    ({
      spellId: id,
      spellName: "Chi Cocoon",
      srcUnitId: "monk",
      srcUnitName: "monk",
      destUnitId: dest,
      destUnitName: dest,
      attackerId: "f1",
      absorbedAmount: amount,
      timestamp: ms(atS),
      logLine: {
        event: LogEvent.SPELL_ABSORBED,
        timestamp: ms(atS),
        parameters: [],
      },
    }) as any;

  it("在队友身上:一条外部护盾事件,带吸收量和「没有按键」", () => {
    for (const id of [CHI_COCOON, CHI_COCOON_ENV, "406139"])
      expect(RIDER_ABSORB_SAVE_AURAS.get(id)).toBe("Chi Cocoon");
    const monk = unit("monk", { spec: "270" });
    const mate = unit("e2", {
      auraEvents: [
        { ...applied(CHI_COCOON, "monk", "e2", 30), amount: 394_000 },
        { ...removed(CHI_COCOON, "monk", "e2", 34.5), amount: 0 },
      ],
      absorbsIn: [
        absorbed(CHI_COCOON, "e2", 31, 200_000),
        absorbed(CHI_COCOON, "e2", 34, 194_000),
      ],
    });
    const evs = enemyDefensiveEvents(monk, [monk, mate], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({
      kind: "external",
      effect: "absorb",
      spellId: CHI_COCOON,
      spellName: "Chi Cocoon",
      recipientId: "e2",
      casterId: "monk",
      absorbedAmount: 394_000,
      noPressLogged: true,
      atSeconds: 30,
    });
    expect(evs[0].observedSeconds).toBeCloseTo(4.5, 3);
    // the recipient's own events carry no copy of it
    expect(enemyDefensiveEvents(mate, [monk, mate], combat)).toEqual([]);
  });

  it("被偷走的 Chi Cocoon 不是武僧给的外部护盾(和自身护盾读法同一个偷取判断)", () => {
    const monk = unit("monk", { spec: "270" });
    const thief = unit("mage", {
      auraEvents: [
        { ...applied(CHI_COCOON, "monk", "mage", 30), amount: 394_000 },
        { ...removed(CHI_COCOON, "monk", "mage", 34.5), amount: 0 },
      ],
      absorbsIn: [absorbed(CHI_COCOON, "mage", 31, 200_000)],
      actionOut: [
        {
          srcUnitId: "mage",
          spellId: "30449",
          extraSpellId: CHI_COCOON,
          timestamp: ms(30),
          logLine: { event: LogEvent.SPELL_STOLEN, timestamp: ms(30) },
        },
      ],
    });
    expect(
      enemyDefensiveEvents(monk, [monk, thief], combat).filter(
        (e) => e.spellName === "Chi Cocoon",
      ),
    ).toEqual([]);
  });

  it("在武僧自己身上:自己的护盾,不是外部", () => {
    const monk = unit("monk", {
      spec: "270",
      auraEvents: [
        { ...applied(CHI_COCOON_ENV, "monk", "monk", 40), amount: 150_000 },
        { ...removed(CHI_COCOON_ENV, "monk", "monk", 43), amount: 0 },
      ],
      absorbsIn: [absorbed(CHI_COCOON_ENV, "monk", 41, 150_000)],
    });
    const evs = enemyDefensiveEvents(monk, [monk], combat);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({
      kind: "self-save",
      effect: "absorb",
      spellName: "Chi Cocoon",
      absorbedAmount: 150_000,
      noPressLogged: true,
    });
  });

  it("别的骑乘护盾(复仇之盾)在别人身上也只有施放者自己的那条", () => {
    const pal = unit("e1", {
      auraEvents: [
        applied("184662", "e1", "e1", 10),
        removed("184662", "e1", "e1", 12),
      ],
    });
    const mate = unit("e2");
    expect(
      enemyDefensiveEvents(pal, [pal, mate], combat).map((e) => e.kind),
    ).toEqual(["self-save"]);
  });
});

describe("riderShieldFolds — 同一武僧对同一单位连续的 Chi Cocoon 合并成一行 (T622)", () => {
  const cocoon = (
    atSeconds: number,
    recipientId: string | undefined,
    absorbedAmount?: number,
    spellName = "Chi Cocoon",
  ) =>
    ({
      kind: recipientId ? "external" : "self-save",
      effect: "absorb",
      noPressLogged: true,
      spellId: "1260681",
      spellName,
      atSeconds,
      // the raw aura end runs past the printed (round-cut) length
      auraToS: atSeconds + 12,
      observedSeconds: 10,
      ...(recipientId ? { recipientId } : {}),
      ...(absorbedAmount !== undefined ? { absorbedAmount } : {}),
    }) as never;
  const monk = { id: "monk" };

  it("前一个盾开始后 25 秒内开始的下一个盾进同一行,25 秒整也算,超过就另起", () => {
    const ev = [
      cocoon(10, "a", 100_000),
      cocoon(35, "a", 60_000),
      cocoon(60.5, "a", 5_000),
      cocoon(86, "a", 1_000),
    ];
    const { leaders, folded } = riderShieldFolds(monk, ev);
    // 10 → 35 (25 s) → 60.5 (25.5 s: a new chain) → 86 (25.5 s: another)
    expect([...leaders.keys()]).toEqual([ev[0]]);
    expect(leaders.get(ev[0]!)).toEqual({
      count: 2,
      absorbedAmount: 160_000,
      toSeconds: 45,
    });
    expect([...folded]).toEqual([ev[1]]);
  });

  it("链是一个接一个的:每个只和前一个比,整条可以很长", () => {
    const ev = [0, 20, 40, 60, 80].map((t) => cocoon(t, "a", 10_000));
    const { leaders, folded } = riderShieldFolds(monk, ev);
    expect(leaders.get(ev[0]!)).toEqual({
      count: 5,
      absorbedAmount: 50_000,
      toSeconds: 90,
    });
    expect(folded.size).toBe(4);
  });

  it("不同单位各算各的,武僧自己的也是单独一条链", () => {
    const ev = [
      cocoon(10, "a", 1),
      cocoon(11, "b", 2),
      cocoon(12, undefined, 3),
      cocoon(13, "a", 4),
      cocoon(14, undefined, 5),
    ];
    const { leaders, folded } = riderShieldFolds(monk, ev);
    expect([...leaders.keys()]).toEqual([ev[0], ev[2]]);
    expect(leaders.get(ev[0]!)!.count).toBe(2);
    expect(leaders.get(ev[2]!)!.count).toBe(2);
    // the lone shield on b keeps its own line
    expect(folded.has(ev[1]!)).toBe(false);
  });

  it("没有下限:再小的盾也算进去;日志没给吸收量时不写总量", () => {
    const small = [cocoon(10, "a", 300), cocoon(12, "a", 200)];
    expect(
      riderShieldFolds(monk, small).leaders.get(small[0]!)!.absorbedAmount,
    ).toBe(500);
    const none = [cocoon(10, "a"), cocoon(12, "a")];
    const fold = riderShieldFolds(monk, none).leaders.get(none[0]!)!;
    expect(fold.absorbedAmount).toBeUndefined();
    expect(riderShieldFoldNote(fold, 10)).toBe("absorb, 0:10–0:22");
  });

  it("合并行的结束读每个盾印出来的长度,不读原始光环结束 (codex T622-1 #4)", () => {
    const ev = [cocoon(64, "a", 1), cocoon(70, "a", 1)].map((d, i) => ({
      ...(d as object),
      // cut at a round end at 76: 12 s and 6 s printed
      observedSeconds: i === 0 ? 12 : 6,
      auraToS: 78,
    })) as never[];
    expect(riderShieldFolds(monk, ev).leaders.get(ev[0]!)!.toSeconds).toBe(76);
  });

  it("结束没记录的盾不进合并行,保留自己那行的 end not logged (codex T622-1 #5)", () => {
    const ev = [
      cocoon(10, "a", 1),
      cocoon(12, "a", 1),
      { ...(cocoon(30, "a", 1) as object), endNotLogged: true } as never,
    ];
    const { leaders, folded } = riderShieldFolds(monk, ev);
    expect(leaders.get(ev[0]!)).toMatchObject({ count: 2, toSeconds: 22 });
    expect(folded.has(ev[2]!)).toBe(false);
    expect(leaders.has(ev[2]!)).toBe(false);
  });

  it("合并后的小额吸收和单个盾一样写 <1k (codex T622-1 #9)", () => {
    const note = riderShieldFoldNote(
      { count: 2, absorbedAmount: 300, toSeconds: 22 },
      10,
    );
    expect(note).toBe("absorb <1k total, 0:10–0:22");
    expect(
      RIDER_SHIELD_FOLD_LINE_RE.test(`Chi Cocoon ×2 → 4(SPriest) (${note})`),
    ).toBe(true);
  });

  it("isRiderShieldExternal:队友身上没有按键的骑乘盾", () => {
    const ext = cocoon(10, "a", 1) as never;
    expect(isRiderShieldExternal(ext)).toBe(true);
    expect(isRiderShieldExternal(cocoon(10, undefined, 1) as never)).toBe(
      false,
    );
    expect(
      isRiderShieldExternal({
        ...(ext as object),
        spellId: "102342",
      } as never),
    ).toBe(false);
    expect(isFoldedRiderShieldId("1260681")).toBe(true);
    expect(isFoldedRiderShieldId("385787")).toBe(false);
  });

  it("只合并名单里的护盾,而且只合并没有按键的那种", () => {
    const other = [
      cocoon(10, "a", 1, "Holy Bulwark"),
      cocoon(12, "a", 1, "Holy Bulwark"),
    ];
    expect(riderShieldFolds(monk, other).leaders.size).toBe(0);
    const pressed = [cocoon(10, "a", 1), cocoon(12, "a", 1)].map((d) => ({
      ...(d as object),
      noPressLogged: undefined,
    })) as never[];
    expect(riderShieldFolds(monk, pressed).leaders.size).toBe(0);
    expect(RIDER_SHIELD_FOLD_GAP_S).toBe(25);
    expect([...RIDER_SHIELD_FOLD_NAMES]).toEqual(["Chi Cocoon"]);
  });

  it("合并行的写法,以及门规读区间用的那条正则", () => {
    const note = riderShieldFoldNote(
      { count: 7, absorbedAmount: 581_400, toSeconds: 186 },
      101,
    );
    expect(note).toBe("absorb 581k total, 1:41–3:06");
    const line = `1:41  [ENEMY DEF]   6(MMonk) (Mistweaver Monk): Chi Cocoon ×7 → 5(RPaladin) (${note}) [no press logged]`;
    expect(RIDER_SHIELD_FOLD_LINE_RE.exec(line)!.slice(1, 3)).toEqual([
      "1:41",
      "3:06",
    ]);
    // the monk's own: no arrow
    expect(
      RIDER_SHIELD_FOLD_LINE_RE.test(
        "2:18  [ENEMY DEF]   6(MMonk) (Mistweaver Monk): Chi Cocoon ×5 (absorb 473k total, 2:18–3:21) [no press logged]",
      ),
    ).toBe(true);
    // a lone shield's line is no fold
    expect(
      RIDER_SHIELD_FOLD_LINE_RE.test(
        "Chi Cocoon → 4(SPriest) (absorb 2k, 10.0s) [no press logged]",
      ),
    ).toBe(false);
  });
});
