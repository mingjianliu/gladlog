/**
 * Pipeline T679 (user ruling R242, 2026-12-16; GH #225 §E8): a Demon
 * Hunter's Reverse Magic counts as a Magic cleanse in missed-cleanse when
 * all of these hold:
 *  - the holder has the talent or cast it;
 *  - it is off cooldown;
 *  - the holder is not under a control that stops casting;
 *  - for an ally, the ally is within its 10 yd radius on the shared reach
 *    sweep.
 * No position data credits nothing. Mending Bandage, Emergency Salve and
 * Poison Cleansing Totem are registered, not credited.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { missedCleanseEvents } from "../src/analysis/candidateFindings";
import { CURATED_ID_TABLES } from "../src/data/curatedIdRegistry";
import observed from "../src/data/observedSpellIdsGenerated.json";
import {
  canDefensiveCleanse,
  canRemoveAtWindow,
  cleanseReachYardsAt,
  cleanseRecoveryOf,
  DEFENSIVE_REMOVALS_NOT_CLEANSES,
  holdsReverseMagic,
  reconstructDispelSummary,
  removalSpellIdsFor,
  REVERSE_MAGIC_SPELL_ID,
} from "../src/utils/dispelAnalysis";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeUnit,
} from "./ported/testHelpers";

const START = 1_000_000;
const S = (sec: number) => START + sec * 1000;
const COMBAT = { startTime: START, endTime: S(120), zoneId: "0" };
/** Binding Shot: a Magic control the missed-cleanse windows read */
const BINDING_SHOT = "117526";
/** Frost Nova: a Magic root, which leaves its target free to cast */
const FROST_NOVA = "122";
/** Polymorph on the Demon Hunter: a control that stops casting */
const POLY = "118";

const cast = (srcUnitId: string, spellId: string, atMs: number) => ({
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: atMs },
  timestamp: atMs,
  srcUnitId,
  spellId,
  spellName: "x",
});
const at = (id: string, xs: Array<[number, number]>) =>
  xs.map(([t, x]) => ({
    ...makeAdvancedAction(S(t), x, 0),
    advancedActorId: id,
  }));

function demonHunter(o: {
  talent?: boolean;
  casts?: number[];
  x?: number;
  poly?: [number, number];
}) {
  const dh = makeUnit("dh", {
    name: "Dh",
    spec: CombatUnitSpec.DemonHunter_Havoc,
    info: { pvpTalents: o.talent === false ? [] : [REVERSE_MAGIC_SPELL_ID] },
    ...(o.x !== undefined
      ? {
          advancedActions: at("dh", [
            [9, o.x],
            [14, o.x],
          ]),
        }
      : {}),
    ...(o.poly
      ? {
          auraEvents: [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              POLY,
              S(o.poly[0]),
              "e1",
              "dh",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              POLY,
              S(o.poly[1]),
              "e1",
              "dh",
            ),
          ],
        }
      : {}),
  });
  Object.assign(dh, {
    spellCastEvents: (o.casts ?? []).map((t) =>
      cast("dh", REVERSE_MAGIC_SPELL_ID, S(t)),
    ) as never,
  });
  return dh;
}
const mate = (positioned: boolean) =>
  makeUnit("t1", {
    name: "Mate",
    spec: CombatUnitSpec.Warrior_Arms,
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        BINDING_SHOT,
        S(10),
        "e1",
        "t1",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        BINDING_SHOT,
        S(16),
        "e1",
        "t1",
      ),
    ],
    ...(positioned
      ? {
          advancedActions: at("t1", [
            [9, 0],
            [15, 0],
          ]),
        }
      : {}),
  });
const priest = makeUnit("h1", {
  spec: CombatUnitSpec.Priest_Discipline,
  advancedActions: at("h1", [
    [9, 5],
    [14, 5],
  ]),
});
/** in the 10 yd till `inS`, 30 yd off from `outS` */
const leaving = (inS: number, outS: number, casts: number[] = []) => {
  const dh = demonHunter({ casts });
  Object.assign(dh, {
    advancedActions: at("dh", [
      [9, 5],
      [inS, 5],
      [outS, 30],
      [15, 30],
    ]),
  });
  return dh;
};
const enemy = () =>
  makeUnit("e1", { spec: CombatUnitSpec.Hunter_Marksmanship });
const windows = (friends: unknown[]) =>
  reconstructDispelSummary(
    friends as never,
    [enemy()] as never,
    COMBAT as never,
  ).missedCleanseWindows;

