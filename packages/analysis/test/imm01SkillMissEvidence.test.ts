/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy units */
// IMM-01: a spell's MISS is evidence of a wall that works on the hit roll
// (Cloak of Shadows, Aspect of the Turtle), never of a DB2 SCHOOL_IMMUNITY
// (Blessing of Protection / Spellwarding, Peaceweaver, Divine Shield, Ice
// Block), whose refusals are logged IMMUNE. Every event here is synthetic.
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { MITIGATION_TABLE } from "../src/data/mitigationData";
import {
  analyzeBurstLedger,
  wallForSchoolTest,
  wallRefusedAttackOf,
  wallRefusedAttackRows,
} from "../src/utils/burstLedger";
import { IMMUNITY_SAVE_AURA_NAMES } from "../src/utils/enemyDefensives";
import {
  extractKillAttempts,
  formatKillAttemptsForContext,
} from "../src/utils/killAttempts";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const BOP = "1022";
const SPELLWARDING = "204018";
const PEACEWEAVER = "353319";
const DIVINE_SHIELD = "642";
const ICE_BLOCK = "45438";
const CLOAK = "31224";
const TURTLE = "186265";
const EVASION = "5277";
const TIME_DILATION = "357170";
const KIDNEY = "408";
const COBRA_SHOT = "193455";
const SUNFIRE = "164815";
const PHYSICAL = "0x1";
const NATURE = "0x8";

const START = Date.UTC(2026, 7, 15);
const ms = (s: number): number => START + Math.round(s * 1000);

beforeAll(async () => {
  await ensureAnalysisData();
});

interface IMissOpts {
  type: string;
  atS: number;
  spellId?: string;
  school?: string;
  event?: LogEvent;
  src?: string;
  dest?: string;
  lineIndex?: number;
}
const missRow = (o: IMissOpts): any => ({
  srcUnitId: o.src ?? "f1",
  srcUnitName: o.src ?? "f1",
  destUnitId: o.dest ?? "e1",
  destUnitName: o.dest ?? "e1",
  spellId: o.spellId ?? COBRA_SHOT,
  spellSchoolId: o.school ?? PHYSICAL,
  missType: o.type,
  timestamp: ms(o.atS),
  logLine: {
    event: o.event ?? LogEvent.SPELL_MISSED,
    timestamp: ms(o.atS),
    parameters: [],
    ...(o.lineIndex === undefined ? {} : { lineIndex: o.lineIndex }),
  },
});

const wallOf = (id: string) => wallForSchoolTest(id, { carrierIsCaster: true });
/** a school the wall's immunity covers */
const schoolUnder = (id: string): string =>
  ((wallOf(id)?.components.find((c) => c.kind === "immunity")?.schoolMask ??
    0) &
    0x1) !==
  0
    ? PHYSICAL
    : NATURE;
const refuses = (id: string, o: Partial<IMissOpts> & { type: string }) =>
  wallRefusedAttackOf(
    wallOf(id),
    [{ missesOut: [missRow({ atS: 12, school: schoolUnder(id), ...o })] }],
    "e1",
    ms(11),
    ms(19),
    () => true,
  );

