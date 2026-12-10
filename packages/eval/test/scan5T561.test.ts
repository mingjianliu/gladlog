/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t561 `kickEatenRefusalWentOut` (T561): a kick-eaten row's not-ready
 * list must not hold a refusal of a press that had gone out, under either
 * of its ids, after the kick (T561-1 check: the fix's whole effect was 11
 * kick-eaten rows, which the gate did not read; 605 b692663d r6, Time Stop
 * refused as 378441 89 ms after it went out as 383332).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t561";

const START = 1_000_000;
const KICK_T = 24.3;

function scan(listed: boolean): string[] {
  const kinds: string[] = [];
  const owner = {
    id: "evoker",
    spellCastEvents: [
      {
        spellId: "383332",
        spellName: "Time Stop",
        timestamp: START + 28_706,
        logLine: {
          event: LogEvent.SPELL_CAST_SUCCESS,
          timestamp: START + 28_706,
        },
      },
    ],
  };
  const tail = listed
    ? "; outside the locked school 1x not ready yet — its own cooldown or the GCD (Time Stop +4.4s)"
    : "";
  run({
    owner,
    start: START,
    menu: `  - id=kick-eaten:evoker:24 type=kick-eaten t=${KICK_T}s units=a/b facts={t=${KICK_T}, postKick=acted on another school 1.8s later (Azure Strike; not a hard cast)${tail}, castStartT=23}`,
    rawStreams: () => ({
      available: true,
      castFailed: [
        {
          tSeconds: 28.795,
          unitGuid: "evoker",
          spellId: 378441,
          spellName: "Time Stop",
          reason: "Not yet recovered",
        },
      ],
    }),
    bump: () => {},
    violate: (c: string, kind: string) => kinds.push(`${c}/${kind}`),
  } as any);
  return kinds;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 kickEatenRefusalWentOut (T561)", () => {
  it("a refusal listed after its press went out under its other id", () => {
    expect(scan(true)).toEqual(["kickEatenRefusalWentOut/went out"]);
  });
  it("not listed: clean", () => {
    expect(scan(false)).toEqual([]);
  });
});

describe("scan5 refusedPressWentOut (T561)", () => {
  it("a success between two listed refusals is inside the span (codex -1 #3)", () => {
    // Typhoon refused 62, Dash 65, Typhoon out 63 (row t=60)
    const kinds: string[] = [];
    const ok = (id: string, name: string, s: number) => ({
      spellId: id,
      spellName: name,
      timestamp: START + s * 1000,
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: START + s * 1000,
      },
    });
    const no = (s: number, id: number, name: string) => ({
      tSeconds: s,
      unitGuid: "druid",
      spellId: id,
      spellName: name,
      reason: "Not yet recovered",
    });
    run({
      owner: { id: "druid", spellCastEvents: [ok("61391", "Typhoon", 63)] },
      start: START,
      menu: "  - id=position-mistake:druid:60 type=position-mistake t=60s units=a facts={t=60, refusedPresses=Typhoon +2.0s、Dash +5.0s (not ready yet)}",
      rawStreams: () => ({
        available: true,
        castFailed: [no(62, 132469, "Typhoon"), no(65, 1850, "Dash")],
      }),
      bump: () => {},
      violate: (c: string, kind: string) => kinds.push(`${c}/${kind}`),
    } as any);
    expect(kinds).toEqual(["refusedPressWentOut/went out"]);
  });
});