describe("T679 谁握着逆转魔法", () => {
  it("PvP 天赋或按过都算;不是恶魔猎手不算", () => {
    expect(holdsReverseMagic(demonHunter({}))).toBe(true);
    expect(holdsReverseMagic(demonHunter({ talent: false }))).toBe(false);
    expect(holdsReverseMagic(demonHunter({ talent: false, casts: [50] }))).toBe(
      true,
    );
    const priest = makeUnit("p", {
      spec: CombatUnitSpec.Priest_Shadow,
      info: { pvpTalents: [REVERSE_MAGIC_SPELL_ID] },
    });
    expect(holdsReverseMagic(priest)).toBe(false);
    expect(canDefensiveCleanse(demonHunter({}), "Magic")).toBe(true);
    expect(canDefensiveCleanse(demonHunter({ talent: false }), "Magic")).toBe(
      false,
    );
    expect(canDefensiveCleanse(demonHunter({}), "Poison")).toBe(false);
  });

  it("10 码半径、60 秒冷却(DB2)", () => {
    expect(cleanseReachYardsAt(demonHunter({}), "Magic", START, [])).toBe(10);
    // codex 85-tk-L11-T679-1 #3: one without it reads no 10 yd (a Mind
    // Control's Consume Magic reach)
    expect(
      cleanseReachYardsAt(demonHunter({ talent: false }), "Magic", START, []),
    ).not.toBe(10);
    expect(removalSpellIdsFor(demonHunter({ talent: false }), "Magic")).toEqual(
      [],
    );
    expect(cleanseRecoveryOf(REVERSE_MAGIC_SPELL_ID).cooldownSeconds).toBe(60);
  });
});

describe("T679 漏驱散窗口里的逆转魔法(R242)", () => {
  it("队友在 5 码内:算,窗口记下这个持有者,恶魔猎手自己能驱", () => {
    const dh = demonHunter({ x: 5 });
    const w = windows([mate(true), dh]);
    expect(w).toHaveLength(1);
    expect(w[0].reverseMagicReadyIds).toEqual(["dh"]);
    expect(canRemoveAtWindow(dh, w[0], {})).toBe(true);
    const ev = missedCleanseEvents(w, dh, [dh], false);
    expect(ev).toHaveLength(1);
    expect(ev[0].facts?.ownerCanDispel).toBeUndefined();
    expect(ev[0].facts?.ownerDispelSpell).toBe("Reverse Magic");
  });

  it("队友在 20 码外:不算;他是唯一能驱的人,窗口照旧不出", () => {
    expect(windows([mate(true), demonHunter({ x: 20 })])).toHaveLength(0);
  });

  it("没有位置数据:不算(三态的 null 不记功),窗口照旧不出", () => {
    expect(windows([mate(false), demonHunter({})])).toHaveLength(0);
  });

  it("30 秒前按过(冷却 60 秒):不算", () => {
    expect(
      windows([mate(true), demonHunter({ x: 5, casts: [-20] })]),
    ).toHaveLength(0);
    // 70 s before: back
    expect(
      windows([mate(true), demonHunter({ x: 5, casts: [-60] })]),
    ).toHaveLength(1);
  });

  it("恶魔猎手整个窗口被变形:不算", () => {
    expect(
      windows([mate(true), demonHunter({ x: 5, poly: [9, 17] })]),
    ).toHaveLength(0);
  });

  it("定身在恶魔猎手自己身上:不需要位置", () => {
    const dh = demonHunter({});
    Object.assign(dh, {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          FROST_NOVA,
          S(10),
          "e1",
          "dh",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          FROST_NOVA,
          S(16),
          "e1",
          "dh",
        ),
      ],
    });
    const w = windows([dh]);
    expect(w).toHaveLength(1);
    expect(w[0].reverseMagicReadyIds).toEqual(["dh"]);
  });

  it("有别的驱散者时,窗口照旧;够不着的恶魔猎手不算能驱", () => {
    const dh = demonHunter({ x: 20 });
    const w = windows([mate(true), priest, dh]);
    expect(w).toHaveLength(1);
    expect(w[0].reverseMagicReadyIds).toBeUndefined();
    const ev = missedCleanseEvents(w, dh, [priest, dh], false);
    expect(ev[0].facts?.ownerCanDispel).toBe("no");
    expect(canRemoveAtWindow(priest, w[0], {})).toBe(true);
  });

  // review of 379410bb2: a pre-check at the debuff's landing left him out
  it("减益落地时还在冷却、1 秒后转好,还剩 5 秒连续可用:算他能驱", () => {
    const dh = demonHunter({ x: 5, casts: [-49] });
    const both = windows([mate(true), priest, dh]);
    expect(canRemoveAtWindow(dh, both[0], {})).toBe(true);
    // he is the only one who could: the window is there for him
    const alone = windows([mate(true), dh]);
    expect(alone).toHaveLength(1);
    expect(
      missedCleanseEvents(alone, dh, [dh], false)[0].facts?.ownerDispelSpell,
    ).toBe("Reverse Magic");
  });

  // Mass Dispel is expected of nobody (user ruling 34); Reverse Magic is
  it("暗牧的群体驱散好着、恶魔猎手的逆转魔法也好着:只算恶魔猎手", () => {
    const shadow = makeUnit("h1", {
      spec: CombatUnitSpec.Priest_Shadow,
      advancedActions: priest.advancedActions,
      // Mass Dispel picked
      info: { talents: [{ id1: 109890, id2: 136157, count: 1 }] },
    });
    expect(canDefensiveCleanse(shadow, "Magic")).toBe(true);
    expect(windows([mate(true), shadow])).toEqual([]);
    const w = windows([mate(true), shadow, demonHunter({ x: 5 })]);
    expect(w).toHaveLength(1);
    expect(w[0].actionableRemovals?.map((r) => r.spellId)).toEqual([
      REVERSE_MAGIC_SPELL_ID,
    ]);
  });

  it("他缺位置、够不够得着不知道:不说他不能驱", () => {
    const dh = demonHunter({});
    const w = windows([mate(true), priest, dh]);
    expect(w).toHaveLength(1);
    expect(w[0].unknownReachIds).toEqual(["dh"]);
    expect(canRemoveAtWindow(dh, w[0], {})).toBe(false);
    const ev = missedCleanseEvents(w, dh, [priest, dh], false);
    expect(ev[0].facts?.ownerCanDispel).toBeUndefined();
  });

  // one button, three seconds on end (the third batch's cleanse rulings),
  // within its own 10 yd: a cleanse's 40 yd would have let him
  it("前 2 秒在 10 码内、之后跑出去:凑不满连续 3 秒,不算他能驱", () => {
    const dh = leaving(11, 12);
    const w = windows([mate(true), priest, dh]);
    expect(w).toHaveLength(1);
    expect(w[0].reverseMagicReadyIds).toBeUndefined();
    expect(canRemoveAtWindow(dh, w[0], {})).toBe(false);
    expect(canRemoveAtWindow(priest, w[0], {})).toBe(true);
  });
});

