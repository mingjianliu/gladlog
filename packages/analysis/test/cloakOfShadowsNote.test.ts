import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildMatchTimeline } from "../src/context/matchTimeline";
import { formatMitigationAuditLine } from "../src/context/matchTimelineSections";
import { cloakEndedInFirstPart } from "../src/utils/cloakOfShadows";
import { computeMitigationAudit } from "../src/utils/counterfactual";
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
  "    `brief magic immunity, then resists most harmful spells` = Cloak of Shadows; Ts is the length of the aura as the log shows it, not of the immunity alone.",
  "    For roughly the first second after the press, nearly all direct magic hits in the logs checked were logged as IMMUNE; this",
  "    timing is inferred, the log does not mark it. After that, most spell-based magic attacks miss; magic attacks using melee or",
  "    ranged hit checks, and attacks that cannot miss, can still land. Physical attacks can land throughout. Assess crowd control",
  "    separately from damage. The two parts are how the aura works in general, not a claim that both were seen that time. KILL",
  "    ATTEMPTS uses a separate coverage rule;",
].join("\n");
const SHORT = "brief magic immunity";
const SHORT_LEGEND = [
  "    `brief magic immunity` alone = the aura was seen for less than about a second after the press, so the second part is not shown",
  "    to have begun;",
].join("\n");
const LATE = "[aura logged after the press]";
const LATE_LEGEND = [
  "    `[aura logged after the press]` = the aura row came later than the press, so the length shown starts after the Cloak began;",
  "    the first part may already have passed;",
].join("\n");
const ETHEREAL_LEGEND = [
  "    Ethereal Cloak (talent identified from the loadout or a logged successful cast under the talent's own spell ID): the aura usually lasts 7 s.",
  "    In the 2 s it adds, magic attacks using melee or ranged hit checks and attacks that cannot miss have not been checked;",
].join("\n");
const BAIT_LEGEND =
  "    `Bait and Switch: 20% less physical damage taken (game data)` = talent identified from the loadout or a logged successful cast under the talent's own spell ID; the number is the game's own, not measured in this match;";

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

