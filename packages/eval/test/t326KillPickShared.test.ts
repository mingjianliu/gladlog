/* eslint-disable @typescript-eslint/no-explicit-any -- hand-built legacy units and rows */
/**
 * Pipeline T326: `fact2Scan` `killTargetInside` and scan5 `killFocusOverSpan`
 * read the kill pick, its sums and its span end from `killAttempts` itself
 * (`killPickOf`, `killTeamDamageOver`, `killCreditEndMs`) instead of a copy.
 * The producer and the gate are run on one round: the gate accepts the
 * target the producer printed and rejects the other enemy.
 */
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { sentSharePct } from "@gladlog/analysis/src/utils/incomingPressure";
import {
  extractKillAttempts,
  killCreditEndMs,
  killPickOf,
  killTeamDamageOver,
} from "@gladlog/analysis/src/utils/killAttempts";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAdvancedAction,
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { insideBracketKillTop, killTargetReading } from "../scripts/fact2Scan";

const T0 = 1_000_000;
const ms = (s: number) => T0 + s * 1000;
const TIME_DILATION = "357170";
const RECK = "1719";

const hp = (untilS = 120) =>
  Array.from({ length: untilS + 1 }, (_, s) =>
    makeAdvancedAction(ms(s), 0, 0, 100, 100),
  );
const hit = (dest: string, s: number, amount: number) => ({
  ...makeDamageEvent(ms(s), amount, dest),
  srcUnitId: "e1",
  srcUnitName: "War",
});
const held = (dest: string, s: number, amount: number) => ({
  spellId: TIME_DILATION,
  spellName: "Time Dilation",
  srcUnitId: "e1",
  destUnitId: dest,
  timestamp: ms(s),
  effectiveAmount: amount,
  logLine: { event: LogEvent.SPELL_ABSORBED, timestamp: ms(s), parameters: [] },
});

/** A warrior's Recklessness at 30 s; `rows` is what it then sent into the
 * two mates f2 (MateA) and f3 (MateB). */
function round(rows: unknown[]) {
  const mate = (id: string, name: string) =>
    makeUnit(id, {
      name,
      class: CombatUnitClass.Mage,
      spec: CombatUnitSpec.Mage_Frost,
      reaction: CombatUnitReaction.Friendly,
      info: {},
      advancedActions: hp(),
    });
  const owner = mate("player-1", "Owner");
  const a = mate("f2", "MateA");
  const b = mate("f3", "MateB");
  const war = makeUnit("e1", {
    name: "War",
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Arms,
    reaction: CombatUnitReaction.Hostile,
    info: {},
    advancedActions: hp(),
    spellCastEvents: [
      makeSpellCastEvent(
        RECK,
        ms(30),
        "e1",
        "War",
        "e1",
        "War",
        0,
        "Recklessness",
      ),
    ],
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        RECK,
        ms(30),
        "e1",
        "e1",
        "BUFF",
      ),
    ],
    damageOut: rows as never,
  });
  const units: Record<string, unknown> = {};
  for (const u of [owner, a, b, war]) units[u.id] = u;
  const combat = {
    startTime: T0,
    endTime: ms(120),
    startInfo: { bracket: "3v3" },
    units,
  };
  const attackers = [war];
  const targets = [owner, a, b];
  const attempts = extractKillAttempts(attackers, targets, combat as never);
  /** the gate over the bracket the line prints: floored seconds, end + 1 s */
  const gateWrong = (
    k: { fromSeconds: number; toSeconds: number },
    targetId: string,
  ) =>
    killTargetReading(
      attackers,
      Object.values(units) as any[],
      CombatUnitReaction.Hostile,
      ms(Math.floor(k.fromSeconds)),
      ms(Math.floor(k.toSeconds) + 1),
      targetId,
    ).wrong;
  return { combat, attackers, targets, attempts, gateWrong, units };
}

describe("T326 — the kill-attempt gates read the producer's own pick", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("a plain leader: the producer's target passes the gate, the other enemy does not", () => {
    const r = round([hit("f2", 32, 60_000), hit("f3", 34, 35_000)]);
    expect(r.attempts.map((k) => k.targetName)).toEqual(["MateA"]);
    const k = r.attempts[0]!;
    expect(r.gateWrong(k, "f2")).toBe(false);
    expect(r.gateWrong(k, "f3")).toBe(true);
  });

  it("a sent leader a deferral shield holds under the taken floor: both read the enemy that clears it", () => {
    // MateA: 20k taken + 40k held by Time Dilation (60k sent); MateB took 35k
    const r = round([
      hit("f2", 32, 20_000),
      held("f2", 33, 40_000),
      hit("f3", 34, 35_000),
    ]);
    expect(r.attempts.map((k) => k.targetName)).toEqual(["MateB"]);
    const k = r.attempts[0]!;
    expect(r.gateWrong(k, "f3")).toBe(false);
    expect(r.gateWrong(k, "f2")).toBe(true);
  });

  it("the gate's top is killPickOf's first inside-the-bracket candidate over the producer's sums", () => {
    const r = round([
      hit("f2", 32, 20_000),
      held("f2", 33, 40_000),
      hit("f3", 34, 35_000),
    ]);
    const ids = new Set(r.targets.map((u) => u.id));
    const sums = killTeamDamageOver(r.attackers, ids, ms(30), ms(43) - 1);
    const pick = killPickOf(sums, sums);
    expect(pick.primaryId).toBeNull();
    expect(pick.fallbackIds[0]).toBe("f3");
    expect(
      insideBracketKillTop(
        r.attackers,
        Object.values(r.units) as any[],
        CombatUnitReaction.Hostile,
        ms(30),
        ms(43),
      ).top?.[0],
    ).toBe(pick.insideClearing[0]);
  });

  it("the printed focus is the share of killTeamDamageOver's sums up to killCreditEndMs", () => {
    const r = round([hit("f2", 32, 60_000), hit("f3", 34, 35_000)]);
    const k = r.attempts[0]!;
    const ids = new Set(r.targets.map((u) => u.id));
    const sums = killTeamDamageOver(
      r.attackers,
      ids,
      ms(k.fromSeconds),
      killCreditEndMs(r.combat as never, T0, k.toSeconds),
    );
    expect(k.teamOnTargetPct).toBe(
      Math.round(sentSharePct(sums.byEnemy.get("f2") ?? 0, sums.total)),
    );
  });
});
