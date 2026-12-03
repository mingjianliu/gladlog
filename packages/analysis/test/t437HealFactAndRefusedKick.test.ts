/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T437 (GH #225 A5 / A7, user rulings 2026-12-01, GH #239).
 * A7: an owner's enemy pressing Impending Victory prints
 * `[ENEMY DEF] … Impending Victory (heal Nk)`, N what its own heal row
 * (202166, logged ~1 ms before the cast row) healed — a fact only.
 * A5: a kick the log refused (REFLECT / IMMUNE) is no baited kick.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { emitEnemyDefEntries } from "../src/context/timelineSections/enemyDef";
import { ensureAnalysisData } from "../src/data/ensure";
import { hpAtPress } from "../src/utils/cooldowns";
import {
  enemyDefensiveEvents,
  enemyDefHealLabel,
  healFactAmount,
  healFactCutRow,
  ownSaveSpanS,
  selfSaveCasts,
} from "../src/utils/enemyDefensives";
import { kickRefusedByLog } from "../src/utils/kickAudit";

const MATCH_START = Date.UTC(2026, 9, 10);
const ms = (s: number): number => MATCH_START + Math.round(s * 1000);
const cast = (spellId: string, atS: number, destUnitId = "f1"): any => ({
  spellId,
  spellName: `S${spellId}`,
  srcUnitId: "e1",
  srcUnitName: "e1",
  destUnitId,
  destUnitName: destUnitId,
  timestamp: ms(atS),
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: ms(atS),
    parameters: [],
  },
});

function unit(id: string, over: Record<string, unknown> = {}): any {
  return {
    id,
    name: id,
    type: 1,
    spec: "253",
    reaction: 1,
    info: {},
    spellCastEvents: [],
    auraEvents: [],
    actionIn: [],
    absorbsIn: [],
    damageOut: [],
    damageIn: [],
    healIn: [],
    deathRecords: [],
    advancedActions: [],
    ...over,
  };
}
const IV = "202168";
const IV_HEAL = "202166";
const heal = (atS: number, effective: number, spellId = IV_HEAL): any => ({
  spellId,
  spellName: "Impending Victory",
  srcUnitId: "e1",
  destUnitId: "e1",
  amount: effective + 10_000,
  effectiveAmount: effective,
  logLine: { event: LogEvent.SPELL_HEAL, timestamp: ms(atS), parameters: [] },
});

function render(enemies: any[], matchEndSeconds = 120): string[] {
  const lines: string[] = [];
  emitEnemyDefEntries({
    matchStartMs: ms(0),
    matchEndSeconds,
    enemies,
    enemyPid: (n: string) => `E:${n}`,
    friends: [unit("f1")],
    roundBounds: undefined,
    pid: (n: string) => `F:${n}`,
    actorLabel: (n: string, side: "friendly" | "enemy") =>
      side === "friendly" ? `F:${n}` : `E:${n}`,
    addEntry: (_t: number, line: string) => lines.push(line),
    _allUnits: enemies,
  } as never);
  return lines;
}
/** the line from the ability's name on */
const body = (line: string): string => line.slice(line.indexOf("): ") + 3);