describe("T679 逆转魔法是范围技能:按过不写目标(codex #7)", () => {
  it("队友 3 秒多后跑出 10 码,恶魔猎手那时按了:ownerDispelUsed 不带 on <目标>", () => {
    const dh = leaving(13.5, 14, [14]);
    const w = windows([mate(true), dh]);
    expect(w).toHaveLength(1);
    expect(w[0].reverseMagicReadyIds).toEqual(["dh"]);
    const ev = missedCleanseEvents(w, dh, [dh], false, {
      enemyIds: new Set(["e1"]),
      matchStartMs: START,
    });
    expect(ev[0].facts?.ownerDispelUsed).toBe("Reverse Magic +4.0s");
  });
});

describe("T679 登记(Curated-List Completeness)", () => {
  const obs = new Set((observed as number[]).map(String));
  it("逆转魔法与另三个不算驱散的技能都在 curatedIdRegistry 里,且都在语料里出现过", () => {
    const ids = (name: string) =>
      CURATED_ID_TABLES.find((t) => t.name === name)?.ids() ?? [];
    expect(ids("CLEANSE_SPELLS_BY_TYPE")).toContain(REVERSE_MAGIC_SPELL_ID);
    expect(ids("DISPEL_COOLDOWNS_BY_SPELL")).toContain(REVERSE_MAGIC_SPELL_ID);
    expect(ids("CAST_PRICED_REMOVAL_PRESS_IDS")).toContain(
      REVERSE_MAGIC_SPELL_ID,
    );
    const others = Object.keys(DEFENSIVE_REMOVALS_NOT_CLEANSES);
    expect(ids("DEFENSIVE_REMOVALS_NOT_CLEANSES").sort()).toEqual(
      [...others].sort(),
    );
    for (const id of [REVERSE_MAGIC_SPELL_ID, ...others])
      expect(obs.has(id), id).toBe(true);
  });
});
