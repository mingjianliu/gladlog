/**
 * FIX-CCREASON (2026-12-27, user ruling C on IMM-01): an enemy control logged
 * IMMUNE whose DR family reads Immune off the control history AND whose target
 * held an immunity aura that stops that very control. The log gives neither as
 * the cause, so the `[CC AVOIDED?]` line lists both (`Possible explanations include
 * X and DR: …`), and one legend (printed with any line that states a DR reading) says what that is. Before, it
 * named the DR reading alone (full217 r2 1:33.859: Blessing of Protection went
 * up 539 ms before a Cheap Shot's IMMUNE row, after the Cheap Shot's own cast
 * row, so the sweep's at-the-cast reading credited nothing).
 *
 * End to end: the real cast sweep into the real line, then the real gate.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import {
  CC_AVOIDED_SEVERAL_LEGEND,
  POSSIBLE_EXPLANATIONS_RE_SRC,
  possibleExplanations,
} from "../src/context/timelineSections/setup";
import { ensureAnalysisData } from "../src/data/ensure";
import { getEnglishSpellName } from "../src/data/spellEffectData";
import {
  analyzePlayerCCAndTrinket,
  CC_AVOIDANCE_BUFF_SPELLS,
  failedControlEffects,
  immunityAuraAtMiss,
  immunityAurasAtMiss,
} from "../src/utils/ccTrinketAnalysis";
import { DR_RESET_CUTOVER_EPOCH_MS } from "../src/utils/drAnalysis";
import { RESYNC_BATCH_SPAN_MS } from "../src/utils/resyncBatch";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = DR_RESET_CUTOVER_EPOCH_MS + 86_400_000;
/** the miss row's instant, ms from the start, and its log line */
const MISS = 60_000;
const MISS_LINE = 1000;

const CHEAP_SHOT = "1833"; // stun, physical
const STORM_BOLT = "132169"; // stun
const CHASTISE_STUN = "200200"; // stun
const HOJ = "853"; // stun, Holy
const TRAP_CAST = "187650"; // filed Physical
const TRAP = "3355"; // incapacitate, Frost
const HEX = "51514"; // incapacitate
const CHASTISE_INCAP = "200196"; // incapacitate

const BOP = "1022"; // DB2 school immunity: physical
const PEACEWEAVER = "353319"; // DB2 school immunity: all but physical
const SPELL_REFLECTION = "23920"; // no immunity effect
const SHROUD = "378464"; // DB2 mechanic immunity, one charge per control
const PSYCHIC_SHROUD = "1246965"; // the same, on another list of mechanics
const DIVINE_SHIELD = "642"; // DB2 school immunity: every school
const CHASTISE_CAST = "88625"; // its control lives on 200200 / 200196
const SILENCE = "15487"; // mechanic 9, which Psychic Shroud does not list
/** the source the log writes when it gives none */
const NIL = "0000000000000000";

type Row = {
  ev: "APPLIED" | "REMOVED" | "REMOVED_DOSE" | "APPLIED_DOSE";
  id: string;
  /** ms from the miss row */
  at: number;
  /** log line from the miss row's (default: by time); null: the row carries
   * no line index */
  line?: number | null;
  by?: string;
};
/** another miss row of the round */
type Miss = {
  id: string;
  /** ms from the miss row */
  at?: number;
  /** log line from the miss row's */
  line: number;
  type?: string;
  by?: string;
};

/** two applications of a family, the next one Immune */
const STUNNED_TWICE: [string, number, number][] = [
  [CHASTISE_STUN, 33, 36],
  [STORM_BOLT, 51, 52.5],
];
const INCAPPED_TWICE: [string, number, number][] = [
  [HEX, 26, 27],
  [CHASTISE_INCAP, 45, 46],
];

const lines = (opts: Parameters<typeof timeline>[0]): string[] =>
  timeline(opts).filter((l) => /^\d+:\d\d {2}\[CC AVOIDED\?\]/.test(l));

