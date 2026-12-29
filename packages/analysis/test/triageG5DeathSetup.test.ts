/**
 * Triage 2026-09-29, group G5 (part 1) — the death-setup facts and menu:
 *  - death-kill F-S1 (ruling A16): name the qualifying CC that ends latest;
 *  - crisis-external F-AS1: `chain` / `chainFrom` over every cannot-cast run
 *    touching the 12 s before the death (not clipped), roots tagged
 *    `(root)`, `landedWhileLocked`; death-kill F-S1's `lockedS`;
 *  - crisis-external F-D2 (ruling A′5): `freeBeforeDeathS`;
 *  - crisis-external F-D3 (ruling A49 = B): a death / death-setup after the
 *    log owner's own death leaves the menu;
 *  - death-kill F-M1: the missed-options lock test asks the cannot-cast
 *    predicate (a silence locks a caster);
 *  - death-kill F-M2: the tag says the longest stretch free to cast it and what held
 *    the caster through the death.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  deathSetupHealerCasts,
  extractCandidateFindings,
} from "../src/analysis/candidateFindings";
import { deathSetupEvents } from "../src/analysis/candidates/death";
import { ensureAnalysisData } from "../src/data/ensure";
import { deathLockChain, freeMsBefore } from "../src/utils/cannotCastIntervals";
import {
  deathWindowFreedom,
  formatDeathOutcomeForContext,
  wasLockedOutByCannotCast,
  wasLockedOutThroughWindow,
} from "../src/utils/deathOutcomeAnalysis";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const START = 1_000_000;
const victim = { id: "v1", name: "Victim-R" };
const cc = (atSeconds: number, durationSeconds: number, spellName: string) => ({
  atSeconds,
  durationSeconds,
  spellName,
  sourceName: "E",
});
const iv = (fromS: number, toS: number, spellId: string, lockout = false) => ({
  from: START + fromS * 1000,
  to: START + toS * 1000,
  spellId,
  lockout,
});

describe("death-kill F-S1 — the lock nearest the death", () => {
  it("names the qualifying CC that ends latest, not the first listed", () => {
    // 9c6ab747 shape: Storm Bolt 95.7 (3 s), Song of Chi-Ji 97 (6 s), death 101.975
    const [e] = deathSetupEvents({
      deathT: 101.975,
      victim,
      healerCC: {
        healerName: "Healer-R",
        ccInstances: [cc(95.7, 3, "Storm Bolt"), cc(97, 6, "Song of Chi-Ji")],
      },
    });
    expect(e!.facts["cc"]).toBe("Song of Chi-Ji");
    expect(e!.id).toBe("death-setup:v1:102:healer-locked");
    // no interval data → no chain facts (hand-built fixture)
    expect(e!.facts["chain"]).toBeUndefined();
    expect(e!.facts["freeBeforeDeathS"]).toBeUndefined();
  });
});

describe("crisis-external F-AS1 / F-D2 — the lock chain and the free time", () => {
  // 5677ba13 shape: Sleet 104.0–108.0 → Scream 107.5–112.0 → Polymorph
  // 111.9–116.4 (one run from 104.0), Chastise 117.1–120.1, death 123.0
  const parts = {
    deathT: 123,
    victim,
    healerCC: {
      healerName: "Healer-R",
      ccInstances: [
        cc(107.5, 4.5, "Psychic Scream"),
        cc(117.1, 3, "Holy Word: Chastise"),
      ],
      cannotCast: [
        iv(104, 108, "207167"), // Blinding Sleet
        iv(107.5, 112, "8122"), // Psychic Scream
        iv(111.9, 116.4, "118"), // Polymorph
        iv(117.1, 120.1, "88625"), // Holy Word: Chastise
        iv(118, 119, "2139", true), // a kick lockout inside it
      ],
      roots: [{ atSeconds: 112, durationSeconds: 4, spellName: "Frost Nova" }],
      matchStartMs: START,
    },
  };

  it("chain starts at the run's own start, not at death − 12", () => {
    const [e] = deathSetupEvents(parts);
    expect(e!.facts["chainFrom"]).toBe("104");
    expect(e!.facts["chain"]).toBe(
      // WO6 #4: each entry with its span, so the 116.4–117.1 gap shows
      // agy 40-FT-98: the kick lockout inside Chastise is listed too
      "Blinding Sleet 104-108; Psychic Scream 107.5-112; Polymorph 111.9-116.4; Frost Nova (root) 112-116; Holy Word: Chastise 117.1-120.1; Counterspell (school lockout) 118-119",
    );
  });

  it("agy 40-FT-86: a run that opens with the healer's own flight names it, so chainFrom is the first entry", () => {
    const [e] = deathSetupEvents({
      deathT: 60,
      victim,
      healerCC: {
        healerName: "Healer-R",
        ccInstances: [cc(56, 4, "Kidney Shot")],
        cannotCast: [
          { ...iv(50, 56, "357210"), self: true as const }, // Deep Breath
          iv(56, 60, "408"), // Kidney Shot
        ],
        matchStartMs: START,
      },
    });
    expect(e!.facts["chainFrom"]).toBe("50");
    expect(e!.facts["chain"]).toBe(
      "Deep Breath (own flight) 50-56; Kidney Shot 56-60",
    );
  });

  it("lockedS counts the window's cannot-cast seconds once; freeBeforeDeathS the gap after the last run", () => {
    const [e] = deathSetupEvents(parts);
    // window 111–123: 111–116.4 and 117.1–120.1 → 5.4 + 3.0
    expect(e!.facts["lockedS"]).toBe("8.4");
    expect(e!.facts["freeBeforeDeathS"]).toBe("2.9");
    // the named CC (Chastise) landed after the healer was free again
    expect(e!.facts["cc"]).toBe("Holy Word: Chastise");
    expect(e!.facts["landedWhileLocked"]).toBe("false");
  });

  it("landedWhileLocked: the named CC landed inside an earlier interval", () => {
    const [e] = deathSetupEvents({
      ...parts,
      deathT: 115,
      healerCC: {
        ...parts.healerCC,
        ccInstances: [cc(111.9, 4.5, "Polymorph")],
      },
    });
    expect(e!.facts["cc"]).toBe("Polymorph");
    expect(e!.facts["landedWhileLocked"]).toBe("true");
    expect(e!.facts["freeBeforeDeathS"]).toBe("0");
  });

  it("freeMsBefore: undefined when no run starts before the instant", () => {
    expect(freeMsBefore([{ from: 5, to: 9 }], 5)).toBeUndefined();
    expect(freeMsBefore([], 5)).toBeUndefined();
    expect(freeMsBefore([{ from: 1, to: 3 }], 5)).toBe(2);
  });
});

describe("T129 — a chain entry ends at the round end, like its CC instance", () => {
  // 0a13e993 r0 shape: Binding Shot 70.2–73.2, Freezing Trap 72.11 with its
  // REMOVED at 78.133, the round's deciding death at 75.085
  const base = {
    deathT: 75.085,
    victim,
    healerCC: {
      healerName: "Healer-R",
      ccInstances: [
        cc(70.2, 3, "Binding Shot"),
        cc(72.11, 2.975, "Freezing Trap"),
      ],
      cannotCast: [
        iv(70.2, 73.2, "117526"), // Binding Shot
        iv(72.11, 78.133, "3355"), // Freezing Trap
      ],
      matchStartMs: START,
    },
  };

  it("cuts the trap's printed end at the round end", () => {
    const [e] = deathSetupEvents({
      ...base,
      healerCC: { ...base.healerCC, roundEndMs: START + 75_085 },
    });
    expect(e!.facts["chain"]).toBe(
      "Binding Shot 70.2-73.2; Freezing Trap 72.1-75",
    );
    // the window facts were already bounded by the death
    expect(e!.facts["freeBeforeDeathS"]).toBe("0");
  });

  it("codex 85-tk-M-T129-1: an interval that starts after the round end is not listed", () => {
    // a later death (76 s) keeps a row; Kidney Shot lands at 75.5, after the
    // round's end at 75.085
    const [e] = deathSetupEvents({
      ...base,
      deathT: 76,
      healerCC: {
        ...base.healerCC,
        cannotCast: [...base.healerCC.cannotCast, iv(75.5, 79, "408")],
        roundEndMs: START + 75_085,
      },
    });
    expect(e!.facts["chain"]).toBe(
      "Binding Shot 70.2-73.2; Freezing Trap 72.1-75",
    );
  });

  it("no round end given (hand-built fixture): the raw end, as before", () => {
    const [e] = deathSetupEvents(base);
    expect(e!.facts["chain"]).toBe(
      "Binding Shot 70.2-73.2; Freezing Trap 72.1-78.1",
    );
  });
});

describe("crisis-external F-D3 — events after the owner's death leave the menu", () => {
  const unit = (
    id: string,
    reaction: number,
    spec: string,
    deathMs?: number,
  ) => ({
    id,
    name: `${id}-R`,
    type: 1,
    reaction,
    spec,
    deathRecords: deathMs === undefined ? [] : [{ timestamp: deathMs }],
    spellCastEvents: [],
    advancedActions: [],
    info: { teamId: reaction === 1 ? "0" : "1" },
  });
  const combat = (mateDiesAtMs: number): any => ({
    startTime: 0,
    endTime: 60_000,
    units: {
      a: unit("a", 1, "256", 30_000), // the owner (Disc), dies at 30
      c: unit("c", 1, "71", mateDiesAtMs), // a teammate
      b: unit("b", 2, "577"),
    },
  });

  it("a teammate's death after the owner's is not on the menu; the owner's own stays", () => {
    const ids = extractCandidateFindings(combat(40_000), "a").map((e) => e.id);
    expect(ids).toContain("death:a:30");
    expect(ids).not.toContain("death:c:40");
  });

  it("a teammate's death before the owner's ends the round there: the owner's later death is not in it (T490, user ruling 2026-12-03)", () => {
    const ids = extractCandidateFindings(combat(20_000), "a").map((e) => e.id);
    expect(ids).toContain("death:c:20");
    expect(ids).not.toContain("death:a:30");
  });
});

describe("death-kill F-M1 — a silence locks a caster for the missed-options tags", () => {
  it("Strangulate across the 5 s window: cannot-cast locked, hard-CC free", () => {
    // 2c6e85ec shape: silenced from 2 s before the window to the death
    const caster = makeUnit("c1", {
      auraEvents: [
        {
          ...makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "47476",
            START + 94_000,
            "e1",
            "c1",
          ),
          spellName: "Strangulate",
        },
        {
          ...makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "47476",
            START + 101_000,
            "e1",
            "c1",
          ),
          spellName: "Strangulate",
        },
      ],
    });
    expect(wasLockedOutByCannotCast(caster, new Set(["e1"]), START, 100)).toBe(
      true,
    );
    // the hard-CC test (still [DEATH] Unused's input) sees no CC
    expect(
      wasLockedOutThroughWindow({ playerName: "c1", ccInstances: [] }, 100),
    ).toBe(false);
  });
});

describe("death-kill F-M2 — longest stretch free to cast it, and what held the caster at the death", () => {
  const aura = (
    event: LogEvent,
    spellId: string,
    ms: number,
    name: string,
  ) => ({
    ...makeAuraEvent(event, spellId, START + ms, "e1", "c1"),
    spellName: name,
  });
  // 9c6ab747 shape: Paralysis to 96.97, free 96.97–99.844, Song of Chi-Ji
  // 99.844 through the death at 101.975
  const caster = makeUnit("c1", {
    auraEvents: [
      aura(LogEvent.SPELL_AURA_APPLIED, "115078", 94_805, "Paralysis"),
      aura(LogEvent.SPELL_AURA_REMOVED, "115078", 96_970, "Paralysis"),
      aura(LogEvent.SPELL_AURA_APPLIED, "198909", 99_844, "Song of Chi-Ji"),
      aura(LogEvent.SPELL_AURA_REMOVED, "198909", 103_097, "Song of Chi-Ji"),
    ],
  });

  it("measures the longest contiguous gap and names the interval covering the death", () => {
    const f = deathWindowFreedom(caster, new Set(["e1"]), START, 101.975)!;
    // the window opens at 96.975 (death − 5 s), after Paralysis ended
    expect(f.longestFreeS).toBeCloseTo(2.869, 3);
    expect(f.heldAtDeath).toMatchObject({
      spellName: "Song of Chi-Ji",
      fromSeconds: 99.844,
      lockout: false,
    });
  });

  it("renders the stretch and the held-at-death clause on the missed-options line", () => {
    const freedom = deathWindowFreedom(
      caster,
      new Set(["e1"]),
      START,
      101.975,
    )!;
    const text = formatDeathOutcomeForContext({
      events: [
        {
          deadPlayer: "Victim-R",
          deadPlayerSpec: "Arms Warrior",
          atSeconds: 101.975,
          availableImmunities: [],
          missedExternals: [
            {
              casterName: "Caster-R",
              casterSpec: "Arms Warrior",
              spellId: "97462",
              spellName: "Rallying Cry",
              casterWasInCC: false,
              casterFreedom: freedom,
            },
          ],
        },
      ],
    } as never);
    expect(text).toContain(
      "Victim-R died — Caster-R had Rallying Cry available, caster's longest stretch free to cast it 2.9s of the last 5s, then in Song of Chi-Ji from 1:39 through the death",
    );
  });
});

describe("cc-dr F-KS1 — KILL SEQUENCE reads the same lock chain", () => {
  it("deathLockChain: unclipped runs, named links without lockouts, locked ms of the window", () => {
    // 7d1f14af shape: Strangulate → Blinding Sleet → Polymorph 42.553–54.439,
    // a kick lockout inside, death at 55.6
    const named = [
      iv(42.553, 46.0, "47476"),
      iv(45.9, 50.0, "207167"),
      iv(48.0, 49.0, "2139", true),
      iv(49.9, 54.439, "118"),
    ];
    const c = deathLockChain(named, START + 55_600, 12_000);
    expect(c.runs).toEqual([{ from: START + 42_553, to: START + 54_439 }]);
    expect(c.links.map((l) => l.spellId)).toEqual(["47476", "207167", "118"]);
    // window 43.6–55.6: locked 43.6–54.439
    expect(c.lockedMs).toBe(10_839);
  });
});

describe("advice repair 02 (C4) — lockedS in pieces: the last run and what was cast in the gaps", () => {
  // a8b99ed5 r2 shape: Sin and Punishment 176.371–179.381, Silence
  // 179.777–180.717, death 180.8; a Penance went off at 179.477
  const parts = (healerCasts?: Array<{ atMs: number; spellName: string }>) => ({
    deathT: 180.8,
    victim,
    healerCC: {
      healerName: "Healer-R",
      ccInstances: [cc(176.371, 3.01, "Sin and Punishment")],
      cannotCast: [iv(176.371, 179.381, "87204"), iv(179.777, 180.717, "15487")],
      matchStartMs: START,
      ...(healerCasts ? { healerCasts } : {}),
    },
  });
  it("two runs in the window: lastRunS is the last unbroken one, and the gap names the cast in it", () => {
    const [e] = deathSetupEvents(parts([{ atMs: START + 179_477, spellName: "Penance" }]));
    expect(e!.facts["lockedS"]).toBe("4");
    expect(e!.facts["lastRunS"]).toBe("0.9");
    expect(e!.facts["gaps"]).toBe("179.3-179.7: Penance 179.4");
  });
  it("a gap with no cast logged says so; no cast list given says nothing about casts", () => {
    expect(deathSetupEvents(parts([]))[0]!.facts["gaps"]).toBe("179.3-179.7: no cast logged");
    expect(deathSetupEvents(parts())[0]!.facts["gaps"]).toBeUndefined();
    expect(deathSetupEvents(parts())[0]!.facts["lastRunS"]).toBe("0.9");
  });
  it("one run in the window: neither fact", () => {
    const [e] = deathSetupEvents({
      deathT: 180.8,
      victim,
      healerCC: {
        healerName: "Healer-R",
        ccInstances: [cc(176.371, 4.4, "Sin and Punishment")],
        cannotCast: [iv(176.371, 180.8, "87204")],
        matchStartMs: START,
        healerCasts: [],
      },
    });
    expect(e!.facts["lastRunS"]).toBeUndefined();
    expect(e!.facts["gaps"]).toBeUndefined();
  });
  it("several casts in one gap are joined with the enumeration comma and capped", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ atMs: START + 179_400 + i * 10, spellName: `S${i}` }));
    const gaps = deathSetupEvents(parts(many))[0]!.facts["gaps"]!;
    expect(gaps).not.toContain(", ");
    expect(gaps).toBe("179.3-179.7: S0 179.4、S1 179.4、S2 179.4、S3 179.4、S4 179.4、S5 179.4、+2 more");
  });
  it("a cast inside a run, or after the death, is no gap cast", () => {
    const [e] = deathSetupEvents(
      parts([
        { atMs: START + 178_000, spellName: "In-run" },
        { atMs: START + 181_000, spellName: "After" },
      ]),
    );
    expect(e!.facts["gaps"]).toBe("179.3-179.7: no cast logged");
  });
});

describe("advice repair 02 (C4) — codex round 6 on the gap facts", () => {
  const base = (extra: object, deathT = 76) => ({
    deathT,
    victim,
    healerCC: {
      healerName: "Healer-R",
      ccInstances: [cc(70.2, 3, "Binding Shot")],
      cannotCast: [iv(70.2, 73.2, "117526"), iv(75.5, 79, "408")],
      matchStartMs: START,
      healerCasts: [] as Array<{ atMs: number; spellName: string }>,
      ...extra,
    },
  });
  it("#1 a run that starts at or after the round end is in neither fact — the chain does not print it", () => {
    const [e] = deathSetupEvents(base({ roundEndMs: START + 75_085 }));
    expect(e!.facts["chain"]).toBe("Binding Shot 70.2-73.2");
    expect(e!.facts["lastRunS"]).toBeUndefined();
    expect(e!.facts["gaps"]).toBeUndefined();
  });
  it("#4 a cast in the millisecond the earlier run ends is in the gap", () => {
    const [e] = deathSetupEvents(
      base({ healerCasts: [{ atMs: START + 73_200, spellName: "Pain Suppression" }] }),
    );
    expect(e!.facts["gaps"]).toBe("73.2-75.5: Pain Suppression 73.2");
  });
  it("#3 a passive trigger's row is no cast of the healer's", () => {
    const row = (spellId: string, spellName: string, ms: number) => ({
      spellId,
      spellName,
      srcUnitId: "h1",
      timestamp: ms,
      logLine: { event: "SPELL_CAST_SUCCESS", timestamp: ms, lineIndex: ms },
    });
    const healer = makeUnit("h1", {
      spellCastEvents: [
        row("2050", "Holy Word: Serenity", START + 73_400),
        row("289655", "Sanctified Ground", START + 73_430),
      ] as never,
    });
    expect(deathSetupHealerCasts(healer).map((c) => c.spellName)).toEqual([
      "Holy Word: Serenity",
    ]);
  });
});

describe("advice repair 02 (C4) — codex round 7 on the gap facts", () => {
  const row = (spellId: string, spellName: string, ms: number) => ({
    spellId,
    spellName,
    srcUnitId: "h1",
    timestamp: ms,
    logLine: { event: "SPELL_CAST_SUCCESS", timestamp: ms, lineIndex: ms },
  });
  it("P1 two presses of one spell a global cooldown apart are two casts", () => {
    const healer = makeUnit("h1", {
      spellCastEvents: [
        row("213771", "Swipe", START + 74_300),
        row("213771", "Swipe", START + 75_300),
      ] as never,
    });
    expect(deathSetupHealerCasts(healer).map((c) => c.atMs - START)).toEqual([
      74_300, 75_300,
    ]);
  });
  it("P2 lastRunS stops at the round end the chain is cut at", () => {
    const [e] = deathSetupEvents({
      deathT: 76,
      victim,
      healerCC: {
        healerName: "Healer-R",
        ccInstances: [cc(70.2, 3, "Freezing Trap")],
        cannotCast: [iv(70.2, 73.2, "3355"), iv(74.4, 76.8, "408")],
        matchStartMs: START,
        roundEndMs: START + 75_085,
        healerCasts: [],
      },
    });
    expect(e!.facts["chain"]).toBe("Freezing Trap 70.2-73.2; Kidney Shot 74.4-75");
    expect(e!.facts["lastRunS"]).toBe("0.7");
  });
});
