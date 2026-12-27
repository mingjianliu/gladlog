import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildMatchTimeline } from "../src/context/matchTimeline";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

/**
 * FIX-CLOAK (user ruling C, 2026-12-27): `[ENEMY DEF]` calls Cloak of Shadows
 * 31224 a brief magic immunity that then resists most harmful spells, not
 * `immune to magic` for its whole length. The literals below are the approved
 * wording. Regression rounds (product output at d7b28cacc, no player names):
 *  - full10 round 7, 2:08: neither talent, 5.0 s; a melee-roll Judgment
 *    landed inside it;
 *  - full287 round 3, 1:44: Ethereal Cloak in the loadout, 7.0 s;
 *  - fresh161 round 1, 0:45: Bait and Switch in the loadout, 5.0 s.
 */
beforeAll(() => ensureAnalysisData());

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const CLOAK = "31224";
const LABEL = "brief magic immunity, then resists most harmful spells";
const BAIT_CLAUSE =
  " | Bait and Switch: 20% less physical damage taken (game data)";
const OLD_LEGEND =
  "    `immune to magic` / `immune to physical` = an immunity to those schools only — the other school still hits (Cloak of Shadows, Blessing of Protection, Blessing of Spellwarding);";
const OLD_LEGEND_WITHOUT_CLOAK = OLD_LEGEND.replace("Cloak of Shadows, ", "");
const LEGEND = [
  "    `brief magic immunity, then resists most harmful spells` = Cloak of Shadows. For about the first second after the press, magic",
  "    does not land; that second is inferred, not an exact boundary the log shows. After it, most attacks that roll to hit as spells",
  "    miss, but magic damage from melee or ranged attacks can still land, and so can magic that cannot miss. Physical damage lands",
  "    throughout. This describes damage; controls are separate: physical controls still land, and what stopped a control is on its",
  "    own line. Ts = how long the whole aura was up, not how long the immunity lasted. KILL ATTEMPTS still counts it as an immunity;",
].join("\n");
const ETHEREAL_LEGEND =
  "    Ethereal Cloak (talent, read from the loadout) makes the aura 7 s: in the 2 s it adds, whether melee, ranged or cannot-miss magic lands has not been checked;";
const BAIT_LEGEND =
  "    `Bait and Switch: 20% less physical damage taken (game data)` = a talent read from the loadout; the number is the game's own, not measured in this match;";

/** The choice node both talents sit on (`talentIdMap.json` 95106). */
const ETHEREAL = [{ id1: 95106, id2: 117703, count: 1 }];
const BAIT = [{ id1: 95106, id2: 126029, count: 1 }];
/** a readable loadout without that node (Subtlety's own row) */
const NEITHER = [{ id1: 90697, id2: 112583, count: 1 }];

const aura = (
  id: string,
  name: string,
  on: string,
  from: number,
  to?: number,
) => [
  {
    ...makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, at(from), on, on, "BUFF"),
    spellName: name,
  },
  ...(to === undefined
    ? []
    : [
        {
          ...makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            id,
            at(to),
            on,
            on,
            "BUFF",
          ),
          spellName: name,
        },
      ]),
];
const press = (id: string, name: string, on: string, s: number) =>
  makeSpellCastEvent(id, at(s), on, on, on, on, 0, name);

const enemy = (
  id: string,
  spec: CombatUnitSpec,
  spell: { id: string; name: string; from: number; to?: number; noAura?: true },
  talents?: { id1: number; id2: number; count: number }[],
) =>
  makeUnit(id, {
    name: id,
    spec,
    reaction: CombatUnitReaction.Hostile,
    spellCastEvents: [press(spell.id, spell.name, id, spell.from)],
    auraEvents: spell.noAura
      ? []
      : aura(spell.id, spell.name, id, spell.from, spell.to),
    ...(talents ? { info: { talents, pvpTalents: [] } } : {}),
  } as never);
const cloaked = (
  talents: Parameters<typeof enemy>[3],
  to: number | undefined = 50,
  id = "E1",
) =>
  enemy(
    id,
    CombatUnitSpec.Rogue_Subtlety,
    { id: CLOAK, name: "Cloak of Shadows", from: 45, to },
    talents,
  );

