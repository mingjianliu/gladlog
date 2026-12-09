/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * Pipeline T262 — ownShieldNotPopped opens the attempt at the producer's own
 * millisecond (`extractKillAttempts`' `fromSeconds`), not at the top of the
 * printed second. The producer is stubbed: the case is what the check does
 * with the bracket the product gives it.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it, vi } from "vitest";

const produced = vi.hoisted(() => ({ attempts: [] as any[] }));
vi.mock("@gladlog/analysis/src/utils/killAttempts", async (original) => ({
  ...(await original<object>()),
  extractKillAttempts: () => produced.attempts,
}));

// imported after the mock is registered (vi.mock is hoisted either way)
import { run as runFact11 } from "../scripts/scan5/fact11";

const START = 1_000_000;
const DARK_PACT = "108416";

/** A failed attempt printed [2:58–3:01] on a warlock whose Dark Pact ate
 * 80k of our hits at `absorbMs`. */
function scanAt(absorbMs: number): string[] {
  const owner = { id: "o", name: "Owner", pid: "1", reaction: 1, info: {} };
  const lock = {
    id: "w",
    name: "Lock",
    pid: "4",
    reaction: 2,
    info: {},
    // the warlock pressed Dark Pact at 2:50 (its aura up 2:50–3:05): the
    // shield is the target's own pressed one, as the producer's
    // `ownShieldAbsorbedIn` requires (pipeline T511, ruling F20's span)
    spellCastEvents: [
      {
        spellId: DARK_PACT,
        spellName: "Dark Pact",
        srcUnitId: "w",
        destUnitId: "0000000000000000",
        logLine: {
          event: LogEvent.SPELL_CAST_SUCCESS,
          timestamp: START + 170_000,
          parameters: [],
        },
      },
    ],
    auraEvents: [
      [LogEvent.SPELL_AURA_APPLIED, 170_000],
      [LogEvent.SPELL_AURA_REMOVED, 185_000],
    ].map(([event, atMs]) => ({
      spellId: DARK_PACT,
      spellName: "Dark Pact",
      srcUnitId: "w",
      srcUnitName: "Lock",
      destUnitId: "w",
      destUnitName: "Lock",
      timestamp: START + (atMs as number),
      logLine: {
        event,
        timestamp: START + (atMs as number),
        parameters: [],
      },
      auraType: "BUFF",
    })),
    absorbsIn: [
      {
        timestamp: START + absorbMs,
        logLine: {
          event: LogEvent.SPELL_ABSORBED,
          timestamp: START + absorbMs,
        },
        srcUnitId: "w",
        attackerId: "o",
        spellId: DARK_PACT,
        absorbedAmount: 80_000,
      },
    ],
  };
  const players = [owner, lock];
  const kinds: string[] = [];
  runFact11({
    lines: [
      "  [2:58–3:01] on Lock — Boomstick burst (no stun) | FAILED: not enough damage",
    ],
    text: "",
    menu: "",
    rawLines: [],
    legacy: {
      startTime: START,
      endTime: START + 600_000,
      units: Object.fromEntries(players.map((p) => [p.id, p])),
    },
    players,
    units: players,
    byName: new Map(players.map((p) => [p.name, p])),
    owner,
    unitOfPid: (pid: string | undefined) => players.find((p) => p.pid === pid),
    pidOf: (name: string) => players.find((p) => p.name === name)?.pid,
    start: START,
    end: START + 600_000,
    roundEndAt: START + 600_000,
    bump: () => {},
    violate: (check: string, kind: string) => {
      if (check === "ownShieldNotPopped") kinds.push(kind);
    },
  } as any);
  return kinds;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("ownShieldNotPopped (T262)", () => {
  const attempt = { targetName: "Lock", fromSeconds: 178.22, toSeconds: 181.4 };

  it("reads a shield used up in the printed second before the attempt opened", () => {
    produced.attempts = [attempt];
    expect(scanAt(178_000)).toEqual([]);
  });

  it("flags a shield that ate our hits once the attempt was open", () => {
    produced.attempts = [attempt];
    expect(scanAt(178_500)).toEqual(["Dark Pact"]);
    // the end stays the printed bracket's last second
    expect(scanAt(181_900)).toEqual(["Dark Pact"]);
  });

  it("falls back to the printed second when the producer has no such attempt", () => {
    produced.attempts = [{ ...attempt, targetName: "Other" }];
    expect(scanAt(178_000)).toEqual(["Dark Pact"]);
  });
});

/** Pipeline T325 (codex 85-tk-L1-T325-2 #2): a stealth-kind immunity the
 * producer's attempt puts outside its window is no clause of the line. The
 * attempt is [0:10–0:15], ending at 15.000 s: its window runs to 20.000 s;
 * a Vanish at 20.036 s, the rogue's Cheap Shot 0.3 s later. */
function scanStealth(
  failed: string,
  {
    check = "stealthSelfEndedClause",
    vanishMs = 20_036,
    actMs = 20_336,
    shieldMs,
  } = {} as {
    check?: string;
    vanishMs?: number;
    actMs?: number;
    shieldMs?: number;
  },
): string[] {
  const owner = { id: "o", name: "Owner", pid: "1", reaction: 1, info: {} };
  let line = 0;
  const row = (event: string, ms: number, extra: Record<string, unknown>) => ({
    timestamp: START + ms,
    logLine: { event, timestamp: START + ms, lineIndex: line++ },
    ...extra,
  });
  const rogue = {
    id: "r",
    name: "Rogue",
    pid: "4",
    reaction: 2,
    info: {},
    auraEvents: [
      row(LogEvent.SPELL_AURA_APPLIED, vanishMs, {
        srcUnitId: "r",
        srcUnitName: "Rogue",
        destUnitId: "r",
        spellId: "11327",
        spellName: "Vanish",
      }),
      ...(shieldMs === undefined
        ? []
        : [
            row(LogEvent.SPELL_AURA_APPLIED, shieldMs, {
              srcUnitId: "r",
              srcUnitName: "Rogue",
              destUnitId: "r",
              spellId: "642",
              spellName: "Divine Shield",
            }),
          ]),
    ],
    spellCastEvents: [
      row(LogEvent.SPELL_CAST_SUCCESS, actMs, {
        srcUnitId: "r",
        spellId: "1833",
        spellName: "Cheap Shot",
      }),
    ],
    damageIn: [],
    damageOut: [],
  };
  const players = [owner, rogue];
  const kinds: string[] = [];
  runFact11({
    lines: [`  [0:10–0:15] on Rogue — burst | FAILED: ${failed}`],
    text: "",
    menu: "",
    rawLines: [],
    legacy: {
      startTime: START,
      endTime: START + 600_000,
      units: Object.fromEntries(players.map((p) => [p.id, p])),
    },
    players,
    units: players,
    byName: new Map(players.map((p) => [p.name, p])),
    owner,
    unitOfPid: (pid: string | undefined) => players.find((p) => p.pid === pid),
    pidOf: (name: string) => players.find((p) => p.name === name)?.pid,
    start: START,
    end: START + 600_000,
    roundEndAt: START + 600_000,
    bump: () => {},
    violate: (c: string, kind: string) => {
      if (c === check) kinds.push(kind);
    },
  } as any);
  return kinds;
}

describe("stealthSelfEndedClause — the producer's window (T325)", () => {
  const attempt = { targetName: "Rogue", fromSeconds: 10.2, toSeconds: 15 };
  const clause = "Vanish (0:20) ended by the target's own action 0.3 s in";

  it("flags a clause for an application the attempt's bounds put outside", () => {
    produced.attempts = [attempt];
    expect(scanStealth(clause)).toEqual(["wrong"]);
    expect(scanStealth("not enough damage")).toEqual([]);
  });

  it("holds either reading when no single attempt has the bracket", () => {
    produced.attempts = [];
    expect(scanStealth(clause)).toEqual([]);
    expect(scanStealth("not enough damage")).toEqual([]);
  });

  it("requires it when the attempt's bounds hold it", () => {
    produced.attempts = [{ ...attempt, toSeconds: 15.5 }];
    expect(scanStealth("not enough damage")).toEqual(["missing"]);
    expect(scanStealth(clause)).toEqual([]);
  });
});

describe("immunityBaitedSelfBroken — the producer's window (T325)", () => {
  // codex 85-tk-L1-T325-3 #9: the Vanish at 12.0 s ended by the Cheap Shot
  // at 12.7 s; a Divine Shield at 20.036 s, past the attempt's credit
  // (15.000 + 5 s), is no immunity of it
  const line =
    "forced a full immunity (a win — re-open after it drops); Vanish (0:12) ended by the target's own action 0.7 s in";
  const opts = {
    check: "immunityBaitedSelfBroken",
    vanishMs: 12_000,
    actMs: 12_700,
    shieldMs: 20_036,
  };

  it("flags the forced immunity when the only other one lies past the credit", () => {
    produced.attempts = [
      { targetName: "Rogue", fromSeconds: 10.2, toSeconds: 15 },
    ];
    expect(scanStealth(line, opts)).toEqual(["Vanish"]);
  });

  it("holds it when the attempt's bounds take that one in", () => {
    produced.attempts = [
      { targetName: "Rogue", fromSeconds: 10.2, toSeconds: 15.5 },
    ];
    expect(scanStealth(line, opts)).toEqual([]);
  });
});
