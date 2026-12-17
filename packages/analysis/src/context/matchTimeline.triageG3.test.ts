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
import {
  AOE_CC_FOLD_LATENCY_MS,
  OWNER_AOE_CC_NO_PLAYER_TAG,
} from "../utils/drAnalysis";
import { buildMatchTimeline, BuildMatchTimelineParams } from "./matchTimeline";

/**
 * Triage 2026-09-29 group G3 — the cast / effect tags on `[YOU]` / `[TEAM]`
 * lines, read through the one cast → effect table (`castEffectAuras.ts`):
 *  - enemy-def F-E25b: an IMMUNE logged under the cast's effect id (Storm Bolt
 *    107570 → 132169) tags the cast line;
 *  - enemy-def F-E26: on a line that names its targets, an IMMUNE on a player
 *    the line does not name is said with that player's label; one on an
 *    unnamed non-player says nothing;
 *  - enemy-def F-E25a: a non-CC press into an immunity is tagged too;
 *  - cc-dr F-TM1: a teammate's CC that MISSed says so on its `[TEAM] [CC]`;
 *  - crisis-external F-T1: a teammate's press on another friendly names it;
 *  - cc-dr F-NE1: an aimed CC with no aura and no miss says `[no CC aura
 *    logged]`.
 */

beforeAll(async () => {
  await ensureAnalysisData();
});

const STORM_BOLT = "107570";
const STORM_BOLT_STUN = "132169";
const GRAPPLE_WEAPON = "233759";
const HAMMER_OF_JUSTICE = "853";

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
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Arms,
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
  };
}

const ev = (
  event: LogEvent,
  spellId: string,
  t: number,
  src: [string, string],
  dest: [string, string],
  extra: Record<string, unknown> = {},
) => ({
  spellId,
  spellName: spellId,
  timestamp: t,
  srcUnitFlags: 0,
  destUnitFlags: 0,
  srcUnitId: src[0],
  srcUnitName: src[1],
  destUnitId: dest[0],
  destUnitName: dest[1],
  logLine: { event, timestamp: t, parameters: [] },
  ...extra,
});
const ME: [string, string] = ["o", "Me-Realm"];
const MATE: [string, string] = ["m", "Mate-Realm"];
const ENEMY: [string, string] = ["e", "Enemy-Realm"];
const OTHER: [string, string] = ["e2", "Other-Realm"];
const miss = (
  spellId: string,
  t: number,
  src: [string, string],
  dest: [string, string],
  missType = "IMMUNE",
) => ev(LogEvent.SPELL_MISSED, spellId, t, src, dest, { missType, amount: 0 });

const ledger = (
  spellId: string,
  spellName: string,
  tag: string,
  timeSeconds: number,
  targetName?: string,
) => ({
  spellId,
  spellName,
  tag,
  cooldownSeconds: 30,
  maxChargesDetected: 1,
  casts: [{ timeSeconds, ...(targetName ? { targetName } : {}) }],
  availableWindows: [],
  neverUsed: false,
});

function params(
  owner: ICombatUnit,
  enemies: ICombatUnit[],
  extra: Partial<BuildMatchTimelineParams> = {},
): BuildMatchTimelineParams {
  return {
    owner,
    ownerSpec: "Arms Warrior",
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
    enemies,
    matchStartMs: 0,
    matchEndMs: 120_000,
    isHealer: false,
    criticalWindowSeconds: new Set<number>(),
    ...extra,
  };
}
const hostile = (u: [string, string], o: Partial<ICombatUnit> = {}) =>
  mkUnit(u[0], u[1], { reaction: CombatUnitReaction.Hostile, ...o });
const lineWith = (timeline: string, needle: string) =>
  timeline.split("\n").find((l) => l.includes(needle)) ?? "";

describe("F-E25b — an IMMUNE logged under the effect id tags the cast", () => {
  it("483f7433: Storm Bolt's IMMUNE is the stun 132169", () => {
    const owner = mkUnit(ME[0], ME[1], {
      missesOut: [miss(STORM_BOLT_STUN, 29_999, ME, ENEMY)] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY)], {
        ownerCDs: [
          ledger(STORM_BOLT, "Storm Bolt", "CC", 30, ENEMY[1]),
        ] as never,
      }),
    );
    expect(lineWith(t, "Storm Bolt")).toContain("[IMMUNE]");
  });
});

describe("F-E26 — the tag reads only the units the line names", () => {
  const cc = ledger(STORM_BOLT, "Storm Bolt", "CC", 30, ENEMY[1]);
  it("an IMMUNE on a player the line does not name is said with that player's label", () => {
    const owner = mkUnit(ME[0], ME[1], {
      missesOut: [miss(STORM_BOLT_STUN, 30_000, ME, OTHER)] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY), hostile(OTHER)], {
        ownerCDs: [cc] as never,
      }),
    );
    expect(lineWith(t, "Storm Bolt")).toContain("[IMMUNE: Other]");
  });
  it("an IMMUNE on the named target stays the bare tag", () => {
    const owner = mkUnit(ME[0], ME[1], {
      missesOut: [miss(STORM_BOLT_STUN, 30_000, ME, ENEMY)] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY), hostile(OTHER)], {
        ownerCDs: [cc] as never,
      }),
    );
    expect(lineWith(t, "Storm Bolt")).toContain("[IMMUNE]");
    expect(lineWith(t, "Storm Bolt")).not.toContain("[IMMUNE:");
  });
});

describe("F-E25a — a non-CC press into an immunity is tagged", () => {
  it("2abc9185: Grapple Weapon into Bladestorm", () => {
    const owner = mkUnit(ME[0], ME[1], {
      missesOut: [miss(GRAPPLE_WEAPON, 30_066, ME, ENEMY)] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY)], {
        ownerCDs: [
          ledger(GRAPPLE_WEAPON, "Grapple Weapon", "Control", 30, ENEMY[1]),
        ] as never,
      }),
    );
    const line = lineWith(t, "Grapple Weapon");
    expect(line).toContain("[YOU] [CD]");
    expect(line).toContain("[IMMUNE");
  });
});