describe("wallRefusedAttackOf — whose refusal a spell's MISS is (IMM-01)", () => {
  it.each([
    ["Blessing of Protection", BOP],
    ["Blessing of Spellwarding", SPELLWARDING],
    ["Peaceweaver", PEACEWEAVER],
    ["Divine Shield", DIVINE_SHIELD],
    ["Ice Block", ICE_BLOCK],
  ])("%s：IMMUNE 仍认，技能 MISS 不认", (_name, id) => {
    expect(refuses(id, { type: "IMMUNE" })).toBe(true);
    expect(refuses(id, { type: "MISS" })).toBe(false);
    expect(refuses(id, { type: "MISS", event: LogEvent.RANGE_MISSED })).toBe(
      false,
    );
    expect(
      refuses(id, { type: "MISS", event: LogEvent.SPELL_PERIODIC_MISSED }),
    ).toBe(false);
  });

  it.each([
    ["Cloak of Shadows", CLOAK],
    ["Aspect of the Turtle", TURTLE],
  ])("%s 靠命中判定：技能 MISS 与 IMMUNE 都仍认", (_name, id) => {
    expect(refuses(id, { type: "MISS" })).toBe(true);
    expect(refuses(id, { type: "IMMUNE" })).toBe(true);
  });

  it("其他未命中类型与普攻的 MISS 照旧不认，闪避仍只认 DODGE", () => {
    for (const id of [BOP, DIVINE_SHIELD, CLOAK, TURTLE]) {
      for (const type of ["DODGE", "PARRY", "RESIST", "REFLECT", "ABSORB"])
        expect(refuses(id, { type })).toBe(false);
      expect(refuses(id, { type: "MISS", event: LogEvent.SWING_MISSED })).toBe(
        false,
      );
    }
    expect(refuses(EVASION, { type: "DODGE", school: PHYSICAL })).toBe(true);
    expect(refuses(EVASION, { type: "MISS", school: PHYSICAL })).toBe(false);
  });

  // The set, not a sample: a data refresh that gives one of them another
  // mechanism, or brings an eighth wall to this reader, turns this red.
  it("走到这个判断的免疫墙只有七面，其中只有斗篷和灵龟认技能 MISS", () => {
    const ids = [
      ...new Set([
        ...Object.keys(MITIGATION_TABLE),
        ...IMMUNITY_SAVE_AURA_NAMES.keys(),
      ]),
    ];
    const walls = ids.filter((id) =>
      wallOf(id)?.components.some((c) => c.kind === "immunity"),
    );
    expect(walls.sort()).toEqual(
      [
        BOP,
        SPELLWARDING,
        PEACEWEAVER,
        DIVINE_SHIELD,
        ICE_BLOCK,
        CLOAK,
        TURTLE,
      ].sort(),
    );
    expect(walls.filter((id) => refuses(id, { type: "MISS" })).sort()).toEqual(
      [CLOAK, TURTLE].sort(),
    );
  });
});

const unit = (id: string, over: Record<string, unknown> = {}): any => ({
  id,
  name: id,
  type: 1,
  spec: "265",
  reaction: 2,
  info: {},
  spellCastEvents: [],
  auraEvents: [],
  damageOut: [],
  damageIn: [],
  healIn: [],
  deathRecords: [],
  advancedActions: [],
  actionIn: [],
  actionOut: [],
  missesOut: [],
  ...over,
});
const auraRow = (
  spellId: string,
  src: string,
  dest: string,
  atS: number,
  event: LogEvent,
  auraType = "BUFF",
  lineIndex?: number,
): any => ({
  spellId,
  spellName: `S${spellId}`,
  srcUnitId: src,
  srcUnitName: src,
  destUnitId: dest,
  destUnitName: dest,
  timestamp: ms(atS),
  logLine: {
    event,
    timestamp: ms(atS),
    parameters: [],
    ...(lineIndex === undefined ? {} : { lineIndex }),
  },
  auraType,
});
const up = (
  spellId: string,
  src: string,
  dest: string,
  fromS: number,
  toS: number,
  lines: [number?, number?] = [],
): any[] => [
  auraRow(
    spellId,
    src,
    dest,
    fromS,
    LogEvent.SPELL_AURA_APPLIED,
    "BUFF",
    lines[0],
  ),
  auraRow(
    spellId,
    src,
    dest,
    toS,
    LogEvent.SPELL_AURA_REMOVED,
    "BUFF",
    lines[1],
  ),
];
const press = (spellId: string, src: string, dest: string, atS: number) => ({
  spellId,
  spellName: `S${spellId}`,
  srcUnitId: src,
  srcUnitName: src,
  destUnitId: dest,
  destUnitName: dest,
  timestamp: ms(atS),
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: ms(atS),
    parameters: [],
  },
});
const hit = (
  atS: number,
  amount: number,
  spellId = COBRA_SHOT,
  school = PHYSICAL,
): any => ({
  srcUnitId: "f1",
  srcUnitName: "f1",
  destUnitId: "e1",
  destUnitName: "e1",
  spellId,
  spellSchoolId: school,
  amount: -amount,
  effectiveAmount: -amount,
  timestamp: ms(atS),
  logLine: {
    event: LogEvent.SPELL_DAMAGE,
    timestamp: ms(atS),
    parameters: [],
  },
});

