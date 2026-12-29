import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import items from "../src/data/trinketItemIds.json";
import { breakAbilityPresses } from "../src/utils/ccTrinketAnalysis";
import { makeReplayCooldown } from "../src/utils/replayCooldown";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 28);
const playerId = "Player-owner";
const MEDALLION = "336126";
const WILL_TO_SURVIVE = "59752";
const STONEFORM_BUFF = "65116";
const FIREBLOOD_BUFF = "273104";

beforeAll(async () => {
  await ensureAnalysisData();
});

const cast = (id: string, seconds: number) =>
  makeSpellCastEvent(id, start + seconds * 1000, playerId, playerId, playerId);
const ownBuff = (id: string, seconds: number) =>
  makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    id,
    start + seconds * 1000,
    playerId,
    playerId,
    "BUFF",
  );

function trinketAt(
  seconds: number,
  rows: {
    casts?: ReturnType<typeof cast>[];
    auras?: ReturnType<typeof ownBuff>[];
  },
  mode: "live" | "review" = "live",
  equipped = false,
) {
  const owner = makeUnit(playerId, {
    ...(equipped
      ? {
          info: {
            equipment: Array.from({ length: 14 }, (_, index) => ({
              id: index === 12 ? items.gladiatorItemIds[0] : "0",
            })),
          },
        }
      : {}),
    name: "Owner-Time",
    spec: CombatUnitSpec.Rogue_Outlaw,
    class: CombatUnitClass.Rogue,
    spellCastEvents: rows.casts ?? [],
    auraEvents: rows.auras ?? [],
  });
  const combat = {
    startTime: start,
    endTime: start + 240_000,
    units: { [owner.id]: owner },
    startInfo: {},
    rawLines: [],
  } as unknown as AtomicArenaCombat;
  return {
    owner,
    reading: makeReplayCooldown(combat, owner)(
      start + seconds * 1000,
      mode,
    ).find((spell) => spell.kind === "trinket"),
  };
}