describe("fact6 D14 (F20) — a hostile press whose line names nobody is asked on its own cast row's target", () => {
  const DEATHMARK = "360194";
  const rogue = (o: Partial<ICombatUnit>) =>
    mkUnit(MATE[0], MATE[1], {
      class: CombatUnitClass.Rogue,
      spec: CombatUnitSpec.Rogue_Assassination,
      ...o,
    });
  const run = (mate: ICombatUnit) => {
    const owner = mkUnit(ME[0], ME[1]);
    return buildMatchTimeline(
      params(owner, [hostile(ENEMY), hostile(OTHER)], {
        friends: [owner, mate],
        teammateCDs: [
          {
            player: mate,
            spec: "Assassination Rogue",
            // an offensive cooldown: the ledger keeps no target for it
            cds: [ledger(DEATHMARK, "Deathmark", "Offensive", 30)] as never,
          },
        ],
      }),
    );
  };
  const castRow = (dest?: [string, string]) =>
    ev(
      LogEvent.SPELL_CAST_SUCCESS,
      DEATHMARK,
      30_000,
      MATE,
      dest ?? ["0000000000000000", "nil"],
    );

  it("2b3fba97-r0 2:27: Deathmark refused IMMUNE on the enemy it was cast at is tagged", () => {
    const t = run(
      rogue({
        spellCastEvents: [castRow(ENEMY)] as never,
        missesOut: [miss(DEATHMARK, 30_004, MATE, ENEMY)] as never,
      }),
    );
    expect(lineWith(t, "Deathmark")).toContain("[TEAM] [CD]");
    expect(lineWith(t, "Deathmark")).toContain("[IMMUNE]");
  });

  it("an IMMUNE on another enemy is not this press's (only the aimed unit counts)", () => {
    const t = run(
      rogue({
        spellCastEvents: [castRow(ENEMY)] as never,
        missesOut: [miss(DEATHMARK, 30_004, MATE, OTHER)] as never,
      }),
    );
    expect(lineWith(t, "Deathmark")).not.toContain("[IMMUNE");
  });

  it("a press with no aimed dest says nothing (round-1 idx 34, Summon Darkglare)", () => {
    const t = run(
      rogue({
        spellCastEvents: [castRow()] as never,
        missesOut: [miss(DEATHMARK, 30_004, MATE, ENEMY)] as never,
      }),
    );
    expect(lineWith(t, "Deathmark")).not.toContain("[IMMUNE");
  });

  it("a later DoT tick's IMMUNE is not the press going into an immunity", () => {
    const tick = {
      ...miss(DEATHMARK, 31_000, MATE, ENEMY),
      logLine: {
        event: LogEvent.SPELL_PERIODIC_MISSED,
        timestamp: 31_000,
        parameters: [],
      },
    };
    const t = run(
      rogue({
        spellCastEvents: [castRow(ENEMY)] as never,
        missesOut: [tick] as never,
      }),
    );
    expect(lineWith(t, "Deathmark")).not.toContain("[IMMUNE");
  });
});

describe("F-TM1 / F-T1 — teammate lines", () => {
  it("a teammate's CC that MISSed says so (95127ab4 Maim; the MISS is logged under the stun 203123)", () => {
    const owner = mkUnit(ME[0], ME[1]);
    const mate = mkUnit(MATE[0], MATE[1], {
      class: CombatUnitClass.Druid,
      spec: CombatUnitSpec.Druid_Feral,
      missesOut: [miss("203123", 14_305, MATE, ENEMY, "MISS")] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY)], {
        friends: [owner, mate],
        teammateCDs: [
          {
            player: mate,
            spec: "Feral Druid",
            cds: [ledger("22570", "Maim", "CC", 14.306, ENEMY[1])] as never,
          },
        ],
      }),
    );
    expect(lineWith(t, "cast Maim")).toContain("[MISSED on");
  });

  it("a teammate's external on another friendly names the recipient; on itself it does not", () => {
    const owner = mkUnit(ME[0], ME[1]);
    const mate = mkUnit(MATE[0], MATE[1], {
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Retribution,
    });
    const playerIdMap = new Map([
      [ME[1], 1],
      [MATE[1], 2],
    ]);
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY)], {
        friends: [owner, mate],
        playerIdMap,
        teammateCDs: [
          {
            player: mate,
            spec: "Retribution Paladin",
            cds: [
              ledger("6940", "Blessing of Sacrifice", "Defensive", 48, ME[1]),
              ledger("642", "Divine Shield", "Defensive", 60, MATE[1]),
            ] as never,
          },
        ],
      }),
    );
    expect(lineWith(t, "Blessing of Sacrifice")).toMatch(
      /Blessing of Sacrifice → 1\b/,
    );
    expect(lineWith(t, "Divine Shield")).not.toContain("→");
  });
});

