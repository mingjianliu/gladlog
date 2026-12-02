import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildMatchTimeline, BuildMatchTimelineParams } from "./matchTimeline";

/**
 * F170 regression anchor (2026-07-29): `[ENEMY HARD CAST]` used to read
 * `enemy.spellCastEvents` and filter for SPELL_CAST_START -- but the new L3
 * parser splits START out into a separate `castStartEvents`, leaving only
 * SUCCESS in `spellCastEvents`, so the filter always came up empty (measured:
 * 0 of 178 matches produced the line across a 60-match sample; investigation in
 * /tmp/f170-investigation.md).
 * These two tests lock down the post-fix field source: a whitelisted START
 * event produces the line only when it is in castStartEvents, and a SUCCESS
 * event sitting alone in spellCastEvents produces nothing.
 */

const CHAOS_BOLT_ID = "116858";

function mkUnit(
  id: string,
  name: string,
  reaction: CombatUnitReaction,
  spec: CombatUnitSpec,
  overrides: Partial<ICombatUnit> = {},
): ICombatUnit {
  return {
    id,
    name,
    ownerId: "",
    isWellFormed: true,
    type: CombatUnitType.Player,
    class: CombatUnitClass.Mage,
    spec,
    reaction,
    damageIn: [],
    damageOut: [],
    healIn: [],
    healOut: [],
    absorbsIn: [],
    absorbsOut: [],
    auraEvents: [],
    spellCastEvents: [],
    castStartEvents: [],
    petSpellCastEvents: [],
    actionIn: [],
    actionOut: [],
    deathRecords: [],
    advancedActions: [],
    ...overrides,
  };
}

const MATCH_START_MS = 0;
const MATCH_END_MS = 60_000;