function timeline(opts: {
  cast?: string;
  effect: string;
  name: string;
  /** the cast's SUCCESS row, ms from the miss row; absent: no cast row */
  castAt?: number;
  dr?: [string, number, number][];
  auras?: Row[];
  /** another IMMUNE row of the same effect, ms after the first, no cast row */
  secondMissAt?: number;
  missType?: string;
  /** more miss rows on the player, under the same name */
  misses?: Miss[];
  /** the same cast again, ms after the miss row, landing 100 ms later */
  recastAt?: number;
  /** the miss row's own fraction of a millisecond (4-decimal logs) */
  missFraction?: number;
}): string[] {
  const recast: [string, number, number][] =
    opts.recastAt === undefined
      ? []
      : [[opts.effect, (MISS + opts.recastAt + 100) / 1000, 62]];
  const history = [...(opts.dr ?? []), ...recast].flatMap(([id, from, to]) => [
    makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      id,
      T0 + from * 1000,
      "E1",
      "P1",
    ),
    makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, id, T0 + to * 1000, "E1", "P1"),
  ]);
  const auras = (opts.auras ?? []).map((r) => {
    const e = makeAuraEvent(
      `SPELL_AURA_${r.ev}` as LogEvent,
      r.id,
      T0 + MISS + r.at,
      r.by ?? "P2",
      "P1",
      "BUFF",
    );
    (e as { srcUnitName: string }).srcUnitName =
      (r.by ?? "P2") === "P1" ? "Owner" : "Mate";
    (e.logLine as { lineIndex?: number }).lineIndex =
      r.line === null
        ? undefined
        : MISS_LINE + (r.line ?? Math.sign(r.at) * 10 + r.at / 1000);
    return e;
  });
  const at = T0 + MISS;
  const owner = makeUnit("P1", {
    name: "Owner",
    spec: CombatUnitSpec.Paladin_Holy,
    reaction: CombatUnitReaction.Friendly,
    auraEvents: [...history, ...auras].sort(
      (a, b) =>
        a.timestamp - b.timestamp ||
        (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
    ),
  });
  const rows: Miss[] = [
    { id: opts.effect, at: opts.missFraction, line: 0, type: opts.missType },
    ...(opts.secondMissAt === undefined
      ? []
      : [{ id: opts.effect, at: opts.secondMissAt, line: opts.secondMissAt }]),
    ...(opts.misses ?? []),
  ];
  (owner as unknown as { missesIn: unknown[] }).missesIn = rows
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.line - b.line)
    .map((r) => ({
      spellId: r.id,
      spellName: opts.name,
      srcUnitId: r.by ?? "E1",
      destUnitId: "P1",
      missType: r.type ?? "IMMUNE",
      timestamp: at + (r.at ?? 0),
      logLine: {
        event: LogEvent.SPELL_MISSED,
        timestamp: at + (r.at ?? 0),
        lineIndex: MISS_LINE + r.line,
      },
    }));
  const mate = makeUnit("P2", {
    name: "Mate",
    spec: CombatUnitSpec.Paladin_Retribution,
    reaction: CombatUnitReaction.Friendly,
  });
  const enemy = makeUnit("E1", {
    name: "EnemyE1",
    spec: CombatUnitSpec.Rogue_Subtlety,
    reaction: CombatUnitReaction.Hostile,
    spellCastEvents:
      opts.castAt === undefined
        ? []
        : [
            opts.castAt,
            ...(opts.recastAt === undefined ? [] : [opts.recastAt]),
          ].map((ms) =>
            makeSpellCastEvent(
              opts.cast ?? opts.effect,
              at + ms,
              "P1",
              "Owner",
              "E1",
              "EnemyE1",
            ),
          ),
  });
  const enemy2 = makeUnit("E2", {
    name: "EnemyE2",
    spec: CombatUnitSpec.Hunter_Survival,
    reaction: CombatUnitReaction.Hostile,
  });
  const friends = [owner, mate];
  const enemies = [enemy, enemy2];
  const all = [...friends, ...enemies] as ICombatUnit[];
  const combat = {
    startTime: T0,
    endTime: T0 + 120_000,
    startInfo: { zoneId: "1672" },
    units: Object.fromEntries(all.map((u) => [u.id, u])),
  };
  const dispel = {
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  };
  return buildMatchTimeline({
    owner,
    ownerSpec: "Holy Paladin",
    friends,
    enemies,
    allUnits: all,
    playerIdMap: new Map([
      ["Owner", 1],
      ["Mate", 2],
    ]),
    enemyIdMap: new Map([
      ["EnemyE1", 4],
      ["EnemyE2", 5],
    ]),
    matchStartMs: T0,
    matchEndMs: T0 + 120_000,
    isHealer: true,
    ownerCDs: [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: friends.map((f) =>
      analyzePlayerCCAndTrinket(f, enemies, combat as never),
    ),
    enemyCCSummaries: [],
    dispelSummary: dispel as never,
    enemyDispelSummary: dispel as never,
    pressureWindows: [],
    healingGaps: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    criticalWindowSeconds: new Set(),
    outgoingCCChains: [],
  } as never).split("\n");
}