const timeline = (enemies: ReturnType<typeof makeUnit>[], endS = 90) => {
  const owner = makeUnit("P1", { name: "P1", spec: CombatUnitSpec.Mage_Frost });
  const none = {
    missedPurges: [],
    ccEfficiency: [],
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  };
  return buildMatchTimeline({
    owner,
    ownerSpec: "Frost Mage",
    friends: [owner],
    enemies,
    allUnits: [owner, ...enemies],
    playerIdMap: new Map([["P1", 1]]),
    enemyIdMap: new Map(enemies.map((e, i) => [e.name, i + 2])),
    matchStartMs: T0,
    matchEndMs: at(endS),
    isHealer: false,
    ownerCDs: [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: [],
    dispelSummary: none as never,
    enemyDispelSummary: none as never,
    pressureWindows: [],
    healingGaps: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    criticalWindowSeconds: new Set(),
    outgoingCCChains: [],
  } as never);
};
const defLines = (t: string) =>
  t.split("\n").filter((l) => /^\s*\d+:\d\d\s+\[ENEMY DEF\]/.test(l));

describe("Cloak of Shadows on its [ENEMY DEF] line", () => {
  it("无天赋(full10/7):短暂免疫、随后抵抗;实测 5.0s;不写 7 秒、不写 20%", () => {
    const t = timeline([cloaked(NEITHER)]);
    expect(defLines(t)).toEqual([
      `0:45  [ENEMY DEF]   2(SRogue) (Subtlety Rogue): Cloak of Shadows (${LABEL}, 5.0s)`,
    ]);
    expect(t).not.toContain("Ethereal Cloak");
    expect(t).not.toContain("Bait and Switch");
  });

  it("虚渺斗篷(full287/3):实测 7.0s,行内不写 5 秒,图例说明多出的 2 秒", () => {
    const t = timeline([cloaked(ETHEREAL, 52)]);
    expect(defLines(t)).toEqual([
      `0:45  [ENEMY DEF]   2(SRogue) (Subtlety Rogue): Cloak of Shadows (${LABEL}, 7.0s)`,
    ]);
    expect(t).toContain(ETHEREAL_LEGEND);
    expect(t).not.toContain("Bait and Switch");
  });

  it("诱导转向(fresh161/1):行尾另写 20% 物理减伤,标明是游戏数据", () => {
    const t = timeline([cloaked(BAIT)]);
    expect(defLines(t)).toEqual([
      `0:45  [ENEMY DEF]   2(SRogue) (Subtlety Rogue): Cloak of Shadows (${LABEL}, 5.0s)${BAIT_CLAUSE}`,
    ]);
    expect(t).toContain(BAIT_LEGEND);
    expect(t).not.toContain("Ethereal Cloak");
  });

  it("读不到天赋:不写 20%,不印两段天赋图例,时长照实测", () => {
    for (const talents of [undefined, []]) {
      const t = timeline([cloaked(talents, 52)]);
      expect(defLines(t)[0]).toMatch(/spells, 7\.0s\)$/);
      expect(t).not.toContain("Bait and Switch");
      expect(t).not.toContain("Ethereal Cloak");
    }
  });

  it("实测与天赋标称不符:照写实测,图例只看天赋", () => {
    // 点了虚渺斗篷但只见 5 秒
    const short = timeline([cloaked(ETHEREAL, 50)]);
    expect(defLines(short)[0]).toContain(`(${LABEL}, 5.0s`);
    expect(defLines(short)[0]).not.toContain("7");
    expect(short).toContain(ETHEREAL_LEGEND);
    // 没点却见 7 秒
    const long = timeline([cloaked(NEITHER, 52)]);
    expect(defLines(long)[0]).toMatch(/spells, 7\.0s\)$/);
    expect(long).not.toContain("Ethereal Cloak");
  });

  it("提前结束、回合结束仍在、没有结束记录、没有光环:保留原有写法", () => {
    expect(defLines(timeline([cloaked(NEITHER, 46.2)]))[0]).toContain(
      `(${LABEL}, 1.2s — removed early)`,
    );
    expect(defLines(timeline([cloaked(NEITHER, 50)], 47))[0]).toContain(
      `(${LABEL}, 2.0s — still up when the round ended)`,
    );
    const lost = cloaked(NEITHER);
    lost.auraEvents = lost.auraEvents.slice(0, 1);
    expect(defLines(timeline([lost]))[0]).toContain(
      `(${LABEL}, end not logged)`,
    );
    const bare = enemy(
      "E1",
      CombatUnitSpec.Rogue_Subtlety,
      { id: CLOAK, name: "Cloak of Shadows", from: 45, noAura: true },
      BAIT,
    );
    // 不知道有没有生效:20% 也不写
    expect(defLines(timeline([bare]))[0]).toMatch(
      new RegExp(`\\(${LABEL}, no aura logged\\)$`),
    );
  });
});

describe("the legends", () => {
  it("印出新说明:图例一份,通用图例的括号里不再有斗篷", () => {
    const t = timeline([cloaked(NEITHER), cloaked(NEITHER, 50, "E2")]);
    expect(t.split(LEGEND)).toHaveLength(2);
    expect(t).toContain(OLD_LEGEND_WITHOUT_CLOAK);
    expect(t).not.toContain(OLD_LEGEND);
  });

  it("没有斗篷行:通用图例逐字不变,没有新图例", () => {
    const t = timeline([
      enemy("E1", CombatUnitSpec.Paladin_Holy, {
        id: "204018",
        name: "Blessing of Spellwarding",
        from: 45,
        to: 51,
      }),
    ]);
    expect(t).toContain(OLD_LEGEND);
    expect(t).not.toContain(LABEL);
    expect(t).not.toContain("Ethereal Cloak");
    expect(t).not.toContain("Bait and Switch");
  });

  it("点了虚渺斗篷但没按斗篷的盗贼不触发那一段", () => {
    const idle = enemy(
      "E2",
      CombatUnitSpec.Rogue_Subtlety,
      { id: "5277", name: "Evasion", from: 20, to: 30 },
      ETHEREAL,
    );
    const t = timeline([cloaked(NEITHER), idle]);
    expect(t).toContain(LEGEND);
    expect(t).not.toContain("Ethereal Cloak");
  });
});

describe("the other school-limited immunities keep their words", () => {
  it.each([
    ["204018", "Blessing of Spellwarding", "immune to magic, 6.0s", 51],
    ["353319", "Peaceweaver", "immune to magic, 2.0s", 47],
    ["1022", "Blessing of Protection", "immune to physical, 6.0s", 51],
    ["642", "Divine Shield", "immune, 8.0s", 53],
  ])("%s %s", (id, name, words, to) => {
    const t = timeline([
      enemy(
        "E1",
        id === "353319"
          ? CombatUnitSpec.Monk_Mistweaver
          : CombatUnitSpec.Paladin_Holy,
        { id, name, from: 45, to },
      ),
      cloaked(BAIT, 50, "E2"),
    ]);
    expect(defLines(t).find((l) => l.includes(name))).toContain(
      `${name} (${words}`,
    );
  });
});