/** One attempt on e1: a stun 10–15 s (credited to 20 s), what f1 landed and
 * what it had refused, the auras e1 carried and its mate e2's casts.
 * `ours`: false = the enemy side attacks ours (the reverse attempts). */
const attempt = (o: {
  auras: any[];
  hits?: any[];
  misses: any[];
  mateCasts?: any[];
  ours?: boolean;
}) => {
  const ours = o.ours ?? true;
  const hits = o.hits ?? [hit(12, 80_000)];
  const f1 = unit("f1", {
    reaction: ours ? 1 : 2,
    damageOut: hits,
    missesOut: o.misses,
  });
  const e1 = unit("e1", {
    reaction: ours ? 2 : 1,
    auraEvents: [
      auraRow(KIDNEY, "f1", "e1", 10, LogEvent.SPELL_AURA_APPLIED, "DEBUFF"),
      auraRow(KIDNEY, "f1", "e1", 15, LogEvent.SPELL_AURA_REMOVED, "DEBUFF"),
      ...o.auras,
    ],
    damageIn: hits,
  });
  const e2 = unit("e2", {
    reaction: ours ? 2 : 1,
    spellCastEvents: o.mateCasts ?? [],
  });
  const found = extractKillAttempts([f1], [e1, e2], {
    startTime: START,
    endTime: START + 300_000,
    startInfo: { zoneId: "1505" },
    units: { f1, e1, e2 },
  } as any);
  expect(found).toHaveLength(1);
  return {
    attribution: found[0]!.attribution!,
    text: formatKillAttemptsForContext(found).join("\n"),
  };
};
const FORCED_BOP = `forced a full immunity (Blessing of Protection, a win — re-open after it drops)`;

describe("KILL ATTEMPTS — 保护祝福与灵龟同时在身 (IMM-01)", () => {
  // After the stun ended and inside the 5 s of credit: Aspect of the Turtle
  // at 17.3 s, the blessing at 18.1 s, one Cobra Shot MISS at 18.4 s;
  // nothing landed under the blessing. Time Dilation came during the stun.
  const overlap = (o: { turtleEndS: number; misses: any[]; ours?: boolean }) =>
    attempt({
      ours: o.ours,
      auras: [
        ...up(TIME_DILATION, "e2", "e1", 13, 21),
        ...up(TURTLE, "e1", "e1", 17.3, o.turtleEndS),
        ...up(BOP, "e2", "e1", 18.1, 28.1),
      ],
      misses: o.misses,
      mateCasts: [
        press(TIME_DILATION, "e2", "e1", 13),
        press(BOP, "e2", "e1", 18.1),
      ],
    });
  const skillMiss = missRow({ type: "MISS", atS: 18.4 });

  it.each([
    ["我方打对方", true],
    ["对方打我方（反向尝试）", false],
  ])("%s：唯一证据是一条技能 MISS，不写逼出", (_side, ours) => {
    const a = overlap({ turtleEndS: 25.3, misses: [skillMiss], ours });
    expect(a.attribution.immunityBaited).toBe(false);
    expect(a.text).not.toContain("forced a full immunity");
    // what remains is the line's existing external clause, no new wording
    expect(a.attribution.primary).toBe("external");
    expect(a.text).toContain("FAILED: saved by external (Time Dilation)");
  });

  it.each([
    ["我方打对方", true],
    ["对方打我方（反向尝试）", false],
  ])("%s：灵龟移除后出现物理 IMMUNE，重新成立", (_side, ours) => {
    const a = overlap({
      turtleEndS: 19,
      misses: [skillMiss, missRow({ type: "IMMUNE", atS: 19.5 })],
      ours,
    });
    expect(a.attribution.immunityBaited).toBe(true);
    expect(a.text).toContain(FORCED_BOP);
  });

  it("没有任何竞争来源，一条技能 MISS 也不够；IMMUNE 仍成立", () => {
    const alone = (type: string) =>
      attempt({
        auras: up(BOP, "e2", "e1", 13, 23),
        misses: [missRow({ type, atS: 14 })],
        mateCasts: [press(BOP, "e2", "e1", 13)],
      });
    const miss = alone("MISS");
    expect(miss.attribution.immunityBaited).toBe(false);
    // What the line falls back to today, pinned so a change of the causes'
    // order shows here: an ally's blessing cast inside the attempt is still
    // an external (A30). The clause names what was up, not what saved it.
    expect(miss.attribution.primary).toBe("external");
    expect(miss.text).toContain(
      "FAILED: saved by external (Blessing of Protection)",
    );
    const immune = alone("IMMUNE");
    expect(immune.attribution.immunityBaited).toBe(true);
    expect(immune.text).toContain(FORCED_BOP);
  });

  it("已有 IMMUNE 时，旁边的技能 MISS 不影响归因", () => {
    const a = attempt({
      auras: up(BOP, "e2", "e1", 13, 23),
      misses: [
        missRow({ type: "IMMUNE", atS: 13.5 }),
        missRow({ type: "MISS", atS: 14 }),
        missRow({ type: "IMMUNE", atS: 14.5 }),
      ],
      mateCasts: [press(BOP, "e2", "e1", 13)],
    });
    expect(a.attribution.immunityBaited).toBe(true);
    expect(a.text).toContain(FORCED_BOP);
  });

  it("斗篷：一条法术 MISS 仍足以成立", () => {
    const a = attempt({
      auras: up(CLOAK, "e1", "e1", 13, 18),
      misses: [
        missRow({ type: "MISS", atS: 14, spellId: SUNFIRE, school: NATURE }),
      ],
    });
    expect(a.attribution.immunityBaited).toBe(true);
    expect(a.text).toContain("forced a full immunity (Cloak of Shadows");
  });
});