describe("F-NE1 — an aimed CC with no aura and no miss", () => {
  const hoj = ledger(
    HAMMER_OF_JUSTICE,
    "Hammer of Justice",
    "CC",
    120 / 1,
    ENEMY[1],
  );
  it("69546267: says `[no CC aura logged]`", () => {
    const castEvent = ev(
      LogEvent.SPELL_CAST_SUCCESS,
      HAMMER_OF_JUSTICE,
      30_000,
      ME,
      ENEMY,
    );
    const owner = mkUnit(ME[0], ME[1], {
      spellCastEvents: [castEvent] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY)], {
        ownerCDs: [
          { ...hoj, casts: [{ timeSeconds: 30, targetName: ENEMY[1] }] },
        ] as never,
      }),
    );
    expect(lineWith(t, "Hammer of Justice")).toContain("[no CC aura logged]");

    // fact3 D29: a miss of ANOTHER spell on the target in the window (a DoT
    // tick a shield ate) says nothing about this control — still tagged
    const withOtherMiss = mkUnit(ME[0], ME[1], {
      spellCastEvents: [castEvent] as never,
      missesOut: [
        {
          spellId: "703",
          spellName: "Garrote",
          srcUnitId: ME[0],
          destUnitId: ENEMY[0],
          missType: "ABSORB",
          timestamp: 30_500,
          logLine: { timestamp: 30_500, event: LogEvent.SPELL_MISSED },
        },
      ] as never,
    });
    const t2 = buildMatchTimeline(
      params(withOtherMiss, [hostile(ENEMY)], {
        ownerCDs: [
          { ...hoj, casts: [{ timeSeconds: 30, targetName: ENEMY[1] }] },
        ] as never,
      }),
    );
    expect(lineWith(t2, "Hammer of Justice")).toContain("[no CC aura logged]");
  });
  it("control: the stun landed → no tag", () => {
    const castEvent = ev(
      LogEvent.SPELL_CAST_SUCCESS,
      HAMMER_OF_JUSTICE,
      30_000,
      ME,
      ENEMY,
    );
    const owner = mkUnit(ME[0], ME[1], {
      spellCastEvents: [castEvent] as never,
    });
    const enemy = hostile(ENEMY, {
      auraEvents: [
        ev(LogEvent.SPELL_AURA_APPLIED, HAMMER_OF_JUSTICE, 30_010, ME, ENEMY, {
          auraType: "DEBUFF",
        }),
      ] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [enemy], {
        ownerCDs: [
          { ...hoj, casts: [{ timeSeconds: 30, targetName: ENEMY[1] }] },
        ] as never,
      }),
    );
    expect(lineWith(t, "Hammer of Justice")).not.toContain("[no CC aura");
  });
  it("the healer cast gap-filler path says it too (codex 35-CD-07)", () => {
    // a healer's Cyclone that is not a ledger cooldown renders through
    // healerCastGapFiller, not ownerCd
    const CYCLONE = "33786";
    const owner = mkUnit(ME[0], ME[1], {
      class: CombatUnitClass.Druid,
      spec: CombatUnitSpec.Druid_Restoration,
      spellCastEvents: [
        ev(LogEvent.SPELL_CAST_SUCCESS, CYCLONE, 30_000, ME, ENEMY),
      ] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY)], {
        isHealer: true,
        ownerSpec: "Restoration Druid",
      }),
    );
    expect(lineWith(t, "[YOU] [CC]")).toContain("[no CC aura logged]");
  });
});

