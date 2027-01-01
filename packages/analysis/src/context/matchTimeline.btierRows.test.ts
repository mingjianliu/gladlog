/**
 * B-tier timeline rows (user rulings 2026-10-06) — facts only:
 *  - B17a: `[IMMUNE]` on our team's control says why when the log shows it —
 *    an immunity aura (already), our own team's Cyclone on the target, or
 *    diminishing returns at immune (the DR engine's chain walk); nothing is
 *    added when none of the three is found;
 *  - B17b-U8: an enemy Death Grip on a player of our team gets a `[GRIP]`
 *    line (a displacement with no aura had no line);
 *  - B7a: the owner's kick that stopped nothing gets a `[KICK]` line with the
 *    kick audit's result;
 *  - B15a step 2 (D10): the owner's Death Pact press line says what its heal
 *    absorb ate, and a death under it quotes that in the death block;
 *  - B18 (D10): a Guardian Spirit press line says when its save triggered;
 *  - B14b (D10): every [OFFENSIVE WINDOW] header is followed by a full [RES]
 *    row.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../data/ensure";
import { jukedByFakeLegend, KICK_HIT_NOTHING_LEGEND } from "../utils/kickAudit";
import { buildMatchTimeline, BuildMatchTimelineParams } from "./matchTimeline";
import { isResRowLine } from "./resRow";
import {
  isShieldOnEnemyLine,
  SHIELD_ON_ENEMY_LEGEND,
} from "./timelineSections/shieldOnEnemy";

beforeAll(async () => {
  await ensureAnalysisData();
});

const START = Date.UTC(2026, 7, 20); // 12.1 era: 20 s DR reset
const at = (s: number) => START + s * 1000;

function mkUnit(
  id: string,
  name: string,
  overrides: Partial<ICombatUnit> = {},
): ICombatUnit {
  return {
    id,
    name,
    ownerId: "",
    isWellFormed: true,
    type: CombatUnitType.Player,
    class: CombatUnitClass.Hunter,
    spec: CombatUnitSpec.Hunter_BeastMastery,
    reaction: CombatUnitReaction.Friendly,
    damageIn: [],
    damageOut: [],
    healIn: [],
    healOut: [],
    absorbsIn: [],
    absorbsOut: [],
    auraEvents: [],
    spellCastEvents: [],
    castStartEvents: [],
    petSpellCastEvents: [],
    actionIn: [],
    actionOut: [],
    deathRecords: [],
    advancedActions: [],
    ...overrides,
  } as ICombatUnit;
}

const ev = (
  event: LogEvent,
  spellId: string,
  spellName: string,
  s: number,
  src: [string, string],
  dest: [string, string],
  extra: Record<string, unknown> = {},
): any => ({
  spellId,
  spellName,
  timestamp: at(s),
  srcUnitFlags: 0,
  destUnitFlags: 0,
  srcUnitId: src[0],
  srcUnitName: src[1],
  destUnitId: dest[0],
  destUnitName: dest[1],
  logLine: { event, timestamp: at(s), parameters: [] },
  ...extra,
});

const ME: [string, string] = ["o", "Me-Realm"];
const FOE: [string, string] = ["e", "Enemy-Realm"];

function params(
  owner: ICombatUnit,
  enemy: ICombatUnit,
  over: Partial<BuildMatchTimelineParams> = {},
): BuildMatchTimelineParams {
  return {
    owner,
    ownerSpec: "Hunter_BeastMastery",
    ownerCDs: [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: [],
    dispelSummary: {
      allyCleanse: [],
      ourPurges: [],
      hostilePurges: [],
      missedCleanseWindows: [],
      lateCleanseWindows: [],
      ccEfficiency: [],
      missedPurgeWindows: [],
    },
    friendlyDeaths: [],
    enemyDeaths: [],
    pressureWindows: [],
    healingGaps: [],
    friends: [owner],
    enemies: [enemy],
    matchStartMs: START,
    matchEndMs: at(120),
    // the general cast loop that prints a CC with no ledger row runs for a
    // healer owner (the existing [IMMUNE] tests use the same setting)
    isHealer: true,
    criticalWindowSeconds: new Set<number>(),
    ...over,
  };
}

const POLYMORPH = "118"; // DR family: Incapacitate
const CYCLONE = "33786";

/** the owner's Polymorph at 22 s, rejected as IMMUNE on the enemy */
const polyImmuneOwner = (over: Partial<ICombatUnit> = {}) =>
  mkUnit("o", "Me-Realm", {
    spellCastEvents: [
      ev(LogEvent.SPELL_CAST_SUCCESS, POLYMORPH, "Polymorph", 22, ME, FOE),
    ] as never,
    missesOut: [
      ev(LogEvent.SPELL_MISSED, POLYMORPH, "Polymorph", 22.1, ME, FOE, {
        missType: "IMMUNE",
        amount: 0,
      }),
    ] as never,
    ...over,
  });
/** the enemy's DR history: a control APPLIED at each second, 3 s long
 * (fact6 F20: the reason reads the target's own history,
 * `buildCcCategoryHistory`, not the chains credited to our team) */
const ROGUE: [string, string] = ["r", "Rogue-Realm"];
const ccAuras = (seconds: number[], spellId = "6770", name = "Sap"): any[] =>
  seconds.flatMap((s) => [
    ev(LogEvent.SPELL_AURA_APPLIED, spellId, name, s, ROGUE, FOE, {
      auraType: "DEBUFF",
    }),
    ev(LogEvent.SPELL_AURA_REMOVED, spellId, name, s + 3, ROGUE, FOE, {
      auraType: "DEBUFF",
    }),
  ]);