describe("T437 A7 — an enemy Impending Victory is a heal fact line", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("6cecabfa r1 0:43 shape: the heal row 1 ms before the cast prints `(heal 240k)`", () => {
    const warrior = unit("e1", {
      spec: "71",
      spellCastEvents: [cast(IV, 43.2, "e1")],
      healIn: [heal(43.199, 240_400)],
    });
    expect(healFactAmount(warrior, IV, ms(43.2))).toBe(240_400);
    const lines = render([warrior]);
    const iv = lines.filter((l) => l.includes("[ENEMY DEF]"));
    expect(iv).toHaveLength(1);
    expect(body(iv[0]!)).toMatch(/^Impending Victory \(heal 240k\)/);
  });

  it("the label: all overheal reads `heal 0k`, a heal under 500 `heal <1k`", () => {
    expect(enemyDefHealLabel(0)).toBe("heal 0k");
    expect(enemyDefHealLabel(400)).toBe("heal <1k");
    expect(enemyDefHealLabel(115_499)).toBe("heal 115k");
  });

  it("only its own heal rows near the press count: another press's heal, another spell's heal and another unit's heal do not", () => {
    const warrior = unit("e1", {
      spec: "71",
      spellCastEvents: [cast(IV, 10, "e1"), cast(IV, 20, "e1")],
      healIn: [
        heal(9.999, 100_000),
        heal(19.999, 50_000),
        heal(10.1, 70_000, "12345"),
        { ...heal(10.05, 30_000), srcUnitId: "f9" },
      ],
    });
    expect(healFactAmount(warrior, IV, ms(10))).toBe(100_000);
    expect(healFactAmount(warrior, IV, ms(20))).toBe(50_000);
    expect(healFactAmount(warrior, "1966", ms(10))).toBeUndefined();
  });

  it("a fact only: no span cut (ownSaveSpanS), no KILL ATTEMPTS self-save cast", () => {
    const warrior = unit("e1", {
      spec: "71",
      spellCastEvents: [cast(IV, 30, "e1")],
      healIn: [heal(29.999, 200_000)],
    });
    const combat = {
      startTime: ms(0),
      endTime: ms(120),
      units: { e1: warrior },
    } as any;
    const ev = enemyDefensiveEvents(warrior, [warrior], combat).filter(
      (d) => d.spellId === IV,
    );
    expect(ev).toHaveLength(1);
    expect(ev[0]!.healedAmount).toBe(200_000);
    expect(ownSaveSpanS(ev[0]!, false)).toBeUndefined();
    expect(
      selfSaveCasts(warrior, ms(0)).some((c: any) => c.spellId === IV),
    ).toBe(false);
  });
});

describe("T437 A5 — a kick the log refused is not baited", () => {
  it("REFLECT / IMMUNE refuse it; any other miss type or none does not", () => {
    const k = (missType?: string): any =>
      missType ? { kickMiss: { missType } } : {};
    expect(kickRefusedByLog(k("IMMUNE"))).toBe(true);
    expect(kickRefusedByLog(k("REFLECT"))).toBe(true);
    expect(kickRefusedByLog(k("MISS"))).toBe(false);
    expect(kickRefusedByLog(k())).toBe(false);
  });
});

describe("T437 review (codex 85-tk-L2-T437-1)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("#3: two presses close together never share a heal — each row goes to its nearest press", () => {
    const warrior = unit("e1", {
      spec: "71",
      spellCastEvents: [cast(IV, 10, "e1"), cast(IV, 10.8, "e1")],
      healIn: [heal(9.999, 200_000), heal(10.49, 80_000)],
    });
    expect(healFactAmount(warrior, IV, ms(10))).toBe(200_000);
    expect(healFactAmount(warrior, IV, ms(10.8))).toBe(80_000);
  });

  it("#2: the press HP is cut at the paired heal row, 59 ms before the cast row (bb890e12 0:46.940 shape)", () => {
    const sample = (atS: number, hp: number, lineIndex: number): any => ({
      advancedActorId: "e1",
      advancedActorCurrentHp: hp,
      advancedActorMaxHp: 1_000_000,
      logLine: { timestamp: ms(atS), lineIndex },
    });
    const h = heal(46.881, 9_095);
    h.logLine.lineIndex = 20;
    const warrior = unit("e1", {
      spec: "71",
      spellCastEvents: [cast(IV, 46.94, "e1")],
      healIn: [h],
      advancedActions: [
        sample(46.5, 990_000, 10),
        sample(46.881, 999_095, 21),
        sample(46.94, 999_095, 30),
      ],
    });
    const at = ms(46.94);
    const read = (ownHeal?: { timestamp: number; lineIndex?: number }) =>
      hpAtPress(warrior, at, {
        spellId: IV,
        srcUnitId: "e1",
        presser: warrior,
        ...(ownHeal ? { ownHeal } : {}),
      });
    // without the pairing the 59 ms lead is past the 50 ms one: the healed
    // reading
    expect(Math.round(read()!)).toBe(100);
    expect(healFactCutRow(warrior, IV, at)).toEqual({
      timestamp: ms(46.881),
      lineIndex: 20,
    });
    expect(Math.round(read(healFactCutRow(warrior, IV, at))!)).toBe(99);
    // and the line prints it
    const line = render([warrior]).find((l) => l.includes("Impending"))!;
    expect(line).toMatch(/\(at 99% HP\)/);
  });
});
