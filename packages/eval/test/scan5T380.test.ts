/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * Pipeline T380 — scan5 t380 `killAttemptImmunityCoverage`: a KILL ATTEMPTS
 * line's `forced a full immunity` against the schools the immunity covers
 * (A30), read through the producer's own predicates. The attempt's bounds
 * are stubbed (the producer's `extractKillAttempts`); the immunity's
 * interval and the damage split are the producer's own readers over the
 * fake rows.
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
import { run } from "../scripts/scan5/t380";

const START = 1_000_000;
const BLESSING_OF_PROTECTION = "1022";
const DIVINE_SHIELD = "642";
const VANISH = "11327";
const AURA_NAME: Record<string, string> = {
  [BLESSING_OF_PROTECTION]: "Blessing of Protection",
  [DIVINE_SHIELD]: "Divine Shield",
  [VANISH]: "Vanish",
};
const PHYSICAL = "0x1";
const SHADOW = "0x20";

let line = 0;
const row = (event: string, ms: number) => ({
  event,
  timestamp: START + ms,
  lineIndex: ++line,
  parameters: [],
});

/** A failed attempt printed [0:10–0:15] on a rogue (the attempt's own
 * bounds 10.2–15.4 s) whose paladin put `aura` on it at `auraMs` (removed
 * 10 s later unless `unlogged`), while our team hit it for 100k in
 * `school`; `rogueCastMs`: the rogue's own cast. */
function scan(opts: {
  cause: string;
  school: string;
  aura?: string;
  auraMs?: number;
  attempts?: number;
  /** the producer's `immunityBaited`; `null`: no attribution */
  baited: boolean | null;
  unlogged?: boolean;
  rogueCastMs?: number;
  /** the two hits' schools (11 s, 13 s) when they differ; `school` else */
  schools?: [string, string];
  /** our owner's swings the rogue refused (IMMUNE), at these ms */
  refusedMs?: number[];
  /** our owner's Cobra Shot (physical) the log gives as a MISS, at these ms */
  spellMissMs?: number[];
  /** the check whose kinds are returned */
  check?: string;
}): string[] {
  const { aura = BLESSING_OF_PROTECTION, auraMs = 12_000 } = opts;
  const owner = {
    id: "o",
    name: "Owner",
    pid: "1",
    reaction: 1,
    info: {},
    // swings: a physical attack whatever the round's damage evidence says
    missesOut: [
      ...(opts.refusedMs ?? []).map((ms) => ({
        logLine: row(LogEvent.SWING_MISSED, ms),
        timestamp: START + ms,
        srcUnitId: "o",
        srcUnitName: "Owner",
        destUnitId: "r",
        missType: "IMMUNE",
      })),
      ...(opts.spellMissMs ?? []).map((ms) => ({
        logLine: row(LogEvent.SPELL_MISSED, ms),
        timestamp: START + ms,
        spellId: "193455",
        spellSchoolId: PHYSICAL,
        srcUnitId: "o",
        srcUnitName: "Owner",
        destUnitId: "r",
        missType: "MISS",
      })),
    ],
  };
  const mate = { id: "m", name: "Mate", pid: "2", reaction: 1, info: {} };
  const pal = {
    id: "p",
    name: "Pal",
    pid: "4",
    reaction: 2,
    info: {},
    spellCastEvents: [],
  };
  const rogue: any = {
    id: "r",
    name: "Rogue",
    pid: "5",
    reaction: 2,
    info: {},
    spellCastEvents:
      opts.rogueCastMs === undefined
        ? []
        : [
            {
              logLine: row(LogEvent.SPELL_CAST_SUCCESS, opts.rogueCastMs),
              timestamp: START + opts.rogueCastMs,
              spellId: "1833",
              spellName: "Cheap Shot",
              srcUnitId: "r",
              srcUnitName: "Rogue",
              destUnitId: "o",
            },
          ],
    auraEvents: [
      {
        logLine: row(LogEvent.SPELL_AURA_APPLIED, auraMs),
        timestamp: START + auraMs,
        spellId: aura,
        spellName: AURA_NAME[aura],
        srcUnitId: aura === VANISH ? "r" : "p",
        srcUnitName: aura === VANISH ? "Rogue" : "Pal",
        destUnitId: "r",
        destUnitName: "Rogue",
      },
      ...(opts.unlogged
        ? []
        : [
            {
              logLine: row(LogEvent.SPELL_AURA_REMOVED, auraMs + 10_000),
              timestamp: START + auraMs + 10_000,
              spellId: aura,
              spellName: AURA_NAME[aura],
              srcUnitId: aura === VANISH ? "r" : "p",
              srcUnitName: aura === VANISH ? "Rogue" : "Pal",
              destUnitId: "r",
              destUnitName: "Rogue",
            },
          ]),
    ],
    damageIn: [11_000, 13_000].map((ms, i) => ({
      logLine: row(LogEvent.SPELL_DAMAGE, ms),
      timestamp: START + ms,
      spellId: "1",
      spellName: "Hit",
      srcUnitId: "o",
      srcUnitName: "Owner",
      destUnitId: "r",
      effectiveAmount: -50_000,
      amount: -50_000,
      spellSchoolId: opts.schools?.[i] ?? opts.school,
    })),
  };
  const players = [owner, mate, pal, rogue];
  const attempt = {
    targetUnitId: "r",
    targetName: "Rogue",
    fromSeconds: 10.2,
    toSeconds: 15.4,
    ...(opts.baited === null
      ? {}
      : {
          attribution: {
            immunityBaited: opts.baited,
            immunityNames: opts.baited ? [AURA_NAME[aura]] : [],
          },
        }),
  };
  produced.attempts = Array.from({ length: opts.attempts ?? 1 }, () => attempt);
  const kinds: string[] = [];
  run({
    lines: [
      `  [0:10–0:15] on Rogue — Kidney Shot opener (Full DR) | team focus 70% | FAILED: ${opts.cause}`,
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
      if (check === (opts.check ?? "killAttemptImmunityCoverage"))
        kinds.push(kind);
    },
  } as any);
  return kinds;
}

const FORCED = "forced a full immunity (a win — re-open after it drops)";
/** R162: the clause as the producer prints it, naming the immunity */
const forcedNaming = (name: string): string =>
  `forced a full immunity (${name}, a win — re-open after it drops)`;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("killAttemptImmunityCoverage (T380)", () => {
  it("accepts a Blessing of Protection against a physical go read as forced", () => {
    expect(
      scan({
        cause: forcedNaming("Blessing of Protection"),
        school: PHYSICAL,
        baited: true,
      }),
    ).toEqual([]);
  });

  it("R162: flags a forced clause that does not name the immunity that held (codex 85-tk-L9-T505-4 #1)", () => {
    const shape = { school: PHYSICAL, baited: true };
    expect(scan({ ...shape, cause: FORCED })).toEqual([
      "forced, names not the held immunities",
    ]);
    expect(scan({ ...shape, cause: forcedNaming("Ice Block") })).toEqual([
      "forced, names not the held immunities",
    ]);
    expect(
      scan({
        ...shape,
        cause:
          "forced a full immunity [up since 0:09] (Blessing of Protection, a win — re-open after it drops)",
      }),
    ).toEqual([]);
  });

  it("flags forced on a Blessing of Protection against a shadow go (A30)", () => {
    expect(scan({ cause: FORCED, school: SHADOW, baited: false })).toEqual([
      "forced, uncovered",
    ]);
  });

  it("R133: reads the share over the immunity's own up-time inside the attempt", () => {
    // Blessing of Protection from 12 s: the physical hit at 11 s came before
    // it, the shadow hit at 13 s while it was up — half physical over the
    // attempt + 5 s, none of it while the blessing was up
    expect(
      scan({
        cause: FORCED,
        school: PHYSICAL,
        schools: [PHYSICAL, SHADOW],
        baited: false,
      }),
    ).toEqual(["forced, uncovered"]);
    // …and the other way round it covers
    expect(
      scan({
        cause: forcedNaming("Blessing of Protection"),
        school: PHYSICAL,
        schools: [SHADOW, PHYSICAL],
        baited: true,
      }),
    ).toEqual([]);
  });

  it("flags a forced immunity the line does not read as forced", () => {
    expect(
      scan({
        cause: "saved by external (Blessing of Protection)",
        school: PHYSICAL,
        baited: true,
      }),
    ).toEqual(["held, not forced"]);
    expect(
      scan({
        cause: "not enough damage",
        school: SHADOW,
        aura: DIVINE_SHIELD,
        baited: true,
      }),
    ).toEqual(["held, not forced"]);
  });

  it("accepts an uncovered Blessing of Protection named as an external", () => {
    expect(
      scan({
        cause: "saved by external (Blessing of Protection)",
        school: SHADOW,
        baited: false,
      }),
    ).toEqual([]);
  });

  it("R165: with nothing landed while it was up, a refusal decides — counted in killAttemptImmunityEmptyShare", () => {
    // Blessing of Protection from 14 s: both hits (11 s, 13 s) came before
    const quiet = { school: PHYSICAL, auraMs: 14_000 };
    expect(
      scan({ ...quiet, cause: "not enough damage", baited: false }),
    ).toEqual([]);
    expect(
      scan({
        ...quiet,
        cause: "not enough damage",
        baited: false,
        check: "killAttemptImmunityEmptyShare",
      }),
    ).toEqual(["none refused (no cover)"]);
    // 995a7bff r1 3:22's shape: read forced with nothing aimed at it
    expect(
      scan({
        ...quiet,
        cause: forcedNaming("Blessing of Protection"),
        baited: false,
      }),
    ).toEqual(["forced, uncovered"]);
    // a physical attack refused under it: it covers
    const refused = { ...quiet, refusedMs: [15_000] };
    expect(
      scan({
        ...refused,
        cause: forcedNaming("Blessing of Protection"),
        baited: true,
      }),
    ).toEqual([]);
    expect(
      scan({
        ...refused,
        cause: forcedNaming("Blessing of Protection"),
        baited: true,
        check: "killAttemptImmunityEmptyShare",
      }),
    ).toEqual(["refused ≥ 1 (covers)"]);
  });

  it("IMM-01: a spell's MISS under Blessing of Protection is no refusal — the gate reads the producer's evidence", () => {
    const missed = { school: PHYSICAL, auraMs: 14_000, spellMissMs: [15_000] };
    expect(
      scan({
        ...missed,
        cause: forcedNaming("Blessing of Protection"),
        baited: false,
      }),
    ).toEqual(["forced, uncovered"]);
    expect(
      scan({
        ...missed,
        cause: "saved by external (Time Dilation)",
        baited: false,
        check: "killAttemptImmunityEmptyShare",
      }),
    ).toEqual(["none refused (no cover)"]);
    // an IMMUNE beside it still decides
    expect(
      scan({
        ...missed,
        refusedMs: [16_000],
        cause: forcedNaming("Blessing of Protection"),
        baited: true,
      }),
    ).toEqual([]);
  });

  it("a full immunity covers every school", () => {
    expect(
      scan({
        cause: forcedNaming("Divine Shield"),
        school: SHADOW,
        aura: DIVINE_SHIELD,
        baited: true,
      }),
    ).toEqual([]);
  });

  it("names forced on a Vanish its holder's own action ended", () => {
    const vanish = {
      school: PHYSICAL,
      aura: VANISH,
      unlogged: true,
      rogueCastMs: 12_500,
      baited: false,
    };
    expect(scan({ ...vanish, cause: "not enough damage" })).toEqual([]);
    expect(scan({ ...vanish, cause: FORCED })).toEqual(["forced, none held"]);
  });

  it("flags forced with no immunity in the attempt's window", () => {
    // applied 21 s in: past 15.4 + slack
    expect(
      scan({ cause: FORCED, school: PHYSICAL, auraMs: 21_000, baited: false }),
    ).toEqual(["forced, no immunity in the window"]);
  });

  it("reads the producer's verdict, not the window (codex 85-tk-L1-T380-1 #2)", () => {
    // the attribution forced nothing although a Divine Shield held in the
    // window (an exclusion only `attributeFailure` makes)
    const shield = { school: SHADOW, aura: DIVINE_SHIELD, baited: false };
    expect(scan({ ...shield, cause: "not enough damage" })).toEqual([]);
    expect(scan({ ...shield, cause: FORCED })).toEqual(["forced, not baited"]);
  });

  it("does not place a bracket two attempts share, or an attempt with no attribution", () => {
    expect(
      scan({ cause: FORCED, school: SHADOW, attempts: 2, baited: false }),
    ).toEqual([]);
    expect(scan({ cause: FORCED, school: SHADOW, baited: null })).toEqual([]);
  });
});

/** fact11 `stealthImmuneThroughHit` on a rogue's Vanish at 12.000 s printed
 * `(immune, 3.0s)`: the owner casts `castId` at it at 13.000 s and a
 * `rowId` miss (RESIST) lands at 13.200 s. */
function throughHit(
  castId: string,
  castName: string,
  rowId: string,
  rowName: string,
): string[] {
  const owner: any = {
    id: "o",
    name: "Owner",
    pid: "1",
    reaction: 1,
    info: {},
    spellCastEvents: [
      {
        logLine: row(LogEvent.SPELL_CAST_SUCCESS, 13_000),
        timestamp: START + 13_000,
        spellId: castId,
        spellName: castName,
        srcUnitId: "o",
        destUnitId: "r",
      },
    ],
  };
  const rogue: any = {
    id: "r",
    name: "Rogue",
    pid: "5",
    reaction: 2,
    info: {},
    spellCastEvents: [],
    auraEvents: [
      {
        logLine: row(LogEvent.SPELL_AURA_APPLIED, 12_000),
        timestamp: START + 12_000,
        spellId: "11327",
        spellName: "Vanish",
        srcUnitId: "r",
        srcUnitName: "Rogue",
        destUnitId: "r",
      },
    ],
    damageIn: [],
    missesIn: [
      {
        logLine: row(LogEvent.SPELL_MISSED, 13_200),
        timestamp: START + 13_200,
        spellId: rowId,
        spellName: rowName,
        srcUnitId: "o",
        destUnitId: "r",
        missType: "RESIST",
      },
    ],
  };
  const players = [owner, rogue];
  produced.attempts = [];
  const kinds: string[] = [];
  runFact11({
    lines: [
      "0:12  [ENEMY DEF] 5(Rogue) (Assassination Rogue): Vanish (immune, 3.0s)",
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
      if (check === "stealthImmuneThroughHit") kinds.push(kind);
    },
  } as any);
  return kinds;
}

describe("aimedHitAfterMs reads the cast's identity (T380)", () => {
  it("pairs a Virulent Plague miss with the Outbreak cast at the unit", () => {
    expect(
      throughHit("77575", "Outbreak", "191587", "Virulent Plague"),
    ).toEqual(["Vanish"]);
  });

  it("still pairs a same-named spell", () => {
    expect(throughHit("1", "Hit", "1", "Hit")).toEqual(["Vanish"]);
  });

  it("does not pair an unrelated cast", () => {
    expect(throughHit("116", "Frostbolt", "191587", "Virulent Plague")).toEqual(
      [],
    );
  });
});