const immuneLine = (timeline: string) =>
  timeline.split("\n").find((l) => l.includes("[IMMUNE")) ?? "";

describe("[IMMUNE] says why (B17a)", () => {
  const enemy = (over: Partial<ICombatUnit> = {}) =>
    mkUnit("e", "Enemy-Realm", {
      reaction: CombatUnitReaction.Hostile,
      ...over,
    });

  it("diminishing returns: two controls of the family in an unbroken chain before it (ba8c0510 0:22)", () => {
    const line = immuneLine(
      buildMatchTimeline(
        params(
          polyImmuneOwner(),
          enemy({ auraEvents: ccAuras([10, 16]) as never }),
        ),
      ),
    );
    expect(line).toContain("[IMMUNE — DR: Incapacitate Immune]");
  });

  it("a control reflected back onto the target is DR history too (fact6 F20)", () => {
    // a Polymorph the target reflected onto itself at 10 s (source = the
    // target), then a Sap at 16 s: the 22 s Polymorph is immune
    const reflected = [
      ev(LogEvent.SPELL_AURA_APPLIED, POLYMORPH, "Polymorph", 10, FOE, FOE, {
        auraType: "DEBUFF",
      }),
      ev(LogEvent.SPELL_AURA_REMOVED, POLYMORPH, "Polymorph", 13, FOE, FOE, {
        auraType: "DEBUFF",
      }),
    ];
    const line = immuneLine(
      buildMatchTimeline(
        params(
          polyImmuneOwner(),
          enemy({ auraEvents: [...reflected, ...ccAuras([16])] as never }),
        ),
      ),
    );
    expect(line).toContain("[IMMUNE — DR: Incapacitate Immune]");
  });

  it("one earlier control (the next would land at 50 %), or a chain the reset broke: no reason is claimed", () => {
    const one = immuneLine(
      buildMatchTimeline(
        params(
          polyImmuneOwner(),
          enemy({ auraEvents: ccAuras([16]) as never }),
        ),
      ),
    );
    expect(one).toContain("[IMMUNE]");
    expect(one).not.toContain("DR:");
    // 20 s after the second control ended: the chain has reset
    const reset = immuneLine(
      buildMatchTimeline(
        params(
          mkUnit("o", "Me-Realm", {
            spellCastEvents: [
              ev(
                LogEvent.SPELL_CAST_SUCCESS,
                POLYMORPH,
                "Polymorph",
                60,
                ME,
                FOE,
              ),
            ] as never,
            missesOut: [
              ev(LogEvent.SPELL_MISSED, POLYMORPH, "Polymorph", 60.1, ME, FOE, {
                missType: "IMMUNE",
                amount: 0,
              }),
            ] as never,
          }),
          enemy({ auraEvents: ccAuras([10, 16]) as never }),
        ),
      ),
    );
    expect(reset).toContain("[IMMUNE]");
    expect(reset).not.toContain("DR:");
  });

  it("another family's chain does not count", () => {
    // Cheap Shot: Stun family
    const stuns = ccAuras([10, 16], "1833", "Cheap Shot");
    const line = immuneLine(
      buildMatchTimeline(
        params(polyImmuneOwner(), enemy({ auraEvents: stuns as never })),
      ),
    );
    expect(line).not.toContain("DR:");
  });

  it("our own team's Cyclone on the target, named with its Druid — and ahead of the DR reason", () => {
    const druid = mkUnit("d", "Druid-Realm", {
      class: CombatUnitClass.Druid,
      spec: CombatUnitSpec.Druid_Restoration,
    });
    const cycloned = enemy({
      auraEvents: [
        ...ccAuras([10, 16]),
        ev(
          LogEvent.SPELL_AURA_APPLIED,
          CYCLONE,
          "Cyclone",
          20,
          ["d", "Druid-Realm"],
          FOE,
          { auraType: "DEBUFF" },
        ),
        ev(
          LogEvent.SPELL_AURA_REMOVED,
          CYCLONE,
          "Cyclone",
          25,
          ["d", "Druid-Realm"],
          FOE,
          { auraType: "DEBUFF" },
        ),
      ] as never,
    });
    const owner = polyImmuneOwner();
    const line = immuneLine(
      buildMatchTimeline(
        params(owner, cycloned, {
          friends: [owner, druid],
        }),
      ),
    );
    expect(line).toMatch(/\[IMMUNE — \S+'s Cyclone was on the target\]/);
    expect(line).not.toContain("DR:");
  });

  it("a Cyclone that had already ended, or an enemy's own, is not the reason", () => {
    const ended = enemy({
      auraEvents: [
        ev(
          LogEvent.SPELL_AURA_APPLIED,
          CYCLONE,
          "Cyclone",
          10,
          ["d", "Druid-Realm"],
          FOE,
          { auraType: "DEBUFF" },
        ),
        ev(
          LogEvent.SPELL_AURA_REMOVED,
          CYCLONE,
          "Cyclone",
          15,
          ["d", "Druid-Realm"],
          FOE,
          { auraType: "DEBUFF" },
        ),
      ] as never,
    });
    const druid = mkUnit("d", "Druid-Realm");
    const owner = polyImmuneOwner();
    expect(
      immuneLine(
        buildMatchTimeline(params(owner, ended, { friends: [owner, druid] })),
      ),
    ).not.toContain("Cyclone");
    const byEnemy = enemy({
      auraEvents: [
        ev(
          LogEvent.SPELL_AURA_APPLIED,
          CYCLONE,
          "Cyclone",
          20,
          ["x", "Other-Realm"],
          FOE,
          { auraType: "DEBUFF" },
        ),
      ] as never,
    });
    expect(
      immuneLine(buildMatchTimeline(params(polyImmuneOwner(), byEnemy))),
    ).not.toContain("Cyclone");
  });

  it("a heal refused into the enemy's Cyclone on a teammate names it — GH #167 (user ruling 2026-11-07)", () => {
    const RIPTIDE = "61295";
    const MATE: [string, string] = ["t", "Mate-Realm"];
    const cyclone = (removedAt?: number) => [
      ev(LogEvent.SPELL_AURA_APPLIED, CYCLONE, "Cyclone", 20, FOE, MATE, {
        auraType: "DEBUFF",
      }),
      ...(removedAt === undefined
        ? []
        : [
            ev(
              LogEvent.SPELL_AURA_REMOVED,
              CYCLONE,
              "Cyclone",
              removedAt,
              FOE,
              MATE,
              {
                auraType: "DEBUFF",
              },
            ),
          ]),
    ];
    const run = (mateAuras: any[]) => {
      const owner = mkUnit("o", "Me-Realm", {
        class: CombatUnitClass.Shaman,
        spec: CombatUnitSpec.Shaman_Restoration,
        spellCastEvents: [
          ev(LogEvent.SPELL_CAST_SUCCESS, RIPTIDE, "Riptide", 22, ME, MATE),
        ] as never,
        missesOut: [
          ev(LogEvent.SPELL_MISSED, RIPTIDE, "Riptide", 22, ME, MATE, {
            missType: "IMMUNE",
            amount: 0,
          }),
        ] as never,
      });
      const mate = mkUnit("t", "Mate-Realm", {
        class: CombatUnitClass.Warrior,
        spec: CombatUnitSpec.Warrior_Arms,
        auraEvents: mateAuras as never,
      });
      const foe = mkUnit("e", "Enemy-Realm", {
        reaction: CombatUnitReaction.Hostile,
        class: CombatUnitClass.Druid,
        spec: CombatUnitSpec.Druid_Balance,
      });
      return immuneLine(
        buildMatchTimeline({
          ...params(owner, foe, { friends: [owner, mate] }),
          ownerSpec: "Shaman_Restoration",
        }),
      );
    };
    expect(run(cyclone(25))).toContain("Riptide");
    expect(run(cyclone(25))).toContain("[IMMUNE — Cyclone was up]");
    // gone before the heal: no cause
    expect(run(cyclone(21))).toContain("[IMMUNE]");
  });
});

describe("[SHIELD ON ENEMY]: our shield on an enemy we mind-control (user ruling 2026-12-31)", () => {
  const charmed = { destUnitFlags: 0x1112 };
  const foe = (shieldAtS: number) =>
    mkUnit("Player-2-F", "Enemy-Realm", {
      reaction: CombatUnitReaction.Hostile,
      auraEvents: [
        ev(LogEvent.SPELL_AURA_APPLIED, "605", "Mind Control", 37, ME, ["Player-2-F", "Enemy-Realm"], charmed),
        ev(LogEvent.SPELL_AURA_REMOVED, "605", "Mind Control", 40, ME, ["Player-2-F", "Enemy-Realm"], charmed),
        ev(LogEvent.SPELL_AURA_APPLIED, "17", "Power Word: Shield", shieldAtS, ME, ["Player-2-F", "Enemy-Realm"], { ...(shieldAtS <= 40 ? charmed : { destUnitFlags: 0x548 }), amount: 49_973 }),
      ] as never,
    });
  const ids = {
    playerIdMap: new Map([["Me-Realm", 1]]),
    enemyIdMap: new Map([["Enemy-Realm", 4]]),
  };
  const owner = () =>
    mkUnit("o", "Me-Realm", {
      spellCastEvents: [
        ev(LogEvent.SPELL_CAST_SUCCESS, "17", "Power Word: Shield", 39.998, ME, ["Player-2-F", "Enemy-Realm"]),
      ] as never,
    });

  it("one line in a form the gate knows, and the legend only then", () => {
    const text = buildMatchTimeline(params(owner(), foe(40), ids));
    const line = text.split("\n").find((l) => l.includes("[SHIELD ON ENEMY]   "))!;
    expect(isShieldOnEnemyLine(line)).toBe(true);
    expect(line).toMatch(/^0:40 .* ← Power Word: Shield \(by .* \| pressed while /);
    expect(text).toContain(SHIELD_ON_ENEMY_LEGEND.join("\n"));
    expect(buildMatchTimeline(params(owner(), foe(41), ids))).not.toContain(
      "[SHIELD ON ENEMY]",
    );
  });
});

describe("[GRIP]: an enemy Death Grip on our team (B17b-U8)", () => {
  const DEATH_GRIP = "49576";
  const dk = (over: Partial<ICombatUnit> = {}) =>
    mkUnit("e", "Enemy-Realm", {
      reaction: CombatUnitReaction.Hostile,
      class: CombatUnitClass.DeathKnight,
      spec: CombatUnitSpec.DeathKnight_Unholy,
      spellCastEvents: [
        ev(
          LogEvent.SPELL_CAST_SUCCESS,
          DEATH_GRIP,
          "Death Grip",
          46.992,
          FOE,
          ME,
        ),
      ] as never,
      ...over,
    });

  it("one line at the cast second, and the legend only then", () => {
    const text = buildMatchTimeline(params(mkUnit("o", "Me-Realm"), dk()));
    const line = text.split("\n").find((l) => l.includes("[GRIP]   "))!;
    expect(line).toMatch(/^0:46 {2}\[GRIP\] {3}.+ ← Death Grip \(by .+\)$/);
    expect(text).toContain("[GRIP] = an enemy Death Knight's Death Grip");
    const none = buildMatchTimeline(
      params(mkUnit("o", "Me-Realm"), dk({ spellCastEvents: [] })),
    );
    expect(none).not.toContain("[GRIP]");
  });

  it("a grip the target was immune to says it did not land", () => {
    const owner = mkUnit("o", "Me-Realm", {
      missesIn: [
        ev(LogEvent.SPELL_MISSED, DEATH_GRIP, "Death Grip", 47, FOE, ME, {
          missType: "IMMUNE",
          amount: 0,
        }),
      ] as never,
    });
    const text = buildMatchTimeline(params(owner, dk()));
    expect(text).toContain("← Death Grip (by ");
    expect(text).toContain(") — did not land (IMMUNE)");
  });

  it("a grip on an enemy's own teammate, or our Death Knight's grip, is not this line", () => {
    const text = buildMatchTimeline(
      params(
        mkUnit("o", "Me-Realm", {
          spellCastEvents: [
            ev(
              LogEvent.SPELL_CAST_SUCCESS,
              DEATH_GRIP,
              "Death Grip",
              30,
              ME,
              FOE,
            ),
          ] as never,
        }),
        dk({ spellCastEvents: [] }),
      ),
    );
    expect(text).not.toContain("[GRIP]");
  });
});

describe("[KICK]: the owner's kick that stopped nothing (B7a)", () => {
  const COUNTER_SHOT = "147362";
  const HEX = "51514";
  const kickAt = (s: number) =>
    ev(LogEvent.SPELL_CAST_SUCCESS, COUNTER_SHOT, "Counter Shot", s, ME, FOE);
  const castStart = (spellId: string, name: string, s: number) =>
    ev(LogEvent.SPELL_CAST_START, spellId, name, s, FOE, FOE);
  const foe = (over: Partial<ICombatUnit> = {}) =>
    mkUnit("e", "Enemy-Realm", {
      reaction: CombatUnitReaction.Hostile,
      info: {} as never,
      ...over,
    });
  const kickLine = (text: string) =>
    text.split("\n").find((l) => l.includes("[KICK]   your ")) ?? "";

  it("beaten by a teammate's interrupt a moment earlier (1b930c17 1:36)", () => {
    const mate = mkUnit("m", "Mate-Realm");
    const owner = mkUnit("o", "Me-Realm", {
      info: {} as never,
      spellCastEvents: [kickAt(96.075)] as never,
    });
    const enemy = foe({
      castStartEvents: [castStart(HEX, "Hex", 95.2)] as never,
      actionIn: [
        ev(
          LogEvent.SPELL_INTERRUPT,
          "57994",
          "Wind Shear",
          96.01,
          ["m", "Mate-Realm"],
          FOE,
          {
            extraSpellId: HEX,
            extraSpellName: "Hex",
          },
        ),
      ] as never,
    });
    const line = kickLine(
      buildMatchTimeline(params(owner, enemy, { friends: [owner, mate] })),
    );
    expect(line).toMatch(
      /^1:36 {2}\[KICK\] {3}your Counter Shot on .+ — hit nothing — .+'s Wind Shear had interrupted the Hex under 0\.1s earlier$/,
    );
  });

  it("juked by a fake cast, and plain 'hit nothing' when the log shows no reason", () => {
    const owner = () =>
      mkUnit("o", "Me-Realm", {
        info: {} as never,
        spellCastEvents: [kickAt(40)] as never,
      });
    const juked = kickLine(
      buildMatchTimeline(
        params(
          owner(),
          foe({ castStartEvents: [castStart(HEX, "Hex", 39)] as never }),
        ),
      ),
    );
    expect(juked).toContain("your Counter Shot on ");
    expect(juked).toContain(" — JUKED by fake Hex");
    // advice repair 03 (C7b): the label's legend is printed with it — what
    // the log shows (a bar begun, not gone off, nothing stopping it) and
    // that it does not show why the bar stopped
    const JUKED_BY_FAKE_LEGEND = jukedByFakeLegend();
    const jukedText = buildMatchTimeline(
      params(
        owner(),
        foe({ castStartEvents: [castStart(HEX, "Hex", 39)] as never }),
      ),
    ).split("\n");
    expect(jukedText).toContain(JUKED_BY_FAKE_LEGEND);
    for (const part of [
      "no more than 4 s after an enemy — the kick's target where the log names one, else any enemy player — began an X cast bar that did not go off",
      "the audit found no logged cause for the bar ending among the ones it checks (it does not check every possible one)",
      "The log does not say why a cast bar stopped",
      "a deliberate fake fits it, and so does stopping for any other reason",
    ])
      expect(JUKED_BY_FAKE_LEGEND).toContain(part);
    expect(JUKED_BY_FAKE_LEGEND).not.toMatch(/\[[A-Z ]+\]/);
    // codex 03b-r2 #1: no claim the audit does not make
    expect(JUKED_BY_FAKE_LEGEND).not.toContain("no other press of theirs");
    expect(JUKED_BY_FAKE_LEGEND).not.toContain("the test is only");
    // codex 03b-r3: the legend does not restate the audit's conditions
    for (const detail of [
      "0.5 s",
      "0.3 s",
      "press of theirs",
      "is what is read",
    ])
      expect(JUKED_BY_FAKE_LEGEND).not.toContain(detail);
    const nothingText = buildMatchTimeline(
      params(
        owner(),
        foe({ castStartEvents: [castStart(HEX, "Hex", 5)] as never }),
      ),
    ).split("\n");
    expect(nothingText).not.toContain(JUKED_BY_FAKE_LEGEND);
    // codex 03b-r1 #4: the burst ledger keeps a kick this timeline drops
    // (one after the first death) — its label gets the legend too
    const ledgerOnly = buildMatchTimeline(
      params(
        owner(),
        foe({ castStartEvents: [castStart(HEX, "Hex", 5)] as never }),
        { jukedByFakeInLedger: true },
      ),
    ).split("\n");
    expect(ledgerOnly.some((l) => l.includes("JUKED by fake Hex"))).toBe(false);
    expect(ledgerOnly).toContain(JUKED_BY_FAKE_LEGEND);
    const nothing = kickLine(
      buildMatchTimeline(
        params(
          owner(),
          // cast-start data exists, but nothing was open at the kick
          foe({ castStartEvents: [castStart(HEX, "Hex", 5)] as never }),
        ),
      ),
    );
    expect(nothing.endsWith(" — hit nothing")).toBe(true);
    // advice repair 03 (C7b): `hit nothing` says only that no cast was
    // interrupted — legended when a kick line carries the words
    expect(nothingText).toContain(KICK_HIT_NOTHING_LEGEND);
    expect(jukedText).not.toContain(KICK_HIT_NOTHING_LEGEND);
    for (const part of [
      "the kick audit paired no interrupted cast with that kick",
      "It is not a reading of anything else the ability does",
      "an interrupt that also silences an area may have silenced someone standing in it without this line saying so",
    ])
      expect(KICK_HIT_NOTHING_LEGEND).toContain(part);
    expect(KICK_HIT_NOTHING_LEGEND).not.toMatch(/\[[A-Z ]+\]/);
    // codex 03e-r1: no claim about the log, and no spell name (the spell
    // coverage check searches the whole prompt)
    expect(KICK_HIT_NOTHING_LEGEND).not.toContain("the log shows");
    expect(KICK_HIT_NOTHING_LEGEND).not.toContain("Solar Beam");
    // the burst ledger's `Kicks:` line can carry the words with no row here
    const hitNothingLedgerOnly = buildMatchTimeline(
      params(
        owner(),
        foe({ castStartEvents: [castStart(HEX, "Hex", 39)] as never }),
        { kickHitNothingInLedger: true },
      ),
    ).split("\n");
    expect(hitNothingLedgerOnly).toContain(KICK_HIT_NOTHING_LEGEND);
  });

  it("T52: refused (IMMUNE) while the target's bar was running — the tag alone, no 'hit nothing'", () => {
    // bd7f386f 0:43: Polymorph begun 42.58, the kick 43.39 logged IMMUNE,
    // the Polymorph off at 43.74
    const miss = (s: number) =>
      ev(LogEvent.SPELL_MISSED, COUNTER_SHOT, "Counter Shot", s, ME, FOE, {
        missType: "IMMUNE",
        amount: 0,
      });
    const owner = (kickS: number) =>
      mkUnit("o", "Me-Realm", {
        info: {} as never,
        spellCastEvents: [kickAt(kickS)] as never,
        missesOut: [miss(kickS + 0.001)] as never,
      });
    const enemy = () =>
      foe({
        castStartEvents: [castStart(HEX, "Hex", 42.58)] as never,
        spellCastEvents: [
          ev(LogEvent.SPELL_CAST_SUCCESS, HEX, "Hex", 43.74, FOE, ME),
        ] as never,
      });
    const refused = kickLine(buildMatchTimeline(params(owner(43.39), enemy())));
    expect(refused).toMatch(
      /^0:43 {2}\[KICK\] {3}your Counter Shot on .+ — \[IMMUNE: [^\]]+\]$/,
    );
    // the same IMMUNE after the bar went off: nothing was there to kick
    const late = kickLine(buildMatchTimeline(params(owner(44.5), enemy())));
    expect(late).toMatch(/ — hit nothing \[IMMUNE: [^\]]+\]$/);
  });

  it("a landed kick keeps its own line and gets no second one", () => {
    const owner = mkUnit("o", "Me-Realm", {
      info: {} as never,
      spellCastEvents: [kickAt(40)] as never,
    });
    const enemy = foe({
      castStartEvents: [castStart(HEX, "Hex", 39)] as never,
      actionIn: [
        ev(
          LogEvent.SPELL_INTERRUPT,
          COUNTER_SHOT,
          "Counter Shot",
          40,
          ME,
          FOE,
          {
            extraSpellId: HEX,
            extraSpellName: "Hex",
          },
        ),
      ] as never,
    });
    const text = buildMatchTimeline(params(owner, enemy));
    expect(text).toContain("interrupted");
    expect(kickLine(text)).toBe("");
  });
});

describe("Death Pact: the press line and the death block say what the heal absorb ate (B15a step 2)", () => {
  const DEATH_PACT = "48743";
  const pact = (pressS: number): any => ({
    spellId: DEATH_PACT,
    spellName: "Death Pact",
    tag: "Defensive",
    cooldownSeconds: 120,
    maxChargesDetected: 1,
    casts: [{ timeSeconds: pressS }],
    availableWindows: [],
    neverUsed: false,
  });
  const dkOwner = (opts: { removedS?: number; deathS?: number }) =>
    mkUnit("o", "Me-Realm", {
      info: {} as never,
      class: CombatUnitClass.DeathKnight,
      spec: CombatUnitSpec.DeathKnight_Frost,
      spellCastEvents: [
        ev(LogEvent.SPELL_CAST_SUCCESS, DEATH_PACT, "Death Pact", 62, ME, ME),
      ] as never,
      auraEvents: [
        ev(LogEvent.SPELL_AURA_APPLIED, DEATH_PACT, "Death Pact", 62, ME, ME, {
          amount: 283_511,
        }),
        ...(opts.removedS === undefined
          ? []
          : [
              ev(
                LogEvent.SPELL_AURA_REMOVED,
                DEATH_PACT,
                "Death Pact",
                opts.removedS,
                ME,
                ME,
              ),
            ]),
      ] as never,
      healIn: [
        ev(LogEvent.SPELL_HEAL, DEATH_PACT, "Death Pact", 62, ME, ME, {
          amount: 425_000,
          effectiveAmount: 425_000,
        }),
      ] as never,
      healAbsorbsIn: [
        {
          absorbSpellId: DEATH_PACT,
          timestamp: at(64),
          healerId: "o",
          absorbedAmount: 200_000,
        },
      ] as never,
      deathRecords: (opts.deathS === undefined
        ? []
        : [{ timestamp: at(opts.deathS) }]) as never,
    });
  const foe = () =>
    mkUnit("e", "Enemy-Realm", { reaction: CombatUnitReaction.Hostile });
  const pressLine = (text: string) =>
    text.split("\n").find((l) => l.includes("[YOU] [CD]")) ?? "";

  it("the press line carries the clause, ahead of the dampening note", () => {
    const text = buildMatchTimeline(
      params(dkOwner({ removedS: 77 }), foe(), {
        ownerSpec: "DeathKnight_Frost",
        ownerCDs: [pact(62)],
      }),
    );
    const line = pressLine(text);
    expect(line).toContain("Death Pact");
    expect(line).toContain(
      " | healed 425k · heal absorb 284k: ate 200k of healing (1 heal — own 200k) · ended at 1:17 with 84k unspent",
    );
    expect(text).not.toContain("Heal absorb: own Death Pact");
    // its aura is the heal absorb, not a buff: no [BUFF FADED] line for it
    expect(text).not.toContain("[BUFF FADED]   Death Pact");
  });

  it("a death under the absorb: the press line says so and the death block quotes it", () => {
    const text = buildMatchTimeline(
      params(dkOwner({ deathS: 70 }), foe(), {
        ownerSpec: "DeathKnight_Frost",
        ownerCDs: [pact(62)],
        friendlyDeaths: [
          { spec: "Frost Death Knight", name: "Me-Realm", atSeconds: 70 },
        ],
      }),
    );
    expect(pressLine(text)).toContain(
      "ate 200k of healing (1 heal — own 200k) through 1:10 · no healing landed after the press · 84k of it unspent at death",
    );
    const quoted = text
      .split("\n")
      .find((l) => l.includes("Heal absorb: own Death Pact"));
    expect(quoted).toBeDefined();
    expect(quoted).toContain("(pressed 1:02) ate 200k of the healing aimed at");
    expect(quoted).toContain("healing that landed after 1:02: 0");
  });
});

describe("Guardian Spirit: the press line says when the save triggered (B18)", () => {
  const GS = "47788";
  const PRIEST: [string, string] = ["p", "Priest-Realm"];
  const gsLedger = (pressS: number): any => ({
    spellId: GS,
    spellName: "Guardian Spirit",
    tag: "External",
    cooldownSeconds: 180,
    maxChargesDetected: 1,
    casts: [{ timeSeconds: pressS, targetName: "Me-Realm" }],
    availableWindows: [],
    neverUsed: false,
  });
  const priest = (saveS?: number) =>
    mkUnit("p", "Priest-Realm", {
      info: {} as never,
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Holy,
      healOut: (saveS === undefined
        ? []
        : [
            ev(
              LogEvent.SPELL_HEAL,
              "48153",
              "Guardian Spirit",
              saveS,
              PRIEST,
              ME,
              {
                amount: 352_625,
                effectiveAmount: 352_625,
              },
            ),
          ]) as never,
    });
  const run = (saveS?: number) => {
    const owner = mkUnit("o", "Me-Realm", { info: {} as never });
    const mate = priest(saveS);
    return buildMatchTimeline(
      params(
        owner,
        mkUnit("e", "Enemy-Realm", { reaction: CombatUnitReaction.Hostile }),
        {
          friends: [owner, mate],
          teammateCDs: [
            { player: mate, spec: "Holy Priest", cds: [gsLedger(132.213)] },
          ] as never,
          matchEndMs: at(200),
        },
      ),
    );
  };
  const teamLine = (text: string) =>
    text.split("\n").find((l) => l.includes("[TEAM] [CD]")) ?? "";

  it("triggered: the clause on the [TEAM] [CD] line, and the legend", () => {
    const text = run(132.715);
    expect(teamLine(text)).toContain("Guardian Spirit");
    expect(teamLine(text)).toContain(
      " | save triggered 0.5s later (2:12): a killing blow was prevented, healed 353k",
    );
    expect(text).toContain(
      "`| save triggered Ns later (m:ss)` on a Guardian Spirit line",
    );
  });

  it("an ENEMY priest's Guardian Spirit on themselves (their own press, labelled by what it does) carries the clause too", () => {
    const FOE_PRIEST: [string, string] = ["e", "Enemy-Realm"];
    const enemyPriest = mkUnit("e", "Enemy-Realm", {
      info: {} as never,
      reaction: CombatUnitReaction.Hostile,
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Holy,
      spellCastEvents: [
        ev(
          LogEvent.SPELL_CAST_SUCCESS,
          GS,
          "Guardian Spirit",
          60,
          FOE_PRIEST,
          FOE_PRIEST,
        ),
      ] as never,
      healOut: [
        ev(
          LogEvent.SPELL_HEAL,
          "48153",
          "Guardian Spirit",
          62.4,
          FOE_PRIEST,
          FOE_PRIEST,
          { amount: 300_000, effectiveAmount: 300_000 },
        ),
      ] as never,
    });
    const owner = mkUnit("o", "Me-Realm", { info: {} as never });
    const text = buildMatchTimeline(
      params(owner, enemyPriest, { matchEndMs: at(200) }),
    );
    const line =
      text.split("\n").find((l) => /^\d+:\d\d {2}\[ENEMY DEF\]/.test(l)) ?? "";
    // user ruling 2026-10-11: the mechanism (DB2 aura 118, +60 %), not
    // `(self-save)`
    expect(line).toContain("Guardian Spirit (+60% healing received)");
    expect(text).not.toContain("(self-save)");
    expect(text).toContain("`(+N% healing received)` = ");
    expect(line).toContain(
      " | save triggered 2.4s later (1:02): a killing blow was prevented, healed 300k",
    );
  });

  it("not triggered: the line is as before and there is no legend", () => {
    const text = run();
    expect(teamLine(text)).toContain("Guardian Spirit");
    expect(text).not.toContain("save triggered");
  });
});

describe("an enemy Touch of Karma line carries `| fed by` (B20a) — the timeline wiring", () => {
  const KARMA = "122470";
  const MONK: [string, string] = ["e", "Enemy-Realm"];
  const ME: [string, string] = ["o", "Me-Realm"];
  const run = (withAbsorb: boolean) => {
    const monk = mkUnit("e", "Enemy-Realm", {
      info: {} as never,
      reaction: CombatUnitReaction.Hostile,
      class: CombatUnitClass.Monk,
      spec: CombatUnitSpec.Monk_Windwalker,
      spellCastEvents: [
        ev(LogEvent.SPELL_CAST_SUCCESS, KARMA, "Touch of Karma", 60, MONK, ME),
      ] as never,
      absorbsIn: (withAbsorb
        ? [
            {
              spellId: KARMA,
              timestamp: at(63),
              attackerId: "o",
              absorbedAmount: 80_000,
              attackSpellId: "78674",
              attackSpellName: "Starsurge",
            },
          ]
        : []) as never,
    });
    const owner = mkUnit("o", "Me-Realm", {
      info: {} as never,
      spellCastEvents: [
        // pressed 2.5 s after the shield went up
        ev(LogEvent.SPELL_CAST_SUCCESS, "78674", "Starsurge", 62.5, ME, MONK),
      ] as never,
    });
    const text = buildMatchTimeline(
      params(owner, monk, { matchEndMs: at(200) }),
    );
    return (
      text
        .split("\n")
        .find(
          (l) =>
            /^\d+:\d\d {2}\[ENEMY DEF\]/.test(l) &&
            l.includes("Touch of Karma"),
        ) ?? ""
    );
  };

  it("the press made after the cut is put on the owner, with the total", () => {
    const line = run(true);
    // the mechanism alone: the figures are the clause's (ruling B20a)
    expect(line).toMatch(/Touch of Karma \(absorb\)(?: |$)/);
    expect(line).toContain(
      " | fed by (pressed 1 s or more after it went up): Me 80k · absorbed 80k in all by 1:03 · sent back: 0",
    );
  });

  it("nothing absorbed and nothing sent back: the line stands without a clause", () => {
    const line = run(false);
    // the mechanism alone: the figures are the clause's (ruling B20a)
    expect(line).toMatch(/Touch of Karma \(absorb\)(?: |$)/);
    expect(line).not.toContain("fed by");
  });
});

describe("[OFFENSIVE WINDOW] is followed by a full [RES] row (B14b)", () => {
  const ledger = (
    spellId: string,
    spellName: string,
    cooldownSeconds: number,
    casts: number[],
  ): any => ({
    spellId,
    spellName,
    tag: "Defensive",
    cooldownSeconds,
    maxChargesDetected: 1,
    casts: casts.map((timeSeconds) => ({ timeSeconds })),
    availableWindows: [],
    neverUsed: casts.length === 0,
  });
  const run = (ownerCasts: { ibf: number[]; ams: number[] }, fromS = 75) => {
    const owner = mkUnit("o", "Me-Realm", {
      info: {} as never,
      class: CombatUnitClass.DeathKnight,
      spec: CombatUnitSpec.DeathKnight_Frost,
    });
    const text = buildMatchTimeline(
      params(
        owner,
        mkUnit("e", "Enemy-Realm", { reaction: CombatUnitReaction.Hostile }),
        {
          ownerSpec: "DeathKnight_Frost",
          ownerCDs: [
            ledger("48792", "Icebound Fortitude", 120, ownerCasts.ibf),
            ledger("48707", "Anti-Magic Shell", 60, ownerCasts.ams),
          ],
          enemyCDTimeline: {
            players: [],
            alignedBurstWindows: [
              {
                fromSeconds: fromS,
                toSeconds: fromS + 20,
                activeCDs: [
                  {
                    playerName: "Enemy-Realm",
                    spellId: "107574",
                    spellName: "Avatar",
                    castSeconds: fromS + 0.4,
                  },
                ],
                threatScore: 100,
                threatLabel: "Critical",
              } as never,
            ],
          },
          pressureWindows: [
            {
              fromSeconds: fromS + 2,
              toSeconds: fromS + 12,
              totalDamage: 5_000_000,
              targetName: "Me-Realm",
              targetSpec: "Frost Death Knight",
            } as never,
          ],
          matchEndMs: at(200),
        },
      ),
    );
    return text.split("\n");
  };
  // timeline lines only: the legend names both tags too
  const after = (lines: string[], needle: string) =>
    lines[
      lines.findIndex((l) => /^\d+:\d\d {2}\[/.test(l) && l.includes(needle)) +
        1
    ] ?? "";
  const resRows = (lines: string[]) => lines.filter(isResRowLine);

  it("a full row right under the header — not a delta", () => {
    const lines = run({ ibf: [], ams: [] });
    const row = after(lines, "[OFFENSIVE WINDOW]");
    expect(row).toContain("[RES] rdy:");
    expect(row).not.toContain("rdy:Δ");
    expect(row).toContain("Icebound Fortitude");
    expect(row).toContain("Anti-Magic Shell");
  });

  it("a [RES] row 1.5 s before the window does not debounce it; the press 1 s into the burst keeps its own delta row", () => {
    const lines = run({ ibf: [73.5], ams: [76] });
    // the window's row: Icebound Fortitude spent 1.5 s earlier, Anti-Magic Shell still ready
    const row = after(lines, "[OFFENSIVE WINDOW]");
    expect(row).toContain("[RES] rdy:");
    expect(row).not.toContain("rdy:Δ");
    expect(row).toMatch(/rdy:[^ ]*Anti-Magic Shell/);
    expect(row).toMatch(/cd:[^ ]*Icebound Fortitude/);
    // the press at 1:16 is not swallowed by the window's row
    const press = after(lines, "[YOU] [CD]   Anti-Magic Shell");
    expect(press).toContain("[RES] rdy:Δ");
    expect(press).toContain("-Anti-Magic Shell");
  });

  it("a press at the window's own instant: one row, the full one, under the window's header", () => {
    const lines = run({ ibf: [75], ams: [] });
    expect(resRows(lines).length).toBe(1);
    expect(resRows(lines)[0]).not.toContain("rdy:Δ");
    // the one row is the WINDOW's (without the window's request the press's
    // own row would be the full one — review 37-BD-41): it sits under the
    // header, and the press line carries none
    expect(after(lines, "[OFFENSIVE WINDOW]")).toContain("[RES] rdy:");
    expect(after(lines, "[YOU] [CD]   Icebound Fortitude")).not.toContain(
      "[RES]",
    );
  });
});

describe("a friendly press under MIN_CD_SECONDS keeps its line (fact7 D19 / D26, user ruling 2026-10-30)", () => {
  const reflect = (id: string, name: string, s: number) =>
    ev(
      LogEvent.SPELL_CAST_SUCCESS,
      "23920",
      "Spell Reflection",
      s,
      [id, name],
      [id, name],
    );

  it("the owner's and a teammate's Spell Reflection print, and nothing else does", () => {
    const owner = mkUnit("o", "Me-Realm", {
      reaction: CombatUnitReaction.Friendly,
      spellCastEvents: [reflect("o", "Me-Realm", 21)],
    });
    const mate = mkUnit("m", "Mate-Realm", {
      reaction: CombatUnitReaction.Friendly,
      spec: CombatUnitSpec.Warrior_Fury,
      spellCastEvents: [reflect("m", "Mate-Realm", 40)],
    });
    const text = buildMatchTimeline(
      params(
        owner,
        mkUnit("e", "Enemy-Realm", { reaction: CombatUnitReaction.Hostile }),
        { friends: [owner, mate], isHealer: false, matchEndMs: at(60) },
      ),
    );
    const lines = text
      .split("\n")
      .filter((l) => l.includes("Spell Reflection"));
    expect(lines).toEqual([
      expect.stringMatching(/^0:21 {2}\[YOU\] \[CD\] {3}Spell Reflection$/),
      expect.stringMatching(
        /^0:40 {2}\[TEAM\] \[CD\] {3}.+ \(Fury Warrior\): Spell Reflection$/,
      ),
    ]);
  });
});
