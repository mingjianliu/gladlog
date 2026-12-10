/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * GH #176 gate `offListPressLine` (scan5/offListPress.ts): the next press a
 * `back m:ss` is checked against (codex review of the #176 diff).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/offListPress";

const START = 1_000_000;
const at = (ms: number) => START + ms;
const cast = (spellId: string, ms: number): any => ({
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: at(ms) },
  timestamp: at(ms),
  spellId,
  srcUnitId: "p1",
});
const aura = (event: LogEvent, spellId: string, ms: number): any => ({
  logLine: { event, timestamp: at(ms) },
  timestamp: at(ms),
  spellId,
  srcUnitId: "p1",
  destUnitId: "p1",
});

function scan(
  unit: any,
  lines: string[],
  other?: any,
  roundEndAt = at(600_000),
) {
  const seen: Array<{ kind: string; detail: string }> = [];
  run({
    lines,
    units: other ? [unit, other] : [unit],
    owner: unit,
    unitOfPid: (pid: string) =>
      pid === "1" ? unit : pid === "2" ? other : undefined,
    start: START,
    roundEndAt,
    // the producer's bound (`roundEndMs`): no Shuffle bracket, so the
    // parse's own end
    legacy: { endTime: roundEndAt, units: {} },
    roundKey: "r",
    violate: (
      _c: string,
      kind: string,
      _t: number,
      _f: string,
      detail: string,
    ) => seen.push({ kind, detail }),
    bump: () => {},
  } as any);
  return seen;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("offListPressLine — a line with no detail suffix (T244)", () => {
  // an Eminence holder's Transcendence: Transfer prints the press alone
  const monk = (ms: number[]) => ({
    id: "p1",
    name: "Monk",
    spellCastEvents: ms.map((t) => cast("119996", t)),
    auraEvents: [],
  });
  const LINE =
    "0:28  [PRESS]   1(MMonk) (Mistweaver Monk): Transcendence: Transfer";

  it("is checked against the log like any other: its press is there", () => {
    expect(scan(monk([28_300]), [LINE])).toEqual([]);
  });

  it("a second copy of it with one press in the log is noPress", () => {
    const seen = scan(monk([28_300]), [LINE, LINE]);
    expect(seen.map((v) => v.kind)).toEqual(["noPress"]);
    expect(seen[0]!.detail).toBe("Transcendence: Transfer at 0:28");
  });

  it("a `(free press)` suffix alone is read as the suffix, not the name", () => {
    const seen = scan(monk([28_300, 33_100]), [
      LINE,
      "0:33  [PRESS]   1(MMonk) (Mistweaver Monk): Transcendence: Transfer (free press)",
    ]);
    expect(seen).toEqual([]);
  });
});

describe("offListPressLine — the next press", () => {
  it("free status belongs to the press its line names, not to its second", () => {
    // Sprint at 0:10, a Time-Spiral-free one at 1:10.1, an ordinary at 1:10.8
    const unit = {
      id: "p1",
      name: "Rogue",
      spellCastEvents: [
        cast("2983", 10_000),
        cast("2983", 70_100),
        cast("2983", 70_800),
      ],
      auraEvents: [aura(LogEvent.SPELL_AURA_REMOVED, "375255", 70_110)],
    };
    const seen = scan(unit, [
      "0:10  [PRESS]   1(ORogue) (Outlaw Rogue): Sprint (60s cd, back 2:00)",
      "1:10  [PRESS]   1(ORogue) (Outlaw Rogue): Sprint (60s cd, free press, back 1:10)",
      "1:10  [PRESS]   1(ORogue) (Outlaw Rogue): Sprint (60s cd, back 2:10)",
    ]);
    expect(seen.map((v) => v.kind)).toEqual(["backBeforeNextPress"]);
    expect(seen[0]!.detail).toContain("pressed 1:10");
  });

  it("another player's free press in the same millisecond frees nothing (codex review round 2)", () => {
    const a = {
      id: "p1",
      name: "RogueA",
      spellCastEvents: [cast("2983", 10_000), cast("2983", 70_800)],
      auraEvents: [],
    };
    const b = {
      id: "p2",
      name: "RogueB",
      spellCastEvents: [{ ...cast("2983", 70_800), srcUnitId: "p2" }],
      auraEvents: [
        {
          ...aura(LogEvent.SPELL_AURA_REMOVED, "375255", 70_810),
          destUnitId: "p2",
        },
      ],
    };
    const seen = scan(
      a,
      [
        "0:10  [PRESS]   1(ORogue) (Outlaw Rogue): Sprint (60s cd, back 2:00)",
        "1:10  [PRESS]   1(ORogue) (Outlaw Rogue): Sprint (60s cd, back 2:10)",
        "1:10  [PRESS]   2(ORogue) (Outlaw Rogue): Sprint (60s cd, free press, back 1:10)",
      ],
      b,
    );
    expect(seen.map((v) => v.kind)).toEqual(["backBeforeNextPress"]);
  });

  it("a row echoing a free press is no next press", () => {
    // Sprint at 0:10, a free one at 0:58.432 and its echo 0.258 s later
    const unit = {
      id: "p1",
      name: "Rogue",
      spellCastEvents: [
        cast("2983", 10_000),
        cast("2983", 58_432),
        cast("2983", 58_690),
      ],
      auraEvents: [aura(LogEvent.SPELL_AURA_REMOVED, "375255", 58_432)],
    };
    expect(
      scan(unit, [
        "0:10  [PRESS]   1(SRogue) (Subtlety Rogue): Sprint (60s cd, back 1:10)",
        "0:58  [PRESS]   1(SRogue) (Subtlety Rogue): Sprint (60s cd, free press, back 1:10)",
      ]),
    ).toEqual([]);
  });

  it("GH #198: the paired Outlaw Sprint refresh backs a second line in the same second", () => {
    const unit = {
      id: "p1",
      name: "Rogue",
      spec: CombatUnitSpec.Rogue_Outlaw,
      spellCastEvents: [cast("2983", 35_641), cast("2983", 35_874)],
      auraEvents: [
        aura(LogEvent.SPELL_AURA_REMOVED, "375255", 35_642),
        aura(LogEvent.SPELL_AURA_REFRESH, "2983", 35_873),
      ],
    };
    const lines = [
      "0:35  [YOU] [PRESS]   Sprint (60s cd, free press, ready again)",
      "0:35  [YOU] [PRESS]   Sprint (60s cd, back 0:52)",
    ];
    expect(scan(unit, lines)).toEqual([]);
    expect(
      scan({ ...unit, auraEvents: unit.auraEvents.slice(0, 1) }, lines),
    ).toMatchObject([{ kind: "noPress" }]);
  });

  it("a Stasis replay is no next press", () => {
    // Cauterizing Flame stored at 0:10, released 0:40, its replay at 0:40.2
    const unit = {
      id: "p1",
      name: "Evoker",
      spellCastEvents: [cast("374251", 10_000), cast("374251", 40_200)],
      // each removed something: a Cauterizing Flame that removed nothing
      // spends no cooldown and owns no line (GH #179 batch 3b)
      actionOut: [10_000, 40_200].map((ms) => ({
        logLine: { event: LogEvent.SPELL_DISPEL, timestamp: at(ms) },
        timestamp: at(ms),
        spellId: "374251",
        srcUnitId: "p1",
      })),
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 9_500),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 10_100),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 10_100),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 40_000),
      ],
    };
    expect(
      scan(unit, [
        "0:10  [PRESS]   1(PEvoker) (Preservation Evoker): Cauterizing Flame (60s cd, back 1:10)",
      ]),
    ).toEqual([]);
  });

  // GH #183: a hold ending in SPELL_EMPOWER_INTERRUPT prints no line
  // (`unreleasedHoldMs`) — the 605 case: Fire Breath cut at 0:35.4,
  // re-pressed at 0:35.99, and the 0:35 line was paired with the cut hold
  const emp = (ms: number, level?: number): any => ({
    timestamp: at(ms),
    spellId: "357208",
    spellName: "Fire Breath",
    logLine: { timestamp: at(ms) },
    ...(level === undefined ? {} : { level }),
  });
  const evoker = (cutMs: number, releasedMs: number[]): any => ({
    id: "p1",
    name: "Evoker",
    spellCastEvents: [...releasedMs, cutMs]
      .sort((a, b) => a - b)
      .map((ms) => cast("357208", ms)),
    auraEvents: [],
    empowerStarts: [...releasedMs, cutMs].map((ms) => emp(ms)),
    empowerEnds: releasedMs.map((ms) => emp(ms + 700, 1)),
    empowerInterrupts: [emp(cutMs + 70, 0)],
  });

  it("a hold never released owns no line (GH #183)", () => {
    expect(
      scan(evoker(35_400, [10_000, 35_990]), [
        "0:10  [PRESS]   1(DEvoker) (Devastation Evoker): Fire Breath (30s cd, back 0:30)",
        "0:35  [PRESS]   1(DEvoker) (Devastation Evoker): Fire Breath (30s cd, back 1:05)",
      ]),
    ).toEqual([]);
  });

  it("a hold never released is still a next press: it could not start on cooldown (GH #183)", () => {
    const seen = scan(evoker(20_000, [10_000]), [
      "0:10  [PRESS]   1(DEvoker) (Devastation Evoker): Fire Breath (30s cd, back 0:40)",
    ]);
    expect(seen.map((v) => v.kind)).toEqual(["backBeforeNextPress"]);
    expect(seen[0]!.detail).toContain("pressed 0:20");
  });
});