describe("KILL ATTEMPTS — 有伤害落地时的估算用同一资格 (IMM-01)", () => {
  // Under the blessing 20k nature landed; one Cobra Shot, 80k a hit in this
  // round, did not. Priced, the refusal is 80 % of the go.
  const priced = (id: string, type: string) => {
    const magic = id === CLOAK;
    const refusedSpell = magic ? SUNFIRE : COBRA_SHOT;
    const refusedSchool = magic ? NATURE : PHYSICAL;
    return attempt({
      auras: up(id, id === CLOAK ? "e1" : "e2", "e1", 13, 23),
      hits: [
        hit(12, 80_000, refusedSpell, refusedSchool),
        hit(
          14,
          20_000,
          magic ? COBRA_SHOT : SUNFIRE,
          magic ? PHYSICAL : NATURE,
        ),
      ],
      misses: [
        missRow({
          type,
          atS: 14.5,
          spellId: refusedSpell,
          school: refusedSchool,
        }),
      ],
      mateCasts: id === CLOAK ? [] : [press(id, "e2", "e1", 13)],
    });
  };
  it("保护祝福：IMMUNE 计价并成立，技能 MISS 不计价", () => {
    expect(priced(BOP, "IMMUNE").attribution.immunityBaited).toBe(true);
    expect(priced(BOP, "MISS").attribution.immunityBaited).toBe(false);
  });
  it("斗篷：技能 MISS 照旧计价", () => {
    expect(priced(CLOAK, "MISS").attribution.immunityBaited).toBe(true);
    expect(priced(CLOAK, "IMMUNE").attribution.immunityBaited).toBe(true);
  });
});

