/**
 * FIX-CCAVOID (2026-12-26): the `(DR: <family> Immune)` cause of a
 * `[CC AVOIDED?] … logged IMMUNE` line reads the DR family of the EFFECT the
 * log says failed — the miss row's own spell id — not of the cast that carried
 * it. The DR table is keyed by aura id, so Fear's cast 5782 was in no family
 * (its aura 118699 is a disorient) and Holy Word: Chastise's cast 88625 is
 * filed as the incapacitate 200196 while the row was its stun 200200.
 *
 * End to end: the real cast sweep (`analyzePlayerCCAndTrinket`) into the real
 * line (`buildMatchTimeline`).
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
import {
  DR_RESET_CUTOVER_EPOCH_MS,
  drCategoryOfCast,
  getDRCategory,
} from "../src/utils/drAnalysis";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = DR_RESET_CUTOVER_EPOCH_MS + 86_400_000;
/** the failed control's instant, s */
const AT = 60;

const FEAR_CAST = "5782";
const FEAR_AURA = "118699";
const INTIMIDATING_SHOUT = "5246"; // disorient
const CHASTISE_CAST = "88625";
const CHASTISE_STUN = "200200";
const CHASTISE_INCAP = "200196";
const STORM_BOLT = "132169"; // stun
const HOJ = "853"; // stun, cast id = aura id
const INTIMIDATION_STUN = "24394"; // stun
const DIAMOND_ICE = "203337"; // incapacitate
const PSYCHIC_SCREAM = "8122"; // disorient
const HEX = "51514"; // incapacitate
const POLYMORPH = "118"; // incapacitate
const CYCLONE = "33786";

/** [aura id, applied at s, removed at s] */
type Aura = [string, number, number];
/** one failed control: cast id, the miss rows' ids, its caster */
type Failed = {
  /** absent: the log has the miss rows and no cast */
  cast?: string;
  rows: string[];
  by?: "E1" | "E2";
  name?: string;
  /** the log writes the miss row before the cast's SUCCESS */
  castAfterMs?: number;
};

function lines(opts: {
  failed: Failed[];
  onOwner?: Aura[];
  onMate?: Aura[];
}): string[] {
  const auras = (list: Aura[], dest: string) =>
    list.flatMap(([id, from, to]) => [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        id,
        T0 + from * 1000,
        "E1",
        dest,
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        id,
        T0 + to * 1000,
        "E1",
        dest,
      ),
    ]);
  const misses = opts.failed.flatMap((f) =>
    f.rows.map((spellId) => ({
      spellId,
      spellName: f.name ?? "",
      srcUnitId: f.by ?? "E1",
      destUnitId: "P1",
      missType: "IMMUNE",
      timestamp: T0 + AT * 1000,
      logLine: { event: LogEvent.SPELL_MISSED, timestamp: T0 + AT * 1000 },
    })),
  );
  const owner = makeUnit("P1", {
    name: "Owner",
    spec: CombatUnitSpec.Shaman_Restoration,
    reaction: CombatUnitReaction.Friendly,
    auraEvents: auras(opts.onOwner ?? [], "P1"),
  });
  (owner as unknown as { missesIn: unknown[] }).missesIn = misses;
  const mate = makeUnit("P2", {
    name: "Mate",
    spec: CombatUnitSpec.Warrior_Arms,
    reaction: CombatUnitReaction.Friendly,
    auraEvents: auras(opts.onMate ?? [], "P2"),
  });
  const enemy = (id: "E1" | "E2", spec: CombatUnitSpec) =>
    makeUnit(id, {
      name: `Enemy${id}`,
      spec,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: opts.failed
        .filter((f) => (f.by ?? "E1") === id && f.cast !== undefined)
        .map((f) =>
          makeSpellCastEvent(
            f.cast!,
            T0 + AT * 1000 + (f.castAfterMs ?? 0),
            "P1",
            "Owner",
            id,
            `Enemy${id}`,
          ),
        ),
    });
  const enemies = [
    enemy("E1", CombatUnitSpec.Priest_Holy),
    enemy("E2", CombatUnitSpec.Paladin_Retribution),
  ];
  const friends = [owner, mate];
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
    ownerSpec: "Restoration Shaman",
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
  } as never)
    .split("\n")
    .filter((l) => l.includes("[CC AVOIDED?]") && l.includes("logged IMMUNE"));
}