describe("offListPressLine — scan artefacts (GH #179)", () => {
  it("a press after the round's end of play is no next press (Shuffle preparation, c5b55e06 r1)", () => {
    // Camouflage at 0:00, the round over at 0:14, pressed again at 0:48 in
    // the next round's preparation (Arena Preparation resets cooldowns)
    const unit = {
      id: "p1",
      name: "Hunter",
      spellCastEvents: [cast("199483", 431), cast("199483", 48_000)],
      auraEvents: [],
    };
    const line = [
      "0:00  [PRESS]   1(SHunter) (Survival Hunter): Camouflage (60s cd, back 1:00)",
    ];
    expect(scan(unit, line, undefined, at(14_000))).toEqual([]);
    expect(scan(unit, line, undefined, at(60_000)).map((v) => v.kind)).toEqual([
      "backBeforeNextPress",
    ]);
  });

  // Sprint pressed at 0:10 on itself, its REMOVED at 0:22 (12 s against a
  // printed 8 s); `filler` rows from the round's units up to `quietFromMs`,
  // swing misses (`missesIn` only, never mirrored into the action lists)
  // after it when `missesAfter`
  const sprinter = (quietFromMs: number, missesAfter = false): any => {
    const filler: any[] = [];
    for (let ms = 10_200; ms <= 21_800; ms += 200)
      if (ms <= quietFromMs)
        filler.push({
          logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: at(ms) },
          timestamp: at(ms),
          spellId: "1",
          srcUnitId: "p1",
        });
    const misses: any[] = [];
    if (missesAfter)
      for (let ms = 10_200; ms <= 21_800; ms += 200)
        if (ms > quietFromMs)
          misses.push({
            logLine: { event: LogEvent.SWING_MISSED, timestamp: at(ms) },
            timestamp: at(ms),
            missType: "MISS",
            srcUnitId: "p2",
            destUnitId: "p1",
          });
    return {
      id: "p1",
      name: "Rogue",
      spellCastEvents: [{ ...cast("2983", 10_000), destUnitId: "p1" }],
      actionOut: filler,
      missesIn: misses,
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "2983", 10_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "2983", 22_000),
      ],
    };
  };
  const sprintLine = [
    "0:10  [PRESS]   1(ORogue) (Outlaw Rogue): Sprint (60s cd, lasts 8s, back 1:10)",
  ];

  it("a REMOVED the log wrote after the round's end of play is no overshoot reading (T40: a press 2 s before the last death)", () => {
    const unit = {
      id: "p1",
      name: "Rogue",
      spellCastEvents: [{ ...cast("2983", 10_000), destUnitId: "p1" }],
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "2983", 10_000),
        aura(LogEvent.SPELL_AURA_REMOVED, "2983", 13_000),
      ],
    };
    // the round ran on: the aura ended early inside it
    // …and T141's inventory of it: a plain REMOVED, the sprinter's own
    // aura, no action of theirs in its instant
    expect(scan(unit, sprintLine).map((v) => v.kind)).toEqual([
      "no cause row | self | other",
      "lastsOvershoot",
    ]);
    // the round ended at 0:12: the REMOVED is a row of what came after
    expect(scan(unit, sprintLine, undefined, at(12_000))).toEqual([]);
  });

  // T397: a REMOVED the log re-states at once (an APPLIED in the next ms)
  const restated = (castAt?: number, appliedAt = 13_001) => ({
    id: "p1",
    name: "Rogue",
    spellCastEvents: [
      { ...cast("2983", 10_000), destUnitId: "p1" },
      ...(castAt !== undefined
        ? [{ ...cast("2983", castAt), destUnitId: "p1" }]
        : []),
    ],
    auraEvents: [
      aura(LogEvent.SPELL_AURA_APPLIED, "2983", 10_000),
      aura(LogEvent.SPELL_AURA_REMOVED, "2983", 11_000),
      aura(LogEvent.SPELL_AURA_APPLIED, "2983", appliedAt - 2_000),
      aura(LogEvent.SPELL_AURA_REMOVED, "2983", 13_000),
    ],
  });

  it("a re-statement with a press of the spell around it is a later application: no life read (codex 85-tk-L8-T397-1 #3)", () => {
    // the next press's SUCCESS 6 ms after its re-stated rows (12.1.5)
    // (its line's `back 1:10` against that press is another check)
    expect(
      scan(restated(11_007), sprintLine).filter(
        (v) => v.kind !== "backBeforeNextPress",
      ),
    ).toEqual([]);
  });

  it("a re-statement with no press around it is the same aura: the reading runs on to its real end (codex 85-tk-L8-T397-1b #2, a Rewind)", () => {
    const seen = scan(restated(), sprintLine);
    expect(seen.map((v) => v.kind)).toEqual([
      "no cause row | self | other",
      "lastsOvershoot",
    ]);
    // read to the REMOVED at 13 s, not the re-stated one at 11 s
    expect(seen[0]!.detail).toContain("3.0s");
  });

  it("an APPLIED stamped before the REMOVED is no re-statement (codex 85-tk-L8-T397-1b #3)", () => {
    // applied at 10.999, logged after the REMOVED at 11.000: the REMOVED
    // ends the run
    const u = restated(undefined, 12_999);
    u.auraEvents = [
      aura(LogEvent.SPELL_AURA_APPLIED, "2983", 10_000),
      aura(LogEvent.SPELL_AURA_REMOVED, "2983", 11_000),
      aura(LogEvent.SPELL_AURA_APPLIED, "2983", 10_999),
    ];
    expect(scan(u, sprintLine).map((v) => v.kind)).toEqual([
      "no cause row | self | other",
      "lastsOvershoot",
    ]);
  });

  it("a REMOVED the log wrote on time past the printed length is lastsBeyond", () => {
    expect(scan(sprinter(Infinity), sprintLine).map((v) => v.kind)).toEqual([
      "lastsBeyond",
    ]);
  });

  it("a REMOVED past the round's end of play is no lastsBeyond or stall reading either (codex 80-PIPE-54-B53)", () => {
    // the round ended at 0:15, inside the printed 8 s; the REMOVED at 0:22
    // is a row of what came after, with the log busy or silent before it
    expect(scan(sprinter(Infinity), sprintLine, undefined, at(15_000))).toEqual(
      [],
    );
    expect(scan(sprinter(17_000), sprintLine, undefined, at(15_000))).toEqual(
      [],
    );
    // a REMOVED on the round's last millisecond is still read
    expect(
      scan(sprinter(Infinity), sprintLine, undefined, at(22_000)).map(
        (v) => v.kind,
      ),
    ).toEqual(["lastsBeyond"]);
  });

  it("a REMOVED in the burst after a log silence across the printed end is a stall (5b724629 r5)", () => {
    // no row from anyone 0:17–0:22, the REMOVED in the flush at 0:22
    const seen = scan(sprinter(17_000), sprintLine);
    expect(seen.map((v) => v.kind)).toEqual(["lastsLogStall"]);
    expect(seen[0]!.detail).toContain("5.0s log silence");
  });

  it("a silence that began after the printed end explains nothing", () => {
    // rows up to 0:20 (past 0:18.65), quiet to 0:22
    expect(scan(sprinter(20_000), sprintLine).map((v) => v.kind)).toEqual([
      "lastsBeyond",
    ]);
  });

  it("a silence that opened inside the overshoot slack, past the printed end, explains nothing (codex review)", () => {
    // rows up to 0:18.2 — 0.2 s past the printed 0:18, inside the slack
    expect(scan(sprinter(18_200), sprintLine).map((v) => v.kind)).toEqual([
      "lastsBeyond",
    ]);
  });

  it("heal-absorb rows logged through the gap mean the log never went quiet (codex review)", () => {
    const u = sprinter(17_000);
    u.healAbsorbsIn = [];
    for (let ms = 17_200; ms <= 21_800; ms += 200)
      u.healAbsorbsIn.push({
        timestamp: at(ms),
        absorbSpellId: "223929",
        absorbedAmount: 1000,
        logLine: {
          event: "SPELL_HEAL_ABSORBED" as LogEvent,
          timestamp: at(ms),
        },
      });
    expect(scan(u, sprintLine).map((v) => v.kind)).toEqual(["lastsBeyond"]);
  });

  it("swing misses logged through the gap mean the log never went quiet (codex review)", () => {
    expect(scan(sprinter(17_000, true), sprintLine).map((v) => v.kind)).toEqual(
      ["lastsBeyond"],
    );
  });
});