const cheapShot = {
  effect: CHEAP_SHOT,
  name: "Cheap Shot",
  castAt: -800,
  dr: STUNNED_TWICE,
};
const bop: Row[] = [
  { ev: "APPLIED", id: BOP, at: -539 },
  { ev: "REMOVED", id: BOP, at: 1523 },
];
const both = (aura: string, family: string) =>
  `logged IMMUNE. Possible explanations include ${aura} and DR: ${family} Immune`;
const DIAMOND_ICE = "203337"; // the trap's other effect, same family, Frost
const only = (out: string[]): string => {
  expect(out).toHaveLength(1);
  return out[0]!;
};
const STUN_DR_ONLY = /logged IMMUNE \(DR: Stun Immune\)$/;

describe("[CC AVOIDED?] an immunity aura and the DR reading both stand", () => {
  it("full217 r2 1:33.859: Blessing of Protection up 539 ms before the Cheap Shot's IMMUNE, stun DR Immune → both", () => {
    expect(only(lines({ ...cheapShot, auras: bop }))).toMatch(
      /^1:00 {2}\[CC AVOIDED\?\] {3}1\(HPaladin\): Cheap Shot \(by 4\(SRogue\)[^)]*\) /,
    );
    expect(only(lines({ ...cheapShot, auras: bop }))).toContain(
      both("Blessing of Protection (from 2(RPaladin))", "Stun"),
    );
  });

  it("fresh156 r4 1:50.883: the effect's school decides, not the cast's (Freezing Trap 187650 → 3355 under Peaceweaver) → both", () => {
    const out = lines({
      cast: TRAP_CAST,
      effect: TRAP,
      name: "Freezing Trap",
      castAt: -209,
      dr: INCAPPED_TWICE,
      auras: [
        { ev: "APPLIED", id: PEACEWEAVER, at: -237, by: "P1" },
        { ev: "REMOVED", id: PEACEWEAVER, at: 1766, by: "P1" },
      ],
    });
    expect(only(out)).toContain(both("Peaceweaver (own)", "Incapacitate"));
  });

  it("the reason is the aura's own kind of control: one that does not stop it stays unnamed", () => {
    for (const id of [PEACEWEAVER, SPELL_REFLECTION])
      expect(
        only(
          lines({
            ...cheapShot,
            auras: [
              { ev: "APPLIED", id, at: -539 },
              { ev: "REMOVED", id, at: 1523 },
            ],
          }),
        ),
      ).toMatch(STUN_DR_ONLY);
    // a physical-only immunity against a Holy stun
    expect(
      only(
        lines({
          effect: HOJ,
          name: "Hammer of Justice",
          castAt: -800,
          dr: STUNNED_TWICE,
          auras: bop,
        }),
      ),
    ).toMatch(STUN_DR_ONLY);
  });

  it("an aura without the DR reading, and the DR reading without an aura: as before", () => {
    expect(only(lines({ ...cheapShot, dr: [], auras: bop }))).toMatch(
      /logged IMMUNE$/,
    );
    expect(only(lines(cheapShot))).toMatch(STUN_DR_ONLY);
  });

  it("an aura up at the cast keeps the sweep's own credit, DR reading or not", () => {
    const auras: Row[] = [
      { ev: "APPLIED", id: BOP, at: -900 },
      { ev: "REMOVED", id: BOP, at: 1523 },
    ];
    for (const dr of [STUNNED_TWICE, []])
      expect(only(lines({ ...cheapShot, dr, auras }))).toMatch(
        /logged IMMUNE; Blessing of Protection \(from 2\(RPaladin\)\) active$/,
      );
  });

  it("an aura that went up after the miss, or was gone before it, is not named", () => {
    for (const [from, to] of [
      [1, 1500],
      [-539, -1],
    ] as const)
      expect(
        only(
          lines({
            ...cheapShot,
            auras: [
              { ev: "APPLIED", id: BOP, at: from },
              { ev: "REMOVED", id: BOP, at: to },
            ],
          }),
        ),
      ).toMatch(STUN_DR_ONLY);
    // the last millisecond on either side is named
    for (const [from, to] of [
      [-1, 1500],
      [-539, 1],
    ] as const)
      expect(
        only(
          lines({
            ...cheapShot,
            auras: [
              { ev: "APPLIED", id: BOP, at: from },
              { ev: "REMOVED", id: BOP, at: to },
            ],
          }),
        ),
      ).toContain(both("Blessing of Protection (from 2(RPaladin))", "Stun"));
  });

  it("an aura row in the miss's own millisecond: either log order reads the same (not named — the order does not settle it)", () => {
    for (const line of [-1, 1]) {
      expect(
        only(
          lines({
            ...cheapShot,
            auras: [
              { ev: "APPLIED", id: BOP, at: 0, line },
              { ev: "REMOVED", id: BOP, at: 1500 },
            ],
          }),
        ),
      ).toMatch(STUN_DR_ONLY);
      expect(
        only(
          lines({
            ...cheapShot,
            auras: [
              { ev: "APPLIED", id: BOP, at: -539 },
              { ev: "REMOVED", id: BOP, at: 0, line },
            ],
          }),
        ),
      ).toMatch(STUN_DR_ONLY);
    }
  });
});