describe("FT-T14 — an un-aimed area control that hit no enemy player says so", () => {
  const PSYCHIC_SCREAM = "8122";
  const DRAGONS_BREATH = "31661";
  const PET: [string, string] = [
    "Pet-0-3878-2509-35306-26125-020560C99D",
    "Mudflayer",
  ];
  const scream = ledger(PSYCHIC_SCREAM, "Psychic Scream", "CC", 30);
  const render = (
    ownerOver: Partial<ICombatUnit>,
    enemies: ICombatUnit[],
    cd = scream,
  ) =>
    buildMatchTimeline(
      params(
        mkUnit(ME[0], ME[1], {
          spellCastEvents: [
            ev(LogEvent.SPELL_CAST_SUCCESS, cd.spellId, 69_537, ME, ["", ""]),
          ] as never,
          ...ownerOver,
        }),
        enemies,
        { ownerCDs: [{ ...cd, casts: [{ timeSeconds: 69.537 }] }] as never },
      ),
    );

  it("0ab9f46a: a late re-list is neither a miss nor evidence of a second cast", () => {
    const at = 72_211;
    const batch = (src = ME, n = 5, time = at) =>
      hostile(ENEMY, {
        auraEvents: [
          ...Array.from({ length: n }, (_, i) =>
            ev(
              LogEvent.SPELL_AURA_APPLIED,
              String(700000 + i),
              time - 2,
              ENEMY,
              ENEMY,
            ),
          ),
          ev(LogEvent.SPELL_AURA_APPLIED, PSYCHIC_SCREAM, time, src, ENEMY),
        ] as never,
      });
    const cast = (ms: number) =>
      ev(LogEvent.SPELL_CAST_SUCCESS, PSYCHIC_SCREAM, ms, ME, ["", ""]);
    const cc = {
      spellId: PSYCHIC_SCREAM,
      spellName: "Psychic Scream",
      atSeconds: at / 1000,
      durationSeconds: 0.33,
      sourceId: ME[0],
      sourceUnitId: ME[0],
      sourceName: ME[1],
      casterName: ME[1],
      drInfo: { category: "Disorient", level: "50%", sequenceIndex: 1 },
    };
    const t = buildMatchTimeline(
      params(
        mkUnit(...ME, { spellCastEvents: [cast(69537)] as never }),
        [batch()],
        {
          ownerCDs: [{ ...scream, casts: [{ timeSeconds: 69.537 }] }] as never,
          enemyCCSummaries: [
            {
              playerName: ENEMY[1],
              trinketUseTimes: [],
              ccInstances: [cc],
              disarmInstances: [],
            },
          ] as never,
          outgoingCCChains: [
            {
              targetName: ENEMY[1],
              applications: [
                {
                  ...cc,
                  atSeconds: 54,
                  casterName: MATE[1],
                  sourceUnitId: MATE[0],
                  drInfo: { ...cc.drInfo, level: "Full" },
                },
                cc,
              ],
            },
          ] as never,
        },
      ),
    );
    expect(t).toContain("landing time unknown");
    expect(lineWith(t, "[CC ON ENEMY]")).toContain(
      "from first observation only",
    );
    expect(t).not.toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
    expect(t).not.toContain("1:12  [CC CAST]");
    expect(t).not.toContain("1:12  [DR CLASH]");
    for (const other of [batch(MATE), batch(ME, 4), batch(ME, 5, 81000)])
      expect(render({}, [other])).toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
    expect(
      render({ spellCastEvents: [cast(69537), cast(72100)] as never }, [
        batch(),
      ]),
    ).toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
  });

  it("5677ba13 1:09: 只扫到免疫的宠物,没有玩家 → [hit no enemy player]", () => {
    const t = render(
      {
        missesOut: [miss(PSYCHIC_SCREAM, 69_537, ME, PET)] as never,
      },
      [hostile(ENEMY), hostile(OTHER)],
    );
    const line = lineWith(t, "Psychic Scream");
    expect(line).toContain(`[YOU] [CC]   Psychic Scream`);
    expect(line).toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
    expect(line).not.toContain("[IMMUNE");
  });

  it("日志里什么都没记(没光环、没 miss)也是没碰到玩家", () => {
    const t = render({}, [hostile(ENEMY), hostile(OTHER)]);
    expect(lineWith(t, "Psychic Scream")).toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
  });

  it("有一个敌方玩家中了(窗口内的光环)→ 不标", () => {
    const feared = hostile(OTHER, {
      auraEvents: [
        ev(LogEvent.SPELL_AURA_APPLIED, PSYCHIC_SCREAM, 69_540, ME, OTHER, {
          auraType: "DEBUFF",
        }),
      ] as never,
    });
    const t = render({}, [hostile(ENEMY), feared]);
    expect(lineWith(t, "Psychic Scream")).not.toContain("[hit no enemy");
  });

  it("玩家身上的 miss(免疫 / 未命中)归原来的标签说,这里不标", () => {
    const t = render(
      { missesOut: [miss(PSYCHIC_SCREAM, 69_537, ME, ENEMY)] as never },
      [hostile(ENEMY), hostile(OTHER)],
    );
    expect(lineWith(t, "Psychic Scream")).not.toContain("[hit no enemy");
  });

  it("别的法术落在敌方玩家身上(一秒后的 Fear、被盾吸掉的 DoT)不算这次群控的落点:照标", () => {
    const FEAR = "5782";
    const SW_PAIN = "589";
    const feared = hostile(OTHER, {
      auraEvents: [
        ev(LogEvent.SPELL_AURA_APPLIED, FEAR, 70_500, ME, OTHER, {
          auraType: "DEBUFF",
        }),
      ] as never,
    });
    const t = render(
      { missesOut: [miss(SW_PAIN, 70_000, ME, ENEMY, "ABSORB")] as never },
      [hostile(ENEMY), feared],
    );
    expect(lineWith(t, "Psychic Scream")).toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
  });

  it("延迟生效的 Sigil of Misery(施放 207684 → 光环 207685,约 2 秒后)在它自己的落地窗口里读:2 秒后中了不标", () => {
    const sigil = ledger("207684", "Sigil of Misery", "CC", 30);
    const hit = hostile(ENEMY, {
      auraEvents: [
        ev(LogEvent.SPELL_AURA_APPLIED, "207685", 69_537 + 2_050, ME, ENEMY, {
          auraType: "DEBUFF",
        }),
      ] as never,
    });
    expect(lineWith(render({}, [hit], sigil), "Sigil of Misery")).not.toContain(
      "[hit no enemy",
    );
    // fact2 C10: the cast id now asks (`isControlCast`) — nobody in its
    // window is the logged absence
    expect(
      lineWith(render({}, [hostile(ENEMY)], sigil), "Sigil of Misery"),
    ).toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
    // …except for a Lay In Wait sigil, which may wait 90 s
    const t = render(
      { info: { pvpTalents: ["1235091"] } as never },
      [hostile(ENEMY)],
      sigil,
    );
    expect(lineWith(t, "Sigil of Misery")).not.toContain("[hit no enemy");
  });

  it("FT-T14c: Dragon's Breath 现在在名单里 —— 没碰到玩家照标;名单外的群控(Capacitor Totem)仍不标", () => {
    const t = render(
      {},
      [hostile(ENEMY)],
      ledger(DRAGONS_BREATH, "Dragon's Breath", "CC", 30),
    );
    expect(lineWith(t, "Dragon's Breath")).toContain(
      OWNER_AOE_CC_NO_PLAYER_TAG,
    );
    // Capacitor Totem lands ~2 s after the cast: read in its own window
    const totemCd = ledger("192058", "Capacitor Totem", "CC", 30);
    const TOTEM: [string, string] = ["Creature-0-1-1-1-61245-00000000AA", "T"];
    const stunned = hostile(OTHER, {
      auraEvents: [
        ev(
          LogEvent.SPELL_AURA_APPLIED,
          "118905",
          69_537 + 2_010,
          TOTEM,
          OTHER,
          {
            auraType: "DEBUFF",
          },
        ),
      ] as never,
    });
    const totemUnit = mkUnit(TOTEM[0], TOTEM[1], {
      ownerId: ME[0],
      type: CombatUnitType.Guardian,
    });
    const withTotem = (enemies: ICombatUnit[]) =>
      buildMatchTimeline(
        params(
          mkUnit(ME[0], ME[1], {
            spellCastEvents: [
              ev(LogEvent.SPELL_CAST_SUCCESS, "192058", 69_537, ME, ["", ""]),
            ] as never,
          }),
          enemies,
          {
            ownerCDs: [
              { ...totemCd, casts: [{ timeSeconds: 69.537 }] },
            ] as never,
            allUnits: [totemUnit] as never,
          },
        ),
      );
    // the stun came 2.0 s later, from the owner's totem → no tag
    expect(
      lineWith(withTotem([hostile(ENEMY), stunned]), "Capacitor Totem"),
    ).not.toContain("[hit no enemy");
    // nobody was stunned in the landing window → tagged
    expect(
      lineWith(withTotem([hostile(ENEMY), hostile(OTHER)]), "Capacitor Totem"),
    ).toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
  });

  it("FT-T14c: Shockwave(施放 46968,昏迷光环 132168)—— 光环 id 在名单里;中了人不标,没中标", () => {
    const SHOCKWAVE = "46968";
    const stunned = hostile(OTHER, {
      auraEvents: [
        ev(LogEvent.SPELL_AURA_APPLIED, "132168", 69_640, ME, OTHER, {
          auraType: "DEBUFF",
        }),
      ] as never,
    });
    const cdSw = ledger(SHOCKWAVE, "Shockwave", "CC", 30);
    expect(
      lineWith(render({}, [hostile(ENEMY), stunned], cdSw), "Shockwave"),
    ).not.toContain("[hit no enemy");
    expect(
      lineWith(render({}, [hostile(ENEMY), hostile(OTHER)], cdSw), "Shockwave"),
    ).toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
  });

  it("fact6 D4/D5 (a400c9d8 0:38): Dragon's Breath 的伤害打到了 disorient DR 免疫的玩家、没光环没 miss → 说打到了谁、DR 免疫", () => {
    const fear = (at: number) => ({
      atSeconds: at,
      durationSeconds: 2,
      spellId: "5782",
      spellName: "Fear",
      casterName: MATE[1],
      casterSpec: "Affliction Warlock",
      drInfo: { category: "Disorient", level: "100%", sequenceIndex: 0 },
    });
    // the DR walk reads the target's own aura history since F20 dr
    // (`buildCcCategoryHistory`), not the credited chains: two Fear auras
    // (118699; 5782 is the cast) logged
    const fearAura = (event: LogEvent, ms: number) =>
      ev(event, "118699", ms, MATE, ENEMY, { auraType: "DEBUFF" });
    const breathed = hostile(ENEMY, {
      damageIn: [
        ev(LogEvent.SPELL_DAMAGE, DRAGONS_BREATH, 69_600, ME, ENEMY, {
          amount: -20_000,
        }),
      ] as never,
      auraEvents: [
        fearAura(LogEvent.SPELL_AURA_APPLIED, 62_000),
        fearAura(LogEvent.SPELL_AURA_REMOVED, 64_000),
        fearAura(LogEvent.SPELL_AURA_APPLIED, 65_000),
        fearAura(LogEvent.SPELL_AURA_REMOVED, 66_000),
      ] as never,
    });
    const t = buildMatchTimeline(
      params(
        mkUnit(ME[0], ME[1], {
          spellCastEvents: [
            ev(LogEvent.SPELL_CAST_SUCCESS, DRAGONS_BREATH, 69_537, ME, [
              "",
              "",
            ]),
          ] as never,
        }),
        [breathed, hostile(OTHER)],
        {
          ownerCDs: [
            {
              ...ledger(DRAGONS_BREATH, "Dragon's Breath", "CC", 30),
              casts: [{ timeSeconds: 69.537 }],
            },
          ] as never,
          outgoingCCChains: [
            {
              targetName: ENEMY[1],
              targetSpec: "Havoc Demon Hunter",
              applications: [fear(62), fear(65)],
            },
          ] as never,
        },
      ),
    );
    const line = lineWith(t, "Dragon's Breath");
    expect(line).not.toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
    expect(line).toMatch(
      /\[no CC aura logged — hit [^\];]+; DR: Disorient Immune\]/,
    );
    // no DR history → the hit list alone
    const bare = lineWith(
      render(
        {},
        [{ ...breathed, auraEvents: [] }, hostile(OTHER)],
        ledger(DRAGONS_BREATH, "Dragon's Breath", "CC", 30),
      ),
      "Dragon's Breath",
    );
    expect(bare).toMatch(/\[no CC aura logged — hit [^\];]+\]/);
    expect(bare).not.toContain("DR:");
  });

  it("fact6 (7eba4054 1:28): Capacitor Totem 的 IMMUNE 记在图腾名下 —— 碰到了玩家,不是 [hit no enemy player]", () => {
    const TOTEM: [string, string] = ["Creature-0-1-1-1-61245-00000000AB", "T"];
    const immune = hostile(OTHER, {
      missesIn: [miss("118905", 69_537 + 2_010, TOTEM, OTHER)] as never,
    });
    const t = buildMatchTimeline(
      params(
        mkUnit(ME[0], ME[1], {
          spellCastEvents: [
            ev(LogEvent.SPELL_CAST_SUCCESS, "192058", 69_537, ME, ["", ""]),
          ] as never,
        }),
        [hostile(ENEMY), immune],
        {
          ownerCDs: [
            {
              ...ledger("192058", "Capacitor Totem", "CC", 30),
              casts: [{ timeSeconds: 69.537 }],
            },
          ] as never,
          allUnits: [
            mkUnit(TOTEM[0], TOTEM[1], {
              ownerId: ME[0],
              type: CombatUnitType.Guardian,
            }),
          ] as never,
        },
      ),
    );
    const line = lineWith(t, "Capacitor Totem");
    expect(line).not.toContain(OWNER_AOE_CC_NO_PLAYER_TAG);
    expect(line).toMatch(/\[no CC aura logged — hit [^\]]+\]/);
  });
});