describe("offListPressLine — a press logged under its button's alias (bundle C review 80-WSL-BWC-1 #2)", () => {
  // Heroic Leap logs its press as 52174; the 6544 button carries the cooldown
  // (`pressButtonId`, the renderer's own resolution)
  const warrior = (ms: number[]) => ({
    id: "p1",
    name: "Warrior",
    spellCastEvents: ms.map((t) => {
      const c = cast("52174", t);
      c.spellName = "Heroic Leap";
      return c;
    }),
    auraEvents: [],
  });
  const LINE = (t: string, back: string) =>
    `${t}  [PRESS]   1(AWarrior) (Arms Warrior): Heroic Leap (45s cd, back ${back})`;

  it("its line is matched to the 52174 row: a second line with one row is noPress", () => {
    expect(scan(warrior([166_873]), [LINE("2:46", "3:31")])).toEqual([]);
    expect(
      scan(warrior([166_873]), [
        LINE("2:46", "3:31"),
        LINE("2:46", "3:31"),
      ]).map((v) => v.kind),
    ).toEqual(["noPress"]);
  });

  it("a 52174 row is the next press a `back` is checked against", () => {
    const seen = scan(warrior([166_873, 196_900]), [
      LINE("2:46", "3:31"),
      LINE("3:16", "4:01"),
    ]);
    expect(seen.map((v) => v.kind)).toEqual(["backBeforeNextPress"]);
    expect(seen[0]!.detail).toContain("pressed 3:16");
  });
});

