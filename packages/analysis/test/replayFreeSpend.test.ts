import {
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { indexRecharge, recoveryEffects } from "../src/utils/replayRecharge";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(() => ensureAnalysisData());
const owner = "Player-1";
function setup(id = "2098") {
  const previous = makeSpellCastEvent("2983", 2000, owner, owner, owner);
  const sample = makeAdvancedAction(3000, 0, 0);
  sample.advancedActorId = owner;
  sample.logLine.lineIndex = previous.logLine.lineIndex + 1;
  sample.advancedActorPowers = [
    { type: CombatUnitPowerType.ComboPoints, current: 2, max: 7 },
  ];
  const gain = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    "1301405",
    4000,
    owner,
    owner,
    "BUFF",
  );
  const cast = makeSpellCastEvent(id, 5000, "enemy", "enemy", owner);
  cast.powerCosts = [{ type: CombatUnitPowerType.Energy, cost: 0 }];
  const drop = makeAuraEvent(
    LogEvent.SPELL_AURA_REMOVED,
    "1301405",
    5020,
    owner,
    owner,
    "BUFF",
  );
  const unit = makeUnit(owner, {
    class: CombatUnitClass.Rogue,
    spec: "260" as CombatUnitSpec,
    info: {
      equipment: ["271508", "271509", "271510", "271511"].map((id) => ({ id })),
      talents: [],
      pvpTalents: [],
      specId: 260,
    },
    auraEvents: [gain, drop],
    spellCastEvents: [previous, cast],
    advancedActions: [sample],
  });
  function read(t = 5100, target = "2983", paid = [2000], beforeLine?: number) {
    const estimate = indexRecharge(
      unit,
      unit,
      unit.spellCastEvents,
      0,
      (x) => x,
    )(target);
    return (
      estimate?.(paid, t, 1, [], [], 60, beforeLine)?.evidence.filter(
        (e) => e.source === "1301405",
      ) ?? []
    );
  }
  return {
    unit,
    gain,
    cast,
    drop,
    sample: unit.advancedActions[0]! as typeof sample,
    read,
  };
}

it("免费终结技按已知上限而非当前点数减秒，消费证据到达前不推断", () => {
  const { read, sample, cast } = setup();
  expect(read(5019)).toEqual([]);
  const results = read();
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ atMs: 5000, seconds: 5.6 });
  expect(results[0]!.lines).toContain(sample.logLine.lineIndex);
  expect(recoveryEffects(results, 0)[0]?.seconds).toBe(5.6);
  expect(read(5100, "1856")).toEqual([]);
  expect(read(5100, "2983", [5010])).toEqual([]);
  expect(cast.powerCosts).toEqual([{ type: 3, cost: 0 }]);
  expect(setup("441776").read()[0]?.seconds).toBe(9.6);
  sample.advancedActorPowers[0].max = 6;
  expect(read()[0]?.seconds).toBe(4.8);
});

it("缺少过去的上限、实扣点、缺装备或消费归属不唯一均不补满点", () => {
  for (const mutate of [
    ({ sample }) => {
      sample.timestamp = sample.logLine.timestamp = 5050;
    },
    ({ sample }) => {
      sample.advancedActorId = "other";
    },
    ({ sample }) => {
      sample.advancedActorPowers[0].current = 8;
    },
    ({ sample }) => {
      sample.advancedActorPowers[0].max = 0;
    },
    ({ cast }) => {
      cast.powerCosts.push({ type: 4, cost: 2 });
    },
    ({ cast }) => {
      cast.powerCosts = [];
    },
    ({ cast }) => {
      cast.powerCosts[0].cost = 35;
    },
    ({ drop }) => {
      drop.auraType = "DEBUFF";
    },
    ({ drop }) => {
      drop.timestamp = drop.logLine.timestamp = 5101;
    },
    ({ sample, cast }) => {
      sample.logLine.lineIndex = cast.logLine.lineIndex + 2;
    },
    ({ drop }) => {
      drop.srcUnitId = "other";
    },
    ({ drop, cast }) => {
      drop.logLine.lineIndex = cast.logLine.lineIndex - 1;
    },
    ({ gain }) => {
      gain.srcUnitId = "other";
    },
    ({ unit }) => {
      unit.info!.equipment.pop();
    },
    ({ unit }) => {
      unit.spec = "259" as CombatUnitSpec;
    },
    ({ unit }) => {
      unit.spellCastEvents.push(unit.spellCastEvents[1]!);
    },
  ] satisfies Array<(s: ReturnType<typeof setup>) => void>) {
    const s = setup();
    mutate(s);
    expect(s.read(), String(mutate)).toEqual([]);
  }
});

it("同毫秒的失败行只见此前的消费，已经过去的减免不跨到新冷却", () => {
  const { drop, read } = setup();
  expect(read(5020, "2983", [2000], drop.logLine.lineIndex)).toEqual([]);
  expect(read(5020, "2983", [2000], drop.logLine.lineIndex + 1)).toHaveLength(
    1,
  );
  expect(read(5020, "2983", [5000])).toEqual([]);
});
