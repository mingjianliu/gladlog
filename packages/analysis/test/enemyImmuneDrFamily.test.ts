/**
 * FIX-CCENEMY (2026-12-27; user rulings C and B, "unify the two sides" /
 * "take the one explicit effect id, infer nothing when the families clash"):
 * the DR family our own control's IMMUNE row stands for on an ENEMY player is
 * read as `[CC AVOIDED?]` reads it on ours (`failedControlDrCategory`), at all
 * three places that print it: a cast line's `[IMMUNE — DR: …]`,
 * `[CC NOT LANDED] … (DR: …)` and `[DR CLASH] … was IMMUNE (… DR)`.
 *
 * Every case here is constructed. The product used to look the row's id up
 * directly, so a row under Holy Word: Chastise's cast id 88625 (filed as its
 * incapacitate) stated a family, two failed effects of two families each
 * stated their own, and the cast line depended on which row came first.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  DR_RESET_CUTOVER_EPOCH_MS,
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
/** the refused control's instant, s */
const AT = 60;

const CHASTISE = "88625";
const CHASTISE_STUN = "200200";
const CHASTISE_INCAP = "200196";
const FEAR = "5782";
const FEAR_AURA = "118699";
const STORM_BOLT = "107570";
const STORM_BOLT_STUN = "132169";
const HOJ = "853";
const HEX = "51514";
const PSYCHIC_SCREAM = "8122";
const FAERIE_SWARM = "209749";
const DISMANTLE = "207777";

type Family = "Stun" | "Incapacitate" | "Disorient" | "Disarm";
/** two landed controls of the family by the MATE: the next one is Immune */
const TWICE: Record<Family, [string, string]> = {
  Stun: [HOJ, STORM_BOLT_STUN],
  Incapacitate: [HEX, CHASTISE_INCAP],
  Disorient: [PSYCHIC_SCREAM, FEAR_AURA],
  Disarm: [DISMANTLE, FAERIE_SWARM],
};

function timeline(opts: {
  /** undefined: the log has the miss rows and no cast */
  cast: string | undefined;
  name: string;
  /** the refused rows' ids, in log order, all in one millisecond */
  rows: string[];
  history: Family;
  /** the press is on the owner's cooldown ledger: it has a cast line */
  onLedger?: boolean;
  ownerId?: "P1" | "P2";
}): string {
  const [first, second] = TWICE[opts.history];
  const spans: Array<[string, number, number]> = [
    [first, 45, 48],
    [second, 51, 53],
  ];
  const misses = opts.rows.map((spellId, i) => ({
    spellId,
    spellName: opts.name,
    srcUnitId: "P1",
    srcUnitName: "Caster",
    destUnitId: "E1",
    destUnitName: "Enemy",
    missType: "IMMUNE",
    timestamp: T0 + AT * 1000,
    logLine: {
      event: LogEvent.SPELL_MISSED,
      timestamp: T0 + AT * 1000,
      lineIndex: 900 + i,
    },
  }));
  const enemy = makeUnit("E1", {
    name: "Enemy",
    spec: CombatUnitSpec.Shaman_Restoration,
    reaction: CombatUnitReaction.Hostile,
    auraEvents: spans.flatMap(([id, from, to]) => [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        id,
        T0 + from * 1000,
        "P2",
        "E1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        id,
        T0 + to * 1000,
        "P2",
        "E1",
      ),
    ]),
  });
  (enemy as unknown as { missesIn: unknown[] }).missesIn = misses;
  const caster = makeUnit("P1", {
    name: "Caster",
    spec: CombatUnitSpec.Priest_Holy,
    reaction: CombatUnitReaction.Friendly,
    spellCastEvents: opts.cast
      ? [
          makeSpellCastEvent(
            opts.cast,
            T0 + AT * 1000,
            "E1",
            "Enemy",
            "P1",
            "Caster",
          ),
        ]
      : [],
  });
  (caster as unknown as { missesOut: unknown[] }).missesOut = misses;
  const mate = makeUnit("P2", {
    name: "Mate",
    spec: CombatUnitSpec.Paladin_Retribution,
    reaction: CombatUnitReaction.Friendly,
  });
  const owner = opts.ownerId === "P2" ? mate : caster;
  const friends = [caster, mate];
  const dispel = {
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  };
  return buildMatchTimeline({
    owner,
    ownerSpec: "Holy Priest",
    friends,
    enemies: [enemy],
    allUnits: [...friends, enemy],
    playerIdMap: new Map([
      ["Caster", 1],
      ["Mate", 2],
    ]),
    enemyIdMap: new Map([["Enemy", 4]]),
    matchStartMs: T0,
    matchEndMs: T0 + 120_000,
    isHealer: false,
    ownerCDs: opts.onLedger
      ? [
          {
            spellId: opts.cast!,
            spellName: opts.name,
            tag: "CC",
            cooldownSeconds: 60,
            maxChargesDetected: 1,
            casts: [{ timeSeconds: AT, targetName: "Enemy" }],
            availableWindows: [],
            neverUsed: false,
          },
        ]
      : [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: [],
    enemyCCSummaries: [],
    dispelSummary: dispel as never,
    enemyDispelSummary: dispel as never,
    pressureWindows: [],
    healingGaps: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    criticalWindowSeconds: new Set(),
    outgoingCCChains: [
      {
        targetName: "Enemy",
        targetSpec: "Restoration Shaman",
        applications: spans.map(([id, from, to], i) => ({
          atSeconds: from,
          durationSeconds: to - from,
          spellId: id,
          spellName: "Prior",
          casterName: "Mate",
          casterSpec: "Retribution Paladin",
          drInfo: {
            category: getDRCategory(id),
            level: i === 0 ? "Full" : "50%",
            sequenceIndex: i,
          },
        })),
      },
    ],
  } as never);
}