const timeline = (
  enemies: ReturnType<typeof makeUnit>[],
  endS = 90,
  audit?: string,
  talents?: typeof ETHEREAL,
) => {
  const owner = audit
    ? makeUnit("P1", {
        name: "P1",
        spec: CombatUnitSpec.Rogue_Subtlety,
        info: { talents: talents ?? NEITHER, pvpTalents: [] },
      } as never)
    : makeUnit("P1", { name: "P1", spec: CombatUnitSpec.Mage_Frost });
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
    ownerSpec: audit ? "Subtlety Rogue" : "Frost Mage",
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
    friendlyDeaths: audit
      ? [{ spec: "Subtlety Rogue", name: "P1", atSeconds: 60 }]
      : [],
    counterfactualOf: () => ({
      auditLines: audit ? [audit] : [],
      decisiveLines: [],
    }),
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

describe("a Cloak over before its second part could begin", () => {
  const line = (unit: ReturnType<typeof makeUnit>, endS = 90) =>
    defLines(timeline([unit], endS))[0]!;
  const both = (words: string) => `(${LABEL}, ${words})`;
  const first = (words: string) => `(${SHORT}, ${words})`;

  it("0.6 s: only the first part, on the line and in the legend", () => {
    const t = timeline([cloaked(NEITHER, 45.6)]);
    expect(defLines(t)[0]).toContain(first("0.6s — removed early"));
    expect(t).toContain(LEGEND);
    expect(t).toContain(SHORT_LEGEND);
    expect(t).toContain(OLD_LEGEND_WITHOUT_CLOAK);
    expect(timeline([cloaked(NEITHER)])).not.toContain(SHORT_LEGEND);
  });

  it("the round ended 0.7 s in: the same", () => {
    expect(line(cloaked(NEITHER), 45.7)).toContain(
      first("0.7s — still up when the round ended"),
    );
  });

  it("decided on the printed length: what prints 0.9s says one part, what prints 1.0s says both", () => {
    expect(line(cloaked(NEITHER, 45.94))).toContain(
      first("0.9s — removed early"),
    );
    for (const end of [45.95, 45.96, 45.999, 46, 46.04])
      expect(line(cloaked(NEITHER, end)), String(end)).toContain(
        both("1.0s — removed early"),
      );
  });

  it("the printed length is the aura's: a press logged 60 ms before it does not move the border", () => {
    const late = cloaked(NEITHER, 45.99);
    late.auraEvents[0]!.timestamp = at(45.06);
    late.auraEvents[0]!.logLine.timestamp = at(45.06);
    expect(line(late)).toContain(first("0.9s — removed early"));
  });

  /** the press at 0:45.000, and the aura rows given */
  const rows = (...spans: [on: number, off: number][]) => {
    const unit = cloaked(NEITHER);
    const [on, off] = unit.auraEvents;
    unit.auraEvents = spans
      .flatMap(([a, b]) => [[on!, a] as const, [off!, b] as const])
      .map(([e, s], i) => ({
        ...e,
        timestamp: at(s),
        logLine: { ...e.logLine, timestamp: at(s), lineIndex: 5000 + i },
      })) as typeof unit.auraEvents;
    return timeline([unit]);
  };

  it("the aura row 0.6 s after the press, over 1.4 s after it: both parts at 0.8s, tagged, with its legend", () => {
    const t = rows([45.6, 46.4]);
    expect(defLines(t)).toEqual([
      `0:45  [ENEMY DEF]   2(SRogue) (Subtlety Rogue): Cloak of Shadows ${both("0.8s — removed early")} ${LATE}`,
    ]);
    expect(t.split(LATE_LEGEND)).toHaveLength(2);
    expect(t).not.toContain(SHORT_LEGEND);
    expect(timeline([cloaked(NEITHER)])).not.toContain(LATE);
    expect(timeline([cloaked(NEITHER, 45.6)])).not.toContain(LATE);
  });

  it("the aura written twice for one press: the first is the first part, the second is tagged", () => {
    const t = rows([45, 45.4], [45.5, 46.3]);
    const [one, two, ...more] = defLines(t);
    expect(one).toMatch(/\(brief magic immunity, 0\.4s[^)]*\)$/);
    expect(two).toContain(`${both("0.8s — removed early")} ${LATE}`);
    expect(more).toEqual([]);
    expect(t).toContain(SHORT_LEGEND);
    expect(t).toContain(LATE_LEGEND);
  });

  it.each([
    // [aura on, aura off, printed, says]
    [45.2, 45.99, "0.8s", "first"], // 0.99 s after the press
    [45.2, 46, "0.8s", "late"], // 1.00 s after it
    [45.03, 46.02, "1.0s", "both"], // 30 ms late, prints 1.0s: no tag
    [45.08, 46.01, "0.9s", "late"], // 1.01 s after it, prints 0.9s
  ] as const)("aura %d–%d prints %s: %s", (on, off, s, says) => {
    const l = defLines(rows([on, off]))[0]!;
    expect(l).toContain(
      (says === "first" ? first : both)(`${s} — removed early`),
    );
    expect(l.includes(LATE)).toBe(says === "late");
  });

  it("an aura re-applied 2.5 s after the press, seen 0.6 s: no press of its own, both parts", () => {
    const again = cloaked(NEITHER, 47);
    const [on, off] = again.auraEvents;
    again.auraEvents = (
      [
        [on, 45],
        [off, 47],
        [on, 47.5],
        [off, 48.1],
      ] as const
    ).map(([e, s], i) => ({
      ...e!,
      timestamp: at(s),
      logLine: { ...e!.logLine, timestamp: at(s), lineIndex: 5000 + i },
    })) as typeof again.auraEvents;
    const out = defLines(timeline([again]));
    expect(out).toHaveLength(2);
    expect(out[1]).toContain(`${both("0.6s")} [no press logged]`);
  });

  it("a length that is only a lower bound, or any other gap in the evidence: both parts at 0.6 s", () => {
    const seen = { atSeconds: 45, pressSeconds: 45, observedSeconds: 0.6 };
    expect(cloakEndedInFirstPart(seen)).toBe(true);
    for (const gap of [
      { durationIsLowerBound: true },
      { endNotLogged: true },
      { noPressLogged: true },
      { unseenPress: true },
      { pressSeconds: undefined },
      { observedSeconds: undefined },
    ] as const)
      expect(
        cloakEndedInFirstPart({ ...seen, ...gap } as never),
        JSON.stringify(gap),
      ).toBe(false);
  });

  it("no press in the log, or no end: both parts, whatever was seen", () => {
    const copy = cloaked(NEITHER, 45.6);
    copy.spellCastEvents = [];
    expect(line(copy)).toMatch(
      new RegExp(`\\(${LABEL}, 0\\.6s[^)]*\\) \\[no press logged\\]`),
    );
    const open = cloaked(NEITHER);
    open.auraEvents = open.auraEvents.slice(0, 1);
    expect(line(open)).toContain(both("end not logged"));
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

describe("Cloak in a death recap", () => {
  function recap(death: number, end: number, cast = true, loggedEnd = true) {
    const v = cloaked(NEITHER, end);
    if (!cast) v.spellCastEvents.length = 0;
    if (!loggedEnd) v.auraEvents.length = 1;
    const report = computeMitigationAudit(
      v,
      { startTime: T0, endTime: at(90), units: { E1: v } },
      Math.floor(death),
      death,
    );
    const row = report.rows.find((r) => r.spellId === CLOAK)!;
    return formatMitigationAuditLine({
      ...row,
      damageTakenDuringImmunity: 36000,
      damageOutsideImmunitySchool: 36000,
    });
  }
  it("reports the witnessed short life, without treating damage as a failed immunity", () => {
    const line = recap(45.8, 45.8);
    expect(line).toContain(
      "(brief magic immunity) was up 0.8s in the final 10s",
    );
    expect(line).toContain("~36k of it physical");
    const t = timeline([], 90, line);
    expect(t).toContain(line);
    expect(t).toContain(SHORT_LEGEND);
    expect(t).not.toContain(OLD_LEGEND);
  });
  it("0.9s at the tail is not the first second", () => {
    const line = recap(59.1, 50);
    expect(line).toContain(`(${LABEL}) was up 0.9s in the final 10s`);
    expect(line).toContain("first second");
    const t = timeline([cloaked(NEITHER)], 90, line);
    expect(t.split("= Cloak of Shadows;")).toHaveLength(2);
    expect(t).not.toContain(SHORT_LEGEND);
  });
  it("prints the talent legend for the friendly rogue who died", () => {
    const t = timeline([], 90, recap(49, 52), ETHEREAL);
    expect(t).toContain(ETHEREAL_LEGEND);
  });
  it("uses the exact window start, not its printed second", () => {
    expect(recap(55.999, 50)).not.toContain("first second");
    expect(recap(56, 50)).toContain("first second");
    expect(recap(56, 50, false)).not.toContain("first second");
  });
  it("does not infer a short life from overlap, missing press or inferred end", () => {
    for (const l of [
      recap(45.8, 50),
      recap(45.8, 45.8, false),
      recap(45.8, 45.8, true, false),
    ])
      expect(l).toContain(LABEL);
  });
  it("labels hybrid damage separately on split rows", () => {
    expect(
      formatMitigationAuditLine({
        spellId: CLOAK,
        spellName: "Cloak of Shadows",
        kind: "immunity",
        activeOverlapS: 5,
        schoolMask: 126,
        damageTakenDuringImmunity: 758000,
        damageOutsideImmunitySchool: 590000,
      }),
    ).toContain("~590k of it physical or part physical");
  });
});
