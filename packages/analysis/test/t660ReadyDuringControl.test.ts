import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitReaction,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { readyDuringHealerControlRuns } from "../src/analysis/candidateFindings";
import { ensureAnalysisData } from "../src/data/ensure";
import { unitCooldownEntry } from "../src/utils/cooldowns";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeInterruptEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

// T660 (user ruling R220; review 85-opus-T660-1 P2-2): the readiness
// boundaries of `facts.readyDuringControl`.
const T0 = 1_000_000;
const HOJ = "853"; // a mechanic stun: lets a 378 button through
const FREEZING_TRAP = "3355"; // a stun aura of another mechanic: 163 only
const PAIN_SUPPRESSION = "33206"; // 378 only
const FORBEARANCE = "25771";
const COUNTERSPELL = "2139"; // 6 s lockout
const FLASH_HEAL = "2061"; // Holy
const ENEMY = "enemy-1";

beforeAll(async () => {
  await ensureAnalysisData();
});

const control = (id: string, fromS: number, toS: number) => [
  makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    id,
    T0 + fromS * 1000,
    ENEMY,
    "healer",
  ),
  makeAuraEvent(
    LogEvent.SPELL_AURA_REMOVED,
    id,
    T0 + toS * 1000,
    ENEMY,
    "healer",
  ),
];

type Ev = Record<string, unknown>;

function priest(
  o: {
    auraEvents?: Ev[];
    casts?: number[];
    actionIn?: Ev[];
    diesAtS?: number;
    manaAtS?: Array<[number, number]>;
  } = {},
): ICombatUnit {
  return makeUnit("healer", {
    class: CombatUnitClass.Priest,
    spec: CombatUnitSpec.Priest_Discipline,
    info: {
      talents: [{ id1: 82587, id2: 103713, count: 1 }],
      pvpTalents: [],
    },
    auraEvents: o.auraEvents ?? [],
    actionIn: o.actionIn ?? [],
    spellCastEvents: (o.casts ?? []).map((s) =>
      makeSpellCastEvent(
        PAIN_SUPPRESSION,
        T0 + s * 1000,
        "healer",
        "Healer",
        "healer",
        "Healer",
      ),
    ),
    deathRecords:
      o.diesAtS === undefined ? [] : [{ timestamp: T0 + o.diesAtS * 1000 }],
    advancedActions: (o.manaAtS ?? []).map(([s, current]) => ({
      ...makeAdvancedAction(T0 + s * 1000, 0, 0),
      advancedActorPowers: [
        { type: CombatUnitPowerType.Mana, current, max: 250_000 },
      ],
    })),
  });
}

function paladin(auraEvents: Ev[]): ICombatUnit {
  return makeUnit("healer", {
    class: CombatUnitClass.Paladin,
    spec: CombatUnitSpec.Paladin_Holy,
    info: { talents: [], pvpTalents: [] },
    auraEvents,
  });
}

const enemy = makeUnit(ENEMY, { reaction: CombatUnitReaction.Hostile });

const combatOf = (healer: ICombatUnit) =>
  ({
    startTime: T0,
    endTime: T0 + 120_000,
    startInfo: { zoneId: "0", bracket: "3v3" },
    units: { [healer.id]: healer, [ENEMY]: enemy },
  }) as unknown as AtomicArenaCombat;

function ready(
  healer: ICombatUnit,
  ccId: string,
  fromS = 10,
  toS = 16,
): Map<string, number> {
  return new Map(
    readyDuringHealerControlRuns(
      healer,
      combatOf(healer),
      [healer, enemy],
      new Set([ENEMY]),
      ccId,
      fromS,
      toS,
    ).map((r) => [r.name, r.longestReadyS]),
  );
}

describe("T660 readyDuringControl 的边界", () => {
  it("机制晕(制裁之锤)放行只带 378 的痛苦压制:整段可按", () => {
    const r = ready(priest({ auraEvents: control(HOJ, 10, 16) }), HOJ);
    expect(r.get("Pain Suppression")).toBeCloseTo(6, 1);
  });

  it("别的机制的昏迷光环(冰冻陷阱)不放行痛苦压制", () => {
    const r = ready(
      priest({ auraEvents: control(FREEZING_TRAP, 10, 16) }),
      FREEZING_TRAP,
    );
    expect(r.has("Pain Suppression")).toBe(false);
  });

  it("同一个渲染秒里稍后才按:按之前的采样照算可按(codex -2 #1)", () => {
    const r = ready(
      priest({ auraEvents: control(HOJ, 10.5, 16), casts: [10.9] }),
      HOJ,
      10.5,
      16,
    );
    expect(r.get("Pain Suppression")).toBeGreaterThan(0.3);
    expect(r.get("Pain Suppression")).toBeLessThanOrEqual(0.5);
  });
  it("整段都在冷却:不列", () => {
    const r = ready(
      priest({ auraEvents: control(HOJ, 10, 16), casts: [5] }),
      HOJ,
    );
    expect(r.has("Pain Suppression")).toBe(false);
  });

  it("治疗自己死后才转好:不列;活着时转好的那段照算", () => {
    const base = priest();
    const cd = unitCooldownEntry(
      base,
      combatOf(base),
      PAIN_SUPPRESSION,
    )!.cooldownSeconds;
    // back at 14 s; the healer dies at 13 s
    const late = ready(
      priest({
        auraEvents: control(HOJ, 10, 16),
        casts: [14 - cd],
        diesAtS: 13,
      }),
      HOJ,
    );
    expect(late.has("Pain Suppression")).toBe(false);
    // the same press, the healer alive to 16 s: ready 14–16 s
    const alive = ready(
      priest({ auraEvents: control(HOJ, 10, 16), casts: [14 - cd] }),
      HOJ,
    );
    expect(alive.get("Pain Suppression")).toBeGreaterThan(1.5);
    expect(alive.get("Pain Suppression")).toBeLessThan(2.5);
  });

  it("没蓝:不列", () => {
    const r = ready(
      priest({
        auraEvents: control(HOJ, 10, 16),
        manaAtS: [
          [5, 0],
          [10, 0],
          [13, 0],
          [16, 0],
        ],
      }),
      HOJ,
    );
    expect(r.has("Pain Suppression")).toBe(false);
  });

  it("自律在身上:圣盾术不列;没有自律时照列", () => {
    const hoj = control(HOJ, 10, 16);
    expect(ready(paladin(hoj), HOJ).has("Divine Shield")).toBe(true);
    const forbearance = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        FORBEARANCE,
        T0 + 5_000,
        "healer",
        "healer",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        FORBEARANCE,
        T0 + 35_000,
        "healer",
        "healer",
      ),
    ];
    expect(
      ready(paladin([...hoj, ...forbearance]), HOJ).has("Divine Shield"),
    ).toBe(false);
  });

  it("踢断锁住神圣系的整段:痛苦压制不列", () => {
    const r = ready(
      priest({
        auraEvents: control(HOJ, 10, 16),
        actionIn: [
          {
            ...makeInterruptEvent(
              COUNTERSPELL,
              "Counterspell",
              FLASH_HEAL,
              "Flash Heal",
              T0 + 10_000,
              ENEMY,
            ),
            destUnitId: "healer",
          },
        ],
      }),
      HOJ,
    );
    expect(r.has("Pain Suppression")).toBe(false);
  });
});