describe("cc-dr F-DA1 — the [DISARM] legend counts only printed lines (codex 35-CD-15)", () => {
  const summary = (atSeconds: number) => ({
    playerName: ME[1],
    trinketUseTimes: [],
    ccInstances: [],
    disarmInstances: [
      {
        atSeconds,
        durationSeconds: 4,
        spellId: "236077",
        spellName: "Disarm",
        sourceName: ENEMY[1],
        sourceId: ENEMY[0],
        sourceSpec: "Arms Warrior",
      },
    ],
  });
  const render = (atSeconds: number) =>
    buildMatchTimeline(
      params(mkUnit(ME[0], ME[1]), [hostile(ENEMY)], {
        matchEndMs: 60_000,
        ccTrinketSummaries: [summary(atSeconds)] as never,
      }),
    );
  it("a disarm past the match end prints neither the line nor the legend", () => {
    const t = render(61);
    expect(t).not.toContain("[DISARM]   ");
    expect(t).not.toContain("[DISARM] = ");
  });
  it("control: a disarm inside the match prints both", () => {
    const t = render(30);
    expect(t).toContain("[DISARM]   ");
    expect(t).toContain("[DISARM] = ");
  });
});

describe("cc-dr F-AO1 — an AoE CC line gives the DR per target when it differs", () => {
  const ENEMY2: [string, string] = ["e2", "Second-Realm"];
  const app = (atSeconds: number, level: string, casterName = ME[1]) => ({
    atSeconds,
    durationSeconds: 8,
    spellId: "8122",
    spellName: "Psychic Scream",
    casterName,
    casterSpec: "Discipline Priest",
    drInfo: { category: "Disorient", level, sequenceIndex: 0 },
  });
  const chains = (l1: string, l2: string, caster2 = ME[1]) => [
    {
      targetName: ENEMY[1],
      targetSpec: "Arms Warrior",
      applications: [app(30.1, l1)],
    },
    {
      targetName: ENEMY2[1],
      targetSpec: "Holy Priest",
      applications: [app(30.1, l2, caster2)],
    },
  ];
  const render = (c: unknown) =>
    lineWith(
      buildMatchTimeline(
        params(mkUnit(ME[0], ME[1]), [hostile(ENEMY), hostile(ENEMY2)], {
          ownerCDs: [ledger("8122", "Psychic Scream", "CC", 30.1)] as never,
          outgoingCCChains: c as never,
        }),
      ),
      "Psychic Scream",
    );

  it("537209d8 shape: different levels → per-target enemy labels", () => {
    const line = render(chains("50%", "Full"));
    expect(line).toMatch(/\[DR: Disorient — \S+ 50%, \S+ Full\]/);
    expect(line).not.toContain("Enemy-Realm");
  });
  it("one level → the single form", () => {
    expect(render(chains("Full", "Full"))).toContain("[DR: Disorient Full]");
  });
  it("another caster's same spell at that second does not count", () => {
    expect(render(chains("Full", "50%", "Mate-Realm"))).toContain(
      "[DR: Disorient Full]",
    );
  });
});

