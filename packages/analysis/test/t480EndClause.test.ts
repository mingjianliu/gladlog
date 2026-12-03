/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * T480 (GH #258 A7): an `[ENEMY DEF]` self-save whose label prints no length
 * (spell reflect, dodge, a control removal …) still says how its aura ended —
 * but only where the log gives the cause (dispelled, stolen, ended at death,
 * used up) or the aura was still up when the round ended; never a bare
 * "removed early" (global2, 2026-12-03: the rule `lengthFreeEnd` applies to
 * a copy no press produced). e98d91d6 2:07: Greater Purge took Nether Ward
 * 1.8 s into its 3 s and the line said `(spell reflect)` alone.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { emitEnemyDefEntries } from "../src/context/timelineSections/enemyDef";
import { ensureAnalysisData } from "../src/data/ensure";
import { enemyDefensiveEvents } from "../src/utils/enemyDefensives";
import {
  labelLegendsWithoutCarrier,
  selfDefensiveLabelLegends,
  withoutEarlyClause,
} from "../src/utils/selfDefensiveMechanism";

const MATCH_START = Date.UTC(2026, 11, 3);
const ms = (s: number): number => MATCH_START + Math.round(s * 1000);
const NETHER_WARD = "212295"; // spell reflect, 3 s
const combat = { startTime: ms(0), endTime: ms(120) };

const row = (event: LogEvent, atS: number, extra: object = {}): any => ({
  spellId: NETHER_WARD,
  spellName: "Nether Ward",
  srcUnitId: "e1",
  srcUnitName: "e1",
  destUnitId: "e1",
  destUnitName: "e1",
  timestamp: ms(atS),
  logLine: { event, timestamp: ms(atS), parameters: [] },
  auraType: "BUFF",
  ...extra,
});
const took = (event: LogEvent, atS: number): any => ({
  logLine: { event, timestamp: ms(atS), parameters: [] },
  timestamp: ms(atS),
  spellId: "378773",
  spellName: "Greater Purge",
  srcUnitId: "f1",
  srcUnitName: "f1",
  destUnitId: "e1",
  extraSpellId: NETHER_WARD,
});

function warlock(removedAtS: number | null, actionIn: any[] = []): any {
  return {
    id: "e1",
    name: "e1",
    type: 1,
    spec: "265",
    reaction: 1,
    info: {},
    spellCastEvents: [row(LogEvent.SPELL_CAST_SUCCESS, 50)],
    auraEvents: [
      row(LogEvent.SPELL_AURA_APPLIED, 50),
      ...(removedAtS === null
        ? []
        : [row(LogEvent.SPELL_AURA_REMOVED, removedAtS)]),
    ],
    actionIn,
    damageOut: [],
    damageIn: [],
    healIn: [],
    deathRecords: [],
    advancedActions: [],
  };
}

function render(enemies: any[], matchEndSeconds = 120): string[] {
  const lines: string[] = [];
  emitEnemyDefEntries({
    matchStartMs: combat.startTime,
    matchEndSeconds,
    enemies,
    enemyPid: (n: string) => `E:${n}`,
    friends: [],
    roundBounds: undefined,
    pid: (n: string) => `F:${n}`,
    actorLabel: (n: string, side: "friendly" | "enemy") =>
      side === "friendly" ? `F:${n}` : `E:${n}`,
    addEntry: (_t: number, line: string) => lines.push(line),
    _allUnits: enemies,
  } as never);
  return lines;
}
const wardLine = (enemies: any[], end?: number) =>
  render(enemies, end).find((l) => l.includes("Nether Ward")) ?? "";

describe("T480: a length-free label's end clause", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("purged 1.8 s in: the line says who took it", () => {
    const wl = warlock(51.8, [took(LogEvent.SPELL_DISPEL, 51.8)]);
    const d = enemyDefensiveEvents(wl, [wl], combat).find(
      (e) => e.spellId === NETHER_WARD,
    )!;
    expect(d.removedEarly).toBe(true);
    expect(d.earlyEnd?.takenBy?.kind).toBe("dispelled");
    expect(wardLine([wl])).toContain(
      "(spell reflect — dispelled by F:f1's Greater Purge)",
    );
  });

  it("stolen: says so", () => {
    const wl = warlock(51.2, [took(LogEvent.SPELL_STOLEN, 51.2)]);
    expect(wardLine([wl])).toContain(
      "(spell reflect — stolen by F:f1's Greater Purge)",
    );
  });

  it("short with no cause in the log: no clause — not a bare 'removed early'", () => {
    const wl = warlock(51.0);
    const d = enemyDefensiveEvents(wl, [wl], combat).find(
      (e) => e.spellId === NETHER_WARD,
    )!;
    expect(d.removedEarly).toBe(false);
    const line = wardLine([wl]);
    expect(line).toContain("(spell reflect)");
    expect(line).not.toContain("removed early");
  });

  it("still up when the round ended: says so", () => {
    const wl = warlock(null);
    expect(wardLine([wl], 51)).toContain(
      "(spell reflect — still up when the round ended)",
    );
  });

  it("the legend reads the label without its clause", () => {
    expect(withoutEarlyClause("Alter Time (rewind — removed early)")).toBe(
      "Alter Time (rewind)",
    );
    expect(
      withoutEarlyClause(
        "Nether Ward (spell reflect — dispelled by 2(RShaman)'s Greater Purge) [ENEMY DEF]",
      ),
    ).toBe("Nether Ward (spell reflect) [ENEMY DEF]");
    const purged =
      "[ENEMY DEF] 0:51 E:e1 Nether Ward (spell reflect — dispelled by F:f1's Greater Purge)";
    const legends = selfDefensiveLabelLegends([purged]);
    expect(legends.length).toBeGreaterThan(0);
    expect(legends).toEqual(
      selfDefensiveLabelLegends([withoutEarlyClause(purged)]),
    );
    // the legend it printed has its carrier: the gate does not flag it
    expect(labelLegendsWithoutCarrier([purged, ...legends])).toEqual([]);
  });
});