describe("[CC AVOIDED?] an aura that spends a charge per control is named only when the log shows it spent", () => {
  const shroud = (rows: Row[], at = -464) =>
    only(
      lines({
        ...cheapShot,
        auras: [{ ev: "APPLIED", id: SHROUD, at, by: "P1" }, ...rows],
      }),
    );
  const named = both("Nullifying Shroud (own)", "Stun");

  it("full422 r5 0:42.821: the Shroud REMOVED 1 ms after the miss → both", () => {
    expect(shroud([{ ev: "REMOVED", id: SHROUD, at: 1, by: "P1" }])).toContain(
      named,
    );
  });

  it("a charge taken off (REMOVED_DOSE) at the miss → both", () => {
    expect(
      shroud([
        { ev: "REMOVED_DOSE", id: SHROUD, at: 1, by: "P1" },
        { ev: "REMOVED", id: SHROUD, at: 2500, by: "P1" },
      ]),
    ).toContain(named);
  });

  it("REMOVED in the miss's own millisecond, on either side of its row → both", () => {
    for (const line of [-1, 1])
      expect(
        shroud([{ ev: "REMOVED", id: SHROUD, at: 0, line, by: "P1" }]),
      ).toContain(named);
  });

  it("the charge's row counts to RESYNC_BATCH_SPAN_MS after the miss, and not past it", () => {
    for (const ev of ["REMOVED", "REMOVED_DOSE"] as const) {
      const spentAt = (at: number, line?: number) =>
        shroud([
          { ev, id: SHROUD, at, by: "P1", ...(line ? { line } : {}) },
          ...(ev === "REMOVED_DOSE"
            ? [{ ev: "REMOVED" as const, id: SHROUD, at: 2500, by: "P1" }]
            : []),
        ]);
      expect(spentAt(RESYNC_BATCH_SPAN_MS)).toContain(named);
      expect(spentAt(RESYNC_BATCH_SPAN_MS + 1)).toMatch(STUN_DR_ONLY);
      expect(spentAt(0, -1)).toContain(named);
      expect(spentAt(0, 1)).toContain(named);
    }
  });

  it("a Shroud that went up in the miss's own millisecond is not named in either log order, spent or not", () => {
    for (const line of [-1, 1])
      expect(
        only(
          lines({
            ...cheapShot,
            auras: [
              { ev: "APPLIED", id: SHROUD, at: 0, line, by: "P1" },
              { ev: "REMOVED", id: SHROUD, at: 1, by: "P1" },
            ],
          }),
        ),
      ).toMatch(STUN_DR_ONLY);
  });

  it("full197 r6 1:43.379: no charge spent, a second one added 2.35 s later → DR alone", () => {
    expect(
      shroud(
        [
          { ev: "APPLIED_DOSE", id: SHROUD, at: 2347, by: "P1" },
          { ev: "REMOVED", id: SHROUD, at: 5372, by: "P1" },
        ],
        -66,
      ),
    ).toMatch(STUN_DR_ONLY);
  });
});

