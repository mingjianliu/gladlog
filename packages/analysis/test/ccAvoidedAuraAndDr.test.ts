/**
 * FIX-CCREASON (2026-12-27, user ruling C on IMM-01): an enemy control logged
 * IMMUNE whose DR family reads Immune off the control history AND whose target
 * held an immunity aura that stops that very control. The log gives neither as
 * the cause, so the `[CC AVOIDED?]` line states both, unconfirmed. Before, it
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
import { ensureAnalysisData } from "../src/data/ensure";
import { analyzePlayerCCAndTrinket } from "../src/utils/ccTrinketAnalysis";
import { DR_RESET_CUTOVER_EPOCH_MS } from "../src/utils/drAnalysis";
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

type Row = {
  ev: "APPLIED" | "REMOVED" | "REMOVED_DOSE" | "APPLIED_DOSE";
  id: string;
  /** ms from the miss row */
  at: number;
  /** log line from the miss row's (default: by time) */
  line?: number;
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

function lines(opts: {
  cast?: string;
  effect: string;
  name: string;
  /** the cast's SUCCESS row, ms from the miss row; absent: no cast row */
  castAt?: number;
  dr?: [string, number, number][];
  auras?: Row[];
}): string[] {
  const history = (opts.dr ?? []).flatMap(([id, from, to]) => [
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
      MISS_LINE + (r.line ?? Math.sign(r.at) * 10 + r.at / 1000);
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
  (owner as unknown as { missesIn: unknown[] }).missesIn = [
    {
      spellId: opts.effect,
      spellName: opts.name,
      srcUnitId: "E1",
      destUnitId: "P1",
      missType: "IMMUNE",
      timestamp: at,
      logLine: {
        event: LogEvent.SPELL_MISSED,
        timestamp: at,
        lineIndex: MISS_LINE,
      },
    },
  ];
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
            makeSpellCastEvent(
              opts.cast ?? opts.effect,
              at + opts.castAt,
              "P1",
              "Owner",
              "E1",
              "EnemyE1",
            ),
          ],
  });
  const friends = [owner, mate];
  const all = [...friends, enemy] as ICombatUnit[];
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
    enemies: [enemy],
    allUnits: all,
    playerIdMap: new Map([
      ["Owner", 1],
      ["Mate", 2],
    ]),
    enemyIdMap: new Map([["EnemyE1", 4]]),
    matchStartMs: T0,
    matchEndMs: T0 + 120_000,
    isHealer: true,
    ownerCDs: [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: friends.map((f) =>
      analyzePlayerCCAndTrinket(f, [enemy], combat as never),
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
  } as never)
    .split("\n")
    .filter((l) => l.includes("[CC AVOIDED?]"));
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
  `logged IMMUNE; two possible reasons, neither confirmed by the log: ${aura} was up; DR: ${family} Immune, computed from the control history`;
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
