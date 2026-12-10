/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T553 (GH #268 F4, db0c41fc D5): a burst window's per-friendly low
 * skips the seconds the unit's `[STATE]` tick prints `ghost` — Spirit of
 * Redemption keeps the HP fields frozen, and a priest's 21 % ghost read as the
 * window's lowest was picked as the pressured friendly over a Feral at 31 %.
 */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { burstWindowDecisionPoints } from "../src/analysis/burstWindowDecisionPoints";
import { ensureAnalysisData } from "../src/data/ensure";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const S = (sec: number) => T0 + sec * 1000;
const SOR = "215769";
const hp = (tSec: number, cur: number, actorId: string) => ({
  timestamp: S(tSec),
  logLine: { timestamp: S(tSec) },
  advancedActorId: actorId,
  advancedActorCurrentHp: cur,
  advancedActorMaxHp: 100,
  advancedActorPositionX: 0,
  advancedActorPositionY: 0,
});
const dmg = (tSec: number, amount: number, src: string) => ({
  timestamp: S(tSec),
  srcUnitId: src,
  amount: -amount,
  effectiveAmount: -amount,
  logLine: { timestamp: S(tSec) },
});
const aura = (event: LogEvent, sec: number, id: string) => ({
  logLine: { event, timestamp: S(sec), parameters: [] },
  timestamp: S(sec),
  spellId: SOR,
  spellName: "Spirit of Redemption",
  srcUnitId: id,
  srcUnitName: id,
  destUnitId: id,
  destUnitName: id,
});
const unit = (over: Record<string, unknown>): any => ({
  class: CombatUnitClass.Druid,
  spec: CombatUnitSpec.Druid_Feral,
  advancedActions: [],
  damageIn: [],
  healIn: [],
  healOut: [],
  spellCastEvents: [],
  auraEvents: [],
  actionIn: [],
  deathRecords: [],
  type: CombatUnitType.Player,
  ...over,
});

function pick(
  withForm: boolean,
  opts: { formFrom?: number; formTo?: number; diesAt?: number } = {},
) {
  // the Feral: 100 → 60 % over the burst
  const feral = unit({
    id: "F1",
    name: "Feral-R",
    reaction: CombatUnitReaction.Friendly,
    info: { teamId: "0", specId: "103" },
    advancedActions: Array.from({ length: 41 }, (_, s) =>
      hp(s, s >= 10 && s <= 20 ? 100 - (s - 10) * 5 : 100, "F1"),
    ),
    damageIn: Array.from({ length: 10 }, (_, i) => dmg(10 + i, 5, "E1")),
  });
  // the priest: hit to 70 % at 11, then 21 % from 12 to 19 — the form's
  // frozen fields (11.5 to 19.9) when `withForm`, real HP otherwise
  const priest = unit({
    id: "P2",
    name: "Priest-R",
    class: CombatUnitClass.Priest,
    spec: CombatUnitSpec.Priest_Holy,
    reaction: CombatUnitReaction.Friendly,
    info: { teamId: "0", specId: "257" },
    advancedActions: Array.from({ length: 41 }, (_, s) =>
      hp(s, s < 10 ? 100 : s <= 11 ? 70 : s <= 19 ? 21 : 70, "P2"),
    ),
    auraEvents: withForm
      ? [
          aura(LogEvent.SPELL_AURA_APPLIED, opts.formFrom ?? 11.5, "P2"),
          aura(LogEvent.SPELL_AURA_REMOVED, opts.formTo ?? 19.9, "P2"),
        ]
      : [],
    damageIn: [dmg(10, 20, "E1"), dmg(11, 10, "E1")],
  });
  const opener = unit({
    id: "E1",
    name: "Opener-R",
    reaction: CombatUnitReaction.Hostile,
    info: { teamId: "1", specId: "260" },
    deathRecords:
      opts.diesAt === undefined ? [] : [{ timestamp: S(opts.diesAt) }],
    spellCastEvents: [
      {
        spellId: "13750",
        spellName: "13750",
        timestamp: S(10),
        logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: S(10) },
      },
    ],
  });
  const [p] = burstWindowDecisionPoints({
    startTime: T0,
    endTime: S(240),
    units: { F1: feral, P2: priest, E1: opener },
    startInfo: {
      bracket: opts.diesAt === undefined ? "3v3" : "Rated Solo Shuffle",
    },
  } as any);
  return p!;
}

describe("T553 — a ghost second is no burst-window low", () => {
  it("the Feral is the pressured friendly, not the priest's frozen ghost", () => {
    const p = pick(true);
    expect(p.pressured?.name).toBe("Feral-R");
    const priest = p.friendlyOutcomes.find((o) => o.unitId === "P2")!;
    expect(priest.minHpPct).toBe(70);
    expect(priest.troughHpPct).toBe(70);
  });

  it("control: the same 21 % with no form is HP, and the priest is picked", () => {
    const p = pick(false);
    expect(p.pressured?.name).toBe("Priest-R");
  });

  it("no reading from a second past the round's end (codex -1 #1)", () => {
    // a Solo Shuffle round ended by a death at 14.5, the priest in form
    // from 9.5 to 15.9: no live second inside the round, so no reading —
    // not the 21 % of second 16 the window runs on to
    const p = pick(true, { formFrom: 9.5, formTo: 15.9, diesAt: 14.5 });
    const priest = p.friendlyOutcomes.find((o) => o.unitId === "P2")!;
    expect(priest.startHpSec ?? -1).toBeLessThanOrEqual(14);
    expect(priest.minHpSec ?? -1).toBeLessThanOrEqual(14);
  });
});