describe("[CC AVOIDED?] whose row takes the aura off, and when", () => {
  const BOTH = both("Blessing of Protection (from 2(RPaladin))", "Stun");
  const line = (auras: Row[], more: object = {}) =>
    only(lines({ ...cheapShot, ...more, auras }));
  const up: Row = { ev: "APPLIED", id: BOP, at: -539 };

  it("a REMOVED in the miss's millisecond with no source in the log is this aura's: not named, either order", () => {
    for (const l of [-1, 1])
      expect(
        line([up, { ev: "REMOVED", id: BOP, at: 0, line: l, by: NIL }]),
      ).toMatch(STUN_DR_ONLY);
  });

  it("a REMOVED of another source's copy is not this aura's: named, either order", () => {
    for (const l of [-1, 1])
      expect(
        line([
          up,
          { ev: "REMOVED", id: BOP, at: 0, line: l, by: "P9" },
          { ev: "REMOVED", id: BOP, at: 1500 },
        ]),
      ).toContain(BOTH);
  });

  it("two sources' copies of one aura: the one read is the latest, and only its own REMOVED ends it", () => {
    const two: Row[] = [
      { ev: "APPLIED", id: BOP, at: -700 },
      { ev: "APPLIED", id: BOP, at: -300, by: "P1" },
    ];
    expect(line([...two, { ev: "REMOVED", id: BOP, at: 0 }])).toContain(
      both("Blessing of Protection (own)", "Stun"),
    );
    // the other copy is no longer tracked then: nothing is named
    expect(line([...two, { ev: "REMOVED", id: BOP, at: 0, by: "P1" }])).toMatch(
      STUN_DR_ONLY,
    );
  });

  it("an aura APPLIED with no source in the log: its REMOVED cannot be told, not named", () => {
    expect(
      line([
        { ev: "APPLIED", id: BOP, at: -539, by: NIL },
        { ev: "REMOVED", id: BOP, at: -100 },
      ]),
    ).toMatch(STUN_DR_ONLY);
  });

  it("no line index: REMOVED 1 ms before the miss is before it; in its millisecond, not named; after, named", () => {
    for (const [at, named] of [
      [-1, false],
      [0, false],
      [1, true],
    ] as const) {
      const out = line([
        { ...up, line: null },
        { ev: "REMOVED", id: BOP, at, line: null },
      ]);
      if (named) expect(out).toContain(BOTH);
      else expect(out).toMatch(STUN_DR_ONLY);
    }
  });

  it("4-decimal stamps: one millisecond is the whole one", () => {
    // gone 0.3 ms before the miss's millisecond
    expect(line([up, { ev: "REMOVED", id: BOP, at: -0.3 }])).toMatch(
      STUN_DR_ONLY,
    );
    // in it, 0.2 ms before the row / 0.2 ms after it
    for (const at of [0.2, 0.6])
      expect(
        line([up, { ev: "REMOVED", id: BOP, at }], { missFraction: 0.4 }),
      ).toMatch(STUN_DR_ONLY);
    expect(
      line(
        [
          { ev: "APPLIED", id: BOP, at: 0.2 },
          { ev: "REMOVED", id: BOP, at: 1500 },
        ],
        { missFraction: 0.4 },
      ),
    ).toMatch(STUN_DR_ONLY);
  });

  it("a charge taken off by another source's row is not this Shroud's; by a row with no source, it is", () => {
    const spentBy = (by: string) =>
      line([
        { ev: "APPLIED", id: SHROUD, at: -464, by: "P1" },
        { ev: "REMOVED", id: SHROUD, at: 1, by },
        { ev: "REMOVED", id: SHROUD, at: 2500, by: "P1" },
      ]);
    expect(spentBy("P9")).toMatch(STUN_DR_ONLY);
    expect(spentBy(NIL)).toContain(both("Nullifying Shroud (own)", "Stun"));
  });

  it("two auras that both stop it: one is named, the same one in either log order", () => {
    for (const l of [-1, 1])
      expect(
        line([
          { ev: "APPLIED", id: BOP, at: -539, line: -20 },
          { ev: "APPLIED", id: DIVINE_SHIELD, at: -539, line: -20 + l },
          { ev: "REMOVED", id: BOP, at: 1500 },
          { ev: "REMOVED", id: DIVINE_SHIELD, at: 1500 },
        ]),
      ).toContain(both("Divine Shield (from 2(RPaladin))", "Stun"));
  });
});

