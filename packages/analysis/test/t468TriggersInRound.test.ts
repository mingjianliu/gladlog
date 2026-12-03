/**
 * Pipeline T468 (GH #256 Cd2): the cooldown ledger reads the unit's own
 * cooldown triggers inside the round only, as it does its presses and its
 * teammates' triggers (`allyCooldownTriggersOf`). A Solo Shuffle round is
 * over at its deciding death, but the shuffle unit still logs rows after it;
 * a reset or reduction there moved the return of a press made before the
 * death (605 | 1215: 72 | 51 `[RES] cd:…(a–Ns)` low ends printed off one,
 * e.g. 00e9d7bd r2 2:06 `cd:Stormkeeper(24–33s)` for 27–33 s).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  auraConsumedTriggers,
  EVENT_COOLDOWN_REDUCTIONS,
} from "../src/data/talentScriptedCooldowns";
import {
  pressReadyAgainAtSeconds,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { SOLO_SHUFFLE_BRACKET } from "../src/utils/roundEnd";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const PID = "player-1";
const T0 = 1_000_000;
const CELESTIAL = "322507";
const BOB = "115399";

const monk = (casts: Array<[string, number]>) =>
  makeUnit(PID, {
    class: CombatUnitClass.Monk,
    spec: CombatUnitSpec.Monk_Brewmaster,
    reaction: CombatUnitReaction.Friendly,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: casts.map(([id, s]) =>
      makeSpellCastEvent(id, T0 + s * 1000, ""),
    ),
    auraEvents: [],
  } as any);
/** a Solo Shuffle round whose deciding death is a mate's at `deathS` */
const shuffleOf = (u: any, deathS: number) => {
  const mate = makeUnit("mate-1", {
    class: CombatUnitClass.Priest,
    spec: CombatUnitSpec.Priest_Discipline,
    reaction: CombatUnitReaction.Friendly,
    info: { talents: [], pvpTalents: [] },
    deathRecords: [{ timestamp: T0 + deathS * 1000 }],
  } as any);
  return {
    startTime: T0,
    endTime: T0 + 300_000,
    startInfo: { bracket: SOLO_SHUFFLE_BRACKET },
    units: { [PID]: u, [mate.id]: mate },
  } as unknown as AtomicArenaCombat;
};
const threesOf = (u: any, endS: number) =>
  ({
    startTime: T0,
    endTime: T0 + endS * 1000,
    units: { [PID]: u },
  }) as unknown as AtomicArenaCombat;

describe("T468 Cd2 — 回合结束之后的触发不改回合内按键的冷却", () => {
  it("单排:决定性死亡在 20 s,21 s 的玄牛酒不重置 10 s 按的天神酒", () => {
    const u = monk([
      [CELESTIAL, 10],
      [BOB, 21],
    ]);
    const entry = unitCooldownEntry(u, shuffleOf(u, 20), CELESTIAL)!;
    const cd = entry.cooldownSeconds;
    expect(cd).toBeGreaterThan(11);
    expect(pressReadyAgainAtSeconds(entry, 10)).toBeCloseTo(10 + cd, 6);
  });

  it("单排:死亡前的玄牛酒照旧重置", () => {
    const u = monk([
      [CELESTIAL, 10],
      [BOB, 15],
    ]);
    const entry = unitCooldownEntry(u, shuffleOf(u, 20), CELESTIAL)!;
    expect(pressReadyAgainAtSeconds(entry, 10)).toBeCloseTo(15, 6);
  });

  it("3v3:比赛结束(endTime)之后的触发同样不算", () => {
    const u = monk([
      [CELESTIAL, 10],
      [BOB, 21],
    ]);
    const entry = unitCooldownEntry(u, threesOf(u, 20), CELESTIAL)!;
    expect(pressReadyAgainAtSeconds(entry, 10)).toBeCloseTo(
      10 + entry.cooldownSeconds,
      6,
    );
  });

  it("消耗型触发按它的施法算回合(codex -1 #1:41243fd2 1:43,斩杀在死亡前、猝死移除在死亡后 20 ms)", () => {
    const ev = (event: string, spellId: string, atMs: number) => ({
      spellId,
      logLine: { event, timestamp: T0 + atMs },
    });
    const u = {
      spellCastEvents: [ev("SPELL_CAST_SUCCESS", "163201", 103_295)],
      auraEvents: [
        ev("SPELL_AURA_APPLIED", "445584", 100_000),
        ev("SPELL_AURA_APPLIED", "52437", 101_000),
        ev("SPELL_AURA_REMOVED", "52437", 103_326),
      ],
    } as never;
    const [g] = auraConsumedTriggers(u, EVENT_COOLDOWN_REDUCTIONS["444780"]!);
    expect(g!.atMs - T0).toBe(103_326);
    expect(g!.earnedAtMs! - T0).toBe(103_295);
  });
});
