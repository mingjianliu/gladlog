import {
  CombatUnitClass as Class,
  CombatUnitSpec as Spec,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import type { IAuraInterval } from "../src/utils/auraIntervals";
import { warpClock } from "../src/utils/cooldowns";
import {
  demonHunterHasteScaled,
  demonHunterHasteWindows,
} from "../src/utils/demonHunterHaste";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 14);
const id = "Player-1";
const all = () => true;
const none = () => false;
const iv = (spellId: string, fromS: number, toS: number): IAuraInterval => ({
  spellId,
  spellName: "",
  srcUnitName: "",
  fromS,
  toS,
  inferredStart: false,
  inferredEnd: false,
});
const map = (...rows: IAuraInterval[]) => {
  const m = new Map<string, IAuraInterval[]>();
  for (const r of rows) m.set(r.spellId, [...(m.get(r.spellId) ?? []), r]);
  return m;
};
const hunter = (spec = Spec.DemonHunter_Havoc, doses: [number, number][] = []) =>
  makeUnit(id, {
    class: Class.DemonHunter,
    spec,
    auraEvents: doses.map(([s, amount]) => ({
      ...makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED_DOSE,
        "1242504",
        start + s * 1000,
        id,
        id,
        "BUFF",
      ),
      amount,
    })) as never,
  });
const read = (
  unit: ReturnType<typeof hunter>,
  auras: Map<string, IAuraInterval[]>,
  endS = 100,
  holds = all,
) => demonHunterHasteWindows(unit, auras, start, start + endS * 1000, holds);

describe("demonHunterHasteWindows", () => {
  it("同时在身的急速相乘,切成互不重叠的段", () => {
    const w = read(hunter(), map(iv("162264", 10, 30), iv("343312", 20, 28)));
    expect(w.map((x) => [x.fromSeconds, x.toSeconds])).toEqual([
      [10, 20],
      [20, 28],
      [28, 30],
    ]);
    expect(w.map((x) => x.mult)).toEqual([
      1.2,
      expect.closeTo(1.296, 9),
      1.2,
    ]);
    // 9 s of Death Sweep pressed at 20 s: 8 x 1.296 is past it
    expect(warpClock(w).inverse(warpClock(w).tau(20) + 9)).toBeCloseTo(
      20 + 9 / 1.296,
      5,
    );
  });

  it("万界空虚按层数逐段算,没点天赋不算", () => {
    const u = hunter(Spec.DemonHunter_Devourer, [
      [12, 40],
      [14, 100],
    ]);
    const auras = map(iv("1242504", 10, 20));
    expect(read(u, auras).map((x) => [x.fromSeconds, x.toSeconds, x.mult])).toEqual([
      [10, 12, 1.0025],
      [12, 14, 1.1],
      [14, 20, 1.25],
    ]);
    expect(read(u, auras, 100, none)).toEqual([]);
  });

  it("只读截止时刻之前的层数行和光环", () => {
    const u = hunter(Spec.DemonHunter_Devourer, [
      [12, 40],
      [14, 100],
    ]);
    expect(
      read(u, map(iv("1242504", 10, 20)), 14).map((x) => [
        x.fromSeconds,
        x.toSeconds,
        x.mult,
      ]),
    ).toEqual([
      [10, 12, 1.0025],
      [12, 14, 1.1],
    ]);
  });

  it("同一毫秒的层数按行序取最后一行,别人的层数行不算", () => {
    const u = hunter(Spec.DemonHunter_Devourer, [
      [12, 40],
      [12, 80],
    ]);
    const other = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED_DOSE,
      "1242504",
      start + 14_000,
      "Player-2",
      "Player-2",
      "BUFF",
    );
    // out of order in the stream: the line decides
    u.auraEvents = [
      { ...other, amount: 4 },
      ...[...u.auraEvents].reverse(),
    ] as typeof u.auraEvents;
    expect(
      read(u, map(iv("1242504", 10, 20))).map((x) => [x.fromSeconds, x.mult]),
    ).toEqual([
      [10, 1.0025],
      [12, 1.2],
    ]);
  });

  it("两人给的同一光环只算一次,弥久苦痛只给浩劫", () => {
    const two = map(iv("10060", 5, 20), iv("10060", 8, 23));
    expect(read(hunter(), two)).toEqual([
      { fromSeconds: 5, toSeconds: 23, mult: 1.2 },
    ]);
    const torment = map(iv("453314", 0, 50));
    expect(read(hunter(), torment)).toHaveLength(1);
    expect(read(hunter(Spec.DemonHunter_Devourer), torment)).toEqual([]);
  });

  it("别的职业没有窗口", () => {
    const rogue = makeUnit(id, { class: Class.Rogue, spec: Spec.Rogue_Outlaw });
    expect(read(rogue, map(iv("10060", 5, 20)))).toEqual([]);
  });
});

describe("demonHunterHasteScaled", () => {
  const dev = hunter(Spec.DemonHunter_Devourer);
  it("收割只在点了晦暗之刃时吃急速", () => {
    expect(demonHunterHasteScaled(dev, "1226019", all)).toBe(true);
    expect(demonHunterHasteScaled(dev, "1245453", none)).toBe(false);
  });
  it("虚空之刃、灵魂献祭不吃,其余照 DB2", () => {
    for (const s of ["1245412", "1245483", "1241937"])
      expect(demonHunterHasteScaled(dev, s, all)).toBe(false);
    expect(demonHunterHasteScaled(dev, "185123", all)).toBeUndefined();
    expect(demonHunterHasteScaled(hunter(), "232893", all)).toBeUndefined();
  });
});
