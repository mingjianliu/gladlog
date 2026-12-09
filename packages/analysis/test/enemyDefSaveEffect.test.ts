/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * FT-T07, user ruling D8 (2026-10-10, re-opening A25): the `[ENEMY DEF]` line
 * names Feign Death, Nature's Guardian, Cheat Death and Cauterize by what
 * they do — `(absorb Nk, Ts)`, `(heal proc)`, `(cheat-death proc)` — where it
 * used to print `(immune, …)`. The rest of the line is unchanged.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { emitEnemyDefEntries } from "../src/context/timelineSections/enemyDef";
import { ensureAnalysisData } from "../src/data/ensure";
import { procSaveLastsItsAura } from "../src/data/spellIdLists";
import {
  ENEMY_DEF_NO_PRESS_TAG,
  ENEMY_SAVE_EFFECT_BY_NAME,
  enemyDefensiveEvents,
  enemySaveEffectOfNote,
  ownSaveSpanS,
  selfSaveMechanismOfName,
} from "../src/utils/enemyDefensives";
import { statesSelfDefensiveLabel } from "../src/utils/selfDefensiveMechanism";

const MATCH_START = Date.UTC(2026, 9, 10);
const ms = (s: number): number => MATCH_START + Math.round(s * 1000);
const SURVIVAL_TACTICS = "202748"; // Feign Death's aura, 2 s
const DIVINE_SHIELD = "642";
const ULTIMATE_PENITENCE = "421453"; // cast id = the priest's own shield aura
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
const aura = (
  event: LogEvent,
  spellId: string,
  atS: number,
  amount?: number,
): any => ({
  spellId,
  spellName: `S${spellId}`,
  srcUnitId: "e1",
  srcUnitName: "e1",
  destUnitId: "e1",
  destUnitName: "e1",
  timestamp: ms(atS),
  logLine: { event, timestamp: ms(atS), parameters: [] },
  auraType: "BUFF",
  amount,
});
const applied = (id: string, atS: number, amount?: number) =>
  aura(LogEvent.SPELL_AURA_APPLIED, id, atS, amount);
const removed = (id: string, atS: number, amount?: number) =>
  aura(LogEvent.SPELL_AURA_REMOVED, id, atS, amount);
