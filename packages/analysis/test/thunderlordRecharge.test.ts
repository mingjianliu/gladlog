import { CombatUnitSpec as Spec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { indexRecharge } from "../src/utils/replayRecharge";
import { makeDamageEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);
const id = "Player-1";
const start = Date.UTC(2026, 11, 14);
const cast = (spell: string, ms: number) => makeSpellCastEvent(spell, start + ms, "Enemy-1", "Enemy", id);
function hit(spell: string, ms: number, target: string, source = id) {
  const row = makeDamageEvent(start + ms, 100, target);
  row.srcUnitId = source;
  row.spellId = spell;
  return row;
}

function fixture(selected = true) {
  const shout = cast("1160", 2000);
  const clap = cast("6343", 4200);
  const first = hit("6343", 4200, "Enemy-1");
  const duplicate = hit("6343", 4200, "Enemy-1");
  const second = hit("6343", 4201, "Enemy-2");
  const third = hit("6343", 4202, "Enemy-3");
  const fourth = hit("6343", 4203, "Enemy-4");
  const automatic = hit("435222", 4400, "Enemy-1");
  const blast = cast("435222", 6000);
  const absorbed = hit("435222", 6001, "Enemy-1");
  absorbed.missType = "ABSORB";
  absorbed.logLine.event = LogEvent.SPELL_MISSED;
  const immune = hit("435222", 6001, "Enemy-2");
  immune.missType = "IMMUNE";
  immune.logLine.event = LogEvent.SPELL_MISSED;
  const ally = hit("435222", 6001, "Enemy-3", "Player-2");
  const late = hit("435222", 6301, "Enemy-4");
  const unit = makeUnit(id, {
    spec: Spec.Warrior_Protection,
    info: { specId: 73, equipment: [], pvpTalents: [],
      talents: selected ? [{ id1: 90308, id2: 112162, count: 1 }] : [] },
    spellCastEvents: [shout, clap, blast],
    damageOut: [first, duplicate, second, third, fourth, automatic, ally, late],
  });
  unit.missesOut = [absorbed, immune] as unknown as ICombatUnit["missesOut"];
  const read = (ms: number, line?: number, presses = [start + 2000]) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start)("1160")?.(
      presses, start + ms, 1, [], [], 30, line,
    )?.evidence ?? [];
  return { first, clap, second, third, blast, absorbed, read };
}

it("本人雷霆一击与雷霆轰击逐目标减秒，保留施放和命中原始行", () => {
  const f = fixture();
  expect(f.read(4200, f.first.logLine.lineIndex)).toEqual([]);
  expect(f.read(4200, f.second.logLine.lineIndex)).toMatchObject([
    { source: "385840", seconds: 1.5, lines: [f.clap.logLine.lineIndex, f.first.logLine.lineIndex] },
  ]);
  expect(f.read(6500).map(e => e.lines)).toEqual([
    [f.clap.logLine.lineIndex, f.first.logLine.lineIndex],
    [f.clap.logLine.lineIndex, f.second.logLine.lineIndex],
    [f.clap.logLine.lineIndex, f.third.logLine.lineIndex],
    [f.blast.logLine.lineIndex, f.absorbed.logLine.lineIndex],
  ]);
});

it("没有天赋或已消耗的挫志怒吼时保留原模型", () => {
  expect(fixture(false).read(6500)).toEqual([]);
  expect(fixture().read(6500, undefined, [])).toEqual([]);
});
