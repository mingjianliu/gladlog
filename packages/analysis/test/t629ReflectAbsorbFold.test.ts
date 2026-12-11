/**
 * Pipeline T629 (GH #268 I1 = #225 §E 7, user ruling R183): the part of a
 * reflected return a shield ate is logged under the reflected spell's id,
 * the reflector as the attacker. It folds into the reflector's return entry
 * (`— Nether Ward` / `— Spell Reflection`), never an attack of the
 * reflector's under the reflected spell's name (c8f3c912: Nether Ward →
 * Pyroblast).
 */
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  emitEnemyDeathEntries,
  emitFriendlyDeathEntries,
} from "../src/context/matchTimelineSections";
import {
  reflectedReturnAbsorbOwnIds,
  reflectorOwnIdAt,
} from "../src/context/spellOutcomeLines";
import { getTopDamageSourcesInWindow } from "../src/context/timelineHelpers";
import { ensureAnalysisData } from "../src/data/ensure";

const T0 = 1_000_000;
const HOSTILE_PLAYER = 0x548;
const PYRO = "11366";
const WARD = "212295";

const reflectRow = (ms: number) => ({
  missType: "REFLECT",
  spellId: PYRO,
  spellName: "Pyroblast",
  srcUnitId: "Player-V",
  destUnitId: "Player-W",
  logLine: { event: LogEvent.SPELL_MISSED, timestamp: ms },
});
const wardHit = (amount: number) => ({
  logLine: { timestamp: T0 + 5_010 },
  effectiveAmount: -amount,
  srcUnitId: "Player-W",
  srcUnitName: "Lock-Illidan-US",
  srcUnitFlags: HOSTILE_PLAYER,
  spellId: WARD,
  spellName: "Nether Ward",
});
const pyroAbsorb = (amount: number) => ({
  timestamp: T0 + 5_010,
  absorbedAmount: amount,
  attackerId: "Player-W",
  attackSpellId: PYRO,
  attackSpellName: "Pyroblast",
  srcUnitFlags: HOSTILE_PLAYER,
  logLine: {
    timestamp: T0 + 5_010,
    parameters: ["Player-W", "Lock-Illidan-US"],
  },
});
const victim = (
  missesOut: unknown[],
  over: {
    absorbsIn?: unknown[];
    damageIn?: unknown[];
    auraEvents?: unknown[];
  } = {},
) =>
  ({
    id: "Player-V",
    name: "Victim",
    reaction: CombatUnitReaction.Friendly,
    damageIn: [wardHit(40_000)],
    absorbsIn: [pyroAbsorb(30_000)],
    auraEvents: [],
    spellCastEvents: [],
    damageOut: [],
    missesOut,
    ...over,
  }) as never;
const warlock = (
  over: { spellCastEvents?: unknown[]; auraEvents?: unknown[] } = {},
) =>
  ({
    id: "Player-W",
    name: "Lock-Illidan-US",
    reaction: CombatUnitReaction.Hostile,
    damageIn: [],
    absorbsIn: [],
    auraEvents: [],
    spellCastEvents: [],
    damageOut: [],
    missesOut: [],
    ...over,
  }) as never;