describe("immunityAurasAtMiss: every aura that stops the control, and why one is not named", () => {
  const judge = (
    rows: [LogEvent, string, number, string?][],
    effects = [CHEAP_SHOT],
    info?: object,
  ) =>
    immunityAurasAtMiss(
      {
        info,
        auraEvents: rows.map(([ev, id, at, by]) =>
          makeAuraEvent(ev, id, T0 + MISS + at, by ?? "P2", "P1", "BUFF"),
        ),
      } as never,
      { missType: "IMMUNE", timestamp: T0 + MISS },
      effects,
      { logStartMs: T0 },
    ).map((b) => [b.spellId, b.notNamed]);
  const { SPELL_AURA_APPLIED: ON, SPELL_AURA_REMOVED: OFF } = LogEvent;

  it("two that stop it, one of them by a charge spent 1 ms later: both stand, whichever is named", () => {
    expect(
      judge([
        [ON, SHROUD, -464, "P1"],
        [ON, DIVINE_SHIELD, -300],
        [OFF, SHROUD, 1, "P1"],
      ]),
    ).toEqual([
      [DIVINE_SHIELD, undefined],
      [SHROUD, undefined],
    ]);
  });

  it("the reason of each one left out: its charge unspent, taken off in the row's millisecond, no source", () => {
    expect(
      judge([
        [ON, SHROUD, -464, "P1"],
        [ON, BOP, -300],
        [ON, DIVINE_SHIELD, -200, NIL],
        [OFF, BOP, 0],
      ]),
    ).toEqual([
      [DIVINE_SHIELD, "no source"],
      [BOP, "same millisecond"],
      [SHROUD, "charge not spent"],
    ]);
  });

  it("one that does not stop the control is not on the list at all (Psychic Shroud against a silence)", () => {
    expect(judge([[ON, PSYCHIC_SHROUD, -300, "P1"]], [SILENCE])).toEqual([]);
    expect(judge([[ON, PSYCHIC_SHROUD, -300, "P1"]])).toEqual([
      [PSYCHIC_SHROUD, "charge not spent"],
    ]);
  });

  it("an empty source is not the all-zero one: any REMOVED is read as that aura's, so it is named", () => {
    expect(judge([[ON, BOP, -300, ""]])).toEqual([[BOP, undefined]]);
    expect(
      judge([
        [ON, BOP, -300, ""],
        [OFF, BOP, -100, "P9"],
      ]),
    ).toEqual([]);
    // up in the log's own start list, which gives no source
    const start = { interestingAurasJSON: `["${DIVINE_SHIELD}"]` };
    expect(
      immunityAuraAtMiss(
        { info: start, auraEvents: [] } as never,
        { missType: "IMMUNE", timestamp: T0 + 1000 },
        [CHEAP_SHOT],
        { logStartMs: T0 },
      ),
    ).toMatchObject({ spellId: DIVINE_SHIELD, srcId: "" });
  });
});

describe("possibleExplanations", () => {
  it("lists what it is given, in order", () => {
    expect(possibleExplanations([])).toBe("");
    expect(possibleExplanations(["A"])).toBe(
      ". Possible explanations include A",
    );
    expect(possibleExplanations(["A", "B"])).toBe(
      ". Possible explanations include A and B",
    );
    expect(possibleExplanations(["A", "B", "C"])).toBe(
      ". Possible explanations include A, B, and C",
    );
  });

  it("every listed aura's name can stand in the list: none holds a mark the gate reads as a separator", () => {
    expect(CC_AVOIDANCE_BUFF_SPELLS.size).toBeGreaterThan(20);
    const clause = new RegExp(`^${POSSIBLE_EXPLANATIONS_RE_SRC}$`);
    for (const [id, listed] of CC_AVOIDANCE_BUFF_SPELLS)
      for (const name of [listed, getEnglishSpellName(id, listed)]) {
        expect(name, id).not.toMatch(/[;.,—]/);
        for (const source of ["", " (own)", " (from 2(RPaladin))"])
          expect(
            possibleExplanations([`${name}${source}`, "DR: Stun Immune"]),
            id,
          ).toMatch(clause);
      }
  });

  it("the legend, word for word", () => {
    expect(CC_AVOIDED_SEVERAL_LEGEND).toEqual([
      "    `Possible explanations include …` = each item listed may explain the IMMUNE: an aura is an immunity that had been on that",
      "    player and can stop that control; `DR: <family> Immune` is the computation above. When several auras could block the",
      "    control, only one is shown alongside DR. The log does not identify the cause: never state any of them as the cause.",
    ]);
  });
});