describe("cc-dr F-CE1 — [CC ON ENEMY] prints the outgoing chain's DR", () => {
  const ccInst = (spellId: string, spellName: string) => ({
    atSeconds: 100.86,
    durationSeconds: 2,
    spellId,
    spellName,
    sourceName: MATE[1],
    sourceId: MATE[0],
    sourceSpec: "Outlaw Rogue",
    trinketState: "none",
  });
  const render = (
    spellId: string,
    spellName: string,
    level = "50%",
    chainSpellId = "1833",
    durationSeconds = 2,
  ) =>
    lineWith(
      buildMatchTimeline(
        params(mkUnit(ME[0], ME[1]), [hostile(ENEMY)], {
          friends: [mkUnit(ME[0], ME[1]), mkUnit(MATE[0], MATE[1])],
          enemyCCSummaries: [
            {
              playerName: ENEMY[1],
              trinketUseTimes: [],
              ccInstances: [{ ...ccInst(spellId, spellName), durationSeconds }],
              disarmInstances: [],
            },
          ] as never,
          outgoingCCChains: [
            {
              targetName: ENEMY[1],
              targetSpec: "Arms Warrior",
              applications: [
                {
                  atSeconds: 100.86,
                  durationSeconds,
                  spellId: chainSpellId,
                  spellName,
                  casterName: MATE[1],
                  casterSpec: "Outlaw Rogue",
                  drInfo: {
                    category: chainSpellId === "6789" ? "Incapacitate" : "Stun",
                    level,
                    sequenceIndex: 1,
                  },
                },
              ],
            },
          ] as never,
        }),
      ),
      "[CC ON ENEMY]",
    );
  it("483f7433 shape: Cheap Shot at 50 % says so", () => {
    expect(render("1833", "Cheap Shot")).toMatch(/\(2s\) \[DR: Stun 50%\]$/);
  });
  it("#271 D6: a landed Mortal Coil keeps its duration when inferred DR says Immune", () => {
    const line = render("6789", "Mortal Coil", "Immune", "6789", 0.757);
    expect(line).toContain("Mortal Coil");
    expect(line).toMatch(/\(1s\)$/);
    expect(line).not.toContain("[DR:");
  });
  it("a landing with no chain application (a backlash aura) has no tag", () => {
    expect(render("196364", "Unstable Affliction")).not.toContain("[DR:");
  });
});