const absorbed = (
  atS: number,
  amount: number,
  spellId = SURVIVAL_TACTICS,
): any => ({
  spellId,
  spellName: `S${spellId}`,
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
const selfHeal = (spellId: string, atS: number): any => ({
  spellId,
  srcUnitId: "e1",
  destUnitId: "e1",
  effectiveAmount: 150_000,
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

describe("[ENEMY DEF] names an effect save by its effect (FT-T07, ruling D8)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("Feign Death: `(absorb Nk, Ts)` with what the log says the shield absorbed — 0e0663e6 0:21 read `(immune, 2.0s)`", () => {
    const hunter = unit("e1", {
      auraEvents: [
        applied(SURVIVAL_TACTICS, 21.3, 594_477),
        removed(SURVIVAL_TACTICS, 23.3, 530_795),
      ],
      absorbsIn: [absorbed(21.4, 3_002), absorbed(22.2, 60_680)],
    });
    const [line] = render([hunter]);
    expect(line.startsWith("0:21  [ENEMY DEF]   E:e1 (")).toBe(true);
    expect(body(line)).toBe("Feign Death (absorb 64k, 2.0s)");
    expect(line).not.toContain("immune");
  });

  it("no absorb line in the log for it → `(absorb, Ts)`: no figure, never a 0", () => {
    const hunter = unit("e1", {
      auraEvents: [
        applied(SURVIVAL_TACTICS, 21.3, 594_477),
        removed(SURVIVAL_TACTICS, 23.3, 594_477),
      ],
    });
    expect(body(render([hunter])[0])).toBe("Feign Death (absorb, 2.0s)");
    // a record with no absorb array at all reads the same
    const bare = unit("e1", {
      absorbsIn: undefined,
      auraEvents: [
        applied(SURVIVAL_TACTICS, 21.3),
        removed(SURVIVAL_TACTICS, 23.3),
      ],
    });
    expect(body(render([bare])[0])).toBe("Feign Death (absorb, 2.0s)");
  });

  it("an amount under 0.5k reads `<1k`, not `0k`", () => {
    const hunter = unit("e1", {
      auraEvents: [
        applied(SURVIVAL_TACTICS, 21.3, 594_477),
        removed(SURVIVAL_TACTICS, 23.3, 594_077),
      ],
      absorbsIn: [absorbed(22, 400)],
    });
    expect(body(render([hunter])[0])).toBe("Feign Death (absorb <1k, 2.0s)");
  });

  it("a shield eaten through says `— used up` once — the amount already leads the note", () => {
    const hunter = unit("e1", {
      auraEvents: [
        applied(SURVIVAL_TACTICS, 21.3, 90_000),
        removed(SURVIVAL_TACTICS, 21.9, 0),
      ],
      absorbsIn: [absorbed(21.5, 50_000), absorbed(21.9, 40_000)],
    });
    expect(body(render([hunter])[0])).toBe(
      "Feign Death (absorb 90k, 0.6s — used up)",
    );
  });

  it("eaten through inside its last second still says `— used up` (acceptance 7e2a3c95 #2)", () => {
    // 64a7a24d 0:47 Ice Barrier: REMOVED with 0 left 3.47 s into a 4 s aura —
    // under the 1 s slack the jitter rule used to call that a full run
    const hunter = unit("e1", {
      auraEvents: [
        applied(SURVIVAL_TACTICS, 21.3, 90_000),
        removed(SURVIVAL_TACTICS, 22.8, 0),
      ],
      absorbsIn: [absorbed(21.5, 50_000), absorbed(22.8, 40_000)],
    });
    expect(body(render([hunter])[0])).toBe(
      "Feign Death (absorb 90k, 1.5s — used up)",
    );
    // the same 1.5 s with absorb left over: no cause the log gives — no note
    const left = unit("e1", {
      auraEvents: [
        applied(SURVIVAL_TACTICS, 21.3, 90_000),
        removed(SURVIVAL_TACTICS, 22.8, 40_000),
      ],
      absorbsIn: [absorbed(21.5, 50_000)],
    });
    expect(body(render([left])[0])).toBe("Feign Death (absorb 50k, 1.5s)");
  });

  it("Nature's Guardian: `(heal proc)`; Cheat Death / Cauterize: `(cheat-death proc)` — a moment, no duration", () => {
    const sham = unit("e1", { healIn: [selfHeal("31616", 77)] });
    expect(body(render([sham])[0])).toBe("Nature's Guardian (heal proc)");
    const rogue = unit("e1", {
      auraEvents: [applied("45182", 40), removed("45182", 43)],
    });
    expect(body(render([rogue])[0])).toBe("Cheat Death (cheat-death proc)");
    const mage = unit("e1", {
      auraEvents: [applied("87023", 50), removed("87023", 56)],
    });
    expect(body(render([mage])[0])).toBe("Cauterize (cheat-death proc)");
  });

  it("a real immunity still reads `immune` with its duration", () => {
    const pal = unit("e1", {
      // the press (F15 C5: no press logged would be a copy)
      spellCastEvents: [cast(DIVINE_SHIELD, 50)],
      auraEvents: [applied(DIVINE_SHIELD, 50), removed(DIVINE_SHIELD, 58)],
    });
    expect(body(render([pal])[0])).toBe("Divine Shield (immune, 8.0s)");
  });

  it("Ultimate Penitence: the priest's shield, not `(self-save)` — f4eb8c87 2:01, pressed at 1,014,560 / 1,014,560 HP", () => {
    // raw (round 5): SUCCESS and APPLIED (835,679) at 16:54:35.864, REMOVED
    // (819,669) at 16:54:42.370; the cast's dest is the channel's target
    const priest = unit("e1", {
      spellCastEvents: [cast(ULTIMATE_PENITENCE, 121.3)],
      auraEvents: [
        applied(ULTIMATE_PENITENCE, 121.3, 835_679),
        removed(ULTIMATE_PENITENCE, 127.806, 819_669),
      ],
      absorbsIn: [absorbed(123, 16_010, ULTIMATE_PENITENCE)],
    });
    const lines = render([priest], 300);
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith("2:01  [ENEMY DEF]   E:e1 (")).toBe(true);
    expect(body(lines[0])).toBe("Ultimate Penitence (absorb 16k, 6.5s)");
    expect(lines[0]).not.toContain("self-save");
  });

  it("Ultimate Penitence cut short (the channel stopped) says so, and one eaten through says `— used up`", () => {
    const stopped = unit("e1", {
      spellCastEvents: [cast(ULTIMATE_PENITENCE, 30)],
      auraEvents: [
        applied(ULTIMATE_PENITENCE, 30, 600_000),
        removed(ULTIMATE_PENITENCE, 32.1, 600_000),
      ],
    });
    expect(body(render([stopped])[0])).toBe(
      "Ultimate Penitence (absorb, 2.1s — removed early)",
    );
    const eaten = unit("e1", {
      spellCastEvents: [cast(ULTIMATE_PENITENCE, 30)],
      auraEvents: [
        applied(ULTIMATE_PENITENCE, 30, 600_000),
        removed(ULTIMATE_PENITENCE, 33, 0),
      ],
      absorbsIn: [absorbed(32.9, 600_000, ULTIMATE_PENITENCE)],
    });
    expect(body(render([eaten])[0])).toBe(
      "Ultimate Penitence (absorb 600k, 3.0s — used up)",
    );
  });

  it("Ultimate Penitence with no aura in the log is still named a shield — `(absorb)`, no figure", () => {
    const priest = unit("e1", {
      spellCastEvents: [cast(ULTIMATE_PENITENCE, 30)],
    });
    expect(body(render([priest])[0])).toBe("Ultimate Penitence (absorb)");
  });

  it("every rendered effect line states the effect its ability has (the gate's two readers)", () => {
    const all = unit("e1", {
      spellCastEvents: [cast(ULTIMATE_PENITENCE, 90)],
      auraEvents: [
        applied(SURVIVAL_TACTICS, 10, 1000),
        removed(SURVIVAL_TACTICS, 12, 1000),
        applied("45182", 40),
        removed("45182", 43),
        applied("87023", 50),
        removed("87023", 56),
        applied(ULTIMATE_PENITENCE, 90, 1000),
        removed(ULTIMATE_PENITENCE, 96.5, 1000),
        // Shield of Vengeance, the rider absorb (user ruling 2026-10-20)
        applied("184662", 100, 1000),
        removed("184662", 104, 1000),
        // Matted Fur, the rider absorb under Barkskin (ruling 2026-11-29)
        applied("385787", 105, 1000),
        removed("385787", 107, 1000),
        // Chi Cocoon, the rider absorb of Invoke Chi-Ji (ruling R174, T622)
        applied("406220", 108, 1000),
        removed("406220", 109, 1000),
        // Angelic Bulwark, the passive absorb (fact10 D25)
        applied("114214", 110, 1000),
        removed("114214", 112, 1000),
        // Defy Fate (T190)
        applied("404381", 120),
        removed("404381", 128),
        // Purgatory, Kill or Be Killed (T320)
        applied("116888", 130),
        removed("116888", 133),
        applied("1265600", 140),
        removed("1265600", 148),
      ],
      healIn: [selfHeal("31616", 77)],
    });
    const lines = render([all]);
    // the effect saves, and the one PRESSED shield of the fixture
    expect(lines).toHaveLength(ENEMY_SAVE_EFFECT_BY_NAME.size + 1);
    for (const line of lines) {
      const b = body(line);
      const name = b.slice(0, b.indexOf(" ("));
      const note = b.slice(name.length + 1);
      const effect = ENEMY_SAVE_EFFECT_BY_NAME.get(name);
      if (effect !== undefined) {
        expect(enemySaveEffectOfNote(note), b).toBe(effect);
        continue;
      }
      // a press: its mechanism is the shared function's (2026-10-11)
      const mechanism = selfSaveMechanismOfName(name);
      expect(mechanism, b).toEqual({ kind: "absorb" });
      expect(statesSelfDefensiveLabel(note, mechanism!), b).toBe(true);
      expect(enemySaveEffectOfNote(note), b).toBe("absorb");
    }
  });
});