describe("[CC AVOIDED?] the aura is asked about the very effect the DR family is read from", () => {
  const spans = (id: string): Row[] => [
    { ev: "APPLIED", id, at: -150 },
    { ev: "REMOVED", id, at: 1500 },
  ];
  /** the trap's cast row IMMUNE at line 0, its effect's row beside it */
  const trap = (effectRow: Partial<Miss>) =>
    only(
      lines({
        cast: TRAP_CAST,
        effect: TRAP_CAST,
        name: "Freezing Trap",
        castAt: -209,
        dr: INCAPPED_TWICE,
        auras: spans(PEACEWEAVER),
        misses: [{ id: TRAP, line: 1, ...effectRow }],
      }),
    );

  it("Freezing Trap's cast row 187650 (Physical) beside its effect 3355 (Frost), both IMMUNE, either order: Peaceweaver is named", () => {
    for (const line of [-1, 1])
      expect(trap({ line })).toContain(
        both("Peaceweaver (from 2(RPaladin))", "Incapacitate"),
      );
  });

  it("the trap's two effects of one family, 3355 and 203337, both IMMUNE beside the cast's row: the set read off the round's own rows holds both", () => {
    for (const line of [-1, 1]) {
      const rows = {
        misses: [
          { id: TRAP, line },
          { id: DIAMOND_ICE, line: 2 * line },
        ],
      };
      const named = (auraId: string) =>
        only(
          lines({
            cast: TRAP_CAST,
            effect: TRAP_CAST,
            name: "Freezing Trap",
            castAt: -209,
            dr: INCAPPED_TWICE,
            auras: [
              { ev: "APPLIED", id: auraId, at: -150 },
              { ev: "REMOVED", id: auraId, at: 1500 },
            ],
            ...rows,
          }),
        );
      expect(named(PEACEWEAVER)).toContain(
        both("Peaceweaver (from 2(RPaladin))", "Incapacitate"),
      );
    }
    const at = [row(TRAP_CAST), row(TRAP), row(DIAMOND_ICE)];
    for (const own of at)
      expect(
        [...failedControlEffects(at, own, TRAP_CAST).effectIds].sort(),
      ).toEqual([DIAMOND_ICE, TRAP]);
  });

  it("the effect's row failed another way, or 1 ms off: it is not the cast row's effect, no cause at all", () => {
    for (const row of [{ type: "MISS" }, { at: 1 }])
      expect(trap(row)).toMatch(/logged IMMUNE$/);
  });

  it("two effects of one cast under two families: neither reading is stated", () => {
    for (const line of [-1, 1])
      expect(
        only(
          lines({
            cast: CHASTISE_CAST,
            effect: CHASTISE_STUN,
            name: "Holy Word: Chastise",
            castAt: -400,
            dr: [...STUNNED_TWICE, ...INCAPPED_TWICE],
            auras: spans(PEACEWEAVER),
            misses: [{ id: CHASTISE_INCAP, line }],
          }),
        ),
      ).toMatch(/logged IMMUNE$/);
  });

  // The readings themselves: where the aura was up at the row, the sweep's
  // own credit comes first and the line never asks (`ccAvoidedInstances`).
  const row = (id: string, missType = "IMMUNE", srcUnitId = "E1", ms = 0) =>
    ({
      spellId: id,
      missType,
      srcUnitId,
      timestamp: T0 + MISS + ms,
    }) as never;
  const causes = (
    rows: never[],
    at: number,
    cast: string | undefined,
    auraId: string,
  ) => {
    const { family, effectIds } = failedControlEffects(rows, rows[at]!, cast);
    const ev = (event: LogEvent, ms: number) =>
      makeAuraEvent(event, auraId, T0 + MISS + ms, "P2", "P1", "BUFF");
    return {
      family,
      effectIds: [...effectIds].sort(),
      aura: immunityAuraAtMiss(
        {
          auraEvents: [
            ev(LogEvent.SPELL_AURA_APPLIED, -150),
            ev(LogEvent.SPELL_AURA_REMOVED, 1),
          ],
        } as never,
        rows[at]!,
        effectIds,
      )?.spellId,
    };
  };

  it("both rows of the trap read the one effect 3355, with the cast known or not: never Blessing of Protection", () => {
    for (const rows of [
      [row(TRAP_CAST), row(TRAP)],
      [row(TRAP), row(TRAP_CAST)],
    ])
      for (const at of [0, 1])
        for (const cast of [TRAP_CAST, undefined])
          for (const [auraId, aura] of [
            [BOP, undefined],
            [PEACEWEAVER, PEACEWEAVER],
          ] as const)
            expect(causes(rows, at, cast, auraId)).toEqual({
              family: "Incapacitate",
              effectIds: [TRAP],
              aura,
            });
  });

  it("two casters in one millisecond: a cast row does not borrow the other's effect", () => {
    const rows = [row(TRAP_CAST), row(TRAP, "IMMUNE", "E2")];
    expect(causes(rows, 0, TRAP_CAST, PEACEWEAVER)).toEqual({
      family: undefined,
      effectIds: [],
      aura: undefined,
    });
    expect(causes(rows, 1, undefined, PEACEWEAVER)).toEqual({
      family: "Incapacitate",
      effectIds: [TRAP],
      aura: PEACEWEAVER,
    });
  });

  it("two effects of one family beside each other: the aura has to stop both", () => {
    const at = { missType: "IMMUNE", timestamp: T0 + MISS };
    const unit = {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          BOP,
          T0 + MISS - 150,
          "P2",
          "P1",
          "BUFF",
        ),
      ],
    } as never;
    expect(immunityAuraAtMiss(unit, at, [CHEAP_SHOT])?.spellId).toBe(BOP);
    for (const ids of [[CHEAP_SHOT, HOJ], [HOJ, CHEAP_SHOT], []])
      expect(immunityAuraAtMiss(unit, at, ids)).toBeUndefined();
  });

  it("Psychic Shroud 1246965 is named only against a mechanic its DB2 row lists: a stun, no silence", () => {
    expect(
      causes([row(CHEAP_SHOT)], 0, undefined, PSYCHIC_SHROUD),
    ).toMatchObject({ family: "Stun", aura: PSYCHIC_SHROUD });
    expect(causes([row(SILENCE)], 0, undefined, PSYCHIC_SHROUD)).toMatchObject({
      family: "Silence",
      aura: undefined,
    });
  });
});