describe("回放冷却：种族技能和徽章的共享锁", () => {
  it("对照：有施法行的种族技能（生存意志）锁住徽章", () => {
    // Medallion back at 10 + 120 = 130 s; Will to Survive at 100 s locks it
    // for 90 s, until 190 s
    const rows = { casts: [cast(MEDALLION, 10), cast(WILL_TO_SURVIVE, 100)] };
    expect(trinketAt(140, rows).reading).toMatchObject({
      state: "on-cooldown-modeled",
      basis: "observed racial shared lockout",
      readyMs: start + 190_000,
    });
    expect(trinketAt(191, rows).reading?.state).toBe("ready-modeled");
  });

  it.each([
    ["石像形态", STONEFORM_BUFF],
    ["烈焰之血", FIREBLOOD_BUFF],
  ])(
    "日志里没有施法行、只有自身增益的种族技能（%s）同样锁住徽章",
    (_name, buff) => {
      // Medallion back at 130 s; the racial's buff goes up at 125 s and locks
      // the trinket for 30 s, until 155 s
      const rows = {
        casts: [cast(MEDALLION, 10)],
        auras: [ownBuff(buff, 125)],
      };
      for (const mode of ["live", "review"] as const) {
        for (const second of [130, 140, 154])
          expect(
            trinketAt(second, rows, mode).reading,
            `${mode} ${second}s`,
          ).toMatchObject({
            state: "on-cooldown-modeled",
            basis: "observed racial shared lockout",
            readyMs: start + 155_000,
          });
        expect(trinketAt(156, rows, mode).reading?.state).toBe("ready-modeled");
      }
      // before the press nothing is locked: the trinket's own cooldown reads
      expect(trinketAt(124, rows).reading).toMatchObject({
        state: "on-cooldown-modeled",
        basis: "observed press and role-specific cooldown",
      });
    },
  );

  it("实时读法不看还没发生的种族按键", () => {
    const rows = {
      casts: [cast(MEDALLION, 10)],
      auras: [ownBuff(STONEFORM_BUFF, 135)],
    };
    expect(trinketAt(131, rows, "live").reading).toMatchObject({
      state: "ready-modeled",
      basis: "observed press and role-specific cooldown",
    });
  });

  it("施法行还没记下来时，实时读法不提前知道这次按键（自身增益比施法行早 100 毫秒）", () => {
    // Will to Survive: its own buff at 100.0 s, the cast row at 100.1 s
    const rows = {
      casts: [cast(MEDALLION, 10), cast(WILL_TO_SURVIVE, 100.1)],
      auras: [ownBuff(WILL_TO_SURVIVE, 100)],
    };
    const prefix = {
      casts: [cast(MEDALLION, 10)],
      auras: [ownBuff(WILL_TO_SURVIVE, 100)],
    };
    for (const mode of ["live", "review"] as const) {
      const full = trinketAt(100.05, rows, mode).reading;
      expect(full?.basis, mode).toBe(
        "observed press and role-specific cooldown",
      );
      expect(full?.state, mode).toBe(
        trinketAt(100.05, prefix, mode).reading?.state,
      );
    }
    // once the row is logged the lock reads, from the row
    expect(trinketAt(131, rows).reading).toMatchObject({
      state: "on-cooldown-modeled",
      basis: "observed racial shared lockout",
      readyMs: start + 190_100,
    });
  });

  it.each([
    ["石像形态", STONEFORM_BUFF],
    ["烈焰之血", FIREBLOOD_BUFF],
  ])("还挂着的增益被重新列出一次不是第二次按键（%s）", (_name, buff) => {
    const once = {
      casts: [cast(MEDALLION, 10)],
      auras: [ownBuff(buff, 125)],
    };
    const relisted = {
      casts: [cast(MEDALLION, 10)],
      auras: [ownBuff(buff, 125), ownBuff(buff, 127)],
    };
    expect(trinketAt(156, relisted).reading).toEqual(
      trinketAt(156, once).reading,
    );
    expect(trinketAt(156, relisted).reading).toMatchObject({
      state: "ready-modeled",
      readyMs: start + 155_000,
    });
    expect(breakAbilityPresses(trinketAt(156, relisted).owner)).toHaveLength(1);
  });

  it("增益移除之后、或早已过了它自己的时长，再挂上就是新的一次按键", () => {
    const removed = makeAuraEvent(
      LogEvent.SPELL_AURA_REMOVED,
      STONEFORM_BUFF,
      start + 128_000,
      playerId,
      playerId,
      "BUFF",
    );
    // removed at 128 s, up again at 130 s — inside the 8 s the first one
    // would have run (a fixture: the real cooldown is longer) — two presses
    expect(
      breakAbilityPresses(
        trinketAt(0, {
          auras: [
            ownBuff(STONEFORM_BUFF, 125),
            removed,
            ownBuff(STONEFORM_BUFF, 130),
          ],
        }).owner,
      ).map((p) => p.ts - start),
    ).toEqual([125_000, 130_000]);
    // the same two rows without the REMOVED: one press
    expect(
      breakAbilityPresses(
        trinketAt(0, {
          auras: [ownBuff(STONEFORM_BUFF, 125), ownBuff(STONEFORM_BUFF, 130)],
        }).owner,
      ).map((p) => p.ts - start),
    ).toEqual([125_000]);
    // no REMOVED logged, the next application 120 s later — still two
    expect(
      breakAbilityPresses(
        trinketAt(0, {
          auras: [ownBuff(STONEFORM_BUFF, 5), ownBuff(STONEFORM_BUFF, 125)],
        }).owner,
      ).map((p) => p.ts - start),
    ).toEqual([5_000, 125_000]);
  });

  it.each([
    ["石像形态", STONEFORM_BUFF],
    ["烈焰之血", FIREBLOOD_BUFF],
  ])(
    "增益在本轮开始前 1 毫秒挂上、轮内又被列出一次：本轮仍读到一次锁（%s）",
    (_name, buff) => {
      const rows = {
        casts: [] as ReturnType<typeof cast>[],
        auras: [ownBuff(buff, -0.001), ownBuff(buff, 1.3)],
      };
      const inRoundOnly = { casts: rows.casts, auras: [ownBuff(buff, 1.3)] };
      for (const mode of ["live", "review"] as const) {
        const reading = trinketAt(2, rows, mode, true).reading;
        expect(reading, mode).toMatchObject({
          state: "on-cooldown-modeled",
          basis: "observed racial shared lockout",
          readyMs: start + 31_300,
        });
        expect(reading).toEqual(trinketAt(2, inRoundOnly, mode, true).reading);
      }
      // the prompt's ledger, which does not cut at the round, keeps the
      // earlier row as the one press
      expect(
        breakAbilityPresses(trinketAt(2, rows).owner).map((p) => p.ts - start),
      ).toEqual([-1]);
    },
  );

  it("回放读到的种族按键就是提示那一侧读到的按键（同一个判据）", () => {
    const rows = {
      casts: [cast(MEDALLION, 10)],
      auras: [ownBuff(STONEFORM_BUFF, 125)],
    };
    const { owner } = trinketAt(140, rows);
    expect(breakAbilityPresses(owner)).toEqual([
      { ts: start + 125_000, spellId: "20594" },
    ]);
  });
});
