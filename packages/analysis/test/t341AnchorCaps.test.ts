import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervalsUncached } from "../src/utils/auraIntervals";
import { auraRunCapAt } from "../src/utils/auraSurelyUp";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

// codex 85-tk-L2-T341-2: the cap history the builder hands its readers
// (`anchorCapsS`) — priced on a reader's first ask, never inside the build
// (#2), and a self-buff's read priced with its holder as caster (#1)

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const AVATAR = "107574";
const THUNDER_BLAST = "435222";
const press = (spellId: string, s: number) => ({
  spellId,
  srcUnitId: "w",
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: at(s) },
});

beforeAll(async () => {
  await ensureAnalysisData();
});

/** a Fury warrior with Avatar up from 10 s, never REMOVED; Capacitance
 * (1270724) and two Thunder Blasts inside it: 20 + 2 × 2 = 24 s (T76) */
const warrior = () =>
  makeUnit("w", {
    name: "w",
    spec: CombatUnitSpec.Warrior_Fury,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: [
      press("1270724", -100),
      press(THUNDER_BLAST, 14),
      press(THUNDER_BLAST, 22),
    ],
    auraEvents: [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, AVATAR, at(10), "w", "w")],
  } as unknown as Parameters<typeof makeUnit>[1]);

describe("T341 × bundle B:封顶历史的定价", () => {
  it("自己身上的增益:不传整局单位，也按持有者自己的施法定价(#1)", () => {
    const w = warrior();
    const bounds = { startTime: T0, endTime: at(120) };
    const without = auraRunCapAt(w, bounds, "w", AVATAR, at(10));
    const withUnits = auraRunCapAt(
      w,
      { ...bounds, units: { w } },
      "w",
      AVATAR,
      at(10),
    );
    expect(without?.anchors).toEqual([{ atMs: at(10), capMs: at(34) }]);
    expect(withUnits?.anchors).toEqual(without?.anchors);
  });

  it("构建时不定价，读取时才算;合并的拷贝也保持惰性，赋值落在拷贝上(#2)", () => {
    const w = warrior();
    const iv = buildAuraIntervalsUncached(w, {
      startTime: T0,
      endTime: at(120),
      units: { w },
    }).find((i) => i.spellId === AVATAR)!;
    const d = Object.getOwnPropertyDescriptor(iv, "anchorCapsS")!;
    expect(typeof d.get).toBe("function");
    expect(d.enumerable).toBe(true);
    expect(iv.anchorCapsS).toEqual([34]);
    // a descriptor copy reads the same history; assigning to it leaves the
    // original alone
    const copy = Object.defineProperties(
      {},
      Object.getOwnPropertyDescriptors(iv),
    ) as typeof iv;
    expect(copy.anchorCapsS).toEqual([34]);
    copy.anchorCapsS = [1];
    expect(copy.anchorCapsS).toEqual([1]);
    expect(iv.anchorCapsS).toEqual([34]);
  });
});
