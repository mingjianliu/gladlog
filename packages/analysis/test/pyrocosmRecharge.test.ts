import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { indexRecharge } from "../src/utils/replayRecharge";
import { makeAuraEvent, makeDamageEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 13);
const owner = "Player-1";
const target = "Player-2";
const selection = [{ id1: 109674, id2: 135925, count: 1 }, { id1: 109675, id2: 135926, count: 1 }];

beforeAll(ensureAnalysisData);

function setup() {
  const paid = makeSpellCastEvent("108853", start + 3000, target, "Target", owner);
  const fireball = damage("133", 4000);
  const meteor = damage("449569", 5032);
  const unit = makeUnit(owner, {
    spec: CombatUnitSpec.Mage_Fire,
    info: { talents: selection, pvpTalents: [], specId: 63 },
    spellCastEvents: [paid],
    damageOut: [fireball, meteor],
  });
  const at = (end = 5056, beforeLine?: number, opening = unit) =>
    indexRecharge(unit, opening, unit.spellCastEvents, start)("108853")?.(
      [paid.timestamp], start + end, 3, [], [], 12, beforeLine,
    );
  return { unit, at, paid, fireball, meteor };
}

function damage(spellId: string, offsetMs: number, srcUnitId = owner, destUnitId = target) {
  return { ...makeDamageEvent(start + offsetMs, 100, destUnitId), spellId, srcUnitId } as ICombatUnit["damageOut"][number];
}

it("火法的唯一火球与陨星实中闭合后仅作减时估算", () => {
  const { at, paid, fireball, meteor } = setup();
  expect(at(5055)?.evidence ?? []).toEqual([]);
  expect(at(5056, meteor.logLine.lineIndex)?.evidence ?? []).toEqual([]);
  expect(at(5056, meteor.logLine.lineIndex! + 1)).toMatchObject({
    paid: [paid.timestamp],
    evidence: [{
      kind: "talent", source: "1260673", seconds: 0.5, atMs: meteor.timestamp,
      lines: [fireball.logLine.lineIndex, meteor.logLine.lineIndex],
    }],
  });
});

it("同编号凤凰、同次多目标、另一火球起点和光环重报没有独立估算", () => {
  const { unit, at, fireball, meteor } = setup();
  unit.damageOut = [fireball, { ...meteor, srcUnitId: "Creature-223453" }];
  expect(at()?.evidence ?? []).toEqual([]);
  unit.damageOut = [fireball, { ...meteor, destUnitId: "Player-3" }];
  expect(at()?.evidence ?? []).toEqual([]);
  unit.damageOut = [fireball, meteor, damage("449569", 5033, owner, "Player-3")];
  expect(at()?.evidence ?? []).toEqual([]);
  unit.damageOut = [damage("133", 4010), fireball, meteor];
  expect(at()?.evidence ?? []).toEqual([]);
  unit.damageOut = [fireball, meteor];
  unit.auraEvents = Array.from({ length: 6 }, (_, i) =>
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(i + 1), start + 5035, owner, owner, "BUFF"),
  ) as ICombatUnit["auraEvents"];
  expect(at()?.evidence ?? []).toEqual([]);
});

it("双天赋、此前凤凰阶段和附近火焰冲击分开校验", () => {
  const { unit, at } = setup();
  const withoutPyrocosm = { ...unit, info: { ...unit.info!, talents: [selection[1]!] } };
  expect(at(5056, undefined, withoutPyrocosm)?.evidence ?? []).toEqual([]);
  const withoutGlorious = { ...unit, info: { ...unit.info!, talents: [selection[0]!] } };
  expect(at(5056, undefined, withoutGlorious)?.evidence ?? []).toEqual([]);
  const summon = makeSpellCastEvent("448659", start + 2000, "Creature-223453", "Arcane Phoenix", owner);
  summon.logLine.event = LogEvent.SPELL_SUMMON;
  unit.actionOut = [summon] as ICombatUnit["actionOut"];
  expect(at()?.evidence ?? []).toEqual([]);
  unit.actionOut = [];
  const nearbyBlast = makeSpellCastEvent("108853", start + 4010, target, "Target", owner);
  unit.spellCastEvents.push(nearbyBlast as unknown as ICombatUnit["spellCastEvents"][number]);
  expect(at()?.evidence ?? []).toEqual([]);
});