const grep = (t: string, tag: string) =>
  t.split("\n").filter((l) => /^\s*\d+:\d\d\s/.test(l) && l.includes(tag));

/** the cause each of the three places states, `null` = none */
function stated(o: Omit<Parameters<typeof timeline>[0], "onLedger">) {
  const castLine = o.cast
    ? grep(timeline({ ...o, onLedger: true }), "[YOU] [CC]")
    : [];
  const bare = timeline(o);
  const notLanded = grep(bare, "[CC NOT LANDED]");
  return {
    castLine: castLine.map(
      (l) => /\[IMMUNE(?: — DR: (\w+) Immune)?\]/.exec(l)?.[1] ?? null,
    ),
    notLanded: notLanded.map(
      (l) => /logged IMMUNE(?: \(DR: (\w+) Immune\))?$/.exec(l)?.[1] ?? null,
    ),
    clash: grep(bare, "[DR CLASH]").flatMap(
      (l) => /was IMMUNE \((\w+) DR\)/.exec(l)?.[1] ?? [],
    ),
  };
}
const chastise = (rows: string[], history: Family) =>
  stated({ cast: CHASTISE, name: "Holy Word: Chastise", rows, history });
const everywhere = (family: Family | null) => ({
  castLine: [family],
  notLanded: [family],
  clash: family ? [family] : [],
});

describe("our control IMMUNE on an enemy: the DR family is the failed effect's own", () => {
  it.each([
    ["200200 单独,昏迷史", [CHASTISE_STUN], "Stun", "Stun"],
    ["200196 单独,瘫痪史", [CHASTISE_INCAP], "Incapacitate", "Incapacitate"],
    ["200200 单独,瘫痪史:别的类别不算", [CHASTISE_STUN], "Incapacitate", null],
    ["88625 单独,瘫痪史:日志没写是哪个效果", [CHASTISE], "Incapacitate", null],
    ["88625 → 200200,昏迷史", [CHASTISE, CHASTISE_STUN], "Stun", "Stun"],
    ["200200 → 88625,昏迷史", [CHASTISE_STUN, CHASTISE], "Stun", "Stun"],
    ["88625 → 200200,瘫痪史", [CHASTISE, CHASTISE_STUN], "Incapacitate", null],
    ["200200 → 88625,瘫痪史", [CHASTISE_STUN, CHASTISE], "Incapacitate", null],
    ["200196 → 200200 冲突", [CHASTISE_INCAP, CHASTISE_STUN], "Stun", null],
    ["200200 → 200196 冲突", [CHASTISE_STUN, CHASTISE_INCAP], "Stun", null],
  ] as Array<[string, string[], Family, Family | null]>)(
    "圣言术:罚 %s",
    (_n, rows, history, family) => {
      expect(chastise(rows, history)).toEqual(everywhere(family));
    },
  );

  it.each([
    ["5782 单独", [FEAR], null],
    ["118699 单独", [FEAR_AURA], "Disorient"],
    ["5782 → 118699", [FEAR, FEAR_AURA], "Disorient"],
    ["118699 → 5782", [FEAR_AURA, FEAR], "Disorient"],
  ] as Array<[string, string[], Family | null]>)(
    "恐惧 %s(没有冷却,没有施法行)",
    (_n, rows, family) => {
      const { notLanded, clash } = stated({
        cast: FEAR,
        name: "Fear",
        rows,
        history: "Disorient",
      });
      expect({ notLanded, clash }).toEqual({
        notLanded: [family],
        clash: family ? [family] : [],
      });
    },
  );

  it.each([
    [[STORM_BOLT], null],
    [[STORM_BOLT_STUN], "Stun"],
    [[STORM_BOLT, STORM_BOLT_STUN], "Stun"],
    [[STORM_BOLT_STUN, STORM_BOLT], "Stun"],
  ] as Array<[string[], Family | null]>)(
    "风暴之锤 %j:施放编号自己在递减表里,单独出现也不写",
    (rows, family) => {
      expect(
        stated({
          cast: STORM_BOLT,
          name: "Storm Bolt",
          rows,
          history: "Stun",
        }),
      ).toEqual(everywhere(family));
    },
  );

  it("缴械:编号就是效果自己,施法行照旧写", () => {
    const t = timeline({
      cast: FAERIE_SWARM,
      name: "Faerie Swarm",
      rows: [FAERIE_SWARM],
      history: "Disarm",
      onLedger: true,
    });
    expect(grep(t, "[IMMUNE — DR: Disarm Immune]")).toHaveLength(1);
  });

  it.each([[[FEAR, FEAR_AURA]], [[FEAR_AURA, FEAR]]])(
    "日志里没有施放行、两行并存 %j:[DR CLASH] 只记一次",
    (rows) => {
      const { clash } = stated({
        cast: undefined,
        name: "Fear",
        rows,
        history: "Disorient",
      });
      expect(clash).toEqual(["Disorient"]);
    },
  );
});