describe("scan5 kickEatenRefusalWentOut — the product's exclusions (codex -1b)", () => {
  const succ = (id: string, name: string, s: number) => ({
    spellId: id,
    spellName: name,
    timestamp: START + s * 1000,
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: START + s * 1000,
    },
  });
  function kick(o: {
    t: number;
    kickAt?: number;
    lists: string;
    casts: ReturnType<typeof succ>[];
    failed: Array<[number, number, string]>;
    stasisRemovedAt?: number;
    /** [seconds, interrupted spell name] */
    interrupts?: Array<[number, string]>;
    facts?: string;
  }): string[] {
    const kinds: string[] = [];
    const owner: any = {
      id: "p",
      spellCastEvents: o.casts,
      actionIn: o.interrupts
        ? o.interrupts.map(([at, name]) => ({
            timestamp: START + at * 1000,
            extraSpellName: name,
            logLine: {
              event: LogEvent.SPELL_INTERRUPT,
              timestamp: START + at * 1000,
            },
          }))
        : o.kickAt === undefined
          ? []
          : [
              {
                timestamp: START + o.kickAt * 1000,
                logLine: {
                  event: LogEvent.SPELL_INTERRUPT,
                  timestamp: START + o.kickAt * 1000,
                },
              },
            ],
      auraEvents:
        o.stasisRemovedAt === undefined
          ? []
          : [
              {
                spellId: "370562",
                timestamp: START + o.stasisRemovedAt * 1000,
                logLine: {
                  event: LogEvent.SPELL_AURA_REMOVED,
                  timestamp: START + o.stasisRemovedAt * 1000,
                },
              },
            ],
    };
    run({
      owner,
      start: START,
      menu: `  - id=kick-eaten:p:${Math.floor(o.t)} type=kick-eaten t=${o.t}s units=a/b facts={t=${o.t}, ${o.facts ?? ""}lockout=3.0, postKick=${o.lists}, castStartT=1}`,
      rawStreams: () => ({
        available: true,
        castFailed: o.failed.map(([tSeconds, spellId, spellName]) => ({
          tSeconds,
          unitGuid: "p",
          spellId,
          spellName,
          reason: "Not yet recovered",
        })),
      }),
      bump: () => {},
      violate: (c: string, kind: string) => kinds.push(`${c}/${kind}`),
    } as any);
    return kinds;
  }

  it("#1 a success after the lock ended, 415 ms before the refusal: clean", () => {
    // 605 7686e97d r3: kick 18.156, lock to 21.156, Pyroblast out 22.457,
    // refused 22.872 — listed under its own cooldown or the GCD
    expect(
      kick({
        t: 18.1,
        kickAt: 18.156,
        lists:
          "acted; 1x not ready yet — its own cooldown or the GCD (Pyroblast +4.7s)",
        casts: [succ("11366", "Pyroblast", 22.457)],
        failed: [[22.872, 11366, "Pyroblast"]],
      }),
    ).toEqual([]);
  });

  it("a success inside the lock before a refusal on the lockout list: went out in the lock", () => {
    expect(
      kick({
        t: 18.1,
        kickAt: 18.156,
        lists:
          "idle; pressed 1x but rejected (Pyroblast +1.6s) inside the lockout",
        casts: [succ("11366", "Pyroblast", 19.0)],
        failed: [[19.8, 11366, "Pyroblast"]],
      }),
    ).toEqual(["kickEatenRefusalWentOut/went out in the lock"]);
  });

  it("#2 the offset is floored from the kick's own instant, not the printed t", () => {
    // 605 197491d6 r1: kick 99.886, `Lifebloom +3.4s` is 103.342; the
    // repeat at 103.192 (+3.3s) is not listed. A success at 103.10 makes
    // 103.192 a key repeat and leaves 103.342 (242 ms) one too — so put
    // the success at 103.00: 103.192 is a repeat, 103.342 is 342 ms after
    expect(
      kick({
        t: 99.8,
        kickAt: 99.886,
        lists:
          "acted; 1x not ready yet — its own cooldown or the GCD (Lifebloom +3.4s)",
        casts: [succ("33763", "Lifebloom", 103.0)],
        failed: [
          [103.192, 33763, "Lifebloom"],
          [103.342, 33763, "Lifebloom"],
        ],
      }),
    ).toEqual([]);
  });

  it("#3 a Stasis replay is no press of the owner's", () => {
    // 1215 82e9c56d r1: Verdant Embrace replayed 58.032, refused 58.089
    const args = {
      t: 56.0,
      kickAt: 56.0,
      lists:
        "acted; 1x not ready yet — its own cooldown or the GCD (Verdant Embrace +2.0s)",
      casts: [succ("360995", "Verdant Embrace", 58.032)],
      failed: [[58.089, 360995, "Verdant Embrace"]] as Array<
        [number, number, string]
      >,
    };
    expect(kick(args)).toEqual(["kickEatenRefusalWentOut/went out"]);
    expect(kick({ ...args, stasisRemovedAt: 57.417 })).toEqual([]);
  });

  it("#5 the second own-cooldown list of a row is read", () => {
    expect(
      kick({
        t: 50.2,
        kickAt: 50.2,
        lists:
          "acted; outside the locked school 1x not ready yet — its own cooldown or the GCD (Starsurge +0.5s); not stopped by the lock 1x not ready yet — its own cooldown or the GCD (Barkskin +1.7s)",
        casts: [succ("22812", "Barkskin", 51.8)],
        failed: [[51.95, 22812, "Barkskin"]],
      }),
    ).toEqual(["kickEatenRefusalWentOut/went out"]);
  });

  it("-1c #1 an offset printed once, its two refusals one a repeat and one kept: clean", () => {
    // 1215 a66ce65f r4: Void Blast out 103.098, kick 103.256; refusals
    // 103.356 (258 ms, a repeat) and 103.409 (311 ms, kept) both +0.1s
    const args = {
      t: 103.2,
      kickAt: 103.256,
      lists:
        "acted; 1x not ready yet — its own cooldown or the GCD (Void Blast +0.1s)",
      casts: [succ("450215", "Void Blast", 103.098)],
      failed: [
        [103.356, 450215, "Void Blast"],
        [103.409, 450215, "Void Blast"],
      ] as Array<[number, number, string]>,
    };
    expect(kick(args)).toEqual([]);
    // printed twice: the repeat is listed
    expect(
      kick({
        ...args,
        lists:
          "acted; 2x not ready yet — its own cooldown or the GCD (Void Blast×2 +0.1/+0.1s)",
      }),
    ).toEqual(["kickEatenRefusalWentOut/went out"]);
  });

  it("-1c #2 two interrupts in one printed tenth: the row's interrupted spell decides", () => {
    // 1215 fddc9b24 r1: Rebuke on Fear 90.825, Pummel on Chaos Bolt 90.850;
    // the Pummel row's `Chaos Bolt +0.1s` is 91.045 (from 90.825 it would
    // be +0.2s); Chaos Bolt out at 90.9 makes 91.045 a key repeat
    expect(
      kick({
        t: 90.8,
        facts: "interrupted=Chaos Bolt, kick=Pummel, ",
        interrupts: [
          [90.825, "Fear"],
          [90.85, "Chaos Bolt"],
        ],
        lists:
          "acted; 1x not ready yet — its own cooldown or the GCD (Chaos Bolt +0.1s)",
        casts: [succ("116858", "Chaos Bolt", 90.9)],
        failed: [[91.045, 116858, "Chaos Bolt"]],
      }),
    ).toEqual(["kickEatenRefusalWentOut/went out"]);
  });

  it("-1c #3 a success inside the lock before a refusal on an own-cooldown list: went out in the lock", () => {
    // 605 33f98dfd r4: kick 137.781, Void Shield out 139.186, Power Word:
    // Shield refused 139.517 (331 ms after: no repeat)
    expect(
      kick({
        t: 137.7,
        kickAt: 137.781,
        lists:
          "acted; outside the locked school 1x not ready yet — its own cooldown or the GCD (Power Word: Shield +1.7s)",
        casts: [succ("1253593", "Void Shield", 139.186)],
        failed: [[139.517, 17, "Power Word: Shield"]],
      }),
    ).toEqual(["kickEatenRefusalWentOut/went out in the lock"]);
  });

  it("-1c #4 a name the facts serializer wrote with a no-break space is read", () => {
    expect(
      kick({
        t: 95.1,
        kickAt: 95.178,
        lists:
          "acted; 1x not ready yet — its own cooldown or the GCD (Invoke Chi-Ji,\u00a0the Red Crane +3.8s)",
        casts: [succ("325197", "Invoke Chi-Ji, the Red Crane", 98.9)],
        failed: [[99.032, 325197, "Invoke Chi-Ji, the Red Crane"]],
      }),
    ).toEqual(["kickEatenRefusalWentOut/went out"]);
  });

  it("-1c #5 the Stasis release press itself is the owner's", () => {
    expect(
      kick({
        t: 10.0,
        kickAt: 10.0,
        stasisRemovedAt: 11.5,
        lists:
          "acted; 1x not ready yet — its own cooldown or the GCD (Stasis +1.6s)",
        casts: [succ("370564", "Stasis", 11.5)],
        failed: [[11.6, 370564, "Stasis"]],
      }),
    ).toEqual(["kickEatenRefusalWentOut/went out"]);
  });
});