describe("T492 (裁决 R127): 名册外的控制技按键(种族技)按控制技归档", () => {
  const BULL_RUSH = "255654";
  const QUAKING_PALM = "107079";
  const WAR_STOMP = "20549";
  const press = (
    unit: ICombatUnit,
    spellId: string,
    spellName: string,
    timeSeconds: number,
    targetName?: string,
  ) => ({
    unit,
    spellId,
    timeSeconds,
    cooldownSeconds: 120,
    charges: 1,
    readyAgainAtSeconds: timeSeconds + 120,
    durationSeconds: 1.5,
    controlEntry: ledger(
      spellId,
      spellName,
      "Utility",
      timeSeconds,
      targetName,
    ),
  });
  const cast = (spellId: string, src: [string, string]) =>
    ev(LogEvent.SPELL_CAST_SUCCESS, spellId, 73_000, src, ["", ""]);

  it("fe1efd0b 1:13: 自己的 Bull Rush 只撞到宠物 → [YOU] [CC] … [hit no enemy player],没有 [PRESS]", () => {
    const owner = mkUnit(ME[0], ME[1], {
      spellCastEvents: [cast(BULL_RUSH, ME)] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY), hostile(OTHER)], {
        offListPresses: [press(owner, BULL_RUSH, "Bull Rush", 73)] as never,
      }),
    );
    expect(lineWith(t, "Bull Rush")).toContain(
      `1:13  [YOU] [CC]   Bull Rush ${OWNER_AOE_CC_NO_PLAYER_TAG}`,
    );
    expect(t).not.toContain("[PRESS]");
    expect(t.split("\n").filter((l) => l.includes("Bull Rush"))).toHaveLength(
      1,
    );
  });

  it("撞到了敌方玩家 → 不标 [hit no enemy player]", () => {
    const owner = mkUnit(ME[0], ME[1], {
      spellCastEvents: [cast(BULL_RUSH, ME)] as never,
    });
    const stunned = hostile(ENEMY, {
      auraEvents: [
        ev(LogEvent.SPELL_AURA_APPLIED, "255723", 73_400, ME, ENEMY, {
          auraType: "DEBUFF",
        }),
      ] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [stunned, hostile(OTHER)], {
        offListPresses: [press(owner, BULL_RUSH, "Bull Rush", 73)] as never,
      }),
    );
    const line = lineWith(t, "[YOU] [CC]   Bull Rush");
    expect(line).not.toBe("");
    expect(line).not.toContain("[hit no enemy");
  });

  it("队友的种族控制技 → [TEAM] [CC] … cast …,没有 [PRESS]", () => {
    const owner = mkUnit(ME[0], ME[1]);
    const mate = mkUnit(MATE[0], MATE[1], {
      spellCastEvents: [cast(QUAKING_PALM, MATE)] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY)], {
        friends: [owner, mate],
        offListPresses: [
          press(mate, QUAKING_PALM, "Quaking Palm", 73, ENEMY[1]),
        ] as never,
      }),
    );
    const line = lineWith(t, "Quaking Palm");
    expect(line).toContain("[TEAM] [CC]");
    expect(line).toContain("cast Quaking Palm");
    expect(t).not.toContain("[PRESS]");
  });

  describe("codex 85-tk-L8-T492-1", () => {
    it("#3 b81efd46: 晕在下一秒才落地(0:39.864 → 0:40) —— 并进这一次按键的行，不另起一行", () => {
      const owner = mkUnit(ME[0], ME[1], {
        spellCastEvents: [
          ev(LogEvent.SPELL_CAST_SUCCESS, BULL_RUSH, 39_864, ME, ["", ""]),
        ] as never,
      });
      const t = buildMatchTimeline(
        params(owner, [hostile(ENEMY), hostile(OTHER)], {
          offListPresses: [
            press(owner, BULL_RUSH, "Bull Rush", 39.864),
          ] as never,
          outgoingCCChains: [
            {
              targetName: ENEMY[1],
              targetSpec: "Havoc Demon Hunter",
              applications: [
                {
                  atSeconds: 40.3,
                  spellId: "255723",
                  spellName: "Bull Rush",
                  casterName: ME[1],
                  sourceUnitId: ME[0],
                  durationSeconds: 1.5,
                  drInfo: { category: "Stun", level: "Full", sequenceIndex: 0 },
                },
              ],
            },
          ] as never,
        }),
      );
      const lines = t.split("\n").filter((l) => l.includes("Bull Rush"));
      expect(lines.filter((l) => l.includes("[YOU] [CC]"))).toHaveLength(1);
      expect(lines.some((l) => l.includes("[CC CAST]"))).toBe(false);
    });

    it("wsl2 核对 T492-3: 冲撞先后撞到两个敌人、同一个敌人写了两行晕 —— 一行，每个敌人一次，没有 [CC CAST]", () => {
      const owner = mkUnit(ME[0], ME[1], {
        spellCastEvents: [
          ev(LogEvent.SPELL_CAST_SUCCESS, BULL_RUSH, 39_864, ME, ["", ""]),
        ] as never,
      });
      const app = (atSeconds: number) => ({
        atSeconds,
        spellId: "255723",
        spellName: "Bull Rush",
        casterName: ME[1],
        sourceUnitId: ME[0],
        durationSeconds: 1.5,
        drInfo: { category: "Stun", level: "Full", sequenceIndex: 0 },
      });
      const t = buildMatchTimeline(
        params(owner, [hostile(ENEMY), hostile(OTHER)], {
          offListPresses: [
            press(owner, BULL_RUSH, "Bull Rush", 39.864),
          ] as never,
          outgoingCCChains: [
            {
              targetName: ENEMY[1],
              targetSpec: "Havoc Demon Hunter",
              // two aura rows on one enemy inside the grouping window
              applications: [app(39.9), app(40.1)],
            },
            {
              targetName: OTHER[1],
              targetSpec: "Havoc Demon Hunter",
              // the next landing group, a second later
              applications: [app(40.9)],
            },
          ] as never,
        }),
      );
      const lines = t.split("\n").filter((l) => l.includes("Bull Rush"));
      const you = lines.filter((l) => l.includes("[YOU] [CC]"));
      expect(you).toHaveLength(1);
      expect(you[0]).toContain("[2 enemies]");
      expect(you[0]!.split("→")[1]!.split(",")).toHaveLength(2);
      expect(lines.some((l) => l.includes("[CC CAST]"))).toBe(false);
    });

    it("-1b: 另一个玩家(别的服、同名)0.5 秒后按的 Bull Rush 的落地不归录制者这一行", () => {
      const O: [string, string] = ["Player-1-AAAA", "Demow"];
      const M: [string, string] = ["Player-2-BBBB", "Demow-Area52-US"];
      const owner = mkUnit(O[0], O[1], {
        spellCastEvents: [
          ev(LogEvent.SPELL_CAST_SUCCESS, BULL_RUSH, 39_864, O, ["", ""]),
        ] as never,
      });
      const mate = mkUnit(M[0], M[1], {
        spellCastEvents: [
          ev(LogEvent.SPELL_CAST_SUCCESS, BULL_RUSH, 40_400, M, ["", ""]),
        ] as never,
      });
      const landed = (target: [string, string]) => ({
        targetName: target[1],
        targetSpec: "Havoc Demon Hunter",
        applications: [
          {
            atSeconds: 40.5,
            spellId: "255723",
            spellName: "Bull Rush",
            casterName: M[1],
            sourceUnitId: M[0],
            durationSeconds: 1.5,
            drInfo: { category: "Stun", level: "Full", sequenceIndex: 0 },
          },
        ],
      });
      const t = buildMatchTimeline(
        params(owner, [hostile(ENEMY), hostile(OTHER)], {
          friends: [owner, mate],
          offListPresses: [
            press(owner, BULL_RUSH, "Bull Rush", 39.864),
            press(mate, BULL_RUSH, "Bull Rush", 40.4),
          ] as never,
          outgoingCCChains: [landed(ENEMY), landed(OTHER)] as never,
        }),
      );
      const you = lineWith(t, "[YOU] [CC]   Bull Rush");
      expect(you).not.toContain("→");
      const team = lineWith(t, "[TEAM] [CC]");
      expect(team).toContain("cast Bull Rush →");
      expect(team).toContain("[2 enemies]");
    });

    it("#2 995a7bff: 治疗视角也只印一行", () => {
      const owner = mkUnit(ME[0], ME[1], {
        class: CombatUnitClass.Druid,
        spec: CombatUnitSpec.Druid_Restoration,
        spellCastEvents: [cast(BULL_RUSH, ME)] as never,
      });
      const t = buildMatchTimeline(
        params(owner, [hostile(ENEMY)], {
          isHealer: true,
          ownerSpec: "Restoration Druid",
          offListPresses: [press(owner, BULL_RUSH, "Bull Rush", 73)] as never,
        }),
      );
      expect(t.split("\n").filter((l) => l.includes("Bull Rush"))).toHaveLength(
        1,
      );
    });

    it("#4: 账本不认作按键的那一行(同一次按键的第二条 SUCCESS)不印 [PRESS]", () => {
      const owner = mkUnit(ME[0], ME[1]);
      const mate = mkUnit(MATE[0], MATE[1], {
        spellCastEvents: [cast(BULL_RUSH, MATE)] as never,
      });
      const first = press(mate, BULL_RUSH, "Bull Rush", 73);
      const t = buildMatchTimeline(
        params(owner, [hostile(ENEMY)], {
          friends: [owner, mate],
          offListPresses: [
            first,
            // same entry: its one cast is the 73 s press
            { ...first, timeSeconds: 75.4 },
          ] as never,
        }),
      );
      expect(t).not.toContain("[PRESS]");
      expect(
        t.split("\n").filter((l) => l.includes("[TEAM] [CC]")),
      ).toHaveLength(1);
    });
  });

  describe("T519: 落点比按键晚几毫秒、跨过整秒", () => {
    const run = (landAt: number, source: string = ME[0]) => {
      const owner = mkUnit(ME[0], ME[1], {
        spellCastEvents: [
          ev(LogEvent.SPELL_CAST_SUCCESS, WAR_STOMP, 15_991, ME, ["", ""]),
        ] as never,
      });
      const t = buildMatchTimeline(
        params(owner, [hostile(ENEMY)], {
          offListPresses: [
            press(owner, WAR_STOMP, "War Stomp", 15.991),
          ] as never,
          outgoingCCChains: [
            {
              targetName: ENEMY[1],
              targetSpec: "Havoc Demon Hunter",
              applications: [
                {
                  atSeconds: landAt,
                  spellId: WAR_STOMP,
                  spellName: "War Stomp",
                  casterName: ME[1],
                  sourceUnitId: source,
                  durationSeconds: 2,
                  drInfo: { category: "Stun", level: "Full", sequenceIndex: 0 },
                },
              ],
            },
          ] as never,
        }),
      );
      return t.split("\n").filter((l) => l.includes("War Stomp"));
    };

    it("e20c35b2 r5: 0:15.991 按下、0:16.016 落地 —— 并进施法行，没有 [CC CAST]", () => {
      const lines = run(16.016);
      const you = lines.filter((l) => l.includes("[YOU] [CC]"));
      expect(you).toHaveLength(1);
      expect(you[0]).toContain("→");
      expect(lines.some((l) => l.includes("[CC CAST]"))).toBe(false);
    });

    it("codex T519-1 #2: 下一秒的落点是自己召唤物写的 —— 不并，仍是它自己的一行", () => {
      const lines = run(16.016, "Creature-0-0-0-0-1-0000000001");
      expect(lines.some((l) => l.includes("[CC CAST]"))).toBe(true);
    });

    it("codex T519-1 #5: 正好晚 AOE_CC_FOLD_LATENCY_MS 也并(按整毫秒比)", () => {
      const lines = run(15.991 + AOE_CC_FOLD_LATENCY_MS / 1000);
      expect(lines.some((l) => l.includes("[CC CAST]"))).toBe(false);
    });

    it("晚过 AOE_CC_FOLD_LATENCY_MS 的落点不并(那是另一回事)", () => {
      const lines = run(15.991 + AOE_CC_FOLD_LATENCY_MS / 1000 + 0.2);
      expect(lines.some((l) => l.includes("[CC CAST]"))).toBe(true);
    });
  });

  it("敌方的种族控制技没有自己的行(同敌方职业控制技)", () => {
    const owner = mkUnit(ME[0], ME[1]);
    const foe = hostile(ENEMY, {
      spellCastEvents: [cast(WAR_STOMP, ENEMY)] as never,
    });
    const t = buildMatchTimeline(
      params(owner, [foe], {
        offListPresses: [press(foe, WAR_STOMP, "War Stomp", 73)] as never,
      }),
    );
    expect(t).not.toContain("War Stomp");
  });

  it("不是控制技的名册外按键照旧是 [PRESS]", () => {
    const owner = mkUnit(ME[0], ME[1]);
    const { controlEntry: _drop, ...plain } = press(
      owner,
      "69070",
      "Rocket Jump",
      73,
    );
    const t = buildMatchTimeline(
      params(owner, [hostile(ENEMY)], { offListPresses: [plain] as never }),
    );
    expect(lineWith(t, "Rocket Jump")).toContain("[YOU] [PRESS]");
  });
});
