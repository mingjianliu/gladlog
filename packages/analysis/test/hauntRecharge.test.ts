import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { indexRecharge } from "../src/utils/replayRecharge";
import { RESYNC_BATCH_MIN_APPLIED } from "../src/utils/resyncBatch";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 13);
const actor = "Player-1";
const enemy = "Player-2";
const haunt = "48181";
const cast = (at: number, line: number, target = enemy) => {
  const r = makeSpellCastEvent(haunt, start + at, target, "Target", actor);
  r.logLine.lineIndex = line;
  return r as unknown as ICombatUnit["spellCastEvents"][number];
};
const aura = (at: number, line: number, event: LogEvent, source = actor, id = haunt) => {
  const r = makeAuraEvent(event, id, start + at, source, enemy, "DEBUFF");
  r.logLine.lineIndex = line;
  return r as unknown as ICombatUnit["auraEvents"][number];
};
const death = (at: number, line: number) => ({
  event: LogEvent.UNIT_DIED, timestamp: start + at, lineIndex: line,
  parameters: ["", "", "0x80000000", "", "", "", "0x10548", "", ""],
});
const applied = aura(2200, 13, LogEvent.SPELL_AURA_APPLIED);
const stripped = aura(6147, 65, LogEvent.SPELL_AURA_REMOVED);
const others = [
  aura(6145, 64, LogEvent.SPELL_AURA_REMOVED, actor, "172"),
  aura(6148, 66, LogEvent.SPELL_AURA_REMOVED, actor, "980"),
];

function replay(options: {
  auraEvents?: ICombatUnit["auraEvents"];
  deaths?: ICombatUnit["deathRecords"];
  enemyActions?: ICombatUnit["actionIn"];
  casts?: ICombatUnit["spellCastEvents"];
} = {}) {
  const unit = makeUnit(actor, {
    spec: CombatUnitSpec.Warlock_Affliction,
    spellCastEvents: options.casts ?? [cast(2000, 10)],
  });
  const target = makeUnit(enemy, {
    info: { teamId: "1" },
    auraEvents: options.auraEvents ?? [applied, ...others, stripped],
    actionIn: options.enemyActions ?? [],
    deathRecords: options.deaths ?? [death(6150, 70)],
  });
  const index = indexRecharge(unit, unit, unit.spellCastEvents, start, undefined, undefined, {
    [actor]: unit, [enemy]: target,
  })(haunt);
  return (ms: number, cut?: number) =>
    index?.([start + 2000], start + ms, 1, [], [], 15, cut).evidence ?? [];
}

beforeAll(async () => ensureAnalysisData());

describe("witnessed Haunt death reset", () => {
  it("reads the caster's applied aura and its death strip only after the exact death line", () => {
    const q = replay();
    expect(q(6149)).toEqual([]);
    expect(q(6150, 70)).toEqual([]);
    expect(q(6150, 71)).toMatchObject([
      { kind: "reset", source: haunt, atMs: start + 6150, lines: [10, 13, 65, 70] },
    ]);
  });

  it("rejects early or foreign removal, missing strip, an older lifetime and target replacement", () => {
    const early = aura(6000, 63, LogEvent.SPELL_AURA_REMOVED);
    const foreign = aura(6147, 65, LogEvent.SPELL_AURA_REMOVED, "Player-3");
    const relisted = Array.from({ length: RESYNC_BATCH_MIN_APPLIED - 1 }, (_, i) =>
      aura(2203, 15 + i, LogEvent.SPELL_AURA_APPLIED, actor, String(80000 + i)),
    );
    const dispel = {
      ...makeSpellCastEvent("527", start + 6147, enemy),
      extraSpellId: haunt,
      logLine: { timestamp: start + 6147, event: LogEvent.SPELL_DISPEL, lineIndex: 64 },
    } as unknown as ICombatUnit["actionIn"][number];
    for (const inputs of [
      { auraEvents: [applied, early, ...others] },
      { auraEvents: [applied, foreign, ...others] },
      { auraEvents: [applied, stripped] },
      { auraEvents: [applied, ...relisted, stripped, ...others] },
      { deaths: [death(1000, 1), death(6150, 70)] },
      { deaths: [{ ...death(6150, 70), parameters: ["", "", 0, 0, "Player-3"] }] },
      { enemyActions: [dispel] },
      { casts: [cast(2000, 10), cast(5000, 55, "Player-3")] },
    ])
      expect(replay(inputs)(6150)).toEqual([]);
  });
});