describe("T328: a cheat-death proc whose aura makes the holder unkillable is a save for the aura's run", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const events = (auraEvents: any[], endS = 300) => {
    const e = unit("e1", { auraEvents });
    return enemyDefensiveEvents(
      e,
      [e],
      { startTime: ms(0), endTime: ms(endS) },
      ms(endS),
    ).filter((d) => d.kind === "self-save");
  };

  it("Kill or Be Killed 8 s / Purgatory 3 s:事件带光环时长,defenseless 在这段被切;台词不变", () => {
    for (const [id, len] of [
      ["1265600", 8],
      ["116888", 3],
    ] as const) {
      const [d] = events([applied(id, 140), removed(id, 140 + len)]);
      expect(d!.effect, id).toBe("cheat-death proc");
      expect(d!.unkillableSeconds, id).toBeCloseTo(len, 6);
      expect(d!.observedSeconds, id).toBeUndefined();
      const span = ownSaveSpanS(d!, false)!;
      expect(span.from, id).toBeCloseTo(140, 6);
      expect(span.to, id).toBeCloseTo(140 + len, 6);
    }
    const [line] = render([
      unit("e1", {
        auraEvents: [applied("1265600", 100), removed("1265600", 108)],
      }),
    ]);
    expect(body(line!)).toBe("Kill or Be Killed (cheat-death proc)");
  });

  it("光环跨过回合结束:只算到回合结束", () => {
    const [d] = events([applied("1265600", 140)], 143);
    expect(d!.unkillableSeconds).toBeCloseTo(3, 6);
  });

  it("其余假死类(Cheat Death / Cauterize / Defy Fate)仍是一瞬间,不切 defenseless(D8)", () => {
    for (const id of ["45182", "87023", "404381"]) {
      const [d] = events([applied(id, 40), removed(id, 46)]);
      expect(d!.effect, id).toBe("cheat-death proc");
      expect(d!.unkillableSeconds, id).toBeUndefined();
      expect(ownSaveSpanS(d!, false), id).toBeUndefined();
      expect(procSaveLastsItsAura(id), id).toBe(false);
    }
  });
});

