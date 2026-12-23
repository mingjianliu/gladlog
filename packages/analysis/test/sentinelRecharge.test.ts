import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { indexRecharge } from "../src/utils/replayRecharge";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);
const start = Date.UTC(2026, 11, 14);
const actor = "Player-1",
  enemy = "Player-2";
function fixture(variant = "", boom = false) {
  const make = (target: string, line: number, at = 3040) => {
    const a = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "1253601", start + at, actor, target, "DEBUFF");
    a.logLine.lineIndex = line;
    return a;
  };
  const mark = make(enemy, 15);
  const press = makeSpellCastEvent(boom ? "1261193" : "1250646", start + 3000, enemy, "enemy", actor);
  press.logLine.lineIndex = 12;
  const tip = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED_DOSE, "260286", start + 3040, actor, actor, "BUFF");
  tip.logLine.lineIndex = 14;
  const talents = [
    [94973, 117570],
    [94976, 117573],
    [94965, 117562],
    [102263, 126323],
  ].map(([id1, id2]) => ({ id1, id2, count: 1 }));
  const auras = [mark];
  switch (variant) {
    case "refresh":
      mark.logLine.event = LogEvent.SPELL_AURA_REFRESH;
      break;
    case "repeat":
      auras.unshift(make(enemy, 8, 2600));
      break;
    case "foreign":
      mark.srcUnitId = "Player-4";
      break;
    case "late":
      press.timestamp = press.logLine.timestamp = start + 2989;
      break;
    case "order":
      press.logLine.lineIndex = 16;
      break;
    case "mismatch":
      press.destUnitId = "Player-5";
      break;
    case "no-moon":
      talents.shift();
      break;
    case "no-sentinel":
      talents.splice(1, 1);
      break;
    case "no-lunar":
      talents.splice(2, 1);
      break;
    case "new-tip":
      tip.logLine.event = LogEvent.SPELL_AURA_APPLIED;
      break;
    case "wrong-tip":
      tip.srcUnitId = "Player-3";
      break;
    case "relist":
      for (let j = 0; j < 5; j++) {
        const row = make(enemy, 16 + j, 3045);
        row.spellId = String(900000 + j);
        auras.push(row);
      }
  }
  const unit = makeUnit(actor, {
    spec: variant === "marksman" ? CombatUnitSpec.Hunter_Marksmanship : CombatUnitSpec.Hunter_Survival,
    info: { teamId: "0", talents, equipment: [], pvpTalents: [] },
    spellCastEvents: [press] as unknown as ICombatUnit["spellCastEvents"],
    auraEvents: (boom ? [tip] : []) as unknown as ICombatUnit["auraEvents"],
  });
  const target = makeUnit(enemy, {
    info: { teamId: variant === "friendly" ? "0" : "1" },
    auraEvents: auras as unknown as ICombatUnit["auraEvents"],
  });
  const units = {
    [actor]: unit,
    [enemy]: target,
    "Player-3": makeUnit("Player-3", {
      info: { teamId: "1" },
      auraEvents: (variant === "multiple"
        ? [make("Player-3", 16, 3041)]
        : []) as unknown as ICombatUnit["auraEvents"],
    }),
  };
  const lookup = indexRecharge(
    unit,
    unit,
    unit.spellCastEvents,
    start,
    undefined,
    undefined,
    units,
  )("259495");
  return (at = 3046, line?: number) =>
    lookup?.([start + 2100], start + at, 2, [], [], 18, line).evidence ?? [];
}

it("月神之赐仅在敌方真实印记出现后推进生存猎炸弹的单一回充时钟", () => {
  const read = fixture();
  expect(read(3045)).toEqual([]);
  expect(read(3046, 15)).toEqual([]);
  expect(read(3046, 16)).toMatchObject([{ source: "1253825", kind: "talent", seconds: 6, lines: [12, 15] }]);
  expect(fixture("", true)()).toMatchObject([{ source: "1253825", seconds: 6, lines: [12, 14, 15] }]);
});
it.each([
  "refresh",
  "repeat",
  "foreign",
  "late",
  "order",
  "mismatch",
  "no-moon",
  "no-sentinel",
  "no-lunar",
  "relist",
  "marksman",
  "friendly",
  "multiple",
])("无唯一同人同目标证据不计 %s", (v) => expect(fixture(v)()).toEqual([]));
it.each(["new-tip", "wrong-tip"])("爆裂火铳还要消耗本人的利矛之刃 %s", (v) => expect(fixture(v, true)()).toEqual([]));