it("GH #179: scan5 reads the Timewalker floor from the same Time Spiral copy as the producer", () => {
  // each spec's line as the producer renders it: Augmentation's copy is a
  // floor (`10s+`), Devastation's is not (codex 85-tk-L2-T542-1 #5)
  const lineOf = (spec: CombatUnitSpec) =>
    `0:10  [PRESS]   1(Evoker) (Augmentation Evoker): Time Spiral (lasts 10s${spec === CombatUnitSpec.Evoker_Augmentation ? "+" : ""}, 120s cd)`;
  const evoker = {
    id: "p1",
    name: "Evoker",
    spec: CombatUnitSpec.Evoker_Augmentation,
    spellCastEvents: [{ ...cast("374968", 10_000), destUnitId: "p2" }],
    auraEvents: [],
  };
  const priest = {
    id: "p2",
    auraEvents: [
      { ...aura(LogEvent.SPELL_AURA_APPLIED, "375254", 10_000), destUnitId: "p2" },
      { ...aura(LogEvent.SPELL_AURA_REMOVED, "375254", 10_900 + 10_000), destUnitId: "p2" },
    ],
    actionOut: Array.from({ length: 54 }, (_, i) =>
      cast("1", 10_100 + i * 200),
    ),
  };
  const check = (unit: typeof evoker) =>
    scan(unit, [lineOf(unit.spec)], priest).filter(({ kind }) => kind === "lastsBeyond");
  expect(check({ ...evoker, spec: CombatUnitSpec.Evoker_Devastation })).toHaveLength(1);
  expect(check(evoker)).toHaveLength(0);
});
