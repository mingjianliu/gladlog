import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  makeReplayCooldown,
  type RechargeTrace,
} from "../src/utils/replayCooldown";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(() => ensureAnalysisData());
const start = Date.UTC(2026, 11, 15);
const who = "Player-1";
function fixture() {
  const cast = (id: string, at: number) =>
    makeSpellCastEvent(
      id,
      start + at,
      "enemy",
      "enemy",
      who,
    ) as unknown as ICombatUnit["spellCastEvents"][number];
  const aura = (id: string, at: number, event = LogEvent.SPELL_AURA_APPLIED) =>
    makeAuraEvent(
      event,
      id,
      start + at,
      who,
      who,
      "BUFF",
    ) as unknown as ICombatUnit["auraEvents"][number];
  const first = cast("1226019", 2000);
  const meta = aura("1217607", 3000);
  const cull = cast("1245453", 4000);
  const energy = aura("1288123", 5500, LogEvent.SPELL_ENERGIZE);
  const devour = cast("1217610", 5500);
  const unit = makeUnit(who, {
    spec: "1480" as CombatUnitSpec,
    class: CombatUnitClass.DemonHunter,
    info: {
      specId: 1480,
      talents: [
        { id1: 107340, id2: 132282, count: 1 },
        { id1: 107770, id2: 133106, count: 1 },
        { id1: 110009, id2: 136499, count: 1 },
      ],
      equipment: [],
      pvpTalents: [],
    },
    spellCastEvents: [first, cull, devour],
    actionOut: [energy],
    auraEvents: [meta],
  });
  const combat = {
    startTime: start,
    endTime: start + 30000,
    units: { [who]: unit },
    rawLines: [],
  } as unknown as AtomicArenaCombat;
  const read = (at: number, beforeLine?: number) => {
    const replay = makeReplayCooldown(combat, unit, (id) => id === "1226019");
    let trace: RechargeTrace | undefined;
    const row = replay(start + at, "live", {
      id: "1226019",
      beforeLine,
      record: (result) => {
        trace = result;
      },
    }).find((row) => row.id === "1226019");
    return { row, trace, effects: trace?.adjustments ?? [] };
  };
  return { read, unit, meta, devour, energy, cast, aura };
}

it("收割与剔除共用一个池，只有看到变身与吞噬实按回能才减一秒", () => {
  const { read, devour, meta, energy } = fixture();
  expect(read(5499).effects).toEqual([]);
  expect(read(5506, devour.logLine.lineIndex).effects).toEqual([]);
  const after = read(5506, devour.logLine.lineIndex! + 1);
  expect(after.trace?.spendsMs).toEqual([start + 2000, start + 4000]);
  expect(after.effects).toMatchObject([
    {
      kind: "talent",
      source: "1217610",
      seconds: 1,
      lines: [
        meta.logLine.lineIndex,
        energy.logLine.lineIndex,
        devour.logLine.lineIndex,
      ],
    },
  ]);
  expect(read(9250).row).toMatchObject({
    state: "unknown",
    uncertainAdjustment: true,
  });
});

it("形态已消失、回能不同人、混用普通吞食，或重述不会减秒", () => {
  for (const mutate of [
    ({ unit }) => {
      unit.auraEvents = [];
    },
    ({ unit }) => {
      unit.actionOut = [];
    },
    ({ energy }) => {
      energy.destUnitId = "other";
    },
    ({ devour }) => {
      devour.spellId = "473662";
    },
    ({ unit, aura, devour, energy }) => {
      const removal = aura("1217607", 5500, LogEvent.SPELL_AURA_REMOVED);
      removal.logLine.lineIndex = devour.logLine.lineIndex;
      devour.logLine.lineIndex = devour.logLine.lineIndex! + 1;
      expect(energy.logLine.lineIndex).toBeLessThan(removal.logLine.lineIndex!);
      unit.auraEvents.push(removal);
    },
    ({ unit, aura }) => {
      unit.auraEvents.push(
        ...Array.from({ length: 6 }, (_, i) => aura(String(i + 1), 3004)),
      );
    },
  ] satisfies Array<(f: ReturnType<typeof fixture>) => void>) {
    const f = fixture();
    mutate(f);
    expect(f.read(5506).effects).toEqual([]);
  }
});

it("虚空射线与套装同见时只按一条噬欲时刻回执返还", () => {
  const { unit, read, aura, cast } = fixture();
  unit.info!.equipment = ["271535", "271536", "271537", "271538"].map((id) => ({
    id,
    ilvl: 1,
    enchants: [],
    bonuses: [],
    gems: [],
  }));
  unit.auraEvents.push(
    aura("1297433", 5000),
    aura("1238495", 5500),
    aura("1238495", 5501),
  );
  unit.spellCastEvents.push(cast("473728", 4700));
  expect(read(5506).effects).toMatchObject([
    { kind: "refund", source: "1238488" },
  ]);
  expect(read(5506).effects).toHaveLength(1);
  expect(read(5506).trace?.restored?.refunded).toBe(1);
});