function baseParams(
  owner: ICombatUnit,
  enemy: ICombatUnit,
): BuildMatchTimelineParams {
  return {
    owner,
    ownerSpec: "Priest_Discipline",
    ownerCDs: [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: [],
    dispelSummary: {
      allyCleanse: [],
      ourPurges: [],
      hostilePurges: [],
      missedCleanseWindows: [],
      lateCleanseWindows: [],
      ccEfficiency: [],
      missedPurgeWindows: [],
    },
    friendlyDeaths: [],
    enemyDeaths: [],
    pressureWindows: [],
    healingGaps: [],
    friends: [owner],
    enemies: [enemy],
    matchStartMs: MATCH_START_MS,
    matchEndMs: MATCH_END_MS,
    isHealer: true,
    criticalWindowSeconds: new Set<number>(),
  };
}

describe("F170 [ENEMY HARD CAST]", () => {
  it("白名单技能出现在 castStartEvents(START)时产出该行", () => {
    const owner = mkUnit(
      "o",
      "Healer-Area52",
      CombatUnitReaction.Friendly,
      CombatUnitSpec.Priest_Discipline,
      { class: CombatUnitClass.Priest },
    );
    const enemy = mkUnit(
      "e",
      "Emage-Area52",
      CombatUnitReaction.Hostile,
      CombatUnitSpec.Warlock_Destruction,
      {
        class: CombatUnitClass.Warlock,
        // 2026-09-26 (round 3 N10): a line needs the bar to have LANDED — the
        // same spell's SUCCESS ≥ 300 ms after the START (2.5 s here).
        spellCastEvents: [
          {
            spellId: CHAOS_BOLT_ID,
            spellName: "Chaos Bolt",
            timestamp: MATCH_START_MS + 7_500,
            srcUnitFlags: 0,
            destUnitFlags: 0,
            srcUnitId: "e",
            srcUnitName: "Emage-Area52",
            destUnitId: "o",
            destUnitName: "Healer-Area52",
            logLine: {
              event: LogEvent.SPELL_CAST_SUCCESS,
              timestamp: MATCH_START_MS + 7_500,
              parameters: [],
              lineIndex: 1,
            },
          },
        ],
        castStartEvents: [
          {
            spellId: CHAOS_BOLT_ID,
            spellName: "Chaos Bolt",
            timestamp: MATCH_START_MS + 5_000,
            srcUnitFlags: 0,
            destUnitFlags: 0,
            srcUnitId: "e",
            srcUnitName: "Emage-Area52",
            destUnitId: "o",
            destUnitName: "Healer-Area52",
            logLine: {
              event: LogEvent.SPELL_CAST_START,
              timestamp: MATCH_START_MS + 5_000,
              parameters: [],
              lineIndex: 0,
            },
          },
        ],
      },
    );

    // fact2: a completed bar with no row of it on the target went off — it
    // did not land (a Pyroblast into Phase Shift logged MISS, no damage)
    expect(buildMatchTimeline(baseParams(owner, enemy))).toContain(
      "(2.5s cast, went off)",
    );
    (enemy.missesOut as unknown[]) = [
      { spellId: CHAOS_BOLT_ID, destUnitId: "o", timestamp: MATCH_START_MS + 7_900, missType: "IMMUNE", logLine: { event: LogEvent.SPELL_MISSED, timestamp: MATCH_START_MS + 7_900 } },
    ];
    expect(buildMatchTimeline(baseParams(owner, enemy))).toContain(
      "(2.5s cast, went off, IMMUNE)",
    );
    (enemy.damageOut as unknown[]) = [
      { spellId: CHAOS_BOLT_ID, destUnitId: "o", logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: MATCH_START_MS + 7_900 } },
    ];
    const timeline = buildMatchTimeline(baseParams(owner, enemy));

    expect(timeline).toContain("[ENEMY HARD CAST]");
    expect(timeline).toContain("Chaos Bolt");
    expect(timeline).toContain("(2.5s cast, landed)");

    // pipeline T407 (GH #173.53, a9c2deb9 r6 1:23): a summon's same-named
    // spell (the Overfiend's Chaos Bolt 434589, merged into its owner's
    // damageOut) is not the bolt — with the bolt's own MISS the line reads
    // the MISS, not `landed`; and a shield that ate it whole (SPELL_MISSED
    // ABSORB, `landedHitRows`) is a landed bolt
    const ownHit = enemy.damageOut;
    (enemy.damageOut as unknown[]) = [
      { spellId: "434589", spellName: "Chaos Bolt", destUnitId: "o", logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: MATCH_START_MS + 8_278 } },
    ];
    (enemy.missesOut as unknown[]) = [
      { spellId: CHAOS_BOLT_ID, destUnitId: "o", timestamp: MATCH_START_MS + 9_128, missType: "MISS", logLine: { event: LogEvent.SPELL_MISSED, timestamp: MATCH_START_MS + 9_128 } },
    ];
    expect(buildMatchTimeline(baseParams(owner, enemy))).toContain("(2.5s cast, went off, MISS)");
    (enemy.missesOut as unknown[]) = [];
    expect(buildMatchTimeline(baseParams(owner, enemy))).toContain("(2.5s cast, went off)");
    (enemy.missesOut as unknown[]) = [
      { spellId: CHAOS_BOLT_ID, destUnitId: "o", timestamp: MATCH_START_MS + 7_900, missType: "ABSORB", logLine: { event: LogEvent.SPELL_MISSED, timestamp: MATCH_START_MS + 7_900 } },
    ];
    expect(buildMatchTimeline(baseParams(owner, enemy))).toContain("(2.5s cast, landed)");
    (enemy.damageOut as unknown[]) = ownHit as unknown[];

    // fact2: an instant of the same spell 1 ms after the bar flies behind
    // it: each hit goes to the earliest completion before it that has none
    // (throw order), so with two hits after both, the bar keeps one
    (enemy.missesOut as unknown[]) = [];
    (enemy.damageOut as unknown[]).push({
      spellId: CHAOS_BOLT_ID,
      destUnitId: "o",
      logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: MATCH_START_MS + 7_910 },
    });
    const instant = { ...(enemy.spellCastEvents[0] as object), timestamp: MATCH_START_MS + 7_501 } as never;
    (instant as { logLine: object }).logLine = {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: MATCH_START_MS + 7_501,
      parameters: [],
      lineIndex: 2,
    };
    enemy.spellCastEvents.push(instant);
    expect(buildMatchTimeline(baseParams(owner, enemy))).toContain(
      "(2.5s cast, landed)",
    );
    // …and with one hit only, it is the earlier throw's: one caster's bolts
    // at one target arrive in throw order (fact4 D21; until then the
    // "latest completion" rule gave it to the instant and the bar read
    // `went off`)
    (enemy.damageOut as unknown[]).pop();
    expect(buildMatchTimeline(baseParams(owner, enemy))).toContain(
      "(2.5s cast, landed)",
    );
    // fact4 D21 (3ab80597 r3 2:13): two bars done 2:15.221 / 2:16.467, hits
    // 2:16.513 / 2:18.132 — the first hit is the first bolt's, the second
    // the second's: both landed (the first read `went off`, its hit given to
    // the bolt done 46 ms before it)
    enemy.spellCastEvents.pop();
    const secondBar = {
      ...(enemy.spellCastEvents[0] as object),
      timestamp: MATCH_START_MS + 8_746,
    } as never;
    (secondBar as { logLine: object }).logLine = {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: MATCH_START_MS + 8_746,
      parameters: [],
      lineIndex: 4,
    };
    enemy.spellCastEvents.push(secondBar);
    enemy.castStartEvents!.push({
      ...(enemy.castStartEvents![0] as object),
      timestamp: MATCH_START_MS + 7_500,
      logLine: {
        event: LogEvent.SPELL_CAST_START,
        timestamp: MATCH_START_MS + 7_500,
        parameters: [],
        lineIndex: 3,
      },
    } as never);
    (enemy.damageOut as unknown[]) = [
      { spellId: CHAOS_BOLT_ID, destUnitId: "o", logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: MATCH_START_MS + 8_792 } },
      { spellId: CHAOS_BOLT_ID, destUnitId: "o", logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: MATCH_START_MS + 10_411 } },
    ];
    const twoBars = buildMatchTimeline(baseParams(owner, enemy));
    expect(twoBars).toContain("(2.5s cast, landed)");
    expect(twoBars).toContain("(1.2s cast, landed)");
    expect(twoBars).not.toContain("went off");
  });

  it("pipeline T407 (codex 86-tk-L8-T407-1 #2): same-ms result rows pair to throws in log order", () => {
    const owner = mkUnit("o", "Healer-Area52", CombatUnitReaction.Friendly, CombatUnitSpec.Priest_Discipline, { class: CombatUnitClass.Priest });
    const row = (event: string, ms: number, lineIndex: number) => ({
      spellId: CHAOS_BOLT_ID, spellName: "Chaos Bolt", timestamp: ms, srcUnitFlags: 0, destUnitFlags: 0,
      srcUnitId: "e", srcUnitName: "Emage-Area52", destUnitId: "o", destUnitName: "Healer-Area52",
      logLine: { event, timestamp: ms, parameters: [], lineIndex },
    });
    const enemy = mkUnit("e", "Emage-Area52", CombatUnitReaction.Hostile, CombatUnitSpec.Warlock_Destruction, {
      class: CombatUnitClass.Warlock,
      castStartEvents: [row(LogEvent.SPELL_CAST_START, 5_000, 0)] as never,
      // the bar at 7.500 s, an instant 1 ms behind it
      spellCastEvents: [row(LogEvent.SPELL_CAST_SUCCESS, 7_500, 1), row(LogEvent.SPELL_CAST_SUCCESS, 7_501, 2)] as never,
    });
    // at 7.900 s the log wrote the MISS first, the shield-eaten hit second
    (enemy.missesOut as unknown[]) = [
      { spellId: CHAOS_BOLT_ID, destUnitId: "o", timestamp: 7_900, missType: "ABSORB", logLine: { event: LogEvent.SPELL_MISSED, timestamp: 7_900, lineIndex: 4 } },
      { spellId: CHAOS_BOLT_ID, destUnitId: "o", timestamp: 7_900, missType: "MISS", logLine: { event: LogEvent.SPELL_MISSED, timestamp: 7_900, lineIndex: 3 } },
    ];
    expect(buildMatchTimeline(baseParams(owner, enemy))).toContain("(2.5s cast, went off, MISS)");
  });

  it("an instant (SUCCESS 20 ms after START) or an aborted bar (no SUCCESS) is not a hard cast", () => {
    const owner = mkUnit("o", "Healer-Area52", CombatUnitReaction.Friendly, CombatUnitSpec.Priest_Discipline, { class: CombatUnitClass.Priest });
    const mk = (startMs: number, successMs?: number) =>
      mkUnit("e", "Emage-Area52", CombatUnitReaction.Hostile, CombatUnitSpec.Warlock_Destruction, {
        class: CombatUnitClass.Warlock,
        spellCastEvents: successMs === undefined ? [] : [{
          spellId: CHAOS_BOLT_ID, spellName: "Chaos Bolt", timestamp: successMs, srcUnitFlags: 0, destUnitFlags: 0,
          srcUnitId: "e", srcUnitName: "Emage-Area52", destUnitId: "o", destUnitName: "Healer-Area52",
          logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: successMs, parameters: [], lineIndex: 1 },
        }],
        castStartEvents: [{
          spellId: CHAOS_BOLT_ID, spellName: "Chaos Bolt", timestamp: startMs, srcUnitFlags: 0, destUnitFlags: 0,
          srcUnitId: "e", srcUnitName: "Emage-Area52", destUnitId: "o", destUnitName: "Healer-Area52",
          logLine: { event: LogEvent.SPELL_CAST_START, timestamp: startMs, parameters: [], lineIndex: 0 },
        }],
      });
    expect(buildMatchTimeline(baseParams(owner, mk(MATCH_START_MS + 5_000, MATCH_START_MS + 5_020)))).not.toContain("[ENEMY HARD CAST]");
    expect(buildMatchTimeline(baseParams(owner, mk(MATCH_START_MS + 5_000)))).not.toContain("[ENEMY HARD CAST]");
  });

  it("an instant followed by a later SUCCESS-only instant, or an aborted bar followed by one 25 s later, is not a landed hard cast (codex)", () => {
    const owner = mkUnit("o", "Healer-Area52", CombatUnitReaction.Friendly, CombatUnitSpec.Priest_Discipline, { class: CombatUnitClass.Priest });
    const succ = (ms: number, i: number) => ({
      spellId: CHAOS_BOLT_ID, spellName: "Chaos Bolt", timestamp: ms, srcUnitFlags: 0, destUnitFlags: 0,
      srcUnitId: "e", srcUnitName: "Emage-Area52", destUnitId: "o", destUnitName: "Healer-Area52",
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms, parameters: [], lineIndex: i },
    });
    const start = (ms: number) => ({
      spellId: CHAOS_BOLT_ID, spellName: "Chaos Bolt", timestamp: ms, srcUnitFlags: 0, destUnitFlags: 0,
      srcUnitId: "e", srcUnitName: "Emage-Area52", destUnitId: "o", destUnitName: "Healer-Area52",
      logLine: { event: LogEvent.SPELL_CAST_START, timestamp: ms, parameters: [], lineIndex: 0 },
    });
    const mk = (starts: number[], succs: number[]) =>
      mkUnit("e", "Emage-Area52", CombatUnitReaction.Hostile, CombatUnitSpec.Warlock_Destruction, {
        class: CombatUnitClass.Warlock, spellCastEvents: succs.map(succ), castStartEvents: starts.map(start),
      });
    expect(buildMatchTimeline(baseParams(owner, mk([MATCH_START_MS + 5_000], [MATCH_START_MS + 5_020, MATCH_START_MS + 8_000])))).not.toContain("[ENEMY HARD CAST]");
    expect(buildMatchTimeline(baseParams(owner, mk([MATCH_START_MS + 5_000], [MATCH_START_MS + 30_000])))).not.toContain("[ENEMY HARD CAST]");
  });

  it("an abandoned bar followed by ANOTHER spell's bar and a later instant is not landed; back-to-back bars sharing a timestamp both render (codex)", () => {
    const owner = mkUnit("o", "Healer-Area52", CombatUnitReaction.Friendly, CombatUnitSpec.Priest_Discipline, { class: CombatUnitClass.Priest });
    const ev = (kind: "start" | "succ", spellId: string, ms: number, i: number) => ({
      spellId, spellName: spellId, timestamp: ms, srcUnitFlags: 0, destUnitFlags: 0,
      srcUnitId: "e", srcUnitName: "Emage-Area52", destUnitId: "o", destUnitName: "Healer-Area52",
      logLine: { event: kind === "start" ? LogEvent.SPELL_CAST_START : LogEvent.SPELL_CAST_SUCCESS, timestamp: ms, parameters: [], lineIndex: i },
    });
    const mk = (starts: ReturnType<typeof ev>[], succs: ReturnType<typeof ev>[]) =>
      mkUnit("e", "Emage-Area52", CombatUnitReaction.Hostile, CombatUnitSpec.Warlock_Destruction, {
        class: CombatUnitClass.Warlock, spellCastEvents: succs, castStartEvents: starts,
      });
    // abandoned Chaos Bolt at 5 s, a Fireball-like bar 6–7.5 s, Chaos Bolt instant at 8 s → no line
    const a = mk(
      [ev("start", CHAOS_BOLT_ID, MATCH_START_MS + 5_000, 1), ev("start", "133", MATCH_START_MS + 6_000, 2)],
      [ev("succ", "133", MATCH_START_MS + 7_500, 3), ev("succ", CHAOS_BOLT_ID, MATCH_START_MS + 8_000, 4)],
    );
    expect(buildMatchTimeline(baseParams(owner, a))).not.toContain("[ENEMY HARD CAST]");
    // START 5 / SUCCESS 7.5 / START 7.5 / SUCCESS 10 → two landed lines
    const b = mk(
      [ev("start", CHAOS_BOLT_ID, MATCH_START_MS + 5_000, 1), ev("start", CHAOS_BOLT_ID, MATCH_START_MS + 7_500, 3)],
      [ev("succ", CHAOS_BOLT_ID, MATCH_START_MS + 7_500, 2), ev("succ", CHAOS_BOLT_ID, MATCH_START_MS + 10_000, 4)],
    );
    const tl = buildMatchTimeline(baseParams(owner, b));
    expect(tl.split("\n").filter((l) => l.includes("[ENEMY HARD CAST]"))).toHaveLength(2);
  });

  it("an abandoned START followed by an instant START+SUCCESS at one ms does not steal that success (codex)", () => {
    const owner = mkUnit("o", "Healer-Area52", CombatUnitReaction.Friendly, CombatUnitSpec.Priest_Discipline, { class: CombatUnitClass.Priest });
    const ev = (kind: "start" | "succ", ms: number, i: number) => ({
      spellId: CHAOS_BOLT_ID, spellName: "Chaos Bolt", timestamp: ms, srcUnitFlags: 0, destUnitFlags: 0,
      srcUnitId: "e", srcUnitName: "Emage-Area52", destUnitId: "o", destUnitName: "Healer-Area52",
      logLine: { event: kind === "start" ? LogEvent.SPELL_CAST_START : LogEvent.SPELL_CAST_SUCCESS, timestamp: ms, parameters: [], lineIndex: i },
    });
    const enemy = mkUnit("e", "Emage-Area52", CombatUnitReaction.Hostile, CombatUnitSpec.Warlock_Destruction, {
      class: CombatUnitClass.Warlock,
      castStartEvents: [ev("start", MATCH_START_MS + 5_000, 1), ev("start", MATCH_START_MS + 8_000, 2)],
      spellCastEvents: [ev("succ", MATCH_START_MS + 8_000, 3)],
    });
    expect(buildMatchTimeline(baseParams(owner, enemy))).not.toContain("[ENEMY HARD CAST]");
  });

  it("同一法术只在 spellCastEvents(SUCCESS)里、没有 castStartEvents 时不产出", () => {
    const owner = mkUnit(
      "o",
      "Healer-Area52",
      CombatUnitReaction.Friendly,
      CombatUnitSpec.Priest_Discipline,
      { class: CombatUnitClass.Priest },
    );
    const enemy = mkUnit(
      "e",
      "Emage-Area52",
      CombatUnitReaction.Hostile,
      CombatUnitSpec.Warlock_Destruction,
      {
        class: CombatUnitClass.Warlock,
        castStartEvents: [],
        spellCastEvents: [
          {
            spellId: CHAOS_BOLT_ID,
            spellName: "Chaos Bolt",
            timestamp: MATCH_START_MS + 5_000,
            srcUnitFlags: 0,
            destUnitFlags: 0,
            srcUnitId: "e",
            srcUnitName: "Emage-Area52",
            destUnitId: "o",
            destUnitName: "Healer-Area52",
            logLine: {
              event: LogEvent.SPELL_CAST_SUCCESS,
              timestamp: MATCH_START_MS + 5_000,
              parameters: [],
              lineIndex: 0,
            },
          },
        ],
      },
    );

    const timeline = buildMatchTimeline(baseParams(owner, enemy));

    expect(timeline).not.toContain("[ENEMY HARD CAST]");
  });
});