describe("[CC AVOIDED?] the legend of a DR reading: printed once, only with a line that states one", () => {
  const DR_LEGEND = "`DR: <family> Immune` on a [CC AVOIDED?] line";
  const legendOf = (out: string[]) => ({
    dr: out.filter((l) => l.includes(DR_LEGEND)).length,
    either: out.filter((l) =>
      l.includes("never state any of them as the cause"),
    ).length,
  });

  it("DR alone: the line is unchanged and the DR legend is there, without the part on several", () => {
    const out = timeline(cheapShot);
    expect(only(lines(cheapShot))).toMatch(STUN_DR_ONLY);
    expect(legendOf(out)).toEqual({ dr: 1, either: 0 });
  });

  it("both: the whole legend, once, before the first line", () => {
    const out = timeline({ ...cheapShot, auras: bop });
    expect(legendOf(out)).toEqual({ dr: 1, either: 1 });
    expect(out.findIndex((l) => l.includes(DR_LEGEND))).toBeLessThan(
      out.findIndex((l) => l.startsWith("1:00  [CC AVOIDED?]")),
    );
  });

  it("two auras could block it: the line shows one, and the legend says only one is shown", () => {
    const out = timeline({
      ...cheapShot,
      auras: [
        ...bop,
        { ev: "APPLIED", id: DIVINE_SHIELD, at: -300 },
        { ev: "REMOVED", id: DIVINE_SHIELD, at: 1500 },
      ],
    });
    const line = only(out.filter((l) => l.startsWith("1:00  [CC AVOIDED?]")));
    expect(line).toContain(both("Divine Shield (from 2(RPaladin))", "Stun"));
    expect(line).not.toContain("Blessing of Protection");
    expect(out.join("\n")).toMatch(
      /When several auras could block the\s+control, only one is shown alongside DR\. The log does not identify the cause/,
    );
    expect(legendOf(out)).toEqual({ dr: 1, either: 1 });
  });

  it("a recast that landed 0.9 s later: the tag stands behind the list", () => {
    const out = lines({ ...cheapShot, auras: bop, recastAt: 800 });
    expect(out[0]).toMatch(
      /logged IMMUNE\. Possible explanations include Blessing of Protection \(from 2\(RPaladin\)\) and DR: Stun Immune — recast landed \+0\.9s$/,
    );
  });

  it("two events of one round: each line states its own", () => {
    const out = lines({
      ...cheapShot,
      auras: bop,
      secondMissAt: 3000,
    });
    expect(out).toHaveLength(2);
    expect(out[0]).toContain(
      both("Blessing of Protection (from 2(RPaladin))", "Stun"),
    );
    expect(out[1]).toMatch(STUN_DR_ONLY);
  });

  it("two such lines in one round (one of each form) still print it once", () => {
    const out = timeline({ ...cheapShot, auras: bop, secondMissAt: 3000 });
    expect(
      out.filter((l) => /^1:0\d {2}\[CC AVOIDED\?\].*DR: Stun Immune/.test(l)),
    ).toHaveLength(2);
    expect(legendOf(out)).toEqual({ dr: 1, either: 1 });
  });

  it("an aura credited by the sweep, an IMMUNE with no cause, and no such line at all: no legend", () => {
    const credited = {
      ...cheapShot,
      auras: [
        { ev: "APPLIED", id: BOP, at: -900 },
        { ev: "REMOVED", id: BOP, at: 1523 },
      ] as Row[],
    };
    expect(only(lines(credited))).toContain(" active");
    expect(legendOf(timeline(credited))).toEqual({ dr: 0, either: 0 });
    expect(only(lines({ ...cheapShot, dr: [] }))).toMatch(/logged IMMUNE$/);
    expect(legendOf(timeline({ ...cheapShot, dr: [] }))).toEqual({
      dr: 0,
      either: 0,
    });
    const none = { ...cheapShot, castAt: undefined, missType: "ABSORB" };
    expect(lines(none)).toEqual([]);
    expect(legendOf(timeline(none))).toEqual({ dr: 0, either: 0 });
  });
});