const top = (unit: never, units: never[] = [unit, warlock()]) =>
  getTopDamageSourcesInWindow(
    unit,
    T0 + 10_000,
    10_000,
    3,
    new Map(),
    new Map([["Lock-Illidan-US", 5]]),
    undefined,
    new Map([["Player-W", "Lock-Illidan-US"]]),
    undefined,
    undefined,
    reflectedReturnAbsorbOwnIds(units, T0),
  );

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T629: the absorbed part of a reflected return", () => {
  it("joins the reflector's Nether Ward entry (c8f3c912)", () => {
    const out = top(victim([reflectRow(T0 + 5_000)]));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(
      /^5 — Nether Ward( \[[^\]]+\])? \(70k; 30k of it absorbed\)$/,
    );
  });

  it("with no REFLECT row of the spell on the attacker in reach, it stays its own attack", () => {
    for (const misses of [[], [reflectRow(T0 + 1_000)]]) {
      const out = top(victim(misses));
      expect(out.some((l) => /^5 — Pyroblast\b/.test(l))).toBe(true);
    }
  });

  it("a reflected copy's absorbed tick stays the spell's, as its landed ticks do (codex 85-tk-L2-T629-1 #4)", () => {
    const copy = (ev: LogEvent, ms: number) => ({
      spellId: PYRO,
      srcUnitId: "Player-W",
      destUnitId: "Player-V",
      logLine: { event: ev, timestamp: ms },
    });
    const v = victim([reflectRow(T0 + 5_000)], {
      auraEvents: [
        copy(LogEvent.SPELL_AURA_APPLIED, T0 + 5_005),
        copy(LogEvent.SPELL_AURA_REMOVED, T0 + 9_000),
      ],
    });
    expect(top(v).some((l) => /^5 — Pyroblast\b/.test(l))).toBe(true);
  });

  it("the reflector's own cast of the spell does not veto the allocator's return (codex 85-tk-L2-T629-1 #2)", () => {
    const v = victim([reflectRow(T0 + 5_000)]);
    const w = warlock({
      spellCastEvents: [
        {
          spellId: PYRO,
          srcUnitId: "Player-W",
          destUnitId: "Player-X",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: T0 + 4_000,
          },
        },
      ],
    });
    const out = top(v, [v, w]);
    expect(out[0]).toMatch(
      /^5 — Nether Ward( \[[^\]]+\])? \(70k; 30k of it absorbed\)$/,
    );
  });

  it("the absorbed part keeps its own school in the return's entry (codex 85-tk-L2-T629-1 #5)", () => {
    const fireAbsorb = { ...pyroAbsorb(30_000), attackSpellSchool: 4 };
    const chaosWard = { ...wardHit(40_000), spellSchoolId: "0x7c" };
    const v = victim([reflectRow(T0 + 5_000)], {
      damageIn: [chaosWard],
      absorbsIn: [fireAbsorb],
    });
    const line = top(v)[0]!;
    expect(line).toMatch(/^5 — Nether Ward/);
    expect(line).toMatch(/Fire/);
  });

  it("a fully absorbed Spell Reflection return: the reflector's aura names the id", () => {
    const a = { ...pyroAbsorb(30_000) };
    const caster = {
      id: "Player-V",
      missesOut: [reflectRow(T0 + 5_000)],
      damageIn: [],
      absorbsIn: [a],
    } as never;
    expect(reflectorOwnIdAt(caster, "Player-W", a.timestamp)).toBeUndefined();
    expect(
      reflectorOwnIdAt(caster, "Player-W", a.timestamp, {
        auraEvents: [
          {
            spellId: "23920",
            logLine: {
              event: LogEvent.SPELL_AURA_APPLIED,
              timestamp: T0 + 4_500,
            },
          },
          {
            spellId: "23920",
            logLine: {
              event: LogEvent.SPELL_AURA_REMOVED,
              timestamp: T0 + 5_000,
            },
          },
        ] as never,
      }),
    ).toBe("23920");
  });
});

describe("T629: the [DEATH] recaps fold it as the spike does (codex 85-tk-L2-T629-1b #1)", () => {
  const recap = (side: "friendly" | "enemy") => {
    const v = victim([reflectRow(T0 + 5_000)]);
    const w = warlock();
    const lines: string[] = [];
    const common = {
      unitsByName: new Map([
        ["Victim", v],
        ["Lock-Illidan-US", w],
      ]),
      matchStartMs: T0,
      playerIdMap: new Map(),
      enemyIdMap: new Map([["Lock-Illidan-US", 5]]),
      unitNames: new Map([["Player-W", "Lock-Illidan-US"]]),
      requestSnapshotPlaceholder: () => "SNAPSHOT" as never,
      reflectedAbsorbOwnIds: reflectedReturnAbsorbOwnIds([v, w], T0),
      addEntry: (_t: number, ...ls: unknown[]) => {
        for (const l of ls) if (typeof l === "string") lines.push(l);
      },
    };
    const death = { spec: "Fire Mage", name: "Victim", atSeconds: 10 };
    if (side === "friendly")
      emitFriendlyDeathEntries<never>({
        ...common,
        friendlyDeaths: [death],
        ccTrinketSummaries: [],
        owner: v,
        ownerCDs: [],
        teammateCDs: [],
        pid: (n) => n,
      });
    else
      emitEnemyDeathEntries<never>({
        ...common,
        enemyDeaths: [death],
        enemyPid: (n) => n,
      });
    return lines.find((l) => l.includes("Top damage in final"));
  };

  for (const side of ["friendly", "enemy"] as const)
    it(`${side} death: one Nether Ward entry carrying the absorbed Pyroblast`, () => {
      const line = recap(side);
      expect(line).toMatch(
        /5 — Nether Ward( \[[^\]]+\])? \(70k; 30k of it absorbed\)/,
      );
      expect(line).not.toMatch(/Pyroblast/);
    });
});