/** two applications of a family, the next one Immune */
const STUNNED_TWICE: Aura[] = [
  [CHASTISE_STUN, 33, 36],
  [STORM_BOLT, 51, 52.5],
];
const INCAPPED_TWICE: Aura[] = [
  [HEX, 26, 27],
  [CHASTISE_INCAP, 45, 46],
];
const chastise = (...rows: string[]): Failed => ({
  cast: CHASTISE_CAST,
  rows,
  name: "Holy Word: Chastise",
});

describe("[CC AVOIDED?] DR cause: the family is the failed effect's own", () => {
  it("full39 r0 0:58: Fear 5782 whose 118699 failed after two disorients → Disorient Immune", () => {
    const out = lines({
      failed: [{ cast: FEAR_CAST, rows: [FEAR_AURA], name: "Fear" }],
      onOwner: [
        [INTIMIDATING_SHOUT, 15, 21],
        [FEAR_AURA, 39, 42],
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE \(DR: Disorient Immune\)$/);
  });

  it("fresh107 r0 0:48: Chastise's stun 200200 failed after two stuns → Stun Immune", () => {
    const out = lines({
      failed: [chastise(CHASTISE_STUN)],
      onOwner: STUNNED_TWICE,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE \(DR: Stun Immune\)$/);
  });

  it("fresh100 r4 1:11, the cast 1 ms after its miss row: both families at Immune → the stun's, not the incapacitate's", () => {
    const out = lines({
      failed: [{ ...chastise(CHASTISE_STUN), castAfterMs: 1 }],
      onOwner: [...INCAPPED_TWICE, ...STUNNED_TWICE],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE \(DR: Stun Immune\)$/);
  });

  it("fresh102 r0 1:28, the control case: Chastise's incapacitate 200196 after two incapacitates → Incapacitate Immune", () => {
    const out = lines({
      failed: [chastise(CHASTISE_INCAP)],
      onOwner: INCAPPED_TWICE,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE \(DR: Incapacitate Immune\)$/);
  });
});

describe("[CC AVOIDED?] DR cause: the miss row on either side of its cast", () => {
  it.each([-1, 0, 1])(
    "the cast's SUCCESS %i ms from its miss row: same line",
    (castAfterMs) => {
      const out = lines({
        failed: [{ ...chastise(CHASTISE_STUN), castAfterMs }],
        onOwner: STUNNED_TWICE,
      });
      expect(out).toHaveLength(1);
      expect(out[0]).toMatch(/logged IMMUNE \(DR: Stun Immune\)$/);
    },
  );
});

// A row under the cast's own id does not say the control was at its last DR
// step; that the whole spell was refused is inferred from what was up on the
// target, not logged. full381 r5 0:57: Fear IMMUNE under 5782,
// two disorients on record, and Will of the Forsaken pressed 85 ms before. On
// the 687 archives Fear's 201 IMMUNE rows under 5782 had Nullifying Shroud on
// the target 56 times, Glimpse 26, Cyclone 21, Lichborne 16; its 349 rows
// under the aura 118699 had none of the four.
describe("[CC AVOIDED?] DR cause: a miss row logged under the cast's own id states none", () => {
  it.each([-1, 0, 1])(
    "Fear 5782 (cast %i ms from its row), two disorients on record",
    (castAfterMs) => {
      expect(drCategoryOfCast(FEAR_CAST)).toBe(getDRCategory(FEAR_AURA));
      const out = lines({
        failed: [
          { cast: FEAR_CAST, rows: [FEAR_CAST], name: "Fear", castAfterMs },
        ],
        onOwner: [
          [INTIMIDATING_SHOUT, 15, 21],
          [FEAR_AURA, 39, 42],
        ],
      });
      expect(out).toHaveLength(1);
      expect(out[0]).toMatch(/logged IMMUNE$/);
    },
  );

  // These cast ids are in the DR table themselves; the control is still the
  // other id (200200 / 200196, 132169, 203123).
  it.each([
    [CHASTISE_CAST, "Holy Word: Chastise"],
    ["107570", "Storm Bolt"],
    ["22570", "Maim"],
  ])("%s (%s), whatever the history", (cast, name) => {
    expect(getDRCategory(cast)).not.toMatch(/^spell:/);
    for (const onOwner of [
      STUNNED_TWICE,
      INCAPPED_TWICE,
      [...INCAPPED_TWICE, ...STUNNED_TWICE],
    ]) {
      const out = lines({ failed: [{ cast, rows: [cast], name }], onOwner });
      expect(out).toHaveLength(1);
      expect(out[0]).toMatch(/logged IMMUNE$/);
    }
  });

  // full165 r3 0:48: 389823 is one pulse of the storm and puts its own 2 s
  // debuff under that id; the stun is 389831 and logs its own IMMUNE rows.
  it("Snowdrift's pulse 389823 after two stuns", () => {
    const out = lines({
      failed: [{ cast: "389823", rows: ["389823"], name: "Snowdrift" }],
      onOwner: STUNNED_TWICE,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE$/);
  });

  it("Snowdrift's stun 389831 itself after two stuns → Stun Immune", () => {
    const out = lines({
      failed: [{ cast: "389794", rows: ["389831"], name: "Snowdrift" }],
      onOwner: STUNNED_TWICE,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE \(DR: Stun Immune\)$/);
  });
});

describe("[CC AVOIDED?] DR cause: no history borrowed", () => {
  // The log's row order says nothing: on the 687 archives the effect's row
  // comes first in all 28 such pairs (Chastise, Intimidation, Lightning Lasso).
  describe.each([
    ["with its cast", true],
    ["no cast logged", false],
  ])(
    "a row under the cast's own id beside the effect's own row, %s",
    (_, c) => {
      const FEARED_TWICE: Aura[] = [
        [INTIMIDATING_SHOUT, 15, 21],
        [FEAR_AURA, 39, 42],
      ];
      it.each([[[FEAR_AURA, FEAR_CAST]], [[FEAR_CAST, FEAR_AURA]]])(
        "%j: the effect's own family",
        (rows) => {
          const out = lines({
            failed: [{ ...(c ? { cast: FEAR_CAST } : {}), rows, name: "Fear" }],
            onOwner: FEARED_TWICE,
          });
          expect(out).toHaveLength(1);
          expect(out[0]).toMatch(/logged IMMUNE \(DR: Disorient Immune\)$/);
        },
      );

      it.each([
        [[CHASTISE_CAST, CHASTISE_STUN, CHASTISE_INCAP]],
        [[CHASTISE_INCAP, CHASTISE_CAST, CHASTISE_STUN]],
        [[CHASTISE_STUN, CHASTISE_INCAP, CHASTISE_CAST]],
      ])("%j: effects of two families, none is chosen", (rows) => {
        const out = lines({
          failed: [
            {
              ...(c ? { cast: CHASTISE_CAST } : {}),
              rows,
              name: "Holy Word: Chastise",
            },
          ],
          onOwner: [...INCAPPED_TWICE, ...STUNNED_TWICE],
        });
        expect(out.length).toBeGreaterThan(0);
        for (const l of out) expect(l).not.toContain("DR:");
      });
    },
  );

  it("another enemy's effect row in that millisecond is not this cast's", () => {
    const out = lines({
      failed: [
        { cast: FEAR_CAST, rows: [FEAR_CAST], name: "Fear" },
        { rows: [FEAR_AURA], by: "E2", name: "Fear" },
      ],
      onOwner: [
        [INTIMIDATING_SHOUT, 15, 21],
        [FEAR_AURA, 39, 42],
      ],
    });
    expect(out).toHaveLength(2);
    expect(out.find((l) => l.includes("4(HPriest)"))).toMatch(/logged IMMUNE$/);
  });

  it("the stun variant does not read the incapacitate variant's history", () => {
    const out = lines({
      failed: [chastise(CHASTISE_STUN)],
      onOwner: INCAPPED_TWICE,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE$/);
  });

  it("the incapacitate variant does not read the stun variant's history", () => {
    const out = lines({
      failed: [chastise(CHASTISE_INCAP)],
      onOwner: STUNNED_TWICE,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE$/);
  });

  // … and its pair 33.7 s later in the same round, by the same caster on the
  // same player: 200200 and 24394 landed in between
  it("full258 r1 1:29: two stuns since → Stun Immune", () => {
    const out = lines({
      failed: [chastise(CHASTISE_STUN)],
      onOwner: [
        [CHASTISE_STUN, 34.936, 37.941],
        [DIAMOND_ICE, 19.975, 23.985],
        [POLYMORPH, 43.306, 46.309],
        [INTIMIDATION_STUN, 50.556, 52.073],
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE \(DR: Stun Immune\)$/);
  });

  // every control on that player in the round before the miss: one stun, 39.7 s
  // earlier (its family long reset), and the incapacitates the cast's own id
  // would have read
  it("full258 r1 0:55: the stun family is not at Immune, two incapacitates are on record → no cause", () => {
    const out = lines({
      failed: [chastise(CHASTISE_STUN)],
      onOwner: [
        [INTIMIDATION_STUN, 20.34, 23.342],
        [DIAMOND_ICE, 22.645, 24.649],
        [PSYCHIC_SCREAM, 30.435, 31.258],
        [DIAMOND_ICE, 53.696, 57.706],
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE$/);
  });

  it("a teammate's stuns are not this player's", () => {
    const out = lines({
      failed: [chastise(CHASTISE_STUN)],
      onMate: STUNNED_TWICE,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain(" 1(");
    expect(out[0]).toMatch(/logged IMMUNE$/);
  });

  it("one stun before it is not Immune: no cause", () => {
    const out = lines({
      failed: [chastise(CHASTISE_STUN)],
      onOwner: [[STORM_BOLT, 51, 52.5]],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE$/);
  });

  it.each([
    [CHASTISE_STUN, CHASTISE_INCAP],
    [CHASTISE_INCAP, CHASTISE_STUN],
  ])(
    "one cast with rows of two families in one millisecond (%s, %s): no family is chosen",
    (a, b) => {
      for (const onOwner of [
        STUNNED_TWICE,
        INCAPPED_TWICE,
        [...INCAPPED_TWICE, ...STUNNED_TWICE],
      ]) {
        const out = lines({ failed: [chastise(a, b)], onOwner });
        expect(out.length).toBeGreaterThan(0);
        for (const l of out) expect(l).not.toContain("DR:");
      }
    },
  );

  // Codex review of the fix: with no cast in the log the row stands for
  // itself, and its sibling effect has to be found through the casts that
  // carry both.
  it.each([
    [CHASTISE_STUN, CHASTISE_INCAP],
    [CHASTISE_INCAP, CHASTISE_STUN],
  ])(
    "no cast logged, rows of one cast's two families in one millisecond (%s, %s): no family is chosen",
    (a, b) => {
      for (const onOwner of [
        STUNNED_TWICE,
        INCAPPED_TWICE,
        [...INCAPPED_TWICE, ...STUNNED_TWICE],
      ]) {
        const out = lines({
          failed: [{ rows: [a, b], name: "Holy Word: Chastise" }],
          onOwner,
        });
        expect(out.length).toBeGreaterThan(0);
        for (const l of out) expect(l).not.toContain("DR:");
      }
    },
  );

  it("no cast logged, one row: its own family", () => {
    const out = lines({
      failed: [{ rows: [CHASTISE_STUN], name: "Holy Word: Chastise" }],
      onOwner: STUNNED_TWICE,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE \(DR: Stun Immune\)$/);
  });

  // only effects one cast carries exclude each other
  it.each([[true], [false]])(
    "no cast logged, another spell of the same source failing in that millisecond (first: %s) changes nothing",
    (otherFirst) => {
      const other: Failed = { rows: [POLYMORPH], name: "Polymorph" };
      const stun: Failed = {
        rows: [CHASTISE_STUN],
        name: "Holy Word: Chastise",
      };
      const out = lines({
        failed: otherFirst ? [other, stun] : [stun, other],
        onOwner: STUNNED_TWICE,
      });
      expect(out).toHaveLength(2);
      expect(out.find((l) => l.includes("Chastise"))).toMatch(
        /logged IMMUNE \(DR: Stun Immune\)$/,
      );
      expect(out.find((l) => l.includes("Polymorph"))).toMatch(
        /logged IMMUNE$/,
      );
    },
  );

  it("two enemies' controls failing in one millisecond each read their own row", () => {
    const out = lines({
      failed: [
        chastise(CHASTISE_STUN),
        { cast: POLYMORPH, rows: [POLYMORPH], by: "E2", name: "Polymorph" },
      ],
      onOwner: STUNNED_TWICE,
    });
    expect(out).toHaveLength(2);
    expect(out.find((l) => l.includes("Chastise"))).toMatch(
      /logged IMMUNE \(DR: Stun Immune\)$/,
    );
    expect(out.find((l) => l.includes("Polymorph"))).toMatch(/logged IMMUNE$/);
  });
});

describe("[CC AVOIDED?] DR cause: what stays as it was", () => {
  it("a cast whose id is its aura's (Hammer of Justice)", () => {
    const out = lines({
      failed: [{ cast: HOJ, rows: [HOJ], by: "E2", name: "Hammer of Justice" }],
      onOwner: STUNNED_TWICE,
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE \(DR: Stun Immune\)$/);
  });

  it("a Cyclone on them is still named before diminishing returns", () => {
    const out = lines({
      failed: [chastise(CHASTISE_STUN)],
      onOwner: [...STUNNED_TWICE, [CYCLONE, 58, 62]],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/logged IMMUNE \(a Cyclone was on them\)$/);
  });
});