describe("同毫秒的行序规则不变 (IMM-01)", () => {
  const open = { ms: ms(13), lineIndex: 100 };
  const close = { ms: ms(18), lineIndex: 200 };
  const counted = (id: string, type: string, atS: number, lineIndex: number) =>
    wallRefusedAttackRows(
      wallOf(id),
      [
        {
          missesOut: [
            missRow({ type, atS, lineIndex, school: schoolUnder(id) }),
          ],
        },
      ],
      "e1",
      ms(13),
      ms(18),
      () => true,
      close,
      open,
    ).length;
  it.each([
    ["保护祝福 IMMUNE", BOP, "IMMUNE", 1],
    ["保护祝福 MISS", BOP, "MISS", 0],
    ["斗篷 IMMUNE", CLOAK, "IMMUNE", 1],
    ["斗篷 MISS", CLOAK, "MISS", 1],
  ])("%s：上身行之后、移除行之前才算", (_name, id, type, inside) => {
    expect(counted(id, type, 13, 99)).toBe(0);
    expect(counted(id, type, 13, 101)).toBe(inside);
    expect(counted(id, type, 18, 199)).toBe(inside);
    expect(counted(id, type, 18, 201)).toBe(0);
  });
});

describe("爆发台账用同一资格 (IMM-01)", () => {
  const info = {
    teamId: "0",
    specId: "x",
    talents: [],
    pvpTalents: [],
  } as unknown as NonNullable<Parameters<typeof makeUnit>[1]>["info"];
  // Avenging Wrath at 10 s; the wall is up 11–19 s and only damage outside
  // its schools landed under it: the refusal alone puts it on the ledger.
  const held = (id: string, ...types: string[]) => {
    const landed = schoolUnder(id) === PHYSICAL ? "0x10" : PHYSICAL;
    const paladin = makeUnit("p1", {
      name: "Attacker",
      spec: CombatUnitSpec.Paladin_Retribution,
      info,
      spellCastEvents: [
        makeSpellCastEvent(
          "31884",
          ms(10),
          "p1",
          "S",
          "p1",
          "Attacker",
          0,
          "Avenging Wrath",
        ),
      ],
      damageOut: [12, 15].map((s) => ({
        ...hit(s, 50_000, "1", landed),
        srcUnitId: "p1",
        srcUnitName: "Attacker",
      })) as never,
    });
    (paladin as unknown as { missesOut: unknown[] }).missesOut = types.map(
      (type, i) =>
        missRow({ type, atS: 13 + i, src: "p1", school: schoolUnder(id) }),
    );
    // the round shows the refused spell dealing damage elsewhere
    paladin.damageOut.push({
      ...hit(40, 50_000, COBRA_SHOT, schoolUnder(id)),
      srcUnitId: "p1",
    } as never);
    const target = makeUnit("e1", {
      name: "Target",
      spec: CombatUnitSpec.Mage_Frost,
      reaction: CombatUnitReaction.Hostile,
      info,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          id,
          ms(11),
          "e1",
          "e1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          id,
          ms(19),
          "e1",
          "e1",
          "BUFF",
        ),
      ],
    });
    const combat = {
      startTime: START,
      endTime: ms(120),
      units: { p1: paladin, e1: target },
    } as unknown as Parameters<typeof analyzeBurstLedger>[3];
    return (
      analyzeBurstLedger(paladin, [], [target], combat)[0]!.dominantTarget
        ?.defensivesHit ?? []
    ).map((d) => d.spellId);
  };
  it.each([
    ["保护祝福", BOP],
    ["破咒祝福", SPELLWARDING],
    ["平心", PEACEWEAVER],
  ])("%s：IMMUNE 记进台账，技能 MISS 不记", (_name, id) => {
    expect(held(id, "IMMUNE")).toEqual([id]);
    expect(held(id, "MISS")).toEqual([]);
  });
  it("平心：同一窗口里 IMMUNE 与 MISS 并存，台账靠 IMMUNE 保留", () => {
    expect(held(PEACEWEAVER, "IMMUNE", "MISS", "IMMUNE")).toEqual([
      PEACEWEAVER,
    ]);
    expect(held(PEACEWEAVER, "IMMUNE", "IMMUNE")).toEqual([PEACEWEAVER]);
    expect(held(PEACEWEAVER, "MISS", "MISS")).toEqual([]);
  });
  it("斗篷：技能 MISS 照旧记进台账", () => {
    expect(held(CLOAK, "MISS")).toEqual([CLOAK]);
  });
});