// Real-log regression (public wowarenalogs testlogs, one_solo_shuffle 2025-08):
// the rider ruling (2026-10-20) rests on the new season, where Shield of
// Vengeance logs no cast of its own and rides Divine Protection. On an older
// patch it is pressed — its own SUCCESS 1 ms after the aura — and the line
// still said `[no press logged]` (corpusFactScan auraCastGap noPress, 27 hits
// over 116 contexts).
describe("[ENEMY DEF] rider shield: `[no press logged]` only when the log has no press of it", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const sovLine = (casts: any[]) => {
    const ret = unit("e1", {
      spec: "70",
      spellCastEvents: casts,
      auraEvents: [applied("184662", 10, 300_000), removed("184662", 14, 0)],
    });
    return render([ret]).find((l) => l.includes("Shield of Vengeance"))!;
  };
  it("with no cast of the shield it rode another press", () => {
    expect(sovLine([])).toContain(ENEMY_DEF_NO_PRESS_TAG);
  });
  it("its own cast 1 ms after the aura is its press", () => {
    expect(sovLine([cast("184662", 10.001, "e1")])).not.toContain(
      ENEMY_DEF_NO_PRESS_TAG,
    );
  });
  it("a cast of it far from the aura is another press, not this one", () => {
    expect(sovLine([cast("184662", 5, "e1")])).toContain(
      ENEMY_DEF_NO_PRESS_TAG,
    );
  });
});
